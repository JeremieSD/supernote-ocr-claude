/**
 * File access on the Supernote, through react-native-fs.
 *
 * Four things differ from what the library offers out of the box (all read
 * from its Android source, RNFSManager.java):
 *
 * - Names. To read, write or copy a file the library turns its path into an
 *   address ("file://" + path) and lets Android parse that. In an address
 *   "#" and "?" end the path and "%41" means "A", so "Issue #12.md" would be
 *   read from and written to a file called "Issue ". Listing, renaming and
 *   deleting use the path as it is. Paths for the first group are therefore
 *   escaped the way an address needs. `selfCheck` proves this on the device.
 * - Results. Moving and deleting report success even when nothing was moved
 *   or deleted, so both are checked afterwards. Setting a file's time
 *   answers "false" instead of failing.
 * - Timestamps. The library reports a file's time to the millisecond when
 *   listing a folder but only to the second for a single file. Sync compares
 *   the two, so both are rounded down to the second here; otherwise every
 *   file would look changed on every sync.
 * - Text. Reading and writing text goes through the plugin's own UTF-8 code,
 *   which never throws on unusual characters.
 */

import RNFS from 'react-native-fs';
import {base64FromText, textFromBase64} from '../core/bytes';
import type {FsAdapter, FsEntry, FsStat} from '../core/fs';
import {errorMessage} from '../core/sync/types';

/** Characters that mean something else in an address. */
const SPECIAL = /[#?%:]/;

const CHECK_NAME = 'storage check #1 50%.obtmp';
const CHECK_PLAIN_NAME = 'storage-check.obtmp';
const CHECK_TEXT = 'Obsidian Bridge storage check';

export interface StorageCheck {
  ok: boolean;
  /** One sentence for the log; empty when everything is as expected. */
  note: string;
}

function wholeSeconds(date: Date | null | undefined): number {
  const ms = date ? date.getTime() : 0;
  return isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) * 1000 : 0;
}

function escaped(path: string): string {
  try {
    return path.split('/').map(encodeURIComponent).join('/');
  } catch {
    return path;
  }
}

export class DeviceFs implements FsAdapter {
  /**
   * How a path is handed to the calls that open a file's content: escaped
   * (what Android's own code requires), or as it is on a device where the
   * self-check showed that escaping does not work.
   */
  private naming: 'escaped' | 'plain' = 'escaped';
  private checked: StorageCheck | null = null;

  private content(path: string): string {
    if (this.naming === 'escaped') {
      return escaped(path);
    }
    if (SPECIAL.test(path)) {
      throw new Error('This device cannot handle a file name containing #, ?, % or a colon: ' + path);
    }
    return path;
  }

  /**
   * Writes a file whose name contains "#" and "%" into `dir`, looks for it
   * under exactly that name, reads it back and removes it. If that does not
   * work but an ordinary name does, such names are refused from then on
   * rather than risk touching the wrong file. Runs once; later calls return
   * the first result.
   */
  async selfCheck(dir: string): Promise<StorageCheck> {
    if (this.checked) {
      return this.checked;
    }
    const attempt = async (name: string): Promise<boolean> => {
      const path = dir + '/' + name;
      try {
        await RNFS.mkdir(dir);
        await RNFS.writeFile(this.content(path), base64FromText(CHECK_TEXT), 'base64');
        const listed = (await RNFS.readDir(dir)).some(item => item.name === name);
        const text = listed ? textFromBase64(await RNFS.readFile(this.content(path), 'base64')) : '';
        return listed && text === CHECK_TEXT;
      } catch {
        return false;
      }
    };
    /** Removes what an attempt left behind, also under a name it did not intend. */
    const tidy = async (): Promise<void> => {
      try {
        for (const item of await RNFS.readDir(dir)) {
          // Also what a failed attempt may have created under another name.
          const ours =
            item.name.startsWith('storage') && (item.name.endsWith('.obtmp') || item.name === 'storage check ');
          if (item.isFile() && ours) {
            await RNFS.unlink(dir + '/' + item.name).catch(() => undefined);
          }
        }
      } catch {
        // Nothing to tidy.
      }
    };

    let result: StorageCheck;
    try {
      this.naming = 'escaped';
      if (await attempt(CHECK_NAME)) {
        result = {ok: true, note: ''};
      } else {
        await tidy();
        this.naming = 'plain';
        if (await attempt(CHECK_PLAIN_NAME)) {
          result = {
            ok: false,
            note:
              'Storage check: this device does not handle "#" and "%" in file names as expected. ' +
              'Files with such names are reported as errors instead of being synced.',
          };
        } else {
          // Nothing could be written at all (no access yet, storage full...).
          // That is not about names: keep the default and say so.
          this.naming = 'escaped';
          result = {ok: false, note: 'Storage check: could not write a test file in ' + dir + '.'};
        }
      }
      await tidy();
    } catch (error) {
      this.naming = 'escaped';
      result = {ok: false, note: 'Storage check failed: ' + errorMessage(error)};
    }
    // A check that could not write anything is repeated next time.
    if (result.ok || this.naming === 'plain') {
      this.checked = result;
    }
    return result;
  }

