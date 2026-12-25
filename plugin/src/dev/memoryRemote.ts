/**
 * An in-memory remote vault for tests and the browser preview. Never part of
 * the plugin bundle.
 */

import {base64Decode, base64FromText, textFromBase64} from '../core/bytes';
import {gitBlobSha} from '../core/sha1';
import type {
  RemoteCapabilities,
  RemoteCheck,
  RemoteCommitResult,
  RemoteFile,
  RemoteListOptions,
  RemoteStore,
  StateStore,
  SyncState,
} from '../core/sync/types';

interface Stored {
  base64: string;
  rev: string;
  mtimeMs: number;
}

export interface MemoryRemoteOptions {
  /** Behave like GitHub: revisions are Git blob ids and writes are staged until commit. */
  git?: boolean;
  id?: string;
}

export class MemoryRemote implements RemoteStore {
  readonly id: string;
  label = 'memory';
  readonly caps: RemoteCapabilities;
  private readonly files = new Map<string, Stored>();
  private readonly staged = new Map<string, Stored | null>();
  private counter = 0;
  private clock = Date.UTC(2026, 5, 1);
  /** Every request made through the RemoteStore interface. */
  readonly ops: string[] = [];
  readonly commits: string[] = [];
  /** Return an Error to make an operation fail. */
  failOn: ((op: string, path: string) => Error | null) | null = null;
  /** Paths to report as dropped by the next commit (simulates a concurrent push). */
  dropOnCommit: string[] = [];
  /** When set, listings fail with this error. */
  listError: Error | null = null;
  /** Alters downloaded content, to imitate a transfer that arrives damaged. */
  tamper: ((path: string, base64: string) => string) | null = null;

  constructor(options: MemoryRemoteOptions = {}) {
    const git = options.git === true;
    this.id = options.id ?? 'memory:' + (git ? 'git' : 'dav');
    this.caps = {
      gitBlobRevs: git,
      batched: git,
      downloadConcurrency: 3,
      uploadConcurrency: git ? 1 : 2,
    };
  }

  private revFor(base64: string): string {
    if (this.caps.gitBlobRevs) {
      return gitBlobSha(base64Decode(base64));
    }
    return '"etag-' + ++this.counter + '"';
  }

  private guard(op: string, path: string): void {
    this.ops.push(op + ' ' + path);
    if (this.failOn) {
      const error = this.failOn(op, path);
      if (error) {
        throw error;
      }
    }
  }

  // ---- direct access for tests -------------------------------------------

  /** Changes the remote as another device would. */
  put(path: string, text: string, mtimeMs?: number): void {
    this.putBase64(path, base64FromText(text), mtimeMs);
  }

  putBase64(path: string, base64: string, mtimeMs?: number): void {
    this.clock += 1000;
    this.files.set(path, {base64, rev: this.revFor(base64), mtimeMs: mtimeMs ?? this.clock});
  }

  del(path: string): void {
    this.files.delete(path);
  }

  text(path: string): string | null {
    const file = this.files.get(path);
    return file ? textFromBase64(file.base64) : null;
  }

  has(path: string): boolean {
    return this.files.has(path);
  }

  paths(): string[] {
    return Array.from(this.files.keys()).sort();
  }

  /** Gives a file a new revision without changing its content (a server-side quirk). */
  touchRev(path: string): void {
    const file = this.files.get(path);
    if (file) {
      file.rev = '"etag-' + ++this.counter + '"';
    }
  }

  // ---- RemoteStore -------------------------------------------------------

  async check(): Promise<RemoteCheck> {
    return {ok: true, message: 'Connected to ' + this.label};
  }

  async list(options: RemoteListOptions = {}): Promise<RemoteFile[]> {
    this.ops.push('list');
    if (this.listError) {
      throw this.listError;
    }
    this.staged.clear();
    const out: RemoteFile[] = [];
    this.files.forEach((file, path) => {
      if (options.mayContain) {
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i++) {
          if (!options.mayContain(parts.slice(0, i).join('/'))) {
            return;
          }
        }
      }
      out.push({
        path,
        size: base64Decode(file.base64).length,
        rev: file.rev,
        mtimeMs: this.caps.gitBlobRevs ? undefined : file.mtimeMs,
      });
    });
    return out;
  }

  async download(file: RemoteFile): Promise<string> {
    this.guard('download', file.path);
    const stored = this.files.get(file.path);
    if (!stored) {
      throw new Error('Not found: ' + file.path);
    }
    return this.tamper ? this.tamper(file.path, stored.base64) : stored.base64;
  }

  async upload(path: string, base64: string, info: {mtimeMs?: number; previous?: RemoteFile}): Promise<RemoteFile> {
    this.guard('upload', path);
    this.clock += 1000;
    const stored: Stored = {base64, rev: this.revFor(base64), mtimeMs: info.mtimeMs ?? this.clock};
    if (this.caps.batched) {
      this.staged.set(path, stored);
    } else {
      this.files.set(path, stored);
    }
    return {path, size: base64Decode(base64).length, rev: stored.rev, mtimeMs: stored.mtimeMs};
  }

  async remove(file: RemoteFile): Promise<void> {
    this.guard('remove', file.path);
    if (this.caps.batched) {
      this.staged.set(file.path, null);
    } else {
      this.files.delete(file.path);
    }
  }

  async commit(message: string): Promise<RemoteCommitResult> {
    if (!this.caps.batched) {
      return {dropped: []};
    }
    this.guard('commit', '');
    const dropped = this.dropOnCommit.filter(path => this.staged.has(path));
    this.dropOnCommit = [];
    if (this.staged.size > 0) {
      this.commits.push(message);
    }
    this.staged.forEach((stored, path) => {
      if (dropped.indexOf(path) !== -1) {
        return;
      }
      if (stored) {
        this.files.set(path, stored);
      } else {
        this.files.delete(path);
      }
    });
    this.staged.clear();
    return {dropped};
  }
}

export class MemoryStateStore implements StateStore {
  state: SyncState | null = null;
  saves = 0;

  async load(): Promise<SyncState | null> {
    return this.state ? (JSON.parse(JSON.stringify(this.state)) as SyncState) : null;
  }

  async save(state: SyncState): Promise<void> {
    this.saves++;
    this.state = JSON.parse(JSON.stringify(state)) as SyncState;
  }
}
