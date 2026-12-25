/**
 * A stand-in for react-native-fs that treats paths, results and timestamps
 * the way the library's Android code does (RNFSManager.java, version 2.20.0),
 * so the adapter in `src/platform/deviceFs.ts` can be tested off the device.
 *
 * What it reproduces, each read from that source:
 *
 * - `readFile`, `writeFile` and `copyFile` open a file through an address:
 *   "file://" + path is parsed by android.net.Uri, where "#" and "?" end the
 *   path and "%41" is "A". (A badly formed "%" is replaced; this stand-in
 *   does the same in a slightly simplified way.) A path containing ":" is
 *   taken for an address of another kind and cannot be opened.
 * - `stat`, `exists`, `readDir`, `mkdir`, `unlink`, `touch` and the rename in
 *   `moveFile` use the path exactly as given.
 * - `moveFile` renames; if that fails it copies (through addresses, as
 *   above), then deletes the source without looking at the result, and
 *   reports success.
 * - `unlink` does not look at whether the delete worked.
 * - `touch` resolves false, rather than failing, when the time is not set.
 * - `readDir` reports times to the millisecond, `stat` to the second.
 */

interface Stored {
  bytes: Buffer;
  mtimeMs: number;
}

function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

function isHex(c: string | undefined): boolean {
  return c !== undefined && /^[0-9A-Fa-f]$/.test(c);
}