  async readDir(dir: string): Promise<FsEntry[]> {
    const items = await RNFS.readDir(dir);
    return items.map(item => ({
      name: item.name,
      isDir: item.isDirectory(),
      size: Number(item.size) || 0,
      mtimeMs: wholeSeconds(item.mtime),
    }));
  }

  async stat(path: string): Promise<FsStat | null> {
    try {
      const stat = await RNFS.stat(path);
      return {
        isDir: stat.isDirectory(),
        size: Number(stat.size) || 0,
        mtimeMs: wholeSeconds(stat.mtime as unknown as Date),
      };
    } catch (error) {
      // "Does not exist" is an answer; anything else is a real failure.
      if (await RNFS.exists(path).catch(() => false)) {
        throw error;
      }
      return null;
    }
  }

  async readText(path: string): Promise<string> {
    return textFromBase64(await RNFS.readFile(this.content(path), 'base64'));
  }

  async readBase64(path: string): Promise<string> {
    return RNFS.readFile(this.content(path), 'base64');
  }

  async writeText(path: string, text: string): Promise<void> {
    await RNFS.writeFile(this.content(path), base64FromText(text), 'base64');
  }

  async writeBase64(path: string, base64: string): Promise<void> {
    await RNFS.writeFile(this.content(path), base64, 'base64');
  }

  async mkdirp(dir: string): Promise<void> {
    await RNFS.mkdir(dir);
  }

  async move(from: string, to: string): Promise<void> {
    if (SPECIAL.test(from) || SPECIAL.test(to)) {
      // The library renames with the paths as they are, which is right. But
      // when renaming fails it copies instead, through addresses, and for
      // these names that would read and write other files. So rule out
      // beforehand what makes renaming fail.
      const slash = to.lastIndexOf('/');
      const [source, target, folder] = await Promise.all([
        RNFS.exists(from),
        this.stat(to),
        slash > 0 ? RNFS.exists(to.slice(0, slash)) : Promise.resolve(true),
      ]);
      if (!source) {
        throw new Error('Nothing to move at ' + from);
      }
      if (!folder) {
        throw new Error('The folder for ' + to + ' does not exist');
      }
      if (target && target.isDir) {
        throw new Error('A folder is in the way at ' + to);
      }
    }
    await RNFS.moveFile(from, to);
    // The copy made when renaming fails reports success whatever came of it.
    if ((await RNFS.exists(from)) || !(await RNFS.exists(to))) {
      throw new Error('Could not move ' + from + ' to ' + to);
    }
  }

  async remove(path: string): Promise<void> {
    const stat = await this.stat(path);
    if (!stat) {
      return;
    }
    if (stat.isDir) {
      // The library deletes folders with everything in them; this must not.
      const items = await RNFS.readDir(path);
      if (items.length > 0) {
        throw new Error('Folder is not empty: ' + path);
      }
    }
    await RNFS.unlink(path);
    // The library does not look at whether the delete worked.
    if (await RNFS.exists(path)) {
      throw new Error('Could not delete ' + path);
    }
  }

  async setMtime(path: string, mtimeMs: number): Promise<void> {
    const when = new Date(Math.floor(mtimeMs / 1000) * 1000);
    // Resolves false, rather than failing, where the storage does not allow it.
    const done = (await RNFS.touch(path, when, when)) as unknown;
    if (done === false) {
      throw new Error('The time of ' + path + ' could not be set');
    }
  }

  async copyFile(from: string, to: string): Promise<void> {
    await RNFS.copyFile(this.content(from), this.content(to));
  }
}
