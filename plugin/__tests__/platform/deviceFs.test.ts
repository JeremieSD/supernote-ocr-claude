/**
 * The device's file adapter, run against a stand-in for react-native-fs that
 * behaves like the library's Android code (see helpers/androidFiles.ts).
 */

import {base64FromText} from '../../src/core/bytes';
import {DEFAULT_FILTERS, PathFilter} from '../../src/core/filters';
import {VaultLocalStore, atomicCopy, atomicWriteText, rewriteText} from '../../src/core/fs';
import {runSync} from '../../src/core/sync/engine';
import {MemoryRemote, MemoryStateStore} from '../../src/dev/memoryRemote';
import {DeviceFs} from '../../src/platform/deviceFs';
import {pathAndroidOpens, type AndroidFiles} from '../helpers/androidFiles';

jest.mock('react-native-fs', () => {
  const {AndroidFiles: Files} = require('../helpers/androidFiles');
  const files = new Files();
  return {__esModule: true, default: files.api, __files: files};
});

const files: AndroidFiles = (jest.requireMock('react-native-fs') as {__files: AndroidFiles}).__files;

const VAULT = '/storage/emulated/0/Document/Obsidian';
const TMP = '/storage/emulated/0/MyStyle/ObsidianBridge/tmp';

/** Names people really give notes and attachments, and a few that only test the edges. */
const NAMES = [
  'Plain.md',
  'With space.md',
  'Issue #12.md',
  '50% done.md',
  '100%25 literal.md',
  'Chapter 1 #draft 80%.md',
  'a+b & c.md',
  "it's (1) [x] {y}.md",
  'Ünïcödé 日本語 😀.md',
  'semi;colon=equals,comma@at.md',
  '#leading.md',
  'trailing#',
  '%',
  '%%',
  '%zz.md',
  'what?.md',
  'time 10:30.md',
];

beforeEach(() => {
  files.reset();
});

describe('the file library on its own', () => {
  it('opens a different file when a name contains # ? or %', async () => {
    expect(pathAndroidOpens('/v/Issue #12.md')).toBe('/v/Issue ');
    expect(pathAndroidOpens('/v/what?.md')).toBe('/v/what');
    expect(pathAndroidOpens('/v/50%25 done.md')).toBe('/v/50% done.md');
    expect(pathAndroidOpens('/v/%41.md')).toBe('/v/A.md');
    expect(pathAndroidOpens('/v/100% sure.md')).not.toBe('/v/100% sure.md');
    expect(pathAndroidOpens('/v/time 10:30.md')).toBeNull();
    expect(pathAndroidOpens('/v/Plain name.md')).toBe('/v/Plain name.md');
    expect(pathAndroidOpens('/v/%C3%9Cbung%20%231.md')).toBe('/v/Übung #1.md');

    // This is what the adapter has to prevent.
    await files.api.mkdir('/v');
    await files.api.writeFile('/v/Issue #12.md', base64FromText('x'), 'base64');
    expect(files.tree('/v')).toEqual(['Issue ']);
    expect(await files.api.exists('/v/Issue #12.md')).toBe(false);
  });
});

