import {DEFAULT_FILTERS, PathFilter} from '../../src/core/filters';
import {VaultLocalStore} from '../../src/core/fs';
import {runSync, type SyncOptions} from '../../src/core/sync/engine';
import {SyncError, type SyncResult} from '../../src/core/sync/types';
import {MemoryFs} from '../../src/dev/memoryFs';
import {MemoryRemote, MemoryStateStore} from '../../src/dev/memoryRemote';

const NOW = new Date(2026, 11, 24, 15, 30);
const COPY = ' (conflict Supernote 2026-12-24 1530)';

function setup(git: boolean, filters = DEFAULT_FILTERS) {
  const fs = new MemoryFs();
  const local = new VaultLocalStore(fs, '/vault', () => NOW);
  const remote = new MemoryRemote({git});
  const stateStore = new MemoryStateStore();
  const filter = new PathFilter(filters);
  const sync = (over: Partial<SyncOptions> = {}): Promise<SyncResult> =>
    runSync(
      {local, remote, stateStore, filter, localId: '/vault'},
      {
        direction: 'both',
        conflictPolicy: 'keep-both',
        massDelete: 'hold',
        maxFileSize: 1_000_000,
        deviceName: 'Supernote',
        now: () => NOW,
        ...over,
      },
    );
  /** Device files that take part in sync (everything except the trash). */
  const deviceFiles = () => fs.tree('/vault').filter(p => !p.startsWith('.trash/'));
  const mutatingOps = () => remote.ops.filter(op => !op.startsWith('list') && !op.startsWith('download'));
  return {fs, local, remote, stateStore, sync, deviceFiles, mutatingOps};
}

async function expectSettled(ctx: ReturnType<typeof setup>): Promise<void> {
  ctx.remote.ops.length = 0;
  ctx.fs.log.length = 0;
  const again = await ctx.sync();
  expect(again.status).toBe('ok');
  expect(again.counts).toMatchObject({
    downloaded: 0,
    uploaded: 0,
    deletedLocal: 0,
    deletedRemote: 0,
    conflicts: 0,
  });
  expect(ctx.remote.ops.filter(op => op !== 'list')).toEqual([]);
  expect(ctx.fs.log).toEqual([]);
  expect(ctx.deviceFiles()).toEqual(ctx.remote.paths());
  for (const path of ctx.remote.paths()) {
    expect(ctx.fs.text('/vault/' + path)).toBe(ctx.remote.text(path));
  }
}

