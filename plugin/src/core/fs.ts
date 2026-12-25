/**
 * File access as the rest of the plugin sees it.
 *
 * {@link FsAdapter} is the small set of primitives the platform has to
 * provide (react-native-fs on the device, node:fs in tests). Everything else
 * - atomic writes, the trash folder, walking the vault - is built on top of
 * it here so it behaves identically everywhere and can be tested off-device.
 */

import {base64FromText} from './bytes';
import {PathFilter, TEMP_SUFFIX, TRASH_DIR} from './filters';
import {basename, dirname, fileStamp, joinAbs, joinRel} from './paths';
import {SyncError, errorMessage, type LocalFile, type LocalStore} from './sync/types';

export interface FsEntry {
  name: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

export interface FsStat {
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

/** Absolute-path file primitives supplied by the platform. */
export interface FsAdapter {
  /** Lists a folder. Throws when it does not exist or cannot be read. */
  readDir(dir: string): Promise<FsEntry[]>;
  /** Returns null when nothing exists at the path. */
  stat(path: string): Promise<FsStat | null>;
  readText(path: string): Promise<string>;
  readBase64(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  writeBase64(path: string, base64: string): Promise<void>;
  /** Creates a folder and any missing parents. No error if it exists. */
  mkdirp(dir: string): Promise<void>;
  /** Renames a file, replacing the destination if it exists. */
  move(from: string, to: string): Promise<void>;
  /** Deletes a file or an empty folder. No error if it is already gone. */
  remove(path: string): Promise<void>;
  /** Sets the modification time, where the platform allows it. */
  setMtime?(path: string, mtimeMs: number): Promise<void>;
  /** Copies a file without loading it into memory, where the platform can. */
  copyFile?(from: string, to: string): Promise<void>;
}

async function ensureParent(fs: FsAdapter, path: string): Promise<void> {
  const parent = path.slice(0, path.lastIndexOf('/'));
  if (parent.length > 0) {
    await fs.mkdirp(parent);
  }
}

/**
 * Writes through a temporary file and a rename, so a crash or a full disk
 * never leaves a half-written note behind.
 */
export async function atomicWriteBase64(fs: FsAdapter, path: string, base64: string): Promise<void> {
  await ensureParent(fs, path);
  const temp = path + TEMP_SUFFIX;
  try {
    await fs.writeBase64(temp, base64);
    await fs.move(temp, path);
  } catch (error) {
    await fs.remove(temp).catch(() => undefined);
    throw error;
  }
}

export async function atomicWriteText(fs: FsAdapter, path: string, text: string): Promise<void> {
  await ensureParent(fs, path);
  const temp = path + TEMP_SUFFIX;
  try {
    await fs.writeText(temp, text);
    await fs.move(temp, path);
  } catch (error) {
    await fs.remove(temp).catch(() => undefined);
    throw error;
  }
}

/**
 * Replaces the text of a file the user is working on. Changes are noticed by
 * size and timestamp, and some devices only keep timestamps to the second,
 * so an edit that keeps the size (ticking a task) right after another write
 * could go unnoticed. When that happens the timestamp is nudged forward.
 */
export async function rewriteText(fs: FsAdapter, path: string, text: string): Promise<void> {
  const before = await fs.stat(path);
  await atomicWriteText(fs, path, text);
  if (!before || before.isDir || !fs.setMtime) {
    return;
  }
  const after = await fs.stat(path);
  if (after && after.size === before.size && Math.round(after.mtimeMs) === Math.round(before.mtimeMs)) {
    await fs.setMtime(path, Math.round(before.mtimeMs) + 1000).catch(() => undefined);
  }
}

/** Copies a file into place through a temporary file, like the atomic writes. */
export async function atomicCopy(fs: FsAdapter, from: string, to: string): Promise<void> {
  await ensureParent(fs, to);
  const temp = to + TEMP_SUFFIX;
  try {
    if (fs.copyFile) {
      await fs.copyFile(from, temp);
    } else {
      await fs.writeBase64(temp, await fs.readBase64(from));
    }
    await fs.move(temp, to);
  } catch (error) {
    await fs.remove(temp).catch(() => undefined);
    throw error;
  }
}

export async function readTextIfExists(fs: FsAdapter, path: string): Promise<string | null> {
  const stat = await fs.stat(path);
  if (!stat || stat.isDir) {
    return null;
  }
  return fs.readText(path);
}

export async function exists(fs: FsAdapter, path: string): Promise<boolean> {
  return (await fs.stat(path)) !== null;
}

export interface WalkOptions {
  /** Return false to skip a folder and everything below it. */
  enterDir?: (rel: string) => boolean;
  /** Return false to leave a file out. */
  acceptFile?: (rel: string) => boolean;
}

/** Recursively lists the files below `root` as root-relative paths. */
export async function walkFiles(fs: FsAdapter, root: string, options: WalkOptions = {}): Promise<LocalFile[]> {
  const out: LocalFile[] = [];
  const queue: string[] = [''];
  while (queue.length > 0) {
    const rel = queue.pop() as string;
    const entries = await fs.readDir(joinAbs(root, rel));
    for (const entry of entries) {
      const childRel = joinRel(rel, entry.name);
      if (entry.isDir) {
        if (!options.enterDir || options.enterDir(childRel)) {
          queue.push(childRel);
        }
      } else if (!options.acceptFile || options.acceptFile(childRel)) {
        out.push({path: childRel, size: entry.size, mtimeMs: Math.round(entry.mtimeMs)});
      }
    }
  }
  return out;
}

/** Removes a folder and everything in it. */
export async function removeTree(fs: FsAdapter, dir: string): Promise<number> {
  const stat = await fs.stat(dir);
  if (!stat) {
    return 0;
  }
  if (!stat.isDir) {
    await fs.remove(dir);
    return 1;
  }
  let removed = 0;
  for (const entry of await fs.readDir(dir)) {
    removed += await removeTree(fs, dir + '/' + entry.name);
  }
  await fs.remove(dir);
  return removed;
}

/** The vault folder on the device, as the sync engine uses it. */
export class VaultLocalStore implements LocalStore {
  constructor(
    private readonly fs: FsAdapter,
    readonly root: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  abs(rel: string): string {
    return joinAbs(this.root, rel);
  }

  async list(filter: PathFilter): Promise<LocalFile[]> {
    try {
      await this.fs.mkdirp(this.root);
      return await walkFiles(this.fs, this.root, {
        enterDir: rel => filter.mayContain(rel),
        acceptFile: rel => filter.includesFile(rel),
      });
    } catch (error) {
      throw new SyncError('storage', 'Cannot read the vault folder on the device (' + errorMessage(error) + ')', {
        fatal: true,
      });
    }
  }

  async stat(path: string): Promise<LocalFile | null> {
    const stat = await this.fs.stat(this.abs(path));
    if (!stat || stat.isDir) {
      return null;
    }
    return {path, size: stat.size, mtimeMs: Math.round(stat.mtimeMs)};
  }

  read(path: string): Promise<string> {
    return this.fs.readBase64(this.abs(path));
  }

  async write(path: string, base64: string, mtimeMs?: number): Promise<LocalFile> {
    const abs = this.abs(path);
    await atomicWriteBase64(this.fs, abs, base64);
    if (mtimeMs !== undefined && mtimeMs > 0 && this.fs.setMtime) {
      // Keeping the vault's timestamp makes "sort by modified" meaningful on
      // the device. It is cosmetic, so a failure is ignored.
      await this.fs.setMtime(abs, mtimeMs).catch(() => undefined);
    }
    const stat = await this.stat(path);
    if (!stat) {
      throw new SyncError('storage', 'File was not written: ' + path);
    }
    return stat;
  }

  writeText(path: string, text: string): Promise<LocalFile> {
    return this.write(path, base64FromText(text));
  }

  async trash(path: string): Promise<void> {
    const abs = this.abs(path);
    if (!(await this.fs.stat(abs))) {
      return;
    }
    let target = joinRel(TRASH_DIR, path);
    if (await this.fs.stat(this.abs(target))) {
      const name = basename(path);
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : '';
      target = joinRel(TRASH_DIR, dirname(path), stem + ' ' + fileStamp(this.now()) + ' ' + this.now().getTime() + ext);
    }
    const targetAbs = this.abs(target);
    await ensureParent(this.fs, targetAbs);
    await this.fs.move(abs, targetAbs);
    await this.pruneEmptyParents(dirname(path));
  }

  /** Removes folders left empty by a deletion, up to (not including) the vault root. */
  private async pruneEmptyParents(rel: string): Promise<void> {
    let dir = rel;
    while (dir.length > 0) {
      try {
        const entries = await this.fs.readDir(this.abs(dir));
        if (entries.length > 0) {
          return;
        }
        await this.fs.remove(this.abs(dir));
      } catch {
        return;
      }
      dir = dirname(dir);
    }
  }

  /** Number of files waiting in the vault's trash folder. */
  async trashCount(): Promise<number> {
    const trash = this.abs(TRASH_DIR);
    if (!(await this.fs.stat(trash))) {
      return 0;
    }
    return (await walkFiles(this.fs, trash)).length;
  }

  emptyTrash(): Promise<number> {
    return removeTree(this.fs, this.abs(TRASH_DIR));
  }
}