describe('the device file adapter', () => {
  it('reads, writes, copies, moves and deletes files whatever their name', async () => {
    const fs = new DeviceFs();
    await fs.mkdirp(VAULT);
    for (const name of NAMES) {
      await fs.writeText(VAULT + '/' + name, 'content of ' + name);
    }
    // Every file is where it should be, and nothing else was created.
    expect(files.tree(VAULT)).toEqual(NAMES.slice().sort());
    expect((await fs.readDir(VAULT)).map(entry => entry.name).sort()).toEqual(NAMES.slice().sort());

    for (const name of NAMES) {
      const path = VAULT + '/' + name;
      const text = 'content of ' + name;
      expect([name, await fs.readText(path)]).toEqual([name, text]);
      expect([name, await fs.readBase64(path)]).toEqual([name, base64FromText(text)]);
      expect(await fs.stat(path)).toMatchObject({isDir: false, size: Buffer.byteLength(text, 'utf8')});

      await fs.copyFile(path, path + '.copy');
      expect([name, files.text(path + '.copy')]).toEqual([name, text]);
      await fs.writeBase64(path + '.copy', base64FromText('changed'));
      expect([name, files.text(path + '.copy'), files.text(path)]).toEqual([name, 'changed', text]);

      await fs.move(path + '.copy', VAULT + '/moved ' + name);
      expect([name, files.text(VAULT + '/moved ' + name), files.text(path + '.copy')]).toEqual([name, 'changed', null]);

      await fs.remove(VAULT + '/moved ' + name);
      await fs.remove(path);
      expect([name, await fs.stat(path)]).toEqual([name, null]);
    }
    expect(files.tree(VAULT)).toEqual([]);
  });

  it('carries the writes the plugin is built on: through a temporary file, into the trash, in place', async () => {
    const fs = new DeviceFs();
    const note = VAULT + '/Notes/Issue #12 50%.md';
    await atomicWriteText(fs, note, 'first');
    await atomicCopy(fs, note, VAULT + '/Notes/Copy of #12 50%.md');
    await rewriteText(fs, note, 'second');
    expect(files.tree(VAULT)).toEqual(['Notes/Copy of #12 50%.md', 'Notes/Issue #12 50%.md']);
    expect(files.text(note)).toBe('second');
    expect(files.text(VAULT + '/Notes/Copy of #12 50%.md')).toBe('first');

    const store = new VaultLocalStore(fs, VAULT, () => new Date(2026, 11, 24, 15, 30));
    const written = await store.write('Pictures/50% #1.png', base64FromText('png'), Date.UTC(2026, 0, 2, 3, 4, 5));
    expect(written).toEqual({path: 'Pictures/50% #1.png', size: 3, mtimeMs: Date.UTC(2026, 0, 2, 3, 4, 5)});
    await store.trash('Notes/Issue #12 50%.md');
    await store.trash('Pictures/50% #1.png');
    expect(files.tree(VAULT)).toEqual([
      '.trash/Notes/Issue #12 50%.md',
      '.trash/Pictures/50% #1.png',
      'Notes/Copy of #12 50%.md',
    ]);
  });

  it('syncs a vault whose files have # and % in their names, in both directions', async () => {
    const remote = new MemoryRemote();
    remote.put('Projects/Issue #12.md', 'issue');
    remote.put('Reading/50% done.md', 'half');
    remote.put('Attachments/Screenshot 100%25 #3.png', 'png');
    const stateStore = new MemoryStateStore();
    const NOW = new Date(2026, 11, 24, 15, 30);
    const sync = () =>
      runSync(
        {
          local: new VaultLocalStore(new DeviceFs(), VAULT, () => NOW),
          remote,
          stateStore,
          filter: new PathFilter(DEFAULT_FILTERS),
          localId: VAULT,
        },
        {
          direction: 'both',
          conflictPolicy: 'keep-both',
          massDelete: 'hold',
          maxFileSize: 1_000_000,
          deviceName: 'Supernote',
          now: () => NOW,
        },
      );

    const first = await sync();
    expect([first.status, first.counts.downloaded, first.errors]).toEqual(['ok', 3, []]);
    expect(files.tree(VAULT)).toEqual([
      'Attachments/Screenshot 100%25 #3.png',
      'Projects/Issue #12.md',
      'Reading/50% done.md',
    ]);
    expect(files.text(VAULT + '/Projects/Issue #12.md')).toBe('issue');

    // Nothing to do the second time: sizes and times are read back consistently.
    const idle = await sync();
    expect(idle.counts).toMatchObject({downloaded: 0, uploaded: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0});

    // An edit and a new note on the device, a deletion in the vault.
    files.put(VAULT + '/Projects/Issue #12.md', 'issue, with a note from the device');
    files.put(VAULT + '/Supernote/Meeting #4 (50%).md', 'handwriting');
    remote.del('Reading/50% done.md');
    const second = await sync();
    expect([second.status, second.errors]).toEqual(['ok', []]);
    expect(second.counts).toMatchObject({uploaded: 2, deletedLocal: 1, conflicts: 0});
    expect(remote.text('Projects/Issue #12.md')).toBe('issue, with a note from the device');
    expect(remote.text('Supernote/Meeting #4 (50%).md')).toBe('handwriting');
    expect(files.tree(VAULT)).toEqual([
      '.trash/Reading/50% done.md',
      'Attachments/Screenshot 100%25 #3.png',
      'Projects/Issue #12.md',
      'Supernote/Meeting #4 (50%).md',
    ]);
  });

  it('reports a file with the same time whether it is listed or looked up', async () => {
    const fs = new DeviceFs();
    await fs.mkdirp(VAULT);
    await fs.writeText(VAULT + '/Note.md', 'x');
    const stored = (files.files.get(VAULT + '/Note.md') as {mtimeMs: number}).mtimeMs;
    expect(stored % 1000).not.toBe(0); // the storage keeps milliseconds
    const [listed] = await fs.readDir(VAULT);
    const single = await fs.stat(VAULT + '/Note.md');
    expect(listed.mtimeMs).toBe(Math.floor(stored / 1000) * 1000);
    expect(single?.mtimeMs).toBe(listed.mtimeMs);

    await fs.setMtime(VAULT + '/Note.md', Date.UTC(2026, 0, 2, 3, 4, 5, 678));
    expect((await fs.stat(VAULT + '/Note.md'))?.mtimeMs).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
    files.touchFails = true;
    await expect(fs.setMtime(VAULT + '/Note.md', Date.UTC(2027, 0, 1))).rejects.toThrow(/could not be set/);
  });

  it('answers "nothing there" for a missing path, and fails for a folder that cannot be listed', async () => {
    const fs = new DeviceFs();
    expect(await fs.stat(VAULT + '/missing.md')).toBeNull();
    await expect(fs.readDir(VAULT + '/missing')).rejects.toThrow();
    await expect(fs.readText(VAULT + '/missing.md')).rejects.toThrow();
    await fs.mkdirp(VAULT + '/A/B');
    await fs.mkdirp(VAULT + '/A/B'); // no error when it exists
    expect(await fs.stat(VAULT + '/A')).toMatchObject({isDir: true});
    // Writing into a folder that does not exist fails instead of creating it somewhere else.
    await expect(fs.writeText(VAULT + '/No such folder/x.md', 'x')).rejects.toThrow();
    expect(files.tree(VAULT)).toEqual([]);
  });

  it('deletes one file or one empty folder, never a folder with content', async () => {
    const fs = new DeviceFs();
    files.put(VAULT + '/Folder/a.md', 'a');
    files.put(VAULT + '/Folder/Deep/b.md', 'b');
    await fs.remove(VAULT + '/missing.md'); // already gone: fine
    await expect(fs.remove(VAULT + '/Folder')).rejects.toThrow(/not empty/);
    expect(files.tree(VAULT)).toEqual(['Folder/Deep/b.md', 'Folder/a.md']);
    await fs.remove(VAULT + '/Folder/Deep/b.md');
    await fs.remove(VAULT + '/Folder/Deep');
    expect(await fs.stat(VAULT + '/Folder/Deep')).toBeNull();
    expect(files.tree(VAULT)).toEqual(['Folder/a.md']);
  });

  it('does not take the library at its word that a delete or a move worked', async () => {
    const fs = new DeviceFs();
    files.put(VAULT + '/kept.md', 'kept');
    files.refuseDelete.add(VAULT + '/kept.md');
    await expect(fs.remove(VAULT + '/kept.md')).rejects.toThrow('Could not delete ' + VAULT + '/kept.md');

    // Renaming is not possible, the library copies instead, and the source cannot be deleted.
    files.renameFails = true;
    await expect(fs.move(VAULT + '/kept.md', VAULT + '/moved.md')).rejects.toThrow(/Could not move/);

    // The same fallback is fine when it really moves the file.
    files.put(VAULT + '/free.md', 'free');
    await fs.move(VAULT + '/free.md', VAULT + '/elsewhere.md');
    expect([files.text(VAULT + '/free.md'), files.text(VAULT + '/elsewhere.md')]).toEqual([null, 'free']);

    // And when the fallback cannot even find the file, no other file is touched.
    files.put(VAULT + '/Issue #12.md.obtmp', 'new content');
    await expect(fs.move(VAULT + '/Issue #12.md.obtmp', VAULT + '/Issue #12.md')).rejects.toThrow();
    expect(files.tree(VAULT)).toEqual(['Issue #12.md.obtmp', 'elsewhere.md', 'kept.md', 'moved.md']);
  });

  it('never lets the library fall back to copying a file with # or % in its name when it can be foreseen', async () => {
    // The library renames a path as it is, but copies through an address: for
    // "My%20Report.pdf" that would be the other file, "My Report.pdf".
    const fs = new DeviceFs();
    files.put(VAULT + '/My Report.pdf', 'the other report');
    files.put(VAULT + '/My%20Report.pdf', 'the report');
    files.put(VAULT + '/Folder/x.md', 'x');

    // Nothing to move, no folder to move to, a folder in the way: renaming
    // would fail, so the library is not even asked.
    files.calls.length = 0;
    await expect(fs.move(VAULT + '/Gone%20Report.pdf', VAULT + '/a.pdf')).rejects.toThrow(/Nothing to move/);
    await expect(fs.move(VAULT + '/My%20Report.pdf', VAULT + '/No folder/a.pdf')).rejects.toThrow(/does not exist/);
    await expect(fs.move(VAULT + '/My%20Report.pdf', VAULT + '/Folder')).rejects.toThrow(/in the way/);
    expect(files.calls.filter(call => call.startsWith('moveFile'))).toEqual([]);
    expect(files.text(VAULT + '/My Report.pdf')).toBe('the other report');
    expect(files.text(VAULT + '/My%20Report.pdf')).toBe('the report');

    // An ordinary move of such a file renames it, and replaces what is there.
    await fs.mkdirp(VAULT + '/.trash');
    files.put(VAULT + '/.trash/My%20Report.pdf', 'an older one');
    await fs.move(VAULT + '/My%20Report.pdf', VAULT + '/.trash/My%20Report.pdf');
    expect(files.tree(VAULT)).toEqual(['.trash/My%20Report.pdf', 'Folder/x.md', 'My Report.pdf']);
    expect(files.text(VAULT + '/.trash/My%20Report.pdf')).toBe('the report');
    expect(files.text(VAULT + '/My Report.pdf')).toBe('the other report');
  });
});