describe.each([
  ['a WebDAV-like remote', false],
  ['a Git-like remote', true],
])('sync with %s', (_name, git) => {
  it('downloads a vault to an empty device, then has nothing left to do', async () => {
    const ctx = setup(git);
    ctx.remote.put('Welcome.md', '# hi');
    ctx.remote.put('Projects/Plan.md', 'plan');
    ctx.remote.put('Attachments/pic.png', 'not really a png');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts.downloaded).toBe(3);
    expect(ctx.fs.text('/vault/Projects/Plan.md')).toBe('plan');
    expect(ctx.mutatingOps()).toEqual([]);
    await expectSettled(ctx);
  });

  it('uploads device notes to an empty vault', async () => {
    const ctx = setup(git);
    ctx.fs.seed('/vault/Supernote/Meeting.md', 'notes');
    ctx.fs.seed('/vault/Inbox.md', '- idea');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts.uploaded).toBe(2);
    expect(ctx.remote.text('Supernote/Meeting.md')).toBe('notes');
    if (git) {
      expect(ctx.remote.commits).toEqual(['Sync from Supernote: 2 updated']);
    }
    await expectSettled(ctx);
  });

  it('adopts identical files that exist on both sides without a history', async () => {
    const ctx = setup(git);
    ctx.fs.seed('/vault/Same.md', 'identical');
    ctx.remote.put('Same.md', 'identical');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts).toMatchObject({conflicts: 0, uploaded: 0, downloaded: 0, unchanged: 1});
    expect(ctx.mutatingOps()).toEqual([]);
    if (git) {
      // Compared by Git blob id: nothing is transferred at all.
      expect(ctx.remote.ops.filter(op => op.startsWith('download'))).toEqual([]);
    }
    await expectSettled(ctx);
  });

  it('keeps both versions when the same new file differs on each side', async () => {
    const ctx = setup(git);
    ctx.fs.seed('/vault/Idea.md', 'device version');
    ctx.remote.put('Idea.md', 'vault version');
    const result = await ctx.sync();
    expect(result.counts.conflicts).toBe(1);
    expect(result.conflicts).toEqual([{path: 'Idea.md', copy: 'Idea' + COPY + '.md', resolution: 'kept-both'}]);
    expect(ctx.fs.text('/vault/Idea.md')).toBe('vault version');
    expect(ctx.fs.text('/vault/Idea' + COPY + '.md')).toBe('device version');
    expect(ctx.remote.text('Idea.md')).toBe('vault version');
    expect(ctx.remote.text('Idea' + COPY + '.md')).toBe('device version');
    await expectSettled(ctx);
  });

  it('carries edits in both directions', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a1');
    ctx.remote.put('b.md', 'b1');
    await ctx.sync();

    ctx.fs.seed('/vault/a.md', 'a2 from device');
    ctx.remote.put('b.md', 'b2 from vault');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts).toMatchObject({uploaded: 1, downloaded: 1, conflicts: 0});
    expect(ctx.remote.text('a.md')).toBe('a2 from device');
    expect(ctx.fs.text('/vault/b.md')).toBe('b2 from vault');
    await expectSettled(ctx);
  });

  it('carries deletions in both directions, keeping device files in the trash', async () => {
    const ctx = setup(git);
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) {
      ctx.remote.put(name + '.md', name);
    }
    ctx.remote.put('Folder/only.md', 'only');
    await ctx.sync();

    ctx.fs.deleteSync('/vault/a.md');
    ctx.remote.del('Folder/only.md');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts).toMatchObject({deletedLocal: 1, deletedRemote: 1});
    expect(ctx.remote.has('a.md')).toBe(false);
    expect(ctx.fs.has('/vault/Folder/only.md')).toBe(false);
    expect(ctx.fs.text('/vault/.trash/Folder/only.md')).toBe('only');
    // The emptied folder is tidied away.
    expect(await ctx.fs.stat('/vault/Folder')).toBeNull();
    await expectSettled(ctx);
  });

  it('lets an edit win over a deletion, whichever side made which', async () => {
    const ctx = setup(git);
    ctx.remote.put('x.md', 'x1');
    ctx.remote.put('y.md', 'y1');
    ctx.remote.put('keep.md', 'k');
    await ctx.sync();

    ctx.fs.seed('/vault/x.md', 'x2 edited on device');
    ctx.remote.del('x.md');
    ctx.fs.deleteSync('/vault/y.md');
    ctx.remote.put('y.md', 'y2 edited in vault');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(ctx.remote.text('x.md')).toBe('x2 edited on device');
    expect(ctx.fs.text('/vault/y.md')).toBe('y2 edited in vault');
    expect(result.counts).toMatchObject({deletedLocal: 0, deletedRemote: 0});
    await expectSettled(ctx);
  });

  it('keeps both versions when both sides edited a note', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'original');
    await ctx.sync();
    ctx.fs.seed('/vault/Note.md', 'device edit');
    ctx.remote.put('Note.md', 'vault edit');
    const result = await ctx.sync();
    expect(result.counts.conflicts).toBe(1);
    expect(ctx.fs.text('/vault/Note.md')).toBe('vault edit');
    expect(ctx.remote.text('Note' + COPY + '.md')).toBe('device edit');
    await expectSettled(ctx);
  });

  it('can let the device win a conflict', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'original');
    await ctx.sync();
    ctx.fs.seed('/vault/Note.md', 'device edit');
    ctx.remote.put('Note.md', 'vault edit');
    const result = await ctx.sync({conflictPolicy: 'prefer-local'});
    expect(result.conflicts).toEqual([{path: 'Note.md', resolution: 'kept-device'}]);
    expect(ctx.remote.text('Note.md')).toBe('device edit');
    expect(ctx.fs.text('/vault/Note.md')).toBe('device edit');
    await expectSettled(ctx);
  });

  it('can let the vault win a conflict, keeping the device version in the trash', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'original');
    await ctx.sync();
    ctx.fs.seed('/vault/Note.md', 'device edit');
    ctx.remote.put('Note.md', 'vault edit');
    const result = await ctx.sync({conflictPolicy: 'prefer-remote'});
    expect(result.conflicts).toEqual([{path: 'Note.md', resolution: 'kept-vault'}]);
    expect(ctx.fs.text('/vault/Note.md')).toBe('vault edit');
    expect(ctx.fs.text('/vault/.trash/Note.md')).toBe('device edit');
    await expectSettled(ctx);
  });

  it('sees no conflict when both sides made the same edit', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'original');
    await ctx.sync();
    ctx.fs.seed('/vault/Note.md', 'same edit');
    ctx.remote.put('Note.md', 'same edit');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts).toMatchObject({conflicts: 0, uploaded: 0, downloaded: 0});
    expect(ctx.mutatingOps()).toEqual([]);
    await expectSettled(ctx);
  });

  it('does not re-upload a file whose timestamp changed but content did not', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'content');
    await ctx.sync();
    ctx.remote.ops.length = 0;
    await ctx.fs.setMtime('/vault/Note.md', Date.UTC(2030, 0, 1));
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts.uploaded).toBe(0);
    expect(ctx.mutatingOps()).toEqual([]);
    // The new timestamp is remembered, so the file is not even read next time.
    ctx.fs.failOn = op => (op === 'read' ? new Error('should not be read') : null);
    await expectSettled(ctx);
  });

  it('survives a touched file meeting a vault edit without inventing a conflict', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'content');
    await ctx.sync();
    await ctx.fs.setMtime('/vault/Note.md', Date.UTC(2030, 0, 1));
    ctx.remote.put('Note.md', 'vault edit');
    const result = await ctx.sync();
    expect(result.counts.conflicts).toBe(0);
    expect(ctx.fs.text('/vault/Note.md')).toBe('vault edit');
    await expectSettled(ctx);
  });

  it('continues after an interrupted first sync without duplicating anything', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 30; i++) {
      ctx.remote.put('n' + String(i).padStart(2, '0') + '.md', 'note ' + i);
    }
    let downloads = 0;
    ctx.remote.failOn = op => {
      if (op === 'download' && ++downloads > 12) {
        return new SyncError('network', 'connection reset');
      }
      return null;
    };
    const first = await ctx.sync();
    expect(first.status).toBe('failed');
    expect(first.message).toMatch(/Connection lost/);
    const partial = ctx.deviceFiles().length;
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(30);

    ctx.remote.failOn = null;
    const second = await ctx.sync();
    expect(second.status).toBe('ok');
    expect(second.counts.conflicts).toBe(0);
    expect(second.counts.downloaded).toBe(30 - partial);
    await expectSettled(ctx);
  });

  it('resumes cleanly even if the saved progress was lost', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 12; i++) {
      ctx.remote.put('n' + i + '.md', 'note ' + i);
    }
    await ctx.sync();
    ctx.stateStore.state = null; // e.g. the state file was deleted
    const again = await ctx.sync();
    expect(again.status).toBe('ok');
    expect(again.counts).toMatchObject({conflicts: 0, uploaded: 0, downloaded: 0, deletedRemote: 0});
    expect(ctx.mutatingOps()).toEqual([]);
    await expectSettled(ctx);
  });

  it('stops when asked and picks up later', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 20; i++) {
      ctx.remote.put('n' + i + '.md', 'note ' + i);
    }
    const cancel = {cancelled: false};
    let seen = 0;
    const result = await ctx.sync({
      cancel,
      onProgress: p => {
        if (p.phase === 'downloading' && ++seen > 8) {
          cancel.cancelled = true;
        }
      },
    });
    expect(result.status).toBe('cancelled');
    expect(ctx.deviceFiles().length).toBeLessThan(20);
    const later = await ctx.sync();
    expect(later.status).toBe('ok');
    await expectSettled(ctx);
  });

  it('reports a file that fails and still syncs the rest', async () => {
    const ctx = setup(git);
    ctx.remote.put('good.md', 'good');
    ctx.remote.put('bad.md', 'bad');
    ctx.remote.failOn = (op, path) => (op === 'download' && path === 'bad.md' ? new Error('server hiccup') : null);
    const result = await ctx.sync();
    expect(result.status).toBe('partial');
    expect(result.errors).toEqual([{path: 'bad.md', message: 'server hiccup'}]);
    expect(ctx.fs.text('/vault/good.md')).toBe('good');
    ctx.remote.failOn = null;
    expect((await ctx.sync()).status).toBe('ok');
    await expectSettled(ctx);
  });

  it('stops at once when the server rejects the credentials', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 10; i++) {
      ctx.remote.put('n' + i + '.md', 'x');
    }
    ctx.remote.failOn = op =>
      op === 'download' ? new SyncError('auth', 'rejected the sign-in details', {fatal: true}) : null;
    const result = await ctx.sync();
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(/sign-in/);
    expect(ctx.remote.ops.filter(op => op.startsWith('download')).length).toBeLessThanOrEqual(3);
  });

  it('refuses to mirror a wiped device into the vault', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 30; i++) {
      ctx.remote.put('n' + i + '.md', 'note ' + i);
    }
    await ctx.sync();
    for (const path of ctx.deviceFiles()) {
      ctx.fs.deleteSync('/vault/' + path);
    }
    const held = await ctx.sync();
    expect(held.status).toBe('partial');
    expect(held.held.remote).toBe(30);
    expect(ctx.remote.paths()).toHaveLength(30);
    expect(ctx.mutatingOps()).toEqual([]);

    const restored = await ctx.sync({massDelete: 'restore'});
    expect(restored.status).toBe('ok');
    expect(restored.counts.downloaded).toBe(30);
    await expectSettled(ctx);
  });

  it('refuses to empty the device when the vault looks empty, unless confirmed', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 30; i++) {
      ctx.fs.seed('/vault/n' + i + '.md', 'note ' + i);
    }
    await ctx.sync();
    for (const path of ctx.remote.paths()) {
      ctx.remote.del(path);
    }
    const held = await ctx.sync();
    expect(held.held.local).toBe(30);
    expect(ctx.deviceFiles()).toHaveLength(30);

    const applied = await ctx.sync({massDelete: 'apply'});
    expect(applied.counts.deletedLocal).toBe(30);
    expect(ctx.deviceFiles()).toHaveLength(0);
    expect(ctx.fs.tree('/vault/.trash')).toHaveLength(30);
    await expectSettled(ctx);
  });

  it('never writes to the vault in pull-only mode', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a1');
    ctx.remote.put('b.md', 'b1');
    ctx.remote.put('c.md', 'c1');
    await ctx.sync({direction: 'pull'});

    ctx.fs.seed('/vault/a.md', 'a edited on device');
    ctx.fs.seed('/vault/new-on-device.md', 'new');
    ctx.fs.deleteSync('/vault/b.md');
    ctx.fs.seed('/vault/c.md', 'c device');
    ctx.remote.put('c.md', 'c vault');
    ctx.remote.put('d.md', 'd1');
    ctx.remote.ops.length = 0;
    const result = await ctx.sync({direction: 'pull'});
    expect(ctx.mutatingOps()).toEqual([]);
    expect(result.pendingLocal).toBe(2);
    expect(ctx.fs.text('/vault/a.md')).toBe('a edited on device');
    expect(ctx.fs.text('/vault/b.md')).toBe('b1'); // mirrored back
    expect(ctx.fs.text('/vault/c.md')).toBe('c vault');
    expect(ctx.fs.text('/vault/c' + COPY + '.md')).toBe('c device');
    expect(ctx.fs.text('/vault/d.md')).toBe('d1');
    expect(ctx.remote.text('a.md')).toBe('a1');
    expect(ctx.remote.has('new-on-device.md')).toBe(false);

    // Switching to two-way later sends the pending device changes.
    const both = await ctx.sync();
    expect(both.status).toBe('ok');
    expect(ctx.remote.text('a.md')).toBe('a edited on device');
    expect(ctx.remote.text('new-on-device.md')).toBe('new');
    await expectSettled(ctx);
  });

  it('changes nothing in a dry run', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a');
    ctx.fs.seed('/vault/b.md', 'b');
    const result = await ctx.sync({dryRun: true});
    expect(result.dryRun).toBe(true);
    expect(result.counts).toMatchObject({downloaded: 1, uploaded: 1});
    expect(ctx.deviceFiles()).toEqual(['b.md']);
    expect(ctx.remote.paths()).toEqual(['a.md']);
    expect(ctx.stateStore.saves).toBe(0);
    expect(ctx.fs.log).toEqual([]);
  });

  it('leaves excluded files alone on both sides', async () => {
    const ctx = setup(git);
    ctx.remote.put('.obsidian/app.json', '{}');
    ctx.remote.put('.git-keep/.gitkeep', '');
    ctx.remote.put('Note.md', 'n');
    ctx.fs.seed('/vault/.trash/old.md', 'old');
    ctx.fs.seed('/vault/.hidden/x.md', 'x');
    ctx.fs.seed('/vault/Draft.md.obtmp', 'partial write');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(ctx.fs.has('/vault/.obsidian/app.json')).toBe(false);
    expect(ctx.remote.has('.trash/old.md')).toBe(false);
    expect(ctx.remote.has('.hidden/x.md')).toBe(false);
    expect(ctx.remote.has('Draft.md.obtmp')).toBe(false);
    expect(ctx.remote.has('.obsidian/app.json')).toBe(true);
    expect(ctx.fs.text('/vault/Note.md')).toBe('n');
  });

  it('does not treat files as deleted when a filter starts hiding them', async () => {
    const ctx = setup(git);
    ctx.remote.put('Archive/old.md', 'old');
    ctx.remote.put('Note.md', 'n');
    await ctx.sync();
    const narrowed = setup(git, {...DEFAULT_FILTERS, exclude: ['Archive/']});
    // Same device, vault and state, new filter.
    const result = await runSync(
      {
        local: ctx.local,
        remote: ctx.remote,
        stateStore: ctx.stateStore,
        filter: new PathFilter({...DEFAULT_FILTERS, exclude: ['Archive/']}),
        localId: '/vault',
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
    expect(narrowed).toBeDefined();
    expect(result.status).toBe('ok');
    expect(result.counts).toMatchObject({deletedLocal: 0, deletedRemote: 0});
    expect(ctx.remote.has('Archive/old.md')).toBe(true);
    expect(ctx.fs.has('/vault/Archive/old.md')).toBe(true);
  });

  it('starts from scratch, deleting nothing, when pointed at a different vault', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a');
    ctx.remote.put('b.md', 'b');
    await ctx.sync();

    const other = new MemoryRemote({git, id: 'memory:another-vault'});
    other.put('z.md', 'z');
    const result = await runSync(
      {
        local: ctx.local,
        remote: other,
        stateStore: ctx.stateStore,
        filter: new PathFilter(DEFAULT_FILTERS),
        localId: '/vault',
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
    expect(result.status).toBe('ok');
    expect(result.counts).toMatchObject({deletedLocal: 0, deletedRemote: 0, uploaded: 2, downloaded: 1});
    expect(other.paths()).toEqual(['a.md', 'b.md', 'z.md']);
    expect(ctx.deviceFiles()).toEqual(['a.md', 'b.md', 'z.md']);
  });

  it('skips files over the size limit and says so', async () => {
    const ctx = setup(git);
    ctx.remote.put('big.bin', 'x'.repeat(5000));
    ctx.fs.seed('/vault/large.bin', 'y'.repeat(5000));
    ctx.remote.put('small.md', 's');
    const result = await ctx.sync({maxFileSize: 1000});
    expect(result.status).toBe('partial');
    expect(result.skipped.map(s => s.path).sort()).toEqual(['big.bin', 'large.bin']);
    expect(ctx.fs.has('/vault/big.bin')).toBe(false);
    expect(ctx.remote.has('large.bin')).toBe(false);
    expect(ctx.fs.text('/vault/small.md')).toBe('s');
  });

  it('never writes outside the vault folder', async () => {
    for (const filters of [DEFAULT_FILTERS, {...DEFAULT_FILTERS, excludeHidden: false}]) {
      const ctx = setup(git, filters);
      ctx.remote.put('../escape.md', 'evil');
      ctx.remote.put('a/../../escape2.md', 'evil');
      ctx.remote.put('ok.md', 'fine');
      const result = await ctx.sync();
      expect(ctx.fs.tree('/')).toEqual(['vault/ok.md']);
      if (!filters.excludeHidden) {
        // When they get as far as the plan they are reported, not hidden.
        expect(result.status).toBe('partial');
        expect(result.skipped.map(s => s.message)).toEqual([
          'Name cannot be used on this device',
          'Name cannot be used on this device',
        ]);
      }
    }
  });

  it('aborts without touching anything when the vault cannot be listed', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a');
    await ctx.sync();
    ctx.fs.seed('/vault/new.md', 'new');
    ctx.remote.listError = new SyncError('network', 'No connection to the server');
    ctx.remote.ops.length = 0;
    ctx.fs.log.length = 0;
    const result = await ctx.sync();
    expect(result.status).toBe('failed');
    expect(result.message).toBe('No connection to the server');
    expect(ctx.mutatingOps()).toEqual([]);
    expect(ctx.fs.log).toEqual([]);
  });

  it('aborts without touching anything when the device folder cannot be read', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a');
    ctx.remote.put('Folder/b.md', 'b');
    await ctx.sync();
    ctx.fs.failOn = (op, path) => (op === 'readDir' && path.endsWith('/Folder') ? new Error('I/O error') : null);
    ctx.remote.ops.length = 0;
    const result = await ctx.sync();
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(/Cannot read the vault folder/);
    expect(ctx.mutatingOps()).toEqual([]);
    expect(ctx.remote.has('Folder/b.md')).toBe(true);
  });

  it('leaves a device file alone if it changes while the sync is running', async () => {
    const ctx = setup(git);
    ctx.remote.put('a.md', 'a1');
    await ctx.sync();
    ctx.remote.put('a.md', 'a2 from vault');
    // The user edits the note between listing and download.
    const realStat = ctx.fs.stat.bind(ctx.fs);
    let edited = false;
    ctx.fs.stat = async (path: string) => {
      if (!edited && path === '/vault/a.md' && ctx.remote.ops.indexOf('list') !== -1) {
        edited = true;
        ctx.fs.seed('/vault/a.md', 'edited meanwhile');
      }
      return realStat(path);
    };
    ctx.remote.ops.length = 0;
    const result = await ctx.sync();
    expect(result.skipped).toHaveLength(1);
    expect(ctx.fs.text('/vault/a.md')).toBe('edited meanwhile');
    // The next sync sees a genuine conflict and keeps both.
    ctx.fs.stat = realStat;
    const next = await ctx.sync();
    expect(next.counts.conflicts).toBe(1);
    await expectSettled(ctx);
  });

  it('handles a vault note that collides with another only by letter case', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'first');
    ctx.remote.put('note.md', 'second');
    const result = await ctx.sync();
    expect(result.status).toBe('partial');
    expect(ctx.deviceFiles()).toEqual(['Note.md']);
    expect(ctx.fs.text('/vault/Note.md')).toBe('first');
    // Neither vault file is deleted or overwritten because of the collision.
    await ctx.sync();
    expect(ctx.remote.text('Note.md')).toBe('first');
    expect(ctx.remote.text('note.md')).toBe('second');
  });

  it('never saves a download that arrived incomplete', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'the whole note, every word of it');
    ctx.remote.put('Other.md', 'fine');
    // The connection drops part of the way through one file.
    ctx.remote.tamper = (path, base64) => (path === 'Note.md' ? base64.slice(0, 8) : base64);
    const first = await ctx.sync();
    expect(first.status).toBe('partial');
    expect(ctx.fs.has('/vault/Note.md')).toBe(false);
    expect(ctx.fs.text('/vault/Other.md')).toBe('fine');

    ctx.remote.tamper = null;
    const second = await ctx.sync();
    expect(second.status).toBe('ok');
    expect(ctx.fs.text('/vault/Note.md')).toBe('the whole note, every word of it');
    await expectSettled(ctx);
  });

  it('keeps the device copy when an update arrives incomplete', async () => {
    const ctx = setup(git);
    ctx.remote.put('Note.md', 'version one');
    await ctx.sync();
    ctx.remote.put('Note.md', 'version two, quite a bit longer');
    ctx.remote.tamper = (_path, base64) => base64.slice(0, 8);
    const result = await ctx.sync();
    expect(result.status).toBe('partial');
    expect(ctx.fs.text('/vault/Note.md')).toBe('version one');
    ctx.remote.tamper = null;
    await ctx.sync();
    expect(ctx.fs.text('/vault/Note.md')).toBe('version two, quite a bit longer');
    await expectSettled(ctx);
  });

  it('saves progress regularly during a long sync', async () => {
    const ctx = setup(git);
    for (let i = 0; i < 130; i++) {
      ctx.remote.put('n' + i + '.md', 'note ' + i);
    }
    await ctx.sync();
    expect(ctx.stateStore.saves).toBeGreaterThanOrEqual(3);
  });
});

