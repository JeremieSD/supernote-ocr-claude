/**
 * What the plugin can do, independent of how it is shown: load and save
 * settings, sync the vault, export notebooks, capture text, browse and read
 * notes. The screens call into this; tests drive it directly.
 */

import type {Selection} from '../ask/assistant';
import {answerEntry, saveAnswer, type Exchange} from '../core/answer';
import {saveCapture, type CaptureResult, type CaptureSettings, type CaptureSource} from '../core/capture';
import {
  createFilter,
  createRemote,
  defaultSettings,
  emptySecrets,
  maxFileSizeBytes,
  parseImport,
  parseSecrets,
  parseSettings,
  serialiseSecrets,
  serialiseSettings,
  syncProblems,
  type Secrets,
  type Settings,
} from '../core/config';
import {
  emptyExportState,
  exportNote,
  isNotebook,
  noteRelPath,
  noteStatus,
  parseExportState,
  type ExportOutcome,
  type ExportState,
  type NoteFile,
  type NoteStatus,
} from '../core/export/noteExport';
import {DEFAULT_FILTERS, PathFilter, TEMP_SUFFIX} from '../core/filters';
import {VaultLocalStore, atomicWriteText, readTextIfExists, rewriteText, walkFiles, type FsAdapter} from '../core/fs';
import {textFromBase64} from '../core/bytes';
import {VaultIndex, isImagePath, isMarkdownPath} from '../core/markdown/links';
import {toggleTask} from '../core/markdown/tasks';
import {basename, isInside, joinAbs, joinRel, normaliseRel, pathKey} from '../core/paths';
import {runSync, type CancelToken} from '../core/sync/engine';
import {parseState, serialiseState} from '../core/sync/state';
import {
  SyncError,
  errorMessage,
  type MassDeletePolicy,
  type RemoteCheck,
  type RemoteStore,
  type StateStore,
  type SyncProgress,
  type SyncResult,
  type SyncState,
} from '../core/sync/types';
import {opensNatively, type Device} from './device';
import {AppLog} from './log';

/** The remembered sync state, kept in a file. */
export class FileStateStore implements StateStore {
  constructor(private readonly fs: FsAdapter, private readonly path: string) {}

  async load(): Promise<SyncState | null> {
    const text = await readTextIfExists(this.fs, this.path);
    return text === null ? null : parseState(text);
  }

  save(state: SyncState): Promise<void> {
    return atomicWriteText(this.fs, this.path, serialiseState(state));
  }
}

export interface LastSync {
  at: number;
  status: SyncResult['status'];
  summary: string;
}

export interface NotebookRow extends NoteFile {
  status: NoteStatus;
}

export type EntryKind = 'folder' | 'note' | 'image' | 'document' | 'other';

export interface BrowserEntry {
  name: string;
  /** Vault-relative path. */
  path: string;
  kind: EntryKind;
  size: number;
  mtimeMs: number;
}

export interface ImportOutcome {
  /** File the settings were read from; null when none was found. */
  file: string | null;
  /** Why the file could not be used. */
  problem?: string;
  importedSecrets: Array<keyof Secrets>;
  /** Whether the password or token could be removed from the file afterwards. */
  redacted: boolean;
}

export interface ExportBatchProgress {
  index: number;
  total: number;
  name: string;
  page: number;
  pages: number;
}

export interface ExportBatchResult {
  exported: number;
  failed: Array<{name: string; message: string}>;
  /** Notebooks that were exported, but with pages whose handwriting could not be read. */
  withoutText: Array<{name: string; message: string}>;
  cancelled: boolean;
  total: number;
}

/** One sentence about the pages of an export whose handwriting could not be read; '' when there are none. */
export function textTrouble(outcome: ExportOutcome): string {
  if (outcome.textFailures === 0) {
    return '';
  }
  return (
    'The handwriting on ' +
    (outcome.textFailures === outcome.pages
      ? outcome.pages === 1
        ? 'the page'
        : 'all ' + outcome.pages + ' pages'
      : outcome.textFailures + ' of ' + outcome.pages + ' pages') +
    ' could not be read' +
    (outcome.textProblem ? ': ' + outcome.textProblem : '') +
    '.'
  );
}