describe('the storage check at start-up', () => {
  it('passes on a device that behaves like Android, and leaves nothing behind', async () => {
    const fs = new DeviceFs();
    expect(await fs.selfCheck(TMP)).toEqual({ok: true, note: ''});
    expect(files.tree(TMP)).toEqual([]);
    // It ran with a name that needs care.
    expect(files.calls.some(call => call.startsWith('writeFile ') && call.indexOf('%23') !== -1)).toBe(true);

    // Only once: asking again touches nothing.
    files.calls.length = 0;
    expect(await fs.selfCheck(TMP)).toEqual({ok: true, note: ''});
    expect(files.calls).toEqual([]);
  });

  it('refuses names it cannot handle on a device where escaping does not work', async () => {
    files.literalNames = true;
    const fs = new DeviceFs();
    const check = await fs.selfCheck(TMP);
    expect(check.ok).toBe(false);
    expect(check.note).toMatch(/does not handle "#" and "%" in file names/);
    expect(files.tree(TMP)).toEqual([]);

    // Ordinary names work as before...
    await fs.mkdirp(VAULT);
    await fs.writeText(VAULT + '/Plain name.md', 'fine');
    expect(await fs.readText(VAULT + '/Plain name.md')).toBe('fine');
    await fs.copyFile(VAULT + '/Plain name.md', VAULT + '/Copy.md');
    // ...and the others are refused with a reason, not written somewhere else.
    await expect(fs.writeText(VAULT + '/Issue #12.md', 'x')).rejects.toThrow(/cannot handle a file name containing #/);
    await expect(fs.readText(VAULT + '/50% done.md')).rejects.toThrow(/cannot handle a file name/);
    await expect(fs.copyFile(VAULT + '/Plain name.md', VAULT + '/50% copy.md')).rejects.toThrow(/cannot handle/);
    expect(files.tree(VAULT)).toEqual(['Copy.md', 'Plain name.md']);
  });

  it('says so when nothing can be written yet, and tries again next time', async () => {
    // A file stands where the folder should be.
    files.put(TMP, 'in the way');
    const fs = new DeviceFs();
    const blocked = await fs.selfCheck(TMP);
    expect(blocked).toEqual({ok: false, note: 'Storage check: could not write a test file in ' + TMP + '.'});

    files.files.delete(TMP);
    expect(await fs.selfCheck(TMP)).toEqual({ok: true, note: ''});
    // Names are still handled the proper way.
    await fs.mkdirp(VAULT);
    await fs.writeText(VAULT + '/Issue #12.md', 'x');
    expect(files.tree(VAULT)).toEqual(['Issue #12.md']);
  });
});