describe('sync with a remote that only reports ETags', () => {
  it('does not rewrite a note whose revision changed but content did not', async () => {
    const ctx = setup(false);
    ctx.remote.put('Note.md', 'content');
    await ctx.sync();
    ctx.remote.touchRev('Note.md');
    ctx.fs.log.length = 0;
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts.downloaded).toBe(0);
    expect(ctx.fs.log).toEqual([]);
    await expectSettled(ctx);
  });

  it('adopts files copied by hand when size and time match, without downloading', async () => {
    const ctx = setup(false);
    const when = Date.UTC(2026, 3, 1, 12, 0, 0);
    ctx.fs.seed('/vault/Copied.md', 'same bytes', when + 900);
    ctx.remote.put('Copied.md', 'same bytes', when);
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(ctx.remote.ops.filter(op => op.startsWith('download'))).toEqual([]);
    await expectSettled(ctx);
  });

  it('uploads device edits when the vault revision moved without a content change', async () => {
    const ctx = setup(false);
    ctx.remote.put('Note.md', 'content');
    await ctx.sync();
    ctx.remote.touchRev('Note.md');
    ctx.fs.seed('/vault/Note.md', 'device edit');
    const result = await ctx.sync();
    expect(result.counts.conflicts).toBe(0);
    expect(ctx.remote.text('Note.md')).toBe('device edit');
    await expectSettled(ctx);
  });
});

