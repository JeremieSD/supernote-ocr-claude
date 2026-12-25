/**
 * Carries out a sync between the vault folder on the device and its remote
 * copy.
 *
 * Safety rules the engine keeps:
 *  - an incomplete listing of either side aborts the sync;
 *  - nothing is deleted for good: device files go to `.trash`, remote files
 *    go wherever the remote keeps deleted files (Git history, a trash folder);
 *  - an edit always beats a deletion;
 *  - when both sides changed and the content differs, both versions are kept;
 *  - the remembered state is only updated for work that really happened, so
 *    an interrupted sync simply continues next time.
 */

import {base64Decode} from '../bytes';
import type {PathFilter} from '../filters';
import {conflictCopyPath, isSafeRelPath, pathKey} from '../paths';
import {gitBlobSha} from '../sha1';
import {planSync, summarisePlan} from './planner';
import {emptyState} from './state';
import {
  NULL_LOGGER,
  SyncError,
  errorMessage,
  type BaseEntry,
  type ConflictPolicy,
  type LocalFile,
  type LocalStore,
  type Logger,
  type MassDeletePolicy,
  type PlannedAction,
  type RemoteFile,
  type RemoteStore,
  type SkipReason,
  type StateStore,
  type SyncDirection,
  type SyncPhase,
  type SyncProgress,
  type SyncResult,
  type SyncState,
} from './types';

export interface SyncDeps {
  local: LocalStore;
  remote: RemoteStore;
  stateStore: StateStore;
  filter: PathFilter;
  /** Identifies the vault folder on the device, e.g. its absolute path. */
  localId: string;
}

export interface CancelToken {
  cancelled: boolean;
}

export interface SyncOptions {
  direction: SyncDirection;
  conflictPolicy: ConflictPolicy;
  massDelete: MassDeletePolicy;
  /** Bytes. Larger files are left alone on both sides. */
  maxFileSize: number;
  /** Used in the names of conflict copies and in commit messages. */
  deviceName: string;
  /** Work out what would happen without changing anything. */
  dryRun?: boolean;
  now?: () => Date;
  onProgress?: (progress: SyncProgress) => void;
  cancel?: CancelToken;
  log?: Logger;
  /** For remotes that publish in batches: publish after this many changes. */
  commitEvery?: number;
}

const SKIP_TEXT: Record<SkipReason, string> = {
  'too-large': 'Larger than the size limit',
  'unsafe-path': 'Name cannot be used on this device',
  'case-collision': 'Another file has the same name in different letter case',
  'changed-during-sync': 'Changed while syncing; it will be picked up next time',
  'pull-only': 'Changed on the device; not sent because sync is set to "Vault to device only"',
};

/** Consecutive connection failures after which the sync gives up. */
const MAX_NETWORK_FAILURES = 3;
/** Consecutive failures of any kind after which the sync gives up. */
const MAX_CONSECUTIVE_FAILURES = 12;
const CHECKPOINT_EVERY = 50;
/** Two timestamps closer than this are treated as equal when adopting files. */
const MTIME_TOLERANCE_MS = 2000;

interface PendingRecord {
  key: string;
  path: string;
  entry: BaseEntry | null;
}

