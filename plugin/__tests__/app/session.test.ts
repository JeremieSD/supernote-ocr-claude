import {Session, entryKind, summariseSync, textTrouble} from '../../src/app/session';
import {scrub} from '../../src/app/log';
import {opensNatively} from '../../src/app/device';
import {defaultSettings} from '../../src/core/config';
import {FakeDevice} from '../../src/dev/fakeDevice';

const VAULT = '/storage/emulated/0/Document/Obsidian';
const DATA = '/storage/emulated/0/MyStyle/ObsidianBridge';

async function ready(configure: (device: FakeDevice) => void = () => undefined) {
  const device = new FakeDevice();
  configure(device);
  const session = new Session(device);
  await session.load();
  const settings = defaultSettings();
  settings.remote = 'webdav';
  settings.webdav.url = 'http://192.168.1.10:8080/';
  await session.saveSettings(settings);
  return {device, session};
}

describe('settings', () => {
  it('start with defaults and survive a restart', async () => {
    const device = new FakeDevice();
    const first = new Session(device);
    await first.load();
    expect(first.settings).toEqual(defaultSettings());
    const next = defaultSettings();
    next.deviceName = 'Manta';
    next.remote = 'github';
    next.github.owner = 'me';
    next.github.repo = 'vault';
    await first.saveSettings(next);
    await first.saveSecrets({webdavPassword: '', githubToken: 'ghp_secret123456'});

    const second = new Session(device);
    await second.load();
    expect(second.settings.deviceName).toBe('Manta');
    expect(second.settings.github.repo).toBe('vault');
    expect(second.secrets.githubToken).toBe('ghp_secret123456');
    // The token is kept in the private folder, never next to the settings.
    expect(device.fs.text('/data/plugin/secrets.json')).toContain('ghp_secret123456');
    expect(device.fs.text(DATA + '/settings.json')).not.toContain('ghp_');
    expect(device.fs.tree('/storage').join('\n')).not.toContain('secrets');
    expect(second.secretsInSharedStorage).toBe(false);
  });

  it('fall back to shared storage for secrets only when there is no private folder', async () => {
    const device = new FakeDevice({paths: {privateDir: null}});
    const session = new Session(device);
    await session.load();
    await session.saveSecrets({webdavPassword: 'pw', githubToken: ''});
    expect(session.secretsInSharedStorage).toBe(true);
    expect(device.fs.has(DATA + '/secrets.json')).toBe(true);
  });

  it('survive a damaged settings file', async () => {
    const device = new FakeDevice();
    device.fs.seed(DATA + '/settings.json', '{"remote": "webdav", "webdav": {"url": ');
    device.fs.seed(DATA + '/status.json', 'garbage');
    device.fs.seed(DATA + '/export-state.json', '[]');
    const session = new Session(device);
    await session.load();
    expect(session.settings).toEqual(defaultSettings());
    expect(session.lastSync).toBeNull();
  });

  it('can be imported from a file, which is then cleaned of secrets', async () => {
    const device = new FakeDevice();
    const session = new Session(device);
    await session.load();
    expect(await session.importSettings()).toEqual({file: null, importedSecrets: [], redacted: false});

    const file = '/storage/emulated/0/INBOX/obsidian-bridge.json';
    device.fs.seed(
      file,
      JSON.stringify({
        remote: 'webdav',
        webdav: {url: 'http://192.168.1.10:8080/', username: 'obsidian', password: 'hunter2'},
      }),
    );
    const outcome = await session.importSettings();
    expect(outcome).toEqual({file, importedSecrets: ['webdavPassword'], redacted: true});
    expect(session.settings.remote).toBe('webdav');
    expect(session.settings.webdav.username).toBe('obsidian');
    expect(session.secrets.webdavPassword).toBe('hunter2');
    expect(device.fs.text(file)).not.toContain('hunter2');
    expect(
      device.fs
        .tree('/storage')
        .map(f => device.fs.text('/storage/' + f))
        .join('\n'),
    ).not.toContain('hunter2');
    expect(session.log.all().join('\n')).not.toContain('hunter2');

    device.fs.seed('/storage/emulated/0/Document/obsidian-bridge.json', 'not json at all');
    const bad = await session.importSettings();
    expect(bad.problem).toBe('The file is not valid JSON');
    expect(session.settings.webdav.username).toBe('obsidian');
  });
});

