/**
 * An in-memory file system used by the tests and by the browser preview.
 * Never part of the plugin bundle.
 *
 * It is deliberately as strict as the device: writing into a folder that
 * does not exist fails, and names are case-insensitive by default, like the
 * Supernote's shared storage.
 */

import {base64FromText, textFromBase64, base64ByteLength} from '../core/bytes';
import type {FsAdapter, FsEntry, FsStat} from '../core/fs';

interface MemFile {
  path: string;
  base64: string;
  mtimeMs: number;
}

export interface MemoryFsOptions {
  caseInsensitive?: boolean;
  /** Starting value of the internal clock (ms). Each write advances it by one second. */
  startMs?: number;
}

export class MemoryFs implements FsAdapter {
  private readonly files = new Map<string, MemFile>();
  /** key -> path as created */
  private readonly dirs = new Map<string, string>();
  private readonly caseInsensitive: boolean;
  private clock: number;
  /** Set to make matching operations fail: return an Error to throw it. */
  failOn: ((op: string, path: string) => Error | null) | null = null;
  /** Every mutating operation, for assertions. */
  readonly log: string[] = [];

  constructor(options: MemoryFsOptions = {}) {
    this.caseInsensitive = options.caseInsensitive !== false;
    this.clock = options.startMs ?? Date.UTC(2026, 0, 1);
    this.dirs.set(this.key('/'), '/');
  }

  private key(path: string): string {
    const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
    return this.caseInsensitive ? clean.toLowerCase() : clean;
  }

  private clean(path: string): string {
    return path.length > 1 ? path.replace(/\/+$/, '') : path;
  }

  private parentOf(path: string): string {
    const clean = this.clean(path);
    const i = clean.lastIndexOf('/');
    return i <= 0 ? '/' : clean.slice(0, i);
  }

  private check(op: string, path: string): void {
    if (this.failOn) {
      const error = this.failOn(op, path);
      if (error) {
        throw error;
      }
    }
  }

  /** Advances and returns the clock; used as the modification time of writes. */
  tick(): number {
    this.clock += 1000;
    return this.clock;
  }

  // ---- test conveniences -------------------------------------------------

  /** Creates a file and any missing parent folders. */
  seed(path: string, text: string, mtimeMs?: number): void {
    this.seedBase64(path, base64FromText(text), mtimeMs);
  }

  seedBase64(path: string, base64: string, mtimeMs?: number): void {
    this.mkdirSync(this.parentOf(path));
    this.files.set(this.key(path), {path: this.clean(path), base64, mtimeMs: mtimeMs ?? this.tick()});
  }

  private mkdirSync(dir: string): void {
    const clean = this.clean(dir);
    if (clean === '/' || this.dirs.has(this.key(clean))) {
      return;
    }
    this.mkdirSync(this.parentOf(clean));
    this.dirs.set(this.key(clean), clean);
  }

  text(path: string): string | null {
    const file = this.files.get(this.key(path));
    return file ? textFromBase64(file.base64) : null;
  }

  has(path: string): boolean {
    return this.files.has(this.key(path));
  }

  /** Content of a file as base64, or null. */
  base64(path: string): string | null {
    const file = this.files.get(this.key(path));
    return file ? file.base64 : null;
  }

  /** All file paths below a folder, sorted, relative to it. */
  tree(root: string): string[] {
    const prefix = this.clean(root) === '/' ? '/' : this.clean(root) + '/';
    const out: string[] = [];
    this.files.forEach(file => {
      if (this.key(file.path).startsWith(this.key(prefix))) {
        out.push(file.path.slice(prefix.length));
      }
    });
    return out.sort();
  }

  deleteSync(path: string): void {
    this.files.delete(this.key(path));
  }

  // ---- FsAdapter ---------------------------------------------------------