function sameSignature(a: LocalFile, b: LocalFile): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function makeEntry(remotePath: string, local: LocalFile, rev: string, hash?: string): BaseEntry {
  const entry: BaseEntry = {path: remotePath, size: local.size, mtimeMs: local.mtimeMs, rev};
  if (local.path !== remotePath) {
    entry.localPath = local.path;
  }
  if (hash) {
    entry.hash = hash;
  }
  return entry;
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  shouldStop: () => boolean,
): Promise<void> {
  let next = 0;
  const lanes: Promise<void>[] = [];
  const width = Math.max(1, Math.min(concurrency, items.length));
  for (let lane = 0; lane < width; lane++) {
    lanes.push(
      (async () => {
        while (!shouldStop()) {
          const index = next++;
          if (index >= items.length) {
            return;
          }
          await worker(items[index]);
        }
      })(),
    );
  }
  await Promise.all(lanes);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

class SyncRun {
  private state!: SyncState;
  private readonly result: SyncResult;
  private readonly log: Logger;
  private readonly now: () => Date;
  private readonly pending: PendingRecord[] = [];
  /** Keys in use on either side, plus conflict copies created during this run. */
  private readonly usedKeys = new Set<string>();
  private abort: SyncError | null = null;
  private networkFailures = 0;
  private consecutiveFailures = 0;
  private sinceCheckpoint = 0;
  private done = 0;
  private total = 0;
  private phase: SyncPhase = 'listing';
  private stagedAdds = 0;
  private stagedRemovals = 0;

  constructor(private readonly deps: SyncDeps, private readonly options: SyncOptions) {
    this.log = options.log ?? NULL_LOGGER;
    this.now = options.now ?? (() => new Date());
    this.result = {
      status: 'ok',
      dryRun: options.dryRun === true,
      counts: {
        downloaded: 0,
        uploaded: 0,
        deletedLocal: 0,
        deletedRemote: 0,
        conflicts: 0,
        unchanged: 0,
        skipped: 0,
        errors: 0,
      },
      conflicts: [],
      skipped: [],
      errors: [],
      held: {local: 0, remote: 0, samples: []},
      pendingLocal: 0,
      bytesDown: 0,
      bytesUp: 0,
      startedAt: this.now().getTime(),
      finishedAt: 0,
    };
  }

  async run(): Promise<SyncResult> {
    try {
      await this.execute();
    } catch (error) {
      const cancelled = error instanceof SyncError && error.code === 'cancelled';
      this.result.status = cancelled ? 'cancelled' : 'failed';
      if (!cancelled) {
        this.result.message = errorMessage(error);
        this.log.error('Sync failed: ' + this.result.message);
      }
    }
    this.result.finishedAt = this.now().getTime();
    return this.result;
  }

  private checkCancelled(): void {
    if (this.options.cancel?.cancelled) {
      throw new SyncError('cancelled', 'Sync was stopped');
    }
  }

  private progress(current?: string): void {
    this.options.onProgress?.({phase: this.phase, done: this.done, total: this.total, current});
  }

  private async execute(): Promise<void> {
    const {deps, options} = this;
    const remoteId = deps.remote.id + '|' + deps.localId;

    const loaded = await deps.stateStore.load();
    if (loaded && loaded.remoteId === remoteId) {
      this.state = loaded;
    } else {
      if (loaded) {
        this.log.warn('Sync target changed; comparing all files from scratch');
      }
      this.state = emptyState(remoteId);
    }

    this.phase = 'listing';
    this.progress();
    const [localFiles, remoteAll] = await Promise.all([
      deps.local.list(deps.filter),
      deps.remote.list({mayContain: dir => deps.filter.mayContain(dir)}),
    ]);
    // Unsafe names are passed on so the plan reports them instead of hiding them.
    const remoteFiles = remoteAll.filter(file => !isSafeRelPath(file.path) || deps.filter.includesFile(file.path));
    this.checkCancelled();
    this.log.info('Device: ' + localFiles.length + ' files, vault: ' + remoteFiles.length + ' files');

    this.phase = 'planning';
    this.progress();
    const plan = planSync(localFiles, remoteFiles, this.state, {
      direction: options.direction,
      maxFileSize: options.maxFileSize,
      massDelete: options.massDelete,
    });
    this.result.counts.unchanged = plan.unchanged;
    this.result.held = plan.held;
    if (plan.held.local + plan.held.remote > 0) {
      this.log.warn('Held back ' + (plan.held.local + plan.held.remote) + ' deletions (unusually many)');
    }

    for (const action of plan.actions) {
      if (action.kind === 'skip') {
        this.addSkip(action.path, action.reason);
      }
    }

    if (options.dryRun) {
      const summary = summarisePlan(plan);
      this.result.counts.downloaded = summary.download;
      this.result.counts.uploaded = summary.upload;
      this.result.counts.deletedLocal = summary.deleteLocal;
      this.result.counts.deletedRemote = summary.deleteRemote;
      this.result.counts.conflicts = summary.conflict;
      this.finishStatus();
      return;
    }

    for (const file of localFiles) {
      this.usedKeys.add(pathKey(file.path));
    }
    for (const file of remoteFiles) {
      this.usedKeys.add(pathKey(file.path));
    }

    const forget = plan.actions.filter(a => a.kind === 'forget');
    const deletes = plan.actions.filter(a => a.kind === 'delete-local' || a.kind === 'delete-remote');
    const downloads = plan.actions.filter(a => a.kind === 'download');
    const uploads = plan.actions.filter(a => a.kind === 'upload');
    const conflicts = plan.actions.filter(a => a.kind === 'conflict');
    this.total = deletes.length + downloads.length + uploads.length + conflicts.length;

    for (const action of forget) {
      delete this.state.entries[action.key];
    }

    const caps = deps.remote.caps;
    const commitEvery = Math.max(1, options.commitEvery ?? 200);

    // Deletions first: a file renamed only in letter case shows up as a
    // deletion plus a new file, and on a case-insensitive disk the deletion
    // must not run after the new file has been written.
    this.phase = 'deleting';
    await this.runPhase(deletes, 1, commitEvery);

    this.phase = 'downloading';
    await this.runPhase(downloads, caps.downloadConcurrency, commitEvery);

    this.phase = 'uploading';
    await this.runPhase(uploads, caps.uploadConcurrency, commitEvery);
    await this.runPhase(conflicts, 1, commitEvery);

    this.phase = 'finishing';
    this.progress();
    // Publish what was staged even when stopping early: finished uploads
    // would otherwise have to be repeated. Not after an authentication or
    // configuration failure, where publishing cannot work either.
    if (!this.abort || this.abort.code === 'cancelled' || this.abort.code === 'network') {
      await this.publishOrAbort();
    }

    this.state.lastSyncAt = this.now().getTime();
    await deps.stateStore.save(this.state);

    if (this.abort) {
      throw this.abort;
    }
    this.finishStatus();
  }

  private finishStatus(): void {
    const {result} = this;
    result.counts.errors = result.errors.length;
    result.counts.skipped = result.skipped.length;
    const incomplete =
      result.errors.length > 0 || result.held.local + result.held.remote > 0 || result.skipped.length > 0;
    result.status = incomplete ? 'partial' : 'ok';
  }

  private addSkip(path: string, reason: SkipReason): void {
    this.result.skipped.push({path, message: SKIP_TEXT[reason]});
    this.result.counts.skipped = this.result.skipped.length;
    if (reason === 'pull-only') {
      this.result.pendingLocal++;
    }
  }

  private fail(error: unknown, path: string): void {
    const message = errorMessage(error);
    if (error instanceof SyncError && error.code === 'cancelled') {
      this.abort = this.abort ?? error;
      return;
    }
    this.result.errors.push({path, message});
    this.result.counts.errors = this.result.errors.length;
    this.log.error(path + ': ' + message);
    this.consecutiveFailures++;
    if (error instanceof SyncError) {
      if (error.fatal) {
        this.abort = this.abort ?? error;
        return;
      }
      if (error.code === 'network') {
        this.networkFailures++;
        if (this.networkFailures >= MAX_NETWORK_FAILURES) {
          this.abort = this.abort ?? new SyncError('network', 'Connection lost: ' + message, {fatal: true});
        }
        return;
      }
    }
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.abort = this.abort ?? new SyncError('storage', 'Stopped after repeated errors: ' + message, {fatal: true});
    }
  }

  private async runPhase(actions: PlannedAction[], concurrency: number, commitEvery: number): Promise<void> {
    if (actions.length === 0) {
      return;
    }
    for (const group of chunk(actions, commitEvery)) {
      if (this.abort) {
        return;
      }
      await runPool(
        group,
        concurrency,
        action => this.perform(action),
        () => this.abort !== null,
      );
      if (this.abort) {
        return;
      }
      if (this.pending.length >= commitEvery) {
        await this.publishOrAbort();
        if (this.abort) {
          return;
        }
      }
      await this.checkpoint(true);
    }
  }

  private async perform(action: PlannedAction): Promise<void> {
    const path = this.describe(action);
    try {
      this.checkCancelled();
      this.progress(path);
      switch (action.kind) {
        case 'download':
          await this.download(action.key, action.remote, action.localPath, action.local);
          break;
        case 'upload':
          await this.upload(action.key, action.local, action.remotePath, action.remote, action.why);
          break;
        case 'delete-local':
          await this.deleteLocal(action.key, action.local);
          break;
        case 'delete-remote':
          await this.deleteRemote(action.key, action.remote);
          break;
        case 'conflict':
          await this.resolveConflict(action.key, action.local, action.remote);
          break;
        default:
          break;
      }
      this.networkFailures = 0;
      this.consecutiveFailures = 0;
    } catch (error) {
      if (error instanceof SyncError && error.code === 'stale') {
        // The vault copy changed after it was listed. Nothing was touched;
        // the next sync compares both sides afresh.
        this.addSkip(path, 'changed-during-sync');
        this.log.warn(path + ': ' + error.message);
      } else {
        this.fail(error, path);
      }
    }
    this.done++;
    this.progress(path);
    await this.checkpoint(false);
  }

  private describe(action: PlannedAction): string {
    switch (action.kind) {
      case 'download':
      case 'delete-remote':
        return action.remote.path;
      case 'upload':
      case 'delete-local':
      case 'conflict':
        return action.local.path;
      case 'skip':
        return action.path;
      default:
        return action.key;
    }
  }

  private async checkpoint(force: boolean): Promise<void> {
    this.sinceCheckpoint++;
    if (!force && this.sinceCheckpoint < CHECKPOINT_EVERY) {
      return;
    }
    this.sinceCheckpoint = 0;
    try {
      await this.deps.stateStore.save(this.state);
    } catch (error) {
      // Losing a checkpoint only costs repeated work after an interruption.
      this.log.warn('Could not save progress: ' + errorMessage(error));
    }
  }

  /**
   * Notes a change made to the vault. It only counts, and is only remembered
   * as synced, once it is really visible there: at once for remotes that
   * write immediately, after the commit for remotes that publish in batches.
   */
  private record(key: string, path: string, entry: BaseEntry | null): void {
    if (this.deps.remote.caps.batched) {
      this.pending.push({key, path, entry});
    } else {
      this.land({key, path, entry});
    }
  }

  private land(record: PendingRecord): void {
    if (record.entry) {
      this.state.entries[record.key] = record.entry;
      this.result.counts.uploaded++;
    } else {
      delete this.state.entries[record.key];
      this.result.counts.deletedRemote++;
    }
  }

  /** Publishes staged changes; a failure ends the sync, since none of them landed. */
  private async publishOrAbort(): Promise<void> {
    try {
      await this.publish();
    } catch (error) {
      if (error instanceof SyncError && error.code === 'cancelled') {
        this.abort = this.abort ?? error;
        return;
      }
      const message = 'Could not publish the changes: ' + errorMessage(error);
      this.result.errors.push({path: '(vault)', message});
      this.result.counts.errors = this.result.errors.length;
      this.log.error(message);
      const code = error instanceof SyncError ? error.code : 'http';
      this.abort = this.abort ?? new SyncError(code, message, {fatal: true});
    }
  }

  private async publish(): Promise<void> {
    if (!this.deps.remote.caps.batched || this.pending.length === 0) {
      return;
    }
    const message = this.commitMessage();
    const records = this.pending.splice(0, this.pending.length);
    this.stagedAdds = 0;
    this.stagedRemovals = 0;
    const outcome = await this.deps.remote.commit(message);
    const dropped = new Set(outcome.dropped.map(pathKey));
    for (const record of records) {
      if (dropped.has(pathKey(record.path))) {
        this.result.skipped.push({path: record.path, message: SKIP_TEXT['changed-during-sync']});
        continue;
      }
      this.land(record);
    }
    this.result.counts.skipped = this.result.skipped.length;
  }

  private commitMessage(): string {
    const parts: string[] = [];
    if (this.stagedAdds > 0) {
      parts.push(this.stagedAdds + ' updated');
    }
    if (this.stagedRemovals > 0) {
      parts.push(this.stagedRemovals + ' deleted');
    }
    const detail = parts.length > 0 ? ': ' + parts.join(', ') : '';
    return 'Sync from ' + this.options.deviceName + detail;
  }

  private hashOf(base64: string): {hash: string; size: number} {
    const bytes = base64Decode(base64);
    return {hash: gitBlobSha(bytes), size: bytes.length};
  }

  /**
   * Downloads a vault file and checks that it arrived whole: against its Git
   * id where the remote has one, otherwise against the listed size. A short
   * or damaged transfer must never be saved as if it were the note.
   */
  private async fetch(remote: RemoteFile): Promise<{base64: string; hash: string}> {
    const store = this.deps.remote;
    const base64 = await store.download(remote);
    const measured = this.hashOf(base64);
    if (store.caps.gitBlobRevs) {
      if (measured.hash !== remote.rev) {
        throw new SyncError('http', 'The download was incomplete; it will be tried again next time');
      }
    } else if (remote.size >= 0 && measured.size !== remote.size) {
      throw new SyncError('stale', 'The vault copy changed while it was being downloaded');
    }
    return {base64, hash: measured.hash};
  }

  private async download(
    key: string,
    remote: RemoteFile,
    localPath: string,
    listed: LocalFile | undefined,
  ): Promise<void> {
    const {local} = this.deps;
    const current = await local.stat(localPath);
    if (listed ? !current || !sameSignature(current, listed) : current !== null) {
      // The device copy changed (or appeared) after it was listed.
      this.addSkip(localPath, 'changed-during-sync');
      return;
    }
    const {base64, hash} = await this.fetch(remote);
    const base = this.state.entries[key];
    if (current && base && base.hash === hash) {
      // The revision moved but the content is what the device already has.
      this.state.entries[key] = {...base, rev: remote.rev};
      this.result.counts.unchanged++;
      return;
    }
    const written = await local.write(localPath, base64, remote.mtimeMs);
    this.state.entries[key] = makeEntry(remote.path, written, remote.rev, hash);
    this.result.counts.downloaded++;
    this.result.bytesDown += written.size;
  }

  private async upload(
    key: string,
    listed: LocalFile,
    remotePath: string,
    previous: RemoteFile | undefined,
    why: 'new' | 'changed' | 'restore',
  ): Promise<void> {
    const {local, remote: store} = this.deps;
    const current = await local.stat(listed.path);
    if (!current || !sameSignature(current, listed)) {
      this.addSkip(listed.path, 'changed-during-sync');
      return;
    }
    const base64 = await local.read(listed.path);
    const {hash, size} = this.hashOf(base64);
    const base = this.state.entries[key];
    if (why === 'changed' && base && base.hash === hash) {
      // Only the timestamp moved; the content is unchanged.
      this.state.entries[key] = {...base, size: current.size, mtimeMs: current.mtimeMs};
      this.result.counts.unchanged++;
      return;
    }
    const uploaded = await store.upload(remotePath, base64, {
      mtimeMs: current.mtimeMs,
      previous,
    });
    this.stagedAdds++;
    this.record(key, uploaded.path, makeEntry(uploaded.path, current, uploaded.rev, hash));
    this.result.bytesUp += size;
  }

  private async deleteLocal(key: string, listed: LocalFile): Promise<void> {
    const current = await this.deps.local.stat(listed.path);
    if (current) {
      if (!sameSignature(current, listed)) {
        this.addSkip(listed.path, 'changed-during-sync');
        return;
      }
      await this.deps.local.trash(listed.path);
    }
    delete this.state.entries[key];
    this.result.counts.deletedLocal++;
  }

  private async deleteRemote(key: string, remote: RemoteFile): Promise<void> {
    await this.deps.remote.remove(remote);
    this.stagedRemovals++;
    this.record(key, remote.path, null);
  }

  private async resolveConflict(key: string, listed: LocalFile, remote: RemoteFile): Promise<void> {
    const {local, remote: store} = this.deps;
    const {options} = this;
    const current = await local.stat(listed.path);
    if (!current || !sameSignature(current, listed)) {
      this.addSkip(listed.path, 'changed-during-sync');
      return;
    }
    const base = this.state.entries[key];

    // Same size and timestamp on both sides and no history: a copy made by
    // hand (USB, another sync tool). Adopt it without transferring anything.
    if (
      !base &&
      remote.mtimeMs !== undefined &&
      remote.size === current.size &&
      Math.abs(remote.mtimeMs - current.mtimeMs) < MTIME_TOLERANCE_MS
    ) {
      this.state.entries[key] = makeEntry(remote.path, current, remote.rev);
      this.result.counts.unchanged++;
      return;
    }

    const localBase64 = await local.read(listed.path);
    const localHash = this.hashOf(localBase64).hash;

    if (base && base.hash === localHash) {
      // The device copy only looked changed; this is a plain remote update.
      await this.download(key, remote, listed.path, current);
      return;
    }
    if (store.caps.gitBlobRevs && remote.rev === localHash) {
      this.state.entries[key] = makeEntry(remote.path, current, remote.rev, localHash);
      this.result.counts.unchanged++;
      return;
    }

    const fetched = await this.fetch(remote);
    const remoteBase64 = fetched.base64;
    const remoteHash = fetched.hash;
    if (remoteHash === localHash) {
      this.state.entries[key] = makeEntry(remote.path, current, remote.rev, localHash);
      this.result.counts.unchanged++;
      return;
    }
    if (base && base.hash === remoteHash) {
      // The remote copy only looked changed; this is a plain device update.
      if (options.direction === 'pull') {
        this.addSkip(listed.path, 'pull-only');
        return;
      }
      await this.upload(key, current, remote.path, remote, 'new');
      return;
    }

    // A real conflict: both sides hold different content.
    const pull = options.direction === 'pull';
    let policy: ConflictPolicy = options.conflictPolicy;
    if (pull && policy === 'prefer-local') {
      // Pull-only never writes to the vault, so the device copy cannot win.
      policy = 'keep-both';
    }
    this.result.counts.conflicts++;

    if (policy === 'prefer-local') {
      const uploaded = await store.upload(remote.path, localBase64, {
        mtimeMs: current.mtimeMs,
        previous: remote,
      });
      this.stagedAdds++;
      this.record(key, uploaded.path, makeEntry(uploaded.path, current, uploaded.rev, localHash));
      this.result.conflicts.push({path: listed.path, resolution: 'kept-device'});
      this.log.warn('Conflict on ' + listed.path + ': kept the device version');
      return;
    }

    if (policy === 'prefer-remote') {
      // The device version goes to .trash, so it can still be recovered.
      await local.trash(listed.path);
      const written = await local.write(listed.path, remoteBase64, remote.mtimeMs);
      this.state.entries[key] = makeEntry(remote.path, written, remote.rev, remoteHash);
      this.result.counts.downloaded++;
      this.result.conflicts.push({path: listed.path, resolution: 'kept-vault'});
      this.log.warn('Conflict on ' + listed.path + ': kept the vault version');
      return;
    }

    // keep-both: the device version is saved next to the file under a new
    // name before the vault version takes the original name.
    const copyPath = conflictCopyPath(listed.path, options.deviceName, this.now(), candidate =>
      this.usedKeys.has(pathKey(candidate)),
    );
    const copyKey = pathKey(copyPath);
    this.usedKeys.add(copyKey);
    const copyFile = await local.write(copyPath, localBase64, current.mtimeMs);
    const written = await local.write(listed.path, remoteBase64, remote.mtimeMs);
    this.state.entries[key] = makeEntry(remote.path, written, remote.rev, remoteHash);
    this.result.counts.downloaded++;
    this.result.conflicts.push({path: listed.path, copy: copyPath, resolution: 'kept-both'});
    this.log.warn('Conflict on ' + listed.path + ': device version kept as ' + copyPath);
    if (!pull) {
      const uploaded = await store.upload(copyPath, localBase64, {mtimeMs: current.mtimeMs});
      this.stagedAdds++;
      this.record(copyKey, uploaded.path, makeEntry(uploaded.path, copyFile, uploaded.rev, localHash));
    }
  }
}

export function runSync(deps: SyncDeps, options: SyncOptions): Promise<SyncResult> {
  return new SyncRun(deps, options).run();
}
