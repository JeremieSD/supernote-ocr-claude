import type {PathFilter} from '../filters';

/** A file in the vault folder on the device. */
export interface LocalFile {
  /** Vault-relative path with forward slashes. */
  path: string;
  size: number;
  /** Modification time in milliseconds since the epoch. */
  mtimeMs: number;
}

/** A file in the remote copy of the vault. */
export interface RemoteFile {
  path: string;
  /** Size in bytes, or -1 when the remote does not report one. */
  size: number;
  /**
   * Opaque revision that changes whenever the remote content changes: a Git
   * blob id for GitHub, an ETag for WebDAV.
   */
  rev: string;
  mtimeMs?: number;
  /** Git file mode, kept so an update does not drop the executable bit. */
  mode?: string;
}

/** What both sides looked like the last time a file was in sync. */
export interface BaseEntry {
  /** Path as stored remotely. */
  path: string;
  /** Path on the device, when its letter case differs from `path`. */
  localPath?: string;
  /** Size and modification time of the device copy right after the last sync. */
  size: number;
  mtimeMs: number;
  /** Remote revision right after the last sync. */
  rev: string;
  /** Git blob id of the synced content, when it was computed. */
  hash?: string;
}

export interface SyncState {
  version: 1;
  /** Identifies the remote and the vault folder this state belongs to. */
  remoteId: string;
  /** Keyed by {@link pathKey}. */
  entries: Record<string, BaseEntry>;
  lastSyncAt?: number;
}

export interface StateStore {
  /** Returns null when there is no usable state (first sync, or the file is damaged). */
  load(): Promise<SyncState | null>;
  save(state: SyncState): Promise<void>;
}

/** The vault folder on the device, addressed by vault-relative paths. */
export interface LocalStore {
  /**
   * Lists every file that passes the filter. Must throw when any folder
   * cannot be read: an incomplete listing would look like deletions.
   */
  list(filter: PathFilter): Promise<LocalFile[]>;
  stat(path: string): Promise<LocalFile | null>;
  /** Reads a file as base64. */
  read(path: string): Promise<string>;
  /**
   * Writes a file atomically (temporary file, then rename), creating folders
   * as needed, and returns its new size and modification time.
   */
  write(path: string, base64: string, mtimeMs?: number): Promise<LocalFile>;
  /** Moves a file into the vault's `.trash` folder. */
  trash(path: string): Promise<void>;
}

export interface RemoteCapabilities {
  /** Revisions are Git blob ids, so local content can be compared without downloading. */
  gitBlobRevs: boolean;
  /** Uploads and removals are staged and only become visible on {@link RemoteStore.commit}. */
  batched: boolean;
  downloadConcurrency: number;
  uploadConcurrency: number;
}

export interface RemoteCheck {
  ok: boolean;
  message: string;
}

export interface RemoteCommitResult {
  /**
   * Paths whose staged change was left out because the remote copy changed
   * after it was listed. They are picked up as conflicts by the next sync.
   */
  dropped: string[];
}

export interface RemoteListOptions {
  /** Return false for folders that need not be listed at all. */
  mayContain?: (dir: string) => boolean;
}

/** The remote copy of the vault. */
export interface RemoteStore {
  /** Stable identity of the remote location, used to detect a changed configuration. */
  readonly id: string;
  /** Short human-readable description for the UI and the log. Never contains secrets. */
  readonly label: string;
  readonly caps: RemoteCapabilities;
  check(): Promise<RemoteCheck>;
  /** Lists every file. Must throw rather than return an incomplete listing. */
  list(options?: RemoteListOptions): Promise<RemoteFile[]>;
  /** Downloads a file as base64. */
  download(file: RemoteFile): Promise<string>;
  upload(path: string, base64: string, info: {mtimeMs?: number; previous?: RemoteFile}): Promise<RemoteFile>;
  remove(file: RemoteFile): Promise<void>;
  /** Publishes staged changes. A no-op for remotes that write immediately. */
  commit(message: string): Promise<RemoteCommitResult>;
}