describe('syncing', () => {
  it('explains what is missing instead of trying', async () => {
    const device = new FakeDevice();
    const session = new Session(device);
    await session.load();
    const result = await session.sync();
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(/Choose where your vault lives/);
    expect(await session.testConnection()).toEqual({
      ok: false,
      message: 'Choose where your vault lives (WebDAV or GitHub) in Settings.',
    });
    expect(session.lastSync).toBeNull();
  });

  it('brings the vault to the device and sends device changes back', async () => {
    const {device, session} = await ready();
    device.remote.put('Welcome.md', '# Welcome\n');
    device.remote.put('Projects/Plan.md', '- [ ] first step\n');
    device.remote.put('.obsidian/app.json', '{}');
    const phases: string[] = [];
    const first = await session.sync({onProgress: p => phases.push(p.phase)});
    expect(first.status).toBe('ok');
    expect(first.counts.downloaded).toBe(2);
    expect(device.fs.tree(VAULT)).toEqual(['Projects/Plan.md', 'Welcome.md']);
    expect(phases).toContain('downloading');
    expect(session.lastSync).toMatchObject({status: 'ok', summary: '2 received'});

    await session.capture('Remember the milk');
    const second = await session.sync();
    expect(second.counts.uploaded).toBe(1);
    expect(device.remote.text('Inbox.md')).toBe('# Inbox\n\n- 09:05 Remember the milk\n');
    expect((await session.sync()).counts).toMatchObject({downloaded: 0, uploaded: 0, unchanged: 3});

    // The result is remembered across restarts.
    const again = new Session(device);
    await again.load();
    expect(again.lastSync?.summary).toBe('Everything is up to date');
    expect(again.log.all().some(line => line.includes('Sync finished: 2 received'))).toBe(true);
  });

  it('previews without changing anything', async () => {
    const {device, session} = await ready();
    device.remote.put('A.md', 'a');
    const preview = await session.sync({dryRun: true});
    expect(preview.dryRun).toBe(true);
    expect(preview.counts.downloaded).toBe(1);
    expect(device.fs.tree(VAULT)).toEqual([]);
    expect(session.lastSync).toBeNull();
    expect(summariseSync(preview)).toBe('Preview \u00b7 1 received');
  });

  it('holds back mass deletions until the user decides', async () => {
    const {device, session} = await ready();
    for (let i = 0; i < 12; i++) {
      device.remote.put('Notes/n' + i + '.md', 'note ' + i);
    }
    await session.sync();
    for (let i = 0; i < 10; i++) {
      device.remote.del('Notes/n' + i + '.md');
    }
    const held = await session.sync();
    expect(held.status).toBe('partial');
    expect(held.held.local).toBe(10);
    expect(device.fs.tree(VAULT)).toHaveLength(12);
    expect(summariseSync(held)).toBe('10 deletions held back');

    const restored = await session.sync({massDelete: 'restore'});
    expect(restored.counts.uploaded).toBe(10);
    expect(device.remote.paths()).toHaveLength(12);

    for (let i = 0; i < 10; i++) {
      device.remote.del('Notes/n' + i + '.md');
    }
    const applied = await session.sync({massDelete: 'apply'});
    expect(applied.counts.deletedLocal).toBe(10);
    expect(device.fs.tree(VAULT).filter(f => !f.startsWith('.trash/'))).toEqual(['Notes/n10.md', 'Notes/n11.md']);
    // Deleted files went to the trash, and the trash can be emptied.
    expect(device.fs.tree(VAULT + '/.trash')).toHaveLength(10);
    expect(await session.trashCount()).toBe(10);
    expect(await session.emptyTrash()).toBe(10);
    expect(await session.trashCount()).toBe(0);
    expect(device.fs.tree(VAULT)).toEqual(['Notes/n10.md', 'Notes/n11.md']);
  });

  it('reports failures without throwing and keeps the device usable', async () => {
    const {device, session} = await ready();
    device.remote.listError = new Error('server exploded');
    const result = await session.sync();
    expect(result.status).toBe('failed');
    expect(result.message).toContain('server exploded');
    expect(session.busy).toBeNull();
    device.remote.listError = null;
    expect((await session.sync()).status).toBe('ok');
  });

  it('runs one thing at a time', async () => {
    const {device, session} = await ready();
    device.remote.put('A.md', 'a');
    const first = session.sync();
    await expect(session.exportChanged()).rejects.toThrow('Please wait: a sync is still running');
    expect((await first).status).toBe('ok');
    expect(session.busy).toBeNull();
  });

  it('can stop a sync', async () => {
    const {device, session} = await ready();
    for (let i = 0; i < 30; i++) {
      device.remote.put('n' + i + '.md', 'x' + i);
    }
    const cancel = {cancelled: false};
    const result = await session.sync({
      cancel,
      onProgress: p => {
        if (p.phase === 'downloading' && p.done >= 5) {
          cancel.cancelled = true;
        }
      },
    });
    expect(result.status).toBe('cancelled');
    expect(summariseSync(result)).toMatch(/^Stopped/);
    // The rest arrives on the next sync.
    expect((await session.sync()).status).toBe('ok');
    expect(device.fs.tree(VAULT)).toHaveLength(30);
  });

  it('can forget its history and still not duplicate or lose anything', async () => {
    const {device, session} = await ready();
    device.remote.put('A.md', 'same on both sides');
    await session.sync();
    await session.resetSyncState();
    const again = await session.sync();
    expect(again.status).toBe('ok');
    expect(again.counts).toMatchObject({downloaded: 0, uploaded: 0, conflicts: 0});
    expect(device.fs.tree(VAULT)).toEqual(['A.md']);
  });
});