  async readDir(dir: string): Promise<FsEntry[]> {
    this.check('readDir', dir);
    const dirKey = this.key(dir);
    if (!this.dirs.has(dirKey)) {
      throw new Error('ENOENT: no such directory: ' + dir);
    }
    const prefix = dirKey === '/' ? '/' : dirKey + '/';
    const out: FsEntry[] = [];
    this.dirs.forEach((path, key) => {
      if (key !== dirKey && key.startsWith(prefix) && key.indexOf('/', prefix.length) === -1) {
        out.push({name: path.slice(path.lastIndexOf('/') + 1), isDir: true, size: 0, mtimeMs: 0});
      }
    });
    this.files.forEach((file, key) => {
      if (key.startsWith(prefix) && key.indexOf('/', prefix.length) === -1) {
        out.push({
          name: file.path.slice(file.path.lastIndexOf('/') + 1),
          isDir: false,
          size: base64ByteLength(file.base64),
          mtimeMs: file.mtimeMs,
        });
      }
    });
    return out;
  }

  async stat(path: string): Promise<FsStat | null> {
    this.check('stat', path);
    const key = this.key(path);
    const file = this.files.get(key);
    if (file) {
      return {isDir: false, size: base64ByteLength(file.base64), mtimeMs: file.mtimeMs};
    }
    if (this.dirs.has(key)) {
      return {isDir: true, size: 0, mtimeMs: 0};
    }
    return null;
  }

  async readText(path: string): Promise<string> {
    return textFromBase64(await this.readBase64(path));
  }

  async readBase64(path: string): Promise<string> {
    this.check('read', path);
    const file = this.files.get(this.key(path));
    if (!file) {
      throw new Error('ENOENT: no such file: ' + path);
    }
    return file.base64;
  }

  async writeText(path: string, text: string): Promise<void> {
    await this.writeBase64(path, base64FromText(text));
  }

  async writeBase64(path: string, base64: string): Promise<void> {
    this.check('write', path);
    if (!this.dirs.has(this.key(this.parentOf(path)))) {
      throw new Error('ENOENT: parent folder does not exist: ' + path);
    }
    if (this.dirs.has(this.key(path))) {
      throw new Error('EISDIR: is a directory: ' + path);
    }
    const key = this.key(path);
    const existing = this.files.get(key);
    this.files.set(key, {
      path: existing ? existing.path : this.clean(path),
      base64,
      mtimeMs: this.tick(),
    });
    this.log.push('write ' + path);
  }

  async mkdirp(dir: string): Promise<void> {
    this.check('mkdir', dir);
    if (this.files.has(this.key(dir))) {
      throw new Error('EEXIST: a file is in the way: ' + dir);
    }
    this.mkdirSync(dir);
  }

  async move(from: string, to: string): Promise<void> {
    this.check('move', from);
    const fromKey = this.key(from);
    const file = this.files.get(fromKey);
    if (!file) {
      throw new Error('ENOENT: no such file: ' + from);
    }
    if (!this.dirs.has(this.key(this.parentOf(to)))) {
      throw new Error('ENOENT: parent folder does not exist: ' + to);
    }
    if (this.dirs.has(this.key(to))) {
      throw new Error('EISDIR: is a directory: ' + to);
    }
    this.files.delete(fromKey);
    this.files.set(this.key(to), {path: this.clean(to), base64: file.base64, mtimeMs: file.mtimeMs});
    this.log.push('move ' + from + ' -> ' + to);
  }

  async remove(path: string): Promise<void> {
    this.check('remove', path);
    const key = this.key(path);
    if (this.files.delete(key)) {
      this.log.push('remove ' + path);
      return;
    }
    if (this.dirs.has(key)) {
      if ((await this.readDir(path)).length > 0) {
        throw new Error('ENOTEMPTY: directory not empty: ' + path);
      }
      this.dirs.delete(key);
      this.log.push('rmdir ' + path);
    }
  }

  async setMtime(path: string, mtimeMs: number): Promise<void> {
    const file = this.files.get(this.key(path));
    if (file) {
      file.mtimeMs = mtimeMs;
    }
  }

  /** Set to undefined to behave like a platform without a native copy. */
  copyFile?: (from: string, to: string) => Promise<void> = async (from, to) => {
    this.check('copy', from);
    const file = this.files.get(this.key(from));
    if (!file) {
      throw new Error('ENOENT: no such file: ' + from);
    }
    if (!this.dirs.has(this.key(this.parentOf(to)))) {
      throw new Error('ENOENT: parent folder does not exist: ' + to);
    }
    this.files.set(this.key(to), {path: this.clean(to), base64: file.base64, mtimeMs: this.tick()});
    this.log.push('copy ' + from + ' -> ' + to);
  };
}