describe('sync with a remote that publishes in batches', () => {
  it('publishes one commit per sync and remembers nothing before it lands', async () => {
    const ctx = setup(true);
    ctx.fs.seed('/vault/a.md', 'a');
    ctx.fs.seed('/vault/b.md', 'b');
    ctx.remote.failOn = op => (op === 'commit' ? new SyncError('network', 'offline') : null);
    const failed = await ctx.sync();
    expect(failed.status).toBe('failed');
    expect(failed.message).toBe('Could not publish the changes: offline');
    expect(failed.counts.uploaded).toBe(0);
    expect(ctx.remote.paths()).toEqual([]);

    ctx.remote.failOn = null;
    const ok = await ctx.sync();
    expect(ok.status).toBe('ok');
    expect(ok.counts.uploaded).toBe(2);
    expect(ctx.remote.commits).toHaveLength(1);
    await expectSettled(ctx);
  });

  it('splits a very large upload into several commits', async () => {
    const ctx = setup(true);
    for (let i = 0; i < 25; i++) {
      ctx.fs.seed('/vault/n' + i + '.md', 'note ' + i);
    }
    const result = await ctx.sync({commitEvery: 10});
    expect(result.status).toBe('ok');
    expect(ctx.remote.commits).toHaveLength(3);
    await expectSettled(ctx);
  });

  it('turns a change that lost a race into a conflict on the next sync', async () => {
    const ctx = setup(true);
    ctx.remote.put('a.md', 'a1');
    ctx.remote.put('b.md', 'b1');
    await ctx.sync();
    ctx.fs.seed('/vault/a.md', 'a device');
    ctx.fs.seed('/vault/b.md', 'b device');
    // While this sync runs, another computer pushes a different a.md.
    ctx.remote.dropOnCommit = ['a.md'];
    const first = await ctx.sync();
    expect(first.status).toBe('partial');
    expect(ctx.remote.text('b.md')).toBe('b device');
    expect(ctx.remote.text('a.md')).toBe('a1');
    ctx.remote.put('a.md', 'a from the other computer');

    const second = await ctx.sync();
    expect(second.counts.conflicts).toBe(1);
    expect(ctx.fs.text('/vault/a.md')).toBe('a from the other computer');
    expect(ctx.remote.text('a' + COPY + '.md')).toBe('a device');
    await expectSettled(ctx);
  });

  it('mentions deletions in the commit message', async () => {
    const ctx = setup(true);
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      ctx.remote.put(name + '.md', name);
    }
    await ctx.sync();
    ctx.fs.deleteSync('/vault/a.md');
    ctx.fs.seed('/vault/b.md', 'b2');
    await ctx.sync();
    expect(ctx.remote.commits).toEqual(['Sync from Supernote: 1 updated, 1 deleted']);
  });
});