export type ConflictPolicy = 'keep-both' | 'prefer-local' | 'prefer-remote';

/**
 * `both`: changes travel in both directions.
 * `pull`: the device mirrors the vault and nothing on the remote is touched.
 */
export type SyncDirection = 'both' | 'pull';

/**
 * What to do when a sync would delete an unusually large share of the files:
 * `hold` keeps them and reports it, `apply` deletes, `restore` copies the
 * files back from the side that still has them.
 */
export type MassDeletePolicy = 'hold' | 'apply' | 'restore';

export type SkipReason = 'too-large' | 'unsafe-path' | 'case-collision' | 'changed-during-sync' | 'pull-only';

export type PlannedAction =
  | {
      kind: 'download';
      key: string;
      remote: RemoteFile;
      localPath: string;
      local?: LocalFile;
      why: 'new' | 'changed' | 'restore';
    }
  | {
      kind: 'upload';
      key: string;
      local: LocalFile;
      remotePath: string;
      remote?: RemoteFile;
      why: 'new' | 'changed' | 'restore';
    }
  | {kind: 'delete-local'; key: string; local: LocalFile}
  | {kind: 'delete-remote'; key: string; remote: RemoteFile; localPath: string}
  | {
      kind: 'conflict';
      key: string;
      local: LocalFile;
      remote: RemoteFile;
      why: 'both-new' | 'both-changed';
    }
  | {kind: 'forget'; key: string}
  | {kind: 'skip'; key: string; path: string; reason: SkipReason};

export interface Plan {
  actions: PlannedAction[];
  /** Files that are identical on both sides and need nothing. */
  unchanged: number;
  /** Deletions kept back by the mass-deletion guard. */
  held: {local: number; remote: number; samples: string[]};
}

export interface SyncCounts {
  downloaded: number;
  uploaded: number;
  deletedLocal: number;
  deletedRemote: number;
  conflicts: number;
  unchanged: number;
  skipped: number;
  errors: number;
}

export interface SyncIssue {
  path: string;
  message: string;
}

export interface SyncConflict {
  path: string;
  /** Where the device's version was kept, for `keep-both`. */
  copy?: string;
  resolution: 'kept-both' | 'kept-device' | 'kept-vault';
}

export type SyncPhase = 'listing' | 'planning' | 'deleting' | 'downloading' | 'uploading' | 'finishing';

export interface SyncProgress {
  phase: SyncPhase;
  done: number;
  total: number;
  current?: string;
}

export interface SyncResult {
  /**
   * `ok`: everything is in sync. `partial`: some files failed or were held
   * back. `cancelled`: stopped by the user. `failed`: could not run.
   */
  status: 'ok' | 'partial' | 'cancelled' | 'failed';
  /** Explanation for `failed`. */
  message?: string;
  dryRun: boolean;
  counts: SyncCounts;
  conflicts: SyncConflict[];
  skipped: SyncIssue[];
  errors: SyncIssue[];
  held: {local: number; remote: number; samples: string[]};
  /** In pull mode: device changes that were not sent to the vault. */
  pendingLocal: number;
  bytesDown: number;
  bytesUp: number;
  startedAt: number;
  finishedAt: number;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const NULL_LOGGER: Logger = {
  info() {},
  warn() {},
  error() {},
};

export type ErrorCode =
  | 'auth'
  | 'network'
  | 'not-found'
  | 'rate-limit'
  | 'permission'
  | 'storage'
  | 'config'
  | 'http'
  | 'cancelled'
  | 'stale';

/** An error with a user-presentable message and a machine-readable cause. */
export class SyncError extends Error {
  readonly code: ErrorCode;
  /** Fatal errors stop the whole sync; others only fail one file. */
  readonly fatal: boolean;
  readonly status?: number;

  constructor(code: ErrorCode, message: string, options: {fatal?: boolean; status?: number} = {}) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.fatal = options.fatal ?? (code === 'auth' || code === 'config' || code === 'cancelled');
    this.status = options.status;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === 'string' ? error : 'Unknown error';
}