/** android.net.Uri#getPath for "file://" + path. */
export function pathAndroidOpens(filepath: string): string | null {
  if (filepath.indexOf(':') !== -1) {
    return null; // "scheme:rest" - not a file as far as Android can tell
  }
  let path = filepath;
  const cut = path.search(/[?#]/);
  if (cut !== -1) {
    path = path.slice(0, cut);
  }
  let out = '';
  let pending: number[] = [];
  const flush = () => {
    if (pending.length > 0) {
      out += Buffer.from(pending).toString('utf8');
      pending = [];
    }
  };
  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    if (c !== '%') {
      flush();
      out += c;
    } else if (isHex(path[i + 1]) && isHex(path[i + 2])) {
      pending.push(parseInt(path.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      flush();
      out += '\ufffd';
      i += path[i + 1] === undefined ? 0 : 1;
    }
  }
  flush();
  return out;
}

export class AndroidFiles {
  readonly files = new Map<string, Stored>();
  readonly dirs = new Set<string>(['/']);
  /** Paths whose delete quietly does nothing. */
  readonly refuseDelete = new Set<string>();
  /** Renaming fails, as it does between two storage volumes. */
  renameFails = false;
  /** Setting a file's time is not possible on this storage. */
  touchFails = false;
  /**
   * Content is opened under the path exactly as given. No Android device
   * should behave like this; it stands for "escaping does not work here".
   */
  literalNames = false;
  /** Every call, as "name path". */
  readonly calls: string[] = [];
  private clock = Date.UTC(2026, 11, 24, 10, 0, 0, 250);

  reset(): void {
    this.files.clear();
    this.dirs.clear();
    this.dirs.add('/');
    this.refuseDelete.clear();
    this.renameFails = false;
    this.touchFails = false;
    this.literalNames = false;
    this.calls.length = 0;
  }

  // ---- direct access for tests --------------------------------------------

  /** Advances the clock by a second and a half, so both parts of a time vary. */
  tick(): number {
    this.clock += 1500;
    return this.clock;
  }

  put(path: string, text: string): void {
    this.mkdirs(parentOf(path));
    this.files.set(path, {bytes: Buffer.from(text, 'utf8'), mtimeMs: this.tick()});
  }

  text(path: string): string | null {
    const file = this.files.get(path);
    return file ? file.bytes.toString('utf8') : null;
  }

  /** All file paths below a folder, sorted. */
  tree(root: string): string[] {
    const prefix = root.endsWith('/') ? root : root + '/';
    return Array.from(this.files.keys())
      .filter(path => path.startsWith(prefix))
      .map(path => path.slice(prefix.length))
      .sort();
  }

  private mkdirs(dir: string): void {
    if (dir === '/' || this.dirs.has(dir)) {
      return;
    }
    this.mkdirs(parentOf(dir));
    this.dirs.add(dir);
  }

  private existsRaw(path: string): boolean {
    return this.files.has(path) || this.dirs.has(path);
  }

  private opened(filepath: string, what: string): string {
    if (this.dirs.has(filepath)) {
      throw new Error('EISDIR: illegal operation on a directory, ' + what + " '" + filepath + "'");
    }
    const path = this.literalNames ? filepath : pathAndroidOpens(filepath);
    if (path === null) {
      throw new Error("ENOENT: No content provider, open '" + filepath + "'");
    }
    return path;
  }

  private readBytes(filepath: string): Buffer {
    const path = this.opened(filepath, 'read');
    const file = this.files.get(path);
    if (!file) {
      throw new Error('ENOENT: ' + path + ": open failed: ENOENT (No such file or directory), open '" + filepath + "'");
    }
    return file.bytes;
  }

  private writeBytes(filepath: string, bytes: Buffer): void {
    const path = this.opened(filepath, 'write');
    if (this.dirs.has(path) || !this.dirs.has(parentOf(path))) {
      throw new Error('ENOENT: ' + path + ": open failed: ENOENT (No such file or directory), open '" + filepath + "'");
    }
    this.files.set(path, {bytes, mtimeMs: this.tick()});
  }

  private copy(from: string, to: string): void {
    // Android opens the source, then the destination (emptying it), then
    // copies: a file copied onto itself ends up empty.
    const source = this.opened(from, 'read');
    if (!this.files.has(source)) {
      throw new Error("ENOENT: no such file or directory, open '" + from + "'");
    }
    const same = this.opened(to, 'write') === source;
    this.writeBytes(to, same ? Buffer.alloc(0) : (this.files.get(source) as Stored).bytes);
  }

  private deleteRaw(path: string): void {
    if (this.refuseDelete.has(path)) {
      return;
    }
    if (this.dirs.has(path)) {
      const prefix = path + '/';
      for (const file of Array.from(this.files.keys())) {
        if (file.startsWith(prefix) && !this.refuseDelete.has(file)) {
          this.files.delete(file);
        }
      }
      for (const dir of Array.from(this.dirs)) {
        if (dir.startsWith(prefix)) {
          this.dirs.delete(dir);
        }
      }
      // A folder that still holds something cannot be deleted.
      if (!Array.from(this.files.keys()).some(file => file.startsWith(prefix))) {
        this.dirs.delete(path);
      }
    } else {
      this.files.delete(path);
    }
  }

  // ---- the library's interface --------------------------------------------

  readonly api = {
    mkdir: async (dir: string): Promise<void> => {
      this.calls.push('mkdir ' + dir);
      if (this.files.has(dir)) {
        throw new Error('Directory could not be created');
      }
      this.mkdirs(dir);
    },

    exists: async (path: string): Promise<boolean> => {
      this.calls.push('exists ' + path);
      return this.existsRaw(path);
    },

    readDir: async (dir: string) => {
      this.calls.push('readDir ' + dir);
      if (!this.dirs.has(dir)) {
        throw new Error('Folder does not exist');
      }
      const prefix = dir === '/' ? '/' : dir + '/';
      const direct = (path: string) => path.startsWith(prefix) && path.slice(prefix.length).indexOf('/') === -1;
      const items: Array<{
        name: string;
        path: string;
        size: number;
        mtime: Date;
        isFile: () => boolean;
        isDirectory: () => boolean;
      }> = [];
      this.files.forEach((file, path) => {
        if (direct(path)) {
          items.push({
            name: path.slice(prefix.length),
            path,
            size: file.bytes.length,
            mtime: new Date(file.mtimeMs),
            isFile: () => true,
            isDirectory: () => false,
          });
        }
      });
      this.dirs.forEach(path => {
        if (path !== dir && direct(path)) {
          items.push({
            name: path.slice(prefix.length),
            path,
            size: 4096,
            mtime: new Date(this.clock),
            isFile: () => false,
            isDirectory: () => true,
          });
        }
      });
      return items;
    },

    stat: async (path: string) => {
      this.calls.push('stat ' + path);
      const file = this.files.get(path);
      if (!file && !this.dirs.has(path)) {
        throw new Error('File does not exist');
      }
      // Whole seconds: the library divides by 1000 into an integer.
      const seconds = Math.floor((file ? file.mtimeMs : this.clock) / 1000);
      return {
        path,
        size: file ? file.bytes.length : 4096,
        mtime: new Date(seconds * 1000),
        ctime: new Date(seconds * 1000),
        isFile: () => file !== undefined,
        isDirectory: () => file === undefined,
      };
    },

    readFile: async (filepath: string, encoding?: string): Promise<string> => {
      this.calls.push('readFile ' + filepath);
      const bytes = this.readBytes(filepath);
      return encoding === 'base64' ? bytes.toString('base64') : bytes.toString('utf8');
    },

    writeFile: async (filepath: string, content: string, encoding?: string): Promise<void> => {
      this.calls.push('writeFile ' + filepath);
      this.writeBytes(filepath, Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8'));
    },

    copyFile: async (from: string, to: string): Promise<void> => {
      this.calls.push('copyFile ' + from);
      this.copy(from, to);
    },

    moveFile: async (from: string, to: string): Promise<void> => {
      this.calls.push('moveFile ' + from);
      const canRename = !this.renameFails && this.existsRaw(from) && this.dirs.has(parentOf(to)) && !this.dirs.has(to);
      if (canRename) {
        if (this.dirs.has(from)) {
          throw new Error('Moving folders is not part of this stand-in');
        }
        const file = this.files.get(from) as Stored;
        this.files.delete(from);
        this.files.set(to, file);
        return;
      }
      this.copy(from, to);
      this.deleteRaw(from);
    },

    unlink: async (path: string): Promise<void> => {
      this.calls.push('unlink ' + path);
      if (!this.existsRaw(path)) {
        throw new Error('File does not exist');
      }
      this.deleteRaw(path);
    },

    touch: async (path: string, mtime?: Date): Promise<boolean> => {
      this.calls.push('touch ' + path);
      const file = this.files.get(path);
      if (!file || this.touchFails || !mtime) {
        return false;
      }
      file.mtimeMs = mtime.getTime();
      return true;
    },
  };
}