function plural(n: number, one: string, many: string): string {
  return n + ' ' + (n === 1 ? one : many);
}

/** One line saying what a sync did. */
export function summariseSync(result: SyncResult): string {
  if (result.status === 'failed') {
    return result.message ?? 'Sync failed';
  }
  const c = result.counts;
  const parts: string[] = [];
  if (c.downloaded > 0) {
    parts.push(c.downloaded + ' received');
  }
  if (c.uploaded > 0) {
    parts.push(c.uploaded + ' sent');
  }
  const deleted = c.deletedLocal + c.deletedRemote;
  if (deleted > 0) {
    parts.push(deleted + ' deleted');
  }
  if (c.conflicts > 0) {
    parts.push(plural(c.conflicts, 'conflict', 'conflicts'));
  }
  if (result.held.local + result.held.remote > 0) {
    parts.push(plural(result.held.local + result.held.remote, 'deletion', 'deletions') + ' held back');
  }
  if (c.skipped > 0) {
    parts.push(c.skipped + ' skipped');
  }
  if (c.errors > 0) {
    parts.push(plural(c.errors, 'problem', 'problems'));
  }
  let text = parts.length > 0 ? parts.join(' \u00b7 ') : 'Everything is up to date';
  if (result.status === 'cancelled') {
    text = 'Stopped \u00b7 ' + text;
  }
  if (result.dryRun) {
    text = 'Preview \u00b7 ' + text;
  }
  return text;
}

function failedResult(message: string, now: number, dryRun: boolean): SyncResult {
  return {
    status: 'failed',
    message,
    dryRun,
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
    startedAt: now,
    finishedAt: now,
  };
}

/** Folders and files that are never shown when browsing the vault. */
function hiddenInBrowser(name: string): boolean {
  return name.startsWith('.') || name.endsWith(TEMP_SUFFIX);
}

export function entryKind(name: string, isDir: boolean): EntryKind {
  if (isDir) {
    return 'folder';
  }
  if (isMarkdownPath(name)) {
    return 'note';
  }
  if (isImagePath(name)) {
    return 'image';
  }
  return opensNatively(name) ? 'document' : 'other';
}

export class Session {
  settings: Settings = defaultSettings();
  secrets: Secrets = emptySecrets();
  /** True when the password or token had to be stored in shared storage. */
  secretsInSharedStorage = false;
  lastSync: LastSync | null = null;
  exportState: ExportState = emptyExportState();
  readonly log: AppLog;

  private index: VaultIndex | null = null;
  private running: string | null = null;

  constructor(readonly device: Device) {
    this.log = new AppLog(device.fs, this.dataFile('log.txt'), () => device.now());
  }

  private dataFile(name: string): string {
    return this.device.paths.dataDir + '/' + name;
  }

  private secretsFile(): string {
    const dir = this.device.paths.privateDir;
    return (dir ?? this.device.paths.dataDir) + '/secrets.json';
  }

  /** What is currently running ("sync", "export"), or null. */
  get busy(): string | null {
    return this.running;
  }