describe('notebooks', () => {
  const NOTE_ROOT = '/storage/emulated/0/Note';

  function withNotebooks(device: FakeDevice) {
    device.fs.seed(NOTE_ROOT + '/Work/Meeting.note', 'raw-1', device.clock.getTime() - 60000);
    device.fs.seed(NOTE_ROOT + '/Journal.note', 'raw-22', device.clock.getTime() - 120000);
    device.fs.seed(NOTE_ROOT + '/.cache/thumb.note', 'x');
    device.fs.seed(NOTE_ROOT + '/readme.txt', 'x');
    device.notes.notes.set(NOTE_ROOT + '/Work/Meeting.note', {
      pages: [{ink: 'm1', text: 'Agenda', titles: ['Kickoff']}],
      keywords: ['work'],
    });
    device.notes.notes.set(NOTE_ROOT + '/Journal.note', {pages: [{ink: 'j1', text: 'Dear diary'}, {ink: 'j2'}]});
  }

  it('lists them newest first with what needs exporting', async () => {
    const {session} = await ready(withNotebooks);
    const rows = await session.listNotebooks();
    expect(rows.map(r => r.rel + ':' + r.status)).toEqual(['Work/Meeting.note:new', 'Journal.note:new']);
  });

  it('exports what changed, once', async () => {
    const {device, session} = await ready(withNotebooks);
    const seen: string[] = [];
    const batch = await session.exportChanged({onProgress: p => seen.push(p.index + ':' + p.name + ':' + p.page)});
    expect(batch).toEqual({exported: 2, failed: [], withoutText: [], cancelled: false, total: 2});
    expect(seen[0]).toBe('0:Work/Meeting.note:0');
    expect(device.fs.tree(VAULT)).toEqual([
      'Supernote/Journal.md',
      'Supernote/Work/Meeting.md',
      'Supernote/attachments/Journal/page-001.png',
      'Supernote/attachments/Journal/page-002.png',
      'Supernote/attachments/Work/Meeting/page-001.png',
    ]);
    expect((await session.listNotebooks()).map(r => r.status)).toEqual(['exported', 'exported']);
    expect(await session.exportChanged()).toEqual({
      exported: 0,
      failed: [],
      withoutText: [],
      cancelled: false,
      total: 0,
    });

    // The memory of what was exported survives a restart.
    const again = new Session(device);
    await again.load();
    expect((await again.listNotebooks()).map(r => r.status)).toEqual(['exported', 'exported']);

    // A notebook that is written in again shows up as changed.
    device.fs.seed(NOTE_ROOT + '/Journal.note', 'raw-333', device.clock.getTime() + 5000);
    expect((await again.listNotebooks()).map(r => r.rel + ':' + r.status)).toEqual([
      'Journal.note:changed',
      'Work/Meeting.note:exported',
    ]);
  });

  it('says which notebooks have pages whose handwriting could not be read', async () => {
    const {device, session} = await ready(withNotebooks);
    const activate = 'When first using handwriting recognition, please connect to Wi-Fi to activate it.';
    for (const note of device.notes.notes.values()) {
      note.pages[0].fails = activate;
    }
    const batch = await session.exportChanged();
    expect(batch.failed).toEqual([]);
    expect(batch.exported).toBe(batch.total);
    expect(batch.withoutText).toHaveLength(batch.total);
    expect(batch.withoutText[0].message).toMatch(/^The handwriting on .* could not be read: When first using/);
    expect(session.log.all().join('\n')).toContain('could not be read: ' + activate);
    // The pictures are there; the notebooks count as exported and can be exported again by hand.
    expect((await session.listNotebooks()).every(note => note.status === 'exported')).toBe(true);

    expect(textTrouble({textFailures: 0, pages: 3, textProblem: null} as never)).toBe('');
    expect(textTrouble({textFailures: 1, pages: 1, textProblem: null} as never)).toBe(
      'The handwriting on the page could not be read.',
    );
    expect(textTrouble({textFailures: 3, pages: 3, textProblem: 'why'} as never)).toBe(
      'The handwriting on all 3 pages could not be read: why.',
    );
    expect(textTrouble({textFailures: 2, pages: 5, textProblem: 'why'} as never)).toBe(
      'The handwriting on 2 of 5 pages could not be read: why.',
    );
  });

  it('keeps going when one notebook cannot be exported', async () => {
    const {device, session} = await ready(withNotebooks);
    device.notes.notes.delete(NOTE_ROOT + '/Journal.note');
    const batch = await session.exportChanged();
    expect(batch.exported).toBe(1);
    expect(batch.failed).toEqual([{name: 'Journal.note', message: 'Cannot open ' + NOTE_ROOT + '/Journal.note'}]);
    expect((await session.listNotebooks()).map(r => r.rel + ':' + r.status)).toEqual([
      'Work/Meeting.note:exported',
      'Journal.note:new',
    ]);
  });

  it('exports the open notebook after saving it', async () => {
    const {device, session} = await ready(withNotebooks);
    await expect(session.exportOpenNotebook()).rejects.toThrow('No notebook is open');
    device.open = {path: NOTE_ROOT + '/Work/Meeting.note', page: 0};
    const outcome = await session.exportOpenNotebook();
    expect(device.saves).toBe(1);
    expect(outcome.note).toBe('Supernote/Work/Meeting.md');
    expect(device.fs.text(VAULT + '/Supernote/Work/Meeting.md')).toContain('## Page 1 \u2014 Kickoff');
    device.open = {path: '/storage/emulated/0/Document/Book.pdf', page: 3};
    await expect(session.exportOpenNotebook()).rejects.toThrow('No notebook is open');
  });

  it('exports before a sync when asked to, so handwriting reaches Obsidian in one step', async () => {
    const {device, session} = await ready(withNotebooks);
    const settings = {...session.settings, export: {...session.settings.export, beforeSync: true}};
    await session.saveSettings(settings);
    const result = await session.sync();
    expect(result.status).toBe('ok');
    expect(device.remote.paths()).toEqual([
      'Supernote/Journal.md',
      'Supernote/Work/Meeting.md',
      'Supernote/attachments/Journal/page-001.png',
      'Supernote/attachments/Journal/page-002.png',
      'Supernote/attachments/Work/Meeting/page-001.png',
    ]);
    expect(device.remote.text('Supernote/Work/Meeting.md')).toContain('Agenda');
  });

  it('does not treat notebook copies inside the vault as notebooks', async () => {
    const device = new FakeDevice();
    withNotebooks(device);
    const session = new Session(device);
    await session.load();
    const settings = defaultSettings();
    settings.vaultPath = NOTE_ROOT + '/Vault';
    settings.export.includeOriginal = true;
    await session.saveSettings(settings);
    await session.exportChanged();
    expect(device.fs.has(NOTE_ROOT + '/Vault/Supernote/Journal.note')).toBe(true);
    expect((await session.listNotebooks()).map(r => r.rel)).toEqual(['Work/Meeting.note', 'Journal.note']);
    expect(await session.exportChanged()).toMatchObject({exported: 0, total: 0});
  });
});

