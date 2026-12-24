/**
 * File access on the Supernote, through react-native-fs.
 *
 * Two things differ from what the library offers out of the box:
 *
 * - Timestamps. On Android the library reports a file's time to the
 *   millisecond when listing a folder but only to the second for a single
 *   file. Sync compares the two, so both are rounded down to the second here;
 *   otherwise every file would look changed on every sync.
 * - Text. Reading and writing text goes through the plugin's own UTF-8 code,
 *   which never throws on unusual characters.
 */

import RNFS from 'react-native-fs';
import {base64FromText, textFromBase64} from '../core/bytes';
import type {FsAdapter, FsEntry, FsStat} from '../core/fs';

function wholeSeconds(date: Date | null | undefined): number {
  const ms = date ? date.getTime() : 0;
  return isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) * 1000 : 0;
}

export class DeviceFs implements FsAdapter {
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
    return textFromBase64(await RNFS.readFile(path, 'base64'));
  }

  readBase64(path: string): Promise<string> {
    return RNFS.readFile(path, 'base64');
  }

  writeText(path: string, text: string): Promise<void> {
    return RNFS.writeFile(path, base64FromText(text), 'base64');
  }

  writeBase64(path: string, base64: string): Promise<void> {
    return RNFS.writeFile(path, base64, 'base64');
  }

  async mkdirp(dir: string): Promise<void> {
    await RNFS.mkdir(dir);
  }

  async move(from: string, to: string): Promise<void> {
    await RNFS.moveFile(from, to);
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
  }

  async setMtime(path: string, mtimeMs: number): Promise<void> {
    const when = new Date(Math.floor(mtimeMs / 1000) * 1000);
    await RNFS.touch(path, when, when);
  }

  async copyFile(from: string, to: string): Promise<void> {
    await RNFS.copyFile(from, to);
  }
}