  private async exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
    if (this.running) {
      throw new SyncError('config', 'Please wait: ' + this.running + ' is still running');
    }
    this.running = name;
    try {
      return await work();
    } finally {
      this.running = null;
      await this.log.flush();
    }
  }

  // ---- settings ------------------------------------------------------------

  async load(): Promise<void> {
    const fs = this.device.fs;
    await fs.mkdirp(this.device.paths.dataDir);
    await this.log.load();
    if (this.device.checkStorage) {
      const note = await this.device.checkStorage().catch(error => 'Storage check failed: ' + errorMessage(error));
      if (note.length > 0) {
        this.log.warn(note);
      }
    }
    this.settings = parseSettings(await readTextIfExists(fs, this.dataFile('settings.json')));
    this.secretsInSharedStorage = this.device.paths.privateDir === null;
    try {
      this.secrets = parseSecrets(await readTextIfExists(fs, this.secretsFile()));
    } catch (error) {
      this.secrets = emptySecrets();
      this.log.warn('Could not read the stored password or token: ' + errorMessage(error));
    }
    this.log.hide([this.secrets.webdavPassword, this.secrets.githubToken]);
    this.exportState = parseExportState(await readTextIfExists(fs, this.dataFile('export-state.json')));
    this.lastSync = null;
    try {
      const raw = JSON.parse((await readTextIfExists(fs, this.dataFile('status.json'))) ?? 'null');
      if (raw && typeof raw.at === 'number' && typeof raw.summary === 'string' && typeof raw.status === 'string') {
        this.lastSync = {at: raw.at, status: raw.status, summary: raw.summary};
      }
    } catch {
      // No status yet.
    }
  }

  async saveSettings(next: Settings): Promise<void> {
    // Read back through the parser so what is kept is what would be loaded.
    const clean = parseSettings(serialiseSettings(next));
    await atomicWriteText(this.device.fs, this.dataFile('settings.json'), serialiseSettings(clean));
    if (clean.vaultPath !== this.settings.vaultPath) {
      this.index = null;
    }
    this.settings = clean;
  }

  async saveSecrets(next: Secrets): Promise<void> {
    const file = this.secretsFile();
    await atomicWriteText(this.device.fs, file, serialiseSecrets(next));
    this.secrets = {...next};
    this.log.hide([next.webdavPassword, next.githubToken]);
  }

  /** Reads settings from a file copied to the device, and blanks the secrets in it. */
  async importSettings(): Promise<ImportOutcome> {
    const fs = this.device.fs;
    for (const file of this.device.paths.importCandidates) {
      let text: string | null;
      try {
        text = await readTextIfExists(fs, file);
      } catch {
        text = null;
      }
      if (text === null) {
        continue;
      }
      const parsed = parseImport(text, this.settings, this.secrets);
      if (!parsed) {
        return {file, problem: 'The file is not valid JSON', importedSecrets: [], redacted: false};
      }
      await this.saveSettings(parsed.settings);
      let redacted = false;
      if (parsed.importedSecrets.length > 0) {
        await this.saveSecrets(parsed.secrets);
        if (parsed.redacted !== null) {
          try {
            await atomicWriteText(fs, file, parsed.redacted);
            redacted = true;
          } catch (error) {
            this.log.warn('Could not remove the password from ' + file + ': ' + errorMessage(error));
          }
        }
      }
      this.log.info('Imported settings from ' + file);
      await this.log.flush();
      return {file, importedSecrets: parsed.importedSecrets, redacted};
    }
    return {file: null, importedSecrets: [], redacted: false};
  }

  // ---- sync ----------------------------------------------------------------

  private remote(): RemoteStore | null {
    if (this.device.createRemote) {
      return this.device.createRemote(this.settings, this.secrets);
    }
    return createRemote(this.settings, this.secrets, this.device.http);
  }

  private local(): VaultLocalStore {
    return new VaultLocalStore(this.device.fs, this.settings.vaultPath, () => this.device.now());
  }

  async testConnection(): Promise<RemoteCheck> {
    const problems = syncProblems(this.settings, this.secrets);
    if (problems.length > 0) {
      return {ok: false, message: problems[0]};
    }
    try {
      const remote = this.remote();
      if (!remote) {
        return {ok: false, message: 'No vault location is set up'};
      }
      const check = await remote.check();
      this.log.info('Connection test: ' + check.message);
      await this.log.flush();
      return check;
    } catch (error) {
      this.log.error('Connection test failed: ' + errorMessage(error));
      await this.log.flush();
      return {ok: false, message: errorMessage(error)};
    }
  }

  async sync(
    options: {
      massDelete?: MassDeletePolicy;
      dryRun?: boolean;
      onProgress?: (progress: SyncProgress) => void;
      cancel?: CancelToken;
    } = {},
  ): Promise<SyncResult> {
    const dryRun = options.dryRun === true;
    const started = this.device.now().getTime();
    const problems = syncProblems(this.settings, this.secrets);
    if (problems.length > 0) {
      return failedResult(problems[0], started, dryRun);
    }
    return this.exclusive('a sync', async () => {
      let remote: RemoteStore | null;
      try {
        remote = this.remote();
      } catch (error) {
        return failedResult(errorMessage(error), started, dryRun);
      }
      if (!remote) {
        return failedResult('No vault location is set up', started, dryRun);
      }
      if (this.settings.export.beforeSync && !dryRun) {
        const batch = await this.exportChangedUnlocked({cancel: options.cancel});
        if (batch.failed.length > 0) {
          this.log.warn('Notebooks that could not be exported before the sync: ' + batch.failed.length);
        }
      }
      this.log.info((dryRun ? 'Preview of sync with ' : 'Sync with ') + remote.label);
      let result: SyncResult;
      try {
        result = await runSync(
          {
            local: this.local(),
            remote,
            stateStore: new FileStateStore(this.device.fs, this.dataFile('sync-state.json')),
            filter: createFilter(this.settings),
            localId: this.settings.vaultPath,
          },
          {
            direction: this.settings.sync.direction,
            conflictPolicy: this.settings.sync.conflictPolicy,
            massDelete: options.massDelete ?? 'hold',
            maxFileSize: maxFileSizeBytes(this.settings),
            deviceName: this.settings.deviceName,
            dryRun,
            now: () => this.device.now(),
            onProgress: options.onProgress,
            cancel: options.cancel,
            log: this.log,
          },
        );
      } catch (error) {
        result = failedResult(errorMessage(error), started, dryRun);
      }
      this.index = null;
      const summary = summariseSync(result);
      this.log.info('Sync finished: ' + summary);
      if (!dryRun) {
        this.lastSync = {at: result.finishedAt, status: result.status, summary};
        try {
          await atomicWriteText(this.device.fs, this.dataFile('status.json'), JSON.stringify(this.lastSync) + '\n');
        } catch {
          // Only the "last synced" line is lost.
        }
      }
      return result;
    });
  }

  /** Forgets what was synced before; the next sync compares every file afresh. */
  async resetSyncState(): Promise<void> {
    await this.device.fs.remove(this.dataFile('sync-state.json'));
    this.log.info('Sync history was reset');
    await this.log.flush();
  }

  trashCount(): Promise<number> {
    return this.local().trashCount();
  }

  async emptyTrash(): Promise<number> {
    const removed = await this.local().emptyTrash();
    this.log.info('Emptied the trash (' + removed + ' files)');
    await this.log.flush();
    return removed;
  }

  // ---- notebooks -----------------------------------------------------------

  /** Every handwritten notebook on the device, with whether it needs exporting. */
  async listNotebooks(): Promise<NotebookRow[]> {
    const {fs, paths} = this.device;
    if (!(await fs.stat(paths.noteRoot))) {
      return [];
    }
    const vault = this.settings.vaultPath;
    const files = await walkFiles(fs, paths.noteRoot, {
      // Copies of notebooks inside the vault are not notebooks to export again.
      enterDir: rel => !basename(rel).startsWith('.') && !isInside(joinAbs(paths.noteRoot, rel), vault),
      acceptFile: rel => isNotebook(rel),
    });
    return files
      .map(file => {
        const note: NoteFile = {
          abs: joinAbs(paths.noteRoot, file.path),
          rel: file.path,
          size: file.size,
          mtimeMs: file.mtimeMs,
        };
        return {...note, status: noteStatus(note, this.exportState, this.settings.export)};
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.rel < b.rel ? -1 : 1));
  }

  /** The notebook at an absolute path, as it is on disk right now. */
  async notebookAt(abs: string): Promise<NoteFile | null> {
    const stat = await this.device.fs.stat(abs);
    if (!stat || stat.isDir || !isNotebook(abs)) {
      return null;
    }
    return {
      abs,
      rel: noteRelPath(abs, this.device.paths.noteRoot),
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
    };
  }

  private async exportOne(
    note: NoteFile,
    options: {onProgress?: (page: number, pages: number) => void; cancel?: CancelToken},
  ): Promise<ExportOutcome> {
    const outcome = await exportNote(
      {
        fs: this.device.fs,
        source: this.device.notes,
        vaultRoot: this.settings.vaultPath,
        tempDir: this.device.paths.tempDir,
        noteRootLabel: basename(this.device.paths.noteRoot) || 'Note',
      },
      this.settings.export,
      note,
      {onProgress: p => options.onProgress?.(p.page, p.pages), cancel: options.cancel},
    );
    this.exportState.notes[pathKey(note.rel)] = outcome.record;
    await atomicWriteText(this.device.fs, this.dataFile('export-state.json'), JSON.stringify(this.exportState) + '\n');
    this.index = null;
    this.log.info(
      'Exported ' +
        note.rel +
        ' (' +
        outcome.pages +
        ' pages, ' +
        outcome.pagesWithText +
        ' with text) to ' +
        outcome.note,
    );
    if (outcome.textFailures > 0) {
      this.log.warn(note.rel + ': ' + textTrouble(outcome));
    }
    return outcome;
  }

  exportNotebook(
    note: NoteFile,
    options: {onProgress?: (page: number, pages: number) => void; cancel?: CancelToken} = {},
  ): Promise<ExportOutcome> {
    return this.exclusive('an export', () => this.exportOne(note, options));
  }

  /** Exports the notebook that is open behind the plugin, saving it first. */
  async exportOpenNotebook(
    options: {onProgress?: (page: number, pages: number) => void; cancel?: CancelToken} = {},
  ): Promise<ExportOutcome> {
    const open = await this.device.currentFile();
    if (!open || !isNotebook(open.path)) {
      throw new SyncError('config', 'No notebook is open');
    }
    return this.exclusive('an export', async () => {
      // Strokes written since the last save only exist in memory until now.
      await this.device.saveCurrentNote().catch(error => {
        this.log.warn('Could not save the open notebook first: ' + errorMessage(error));
      });
      const note = await this.notebookAt(open.path);
      if (!note) {
        throw new SyncError('storage', 'The open notebook could not be found on the device');
      }
      return this.exportOne(note, options);
    });
  }

  private async exportChangedUnlocked(options: {
    onProgress?: (progress: ExportBatchProgress) => void;
    cancel?: CancelToken;
  }): Promise<ExportBatchResult> {
    const todo = (await this.listNotebooks()).filter(note => note.status !== 'exported');
    const result: ExportBatchResult = {exported: 0, failed: [], withoutText: [], cancelled: false, total: todo.length};
    for (let i = 0; i < todo.length; i++) {
      if (options.cancel?.cancelled) {
        result.cancelled = true;
        break;
      }
      const note = todo[i];
      try {
        const outcome = await this.exportOne(note, {
          cancel: options.cancel,
          onProgress: (page, pages) =>
            options.onProgress?.({index: i, total: todo.length, name: note.rel, page, pages}),
        });
        result.exported++;
        if (outcome.textFailures > 0) {
          result.withoutText.push({name: note.rel, message: textTrouble(outcome)});
        }
      } catch (error) {
        if (error instanceof SyncError && error.code === 'cancelled') {
          result.cancelled = true;
          break;
        }
        result.failed.push({name: note.rel, message: errorMessage(error)});
        this.log.error('Could not export ' + note.rel + ': ' + errorMessage(error));
      }
    }
    return result;
  }

  /** Exports every notebook that is new or has changed since its last export. */
  exportChanged(
    options: {onProgress?: (progress: ExportBatchProgress) => void; cancel?: CancelToken} = {},
  ): Promise<ExportBatchResult> {
    return this.exclusive('an export', () => this.exportChangedUnlocked(options));
  }

  // ---- capture -------------------------------------------------------------

  /** `how` overrides the saved capture settings for this one capture. */
  async capture(text: string, source?: CaptureSource, how?: Partial<CaptureSettings>): Promise<CaptureResult> {
    const result = await saveCapture(
      this.device.fs,
      this.settings.vaultPath,
      {...this.settings.capture, ...(how ?? {})},
      text,
      this.device.now(),
      source,
    );
    this.index = null;
    this.log.info('Captured to ' + result.path);
    await this.log.flush();
    return result;
  }

  // ---- answers -------------------------------------------------------------

  /** Keeps an answered question in the vault. Resolves to the note's path, or null when that is turned off. */
  async saveAnswer(selection: Selection, exchange: Exchange): Promise<string | null> {
    const {answers, capture, vaultPath} = this.settings;
    const entry = answerEntry(answers, capture.dailyFolder, selection, exchange, this.device.now());
    if (!entry) {
      return null;
    }
    const path = await saveAnswer(this.device.fs, vaultPath, entry, selection.image);
    this.index = null;
    this.log.info('Saved an answer to ' + path);
    await this.log.flush();
    return path;
  }

  // ---- browsing and reading ------------------------------------------------

  abs(rel: string): string {
    return joinAbs(this.settings.vaultPath, rel);
  }

  /** Folders first, then files, by name. Hidden entries are left out. */
  async listFolder(rel: string): Promise<BrowserEntry[]> {
    const folder = normaliseRel(rel);
    const abs = this.abs(folder);
    if (!(await this.device.fs.stat(abs))) {
      return [];
    }
    const entries = await this.device.fs.readDir(abs);
    return entries
      .filter(entry => !hiddenInBrowser(entry.name))
      .map(entry => ({
        name: entry.name,
        path: joinRel(folder, entry.name),
        kind: entryKind(entry.name, entry.isDir),
        size: entry.size,
        mtimeMs: entry.mtimeMs,
      }))
      .sort((a, b) => {
        if ((a.kind === 'folder') !== (b.kind === 'folder')) {
          return a.kind === 'folder' ? -1 : 1;
        }
        return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0;
      });
  }

  /** Every visible file in the vault, for resolving links and searching by name. */
  async vaultIndex(): Promise<VaultIndex> {
    if (!this.index) {
      const visible = new PathFilter({...DEFAULT_FILTERS, includeFolders: [], exclude: []});
      let files: Array<{path: string}> = [];
      if (await this.device.fs.stat(this.settings.vaultPath)) {
        files = await walkFiles(this.device.fs, this.settings.vaultPath, {
          enterDir: dir => visible.mayContain(dir),
          acceptFile: file => visible.includesFile(file),
        });
      }
      this.index = new VaultIndex(files.map(file => file.path));
    }
    return this.index;
  }

  /** Vault paths whose name contains the words typed, best matches first. */
  async search(query: string, limit = 200): Promise<string[]> {
    const words = query
      .toLowerCase()
      .split(/\s+/)
      .filter(word => word.length > 0);
    if (words.length === 0) {
      return [];
    }
    const index = await this.vaultIndex();
    const scored: Array<{path: string; score: number}> = [];
    for (const path of index.all()) {
      const lower = path.toLowerCase();
      const name = lower.slice(lower.lastIndexOf('/') + 1);
      if (!words.every(word => lower.indexOf(word) !== -1)) {
        continue;
      }
      const inName = words.every(word => name.indexOf(word) !== -1);
      scored.push({path, score: (inName ? 0 : 1000) + (isMarkdownPath(path) ? 0 : 100) + path.length});
    }
    scored.sort((a, b) => a.score - b.score || (a.path < b.path ? -1 : 1));
    return scored.slice(0, limit).map(item => item.path);
  }

  async readNote(rel: string): Promise<string> {
    const abs = this.abs(rel);
    try {
      return await this.device.fs.readText(abs);
    } catch (error) {
      // Text that is not valid UTF-8 can still be shown.
      return textFromBase64(await this.device.fs.readBase64(abs));
    }
  }

  /**
   * Ticks or unticks the task on a line of a note and saves the note.
   * Returns the new text, or null when that line is not a task (the note
   * changed in the meantime).
   */
  async toggleTask(rel: string, line: number, expected: string): Promise<string | null> {
    const abs = this.abs(rel);
    const current = await this.readNote(rel);
    if (current !== expected) {
      return null;
    }
    const toggled = toggleTask(current, line);
    if (!toggled) {
      return null;
    }
    await rewriteText(this.device.fs, abs, toggled.text);
    return toggled.text;
  }
}