describe('browsing and reading', () => {
  async function withVault() {
    const env = await ready();
    const fs = env.device.fs;
    fs.seed(VAULT + '/Welcome.md', '# Welcome\n\n- [ ] try the reader\n- [x] install\n');
    fs.seed(VAULT + '/Projects/Plan.md', 'See [[Welcome]].\n');
    fs.seed(VAULT + '/Projects/diagram.png', 'png');
    fs.seed(VAULT + '/Books/Novel.epub', 'epub');
    fs.seed(VAULT + '/archive.zip', 'zip');
    fs.seed(VAULT + '/.obsidian/app.json', '{}');
    fs.seed(VAULT + '/.trash/old.md', 'old');
    fs.seed(VAULT + '/draft.md.obtmp', 'partial');
    return env;
  }

  it('lists folders first and hides internals', async () => {
    const {session} = await withVault();
    expect((await session.listFolder('')).map(e => e.name + ':' + e.kind)).toEqual([
      'Books:folder',
      'Projects:folder',
      'archive.zip:other',
      'Welcome.md:note',
    ]);
    expect((await session.listFolder('Projects')).map(e => e.path + ':' + e.kind)).toEqual([
      'Projects/diagram.png:image',
      'Projects/Plan.md:note',
    ]);
    expect(await session.listFolder('Missing')).toEqual([]);
    expect(entryKind('Book.PDF', false)).toBe('document');
    expect(opensNatively('a/b/Journal.note')).toBe(true);
    expect(opensNatively('notes.md')).toBe(false);
  });

  it('resolves links and finds notes by name', async () => {
    const {session} = await withVault();
    const index = await session.vaultIndex();
    expect(index.resolve('Welcome', 'Projects/Plan.md')).toBe('Welcome.md');
    expect(index.has('.trash/old.md')).toBe(false);
    expect(await session.search('plan')).toEqual(['Projects/Plan.md']);
    expect(await session.search('proj')).toEqual(['Projects/Plan.md', 'Projects/diagram.png']);
    expect(await session.search('  ')).toEqual([]);
    expect(await session.search('nothing like this')).toEqual([]);
    // New files show up after something changed the vault.
    await session.capture('hello');
    expect(await session.search('inbox')).toEqual(['Inbox.md']);
  });

  it('ticks a task and saves the note so the change syncs', async () => {
    const {device, session} = await withVault();
    await session.sync();
    const before = await session.readNote('Welcome.md');
    const after = await session.toggleTask('Welcome.md', 2, before);
    expect(after).toBe('# Welcome\n\n- [x] try the reader\n- [x] install\n');
    expect(device.fs.text(VAULT + '/Welcome.md')).toBe(after);
    const result = await session.sync();
    expect(result.counts.uploaded).toBe(1);
    expect(device.remote.text('Welcome.md')).toBe(after);
    // Unticking straight away (same size, same second) is still noticed.
    const back = await session.toggleTask('Welcome.md', 2, after as string);
    expect(back).toBe(before);
    expect((await session.sync()).counts.uploaded).toBe(1);
    expect(device.remote.text('Welcome.md')).toBe(before);
  });

  it('refuses to tick when the note changed underneath', async () => {
    const {device, session} = await withVault();
    const shown = await session.readNote('Welcome.md');
    device.fs.seed(VAULT + '/Welcome.md', '# Welcome\n\nrewritten by a sync\n- [ ] try the reader\n');
    expect(await session.toggleTask('Welcome.md', 2, shown)).toBeNull();
    expect(device.fs.text(VAULT + '/Welcome.md')).toContain('rewritten by a sync');
    expect(await session.toggleTask('Welcome.md', 0, await session.readNote('Welcome.md'))).toBeNull();
  });
});