describe('sync on a device whose storage ignores letter case', () => {
  it('follows a case-only rename made in the vault without losing the note', async () => {
    const ctx = setup(false);
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      ctx.remote.put(name + '.md', name);
    }
    ctx.remote.put('meeting notes.md', 'minutes');
    await ctx.sync();
    ctx.remote.del('meeting notes.md');
    ctx.remote.put('Meeting Notes.md', 'minutes');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(ctx.fs.text('/vault/Meeting Notes.md')).toBe('minutes');
    expect(ctx.remote.paths()).toContain('Meeting Notes.md');
    expect(result.counts.deletedRemote).toBe(0);
  });
});

/** Small deterministic random generator, so failures are reproducible. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.each([
  ['WebDAV-like', false],
  ['Git-like', true],
])('random edits on both sides (%s remote)', (_name, git) => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('converges and loses nothing (seed %i)', async seed => {
    const ctx = setup(git);
    const random = prng(seed * 7919);
    const names = Array.from({length: 14}, (_, i) => (i % 3 === 0 ? 'Dir/' : '') + 'note' + i + '.md');
    const pick = () => names[Math.floor(random() * names.length)];
    let version = 0;

    for (let round = 0; round < 25; round++) {
      // After the previous sync both sides were identical: this is the
      // common starting point the round's edits diverge from.
      const synced = new Map<string, string>();
      for (const path of ctx.remote.paths()) {
        synced.set(path, ctx.remote.text(path) as string);
      }

      for (let i = 0; i < 6; i++) {
        const path = pick();
        const roll = random();
        if (roll < 0.35) {
          ctx.fs.seed('/vault/' + path, 'device v' + ++version);
        } else if (roll < 0.7) {
          ctx.remote.put(path, 'vault v' + ++version);
        } else if (roll < 0.85) {
          ctx.fs.deleteSync('/vault/' + path);
        } else {
          ctx.remote.del(path);
        }
      }

      const deviceBefore = new Map<string, string | null>();
      const vaultBefore = new Map<string, string | null>();
      for (const path of names) {
        deviceBefore.set(path, ctx.fs.text('/vault/' + path));
        vaultBefore.set(path, ctx.remote.text(path));
      }

      const result = await ctx.sync({massDelete: 'apply'});
      expect(result.status).toBe('ok');
      expect(result.errors).toEqual([]);

      // Both sides hold the same files with the same content.
      expect(ctx.deviceFiles()).toEqual(ctx.remote.paths());
      const vaultTexts = new Set<string>();
      for (const path of ctx.remote.paths()) {
        expect(ctx.fs.text('/vault/' + path)).toBe(ctx.remote.text(path));
        vaultTexts.add(ctx.remote.text(path) as string);
      }

      // Nothing was silently lost: whatever either side wrote this round is
      // in the vault afterwards, at its own path or as a conflict copy.
      for (const path of names) {
        const device = deviceBefore.get(path);
        const vault = vaultBefore.get(path);
        if (device !== null && device !== undefined && device !== synced.get(path)) {
          expect(vaultTexts.has(device)).toBe(true);
        }
        if (vault !== null && vault !== undefined && vault !== synced.get(path)) {
          expect(vaultTexts.has(vault)).toBe(true);
        }
      }

      // A second sync has nothing to do.
      ctx.remote.ops.length = 0;
      const again = await ctx.sync({massDelete: 'apply'});
      expect(again.status).toBe('ok');
      expect(ctx.remote.ops.filter(op => op !== 'list')).toEqual([]);
    }
  });
});