describe('the log', () => {
  it('never contains credentials', () => {
    expect(scrub('GET https://me:hunter2@cloud.example.com/dav failed')).toBe(
      'GET https://cloud.example.com/dav failed',
    );
    expect(scrub('token ghp_abcdefghijklmnop1234 rejected')).toBe('token ghp_\u2026 rejected');
    expect(scrub('github_pat_11ABCDEFG0123456789_abcdef')).toBe('github_pat_\u2026');
    expect(scrub('Authorization: Bearer abcdef123456789')).toBe('Authorization: Bearer \u2026');
    expect(scrub('Authorization: Basic b2JzaWRpYW46aHVudGVyMg==')).toBe('Authorization: Basic \u2026');
    expect(scrub('nothing secret here')).toBe('nothing secret here');
  });

  it('hides the stored password and token even when a server repeats them', async () => {
    const device = new FakeDevice();
    const session = new Session(device);
    await session.load();
    await session.saveSecrets({webdavPassword: 'correct horse', githubToken: 'plain-token-value'});
    session.log.error('Server said: login "me" with "correct horse" was refused (plain-token-value)');
    expect(session.log.all().join('\n')).not.toContain('correct horse');
    expect(session.log.all().join('\n')).not.toContain('plain-token-value');
    expect(session.log.all().join('\n')).toContain('Server said: login "me" with "\u2026" was refused');

    // After a restart the stored values are known again.
    const again = new Session(device);
    await again.load();
    again.log.warn('still correct horse');
    expect(again.log.all().join('\n')).not.toContain('correct horse');
  });

  it('records what the storage check at start-up found, and nothing when all is well', async () => {
    const device = new FakeDevice() as FakeDevice & {checkStorage?: () => Promise<string>};
    const quiet = new Session(device);
    device.checkStorage = async () => '';
    await quiet.load();
    expect(quiet.log.all()).toEqual([]);

    device.checkStorage = async () => 'Storage check: this device does not handle "#" in file names as expected.';
    const warned = new Session(device);
    await warned.load();
    expect(warned.log.all()).toEqual([
      '2026-12-24 09:05:00 warn  Storage check: this device does not handle "#" in file names as expected.',
    ]);

    // A check that breaks does not stop the plugin from starting.
    device.checkStorage = async () => {
      throw new Error('no such folder');
    };
    const broken = new Session(device);
    await broken.load();
    expect(broken.log.all().pop()).toBe('2026-12-24 09:05:00 warn  Storage check failed: no such folder');
  });

  it('is kept on the device and trimmed', async () => {
    const device = new FakeDevice();
    const session = new Session(device);
    await session.load();
    for (let i = 0; i < 450; i++) {
      session.log.info('line ' + i);
    }
    session.log.error('multi\n  line message');
    await session.log.flush();
    const text = device.fs.text(DATA + '/log.txt') as string;
    const lines = text.trim().split('\n');
    expect(lines).toHaveLength(400);
    expect(lines[399]).toBe('2026-12-24 09:05:00 ERROR multi line message');
    const again = new Session(device);
    await again.load();
    expect(again.log.all()).toHaveLength(400);
    await again.log.clear();
    expect(device.fs.text(DATA + '/log.txt')).toBe('\n');
  });
});
