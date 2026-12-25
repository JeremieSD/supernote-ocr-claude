import {base64FromText, textFromBase64} from '../../src/core/bytes';
import {DEFAULT_FILTERS, PathFilter} from '../../src/core/filters';
import {VaultLocalStore} from '../../src/core/fs';
import {GitHubRemote, type GitHubConfig} from '../../src/core/remote/github';
import {gitBlobSha} from '../../src/core/sha1';
import {runSync, type SyncOptions} from '../../src/core/sync/engine';
import {MemoryFs} from '../../src/dev/memoryFs';
import {MemoryStateStore} from '../../src/dev/memoryRemote';
import {FakeGitHub} from '../helpers/fakeGitHub';

const NOW = new Date(2026, 11, 24, 15, 30);

function make(github: FakeGitHub, over: Partial<GitHubConfig> = {}) {
  const waits: number[] = [];
  const remote = new GitHubRemote(
    github,
    {owner: 'me', repo: 'vault', branch: '', subdir: '', token: 'good-token', apiBase: '', ...over},
    async ms => {
      waits.push(ms);
    },
    () => NOW.getTime(),
  );
  return {remote, waits};
}

describe('GitHubRemote', () => {
  let github: FakeGitHub;

  beforeEach(() => {
    github = new FakeGitHub();
  });

  it('lists every file of the default branch with its Git blob id', async () => {
    github.seed({'Welcome.md': '# hi', 'Projects/Plan & Budget.md': 'plan', 'Ünï/日本語.md': 'こんにちは'});
    const {remote} = make(github);
    const files = await remote.list();
    expect(files.map(f => f.path).sort()).toEqual(['Projects/Plan & Budget.md', 'Welcome.md', 'Ünï/日本語.md']);
    const welcome = files.find(f => f.path === 'Welcome.md')!;
    expect(welcome.size).toBe(4);
    // The id GitHub reports is the one the plugin computes for the same bytes.
    expect(welcome.rev).toBe(gitBlobSha(new Uint8Array(Buffer.from('# hi'))));
    expect(welcome.mode).toBe('100644');
  });

  it('uses the branch that was asked for', async () => {
    github.seed({'main.md': 'm'});
    github.seed({'notes.md': 'n'}, 'on a branch', 'notes/tablet');
    const {remote} = make(github, {branch: 'notes/tablet'});
    expect((await remote.list()).map(f => f.path)).toEqual(['notes.md']);
  });

  it('syncs only the vault folder when the vault is a subfolder of the repository', async () => {
    github.seed({'README.md': 'repo readme', 'vault/Note.md': 'n', 'vault/Sub/Deep.md': 'd', 'vaultish/x.md': 'x'});
    const {remote} = make(github, {subdir: '/vault/'});
    const files = await remote.list();
    expect(files.map(f => f.path).sort()).toEqual(['Note.md', 'Sub/Deep.md']);

    await remote.upload('New.md', base64FromText('new'), {});
    await remote.remove(files.find(f => f.path === 'Note.md')!);
    await remote.commit('Sync from Supernote');
    expect(github.files()).toEqual({
      'README.md': 'repo readme',
      'vault/New.md': 'new',
      'vault/Sub/Deep.md': 'd',
      'vaultish/x.md': 'x',
    });
  });

  it('walks folder by folder when the repository is too large for one listing', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) {
      files['Notes/n' + i + '.md'] = 'note ' + i;
    }
    files['.obsidian/plugins/big/main.js'] = 'x';
    files['Top.md'] = 't';
    github.seed(files);
    github.truncateAbove = 10;
    const {remote} = make(github);
    const filter = new PathFilter(DEFAULT_FILTERS);
    const listed = await remote.list({mayContain: dir => filter.mayContain(dir)});
    expect(listed).toHaveLength(31);
    // Excluded folders are not even opened.
    const treeRequests = github.requests.filter(r => r.includes('/git/trees/'));
    expect(treeRequests.length).toBe(3); // truncated attempt, root, Notes
  });

  it('refuses a folder that is too large to list at all', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) {
      files['n' + i + '.md'] = 'note ' + i;
    }
    github.seed(files);
    github.truncateAbove = 10;
    github.truncateFolderAbove = 10;
    await expect(make(github).remote.list()).rejects.toMatchObject({fatal: true});
  });

  it('downloads content exactly, including binary files', async () => {
    const bytes = Buffer.from(Array.from({length: 3000}, (_, i) => (i * 37 + 11) % 256));
    github.push(f => {
      f.set('pic.png', bytes);
      f.set('note.md', 'héllo wörld');
    });
    const {remote} = make(github);
    const files = await remote.list();
    const pic = await remote.download(files.find(f => f.path === 'pic.png')!);
    expect(Buffer.from(pic, 'base64').equals(bytes)).toBe(true);
    expect(textFromBase64(await remote.download(files.find(f => f.path === 'note.md')!))).toBe('héllo wörld');
  });

  it('publishes all changes of a sync as one commit', async () => {
    github.seed({'keep.md': 'k', 'edit.md': 'old', 'gone.md': 'g'});
    const {remote} = make(github);
    const files = await remote.list();
    const head = github.head();
    await remote.upload('edit.md', base64FromText('new'), {previous: files.find(f => f.path === 'edit.md')});
    await remote.upload('Folder/added.md', base64FromText('added'), {});
    await remote.remove(files.find(f => f.path === 'gone.md')!);
    // Nothing is visible until the commit.
    expect(github.head()).toBe(head);
    const result = await remote.commit('Sync from Supernote: 2 updated, 1 deleted');
    expect(result.dropped).toEqual([]);
    expect(github.files()).toEqual({'keep.md': 'k', 'edit.md': 'new', 'Folder/added.md': 'added'});
    expect(github.log()).toEqual(['Sync from Supernote: 2 updated, 1 deleted', 'Initial vault']);
    // History keeps the deleted and the overwritten note.
    expect(github.requests.filter(r => r.startsWith('PATCH '))).toHaveLength(1);
  });

  it('makes no commit when nothing actually changed', async () => {
    github.seed({'same.md': 'same'});
    const {remote} = make(github);
    const files = await remote.list();
    await remote.upload('same.md', base64FromText('same'), {previous: files[0]});
    await remote.remove({path: 'never-there.md', size: 0, rev: 'x'});
    await remote.commit('Sync from Supernote');
    expect(github.log()).toEqual(['Initial vault']);
  });

  it('keeps the executable bit, symlinks and submodules intact', async () => {
    github.push(f => {
      f.set('script.sh', '#!/bin/sh', '100755');
      f.set('note.md', 'n');
      f.symlink('link.md', 'note.md');
      f.submodule('theme', 'a'.repeat(40));
    });
    const {remote} = make(github);
    const files = await remote.list();
    // Neither the link nor the submodule is offered for syncing.
    expect(files.map(f => f.path).sort()).toEqual(['note.md', 'script.sh']);
    const script = files.find(f => f.path === 'script.sh')!;
    await remote.upload('script.sh', base64FromText('#!/bin/sh\necho hi'), {previous: script});
    await remote.commit('Sync from Supernote');
    expect(github.entry('script.sh')!.mode).toBe('100755');
    expect(github.entry('link.md')!.mode).toBe('120000');
    expect(github.entry('theme')!.type).toBe('commit');
  });

  it.each([409, 404] as const)('starts a vault in an empty repository (GitHub answering %i)', async status => {
    github.emptyStatus = status;
    const {remote} = make(github);
    expect(await remote.list()).toEqual([]);
    const first = await remote.upload('Inbox.md', base64FromText('- first'), {});
    expect(first.rev).toBe(gitBlobSha(new Uint8Array(Buffer.from('- first'))));
    await remote.upload('Supernote/Meeting.md', base64FromText('minutes'), {});
    await remote.commit('Sync from Supernote: 2 updated');
    expect(github.files()).toEqual({'Inbox.md': '- first', 'Supernote/Meeting.md': 'minutes'});
    expect(github.log()).toEqual(['Sync from Supernote: 2 updated', 'Start vault sync']);
  });

  it('rebuilds on top of a push that happened during the sync', async () => {
    github.seed({'a.md': 'a1', 'b.md': 'b1', 'c.md': 'c1', 'd.md': 'd1'});
    const {remote} = make(github);
    const files = await remote.list();
    const of = (path: string) => files.find(f => f.path === path)!;
    await remote.upload('a.md', base64FromText('a from device'), {previous: of('a.md')});
    await remote.upload('b.md', base64FromText('b from device'), {previous: of('b.md')});
    await remote.remove(of('c.md'));
    await remote.upload('new.md', base64FromText('new from device'), {});
    // Meanwhile the computer pushes: edits a.md and c.md, adds e.md.
    github.beforeRefUpdate = () => {
      github.push(f => {
        f.set('a.md', 'a from computer');
        f.set('c.md', 'c from computer');
        f.set('e.md', 'e from computer');
      }, 'Edit on the computer');
    };
    const result = await remote.commit('Sync from Supernote');
    // The device's changes to files the computer also touched are held back...
    expect(result.dropped.sort()).toEqual(['a.md', 'c.md']);
    // ...and nothing the computer pushed is overwritten or deleted.
    expect(github.files()).toEqual({
      'a.md': 'a from computer',
      'b.md': 'b from device',
      'c.md': 'c from computer',
      'd.md': 'd1',
      'e.md': 'e from computer',
      'new.md': 'new from device',
    });
    expect(github.log()).toEqual(['Sync from Supernote', 'Edit on the computer', 'Initial vault']);
  });

  it('gives up politely if the repository keeps changing', async () => {
    github.seed({'a.md': 'a1'});
    const {remote} = make(github);
    await remote.list();
    await remote.upload('new.md', base64FromText('n'), {});
    let pushes = 0;
    const keepPushing = () => {
      github.push(f => f.set('other' + ++pushes + '.md', 'x'));
      github.beforeRefUpdate = keepPushing;
    };
    github.beforeRefUpdate = keepPushing;
    await expect(remote.commit('Sync from Supernote')).rejects.toMatchObject({code: 'stale'});
    expect(github.files()['new.md']).toBeUndefined();
  });

  describe('problems', () => {
    it('explains a rejected token', async () => {
      github.seed({'a.md': 'a'});
      const {remote} = make(github, {token: 'expired'});
      expect(await remote.check()).toEqual({ok: false, message: 'GitHub rejected the access token'});
      await expect(remote.list()).rejects.toMatchObject({code: 'auth', fatal: true});
    });

    it('explains a repository it cannot see', async () => {
      github.hidden = true;
      const {remote} = make(github);
      expect((await remote.check()).message).toBe('Repository not found, or the token has no access to it');
      await expect(remote.list()).rejects.toMatchObject({code: 'not-found', fatal: true});
    });

    it('explains a branch that does not exist', async () => {
      github.seed({'a.md': 'a'});
      const {remote} = make(github, {branch: 'typo'});
      await expect(remote.list()).rejects.toThrow('Branch "typo" does not exist in the repository');
    });

    it('says when the token is read-only', async () => {
      github.seed({'a.md': 'a'});
      github.canPush = false;
      const {remote} = make(github);
      const check = await remote.check();
      expect(check.ok).toBe(true);
      expect(check.message).toMatch(/read-only/);
      await remote.list();
      await expect(remote.upload('b.md', base64FromText('b'), {})).rejects.toMatchObject({
        code: 'permission',
        fatal: true,
      });
    });

    it('rejects a repository name that is not one', () => {
      expect(() => make(github, {owner: 'me/vault', repo: ''})).toThrow(/owner and name/);
      expect(() => make(github, {apiBase: 'github.example.com/api/v3'})).toThrow(/must start with https/);
    });

    it('accepts a repository name pasted with .git and spaces', async () => {
      github.seed({'a.md': 'a'});
      const {remote} = make(github, {owner: ' me ', repo: 'vault.git '});
      expect((await remote.list()).map(f => f.path)).toEqual(['a.md']);
    });

    it('waits out a short rate limit and carries on', async () => {
      github.seed({'a.md': 'a'});
      let limited = 2;
      github.intercept = () =>
        limited-- > 0
          ? {status: 403, headers: {'retry-after': '7'}, text: '{"message":"secondary rate limit"}', base64: ''}
          : null;
      const {remote, waits} = make(github);
      expect((await remote.list()).map(f => f.path)).toEqual(['a.md']);
      expect(waits).toEqual([7000, 7000]);
    });

    it('stops with a clear time when the hourly limit is used up', async () => {
      github.seed({'a.md': 'a'});
      const reset = Math.floor(NOW.getTime() / 1000) + 25 * 60;
      github.intercept = () => ({
        status: 403,
        headers: {'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset)},
        text: '{"message":"API rate limit exceeded"}',
        base64: '',
      });
      const {remote, waits} = make(github);
      await expect(remote.list()).rejects.toMatchObject({
        code: 'rate-limit',
        fatal: true,
        message: 'GitHub is limiting requests. Sync again after 15:55.',
      });
      expect(waits).toEqual([]);
    });

    it('retries when GitHub has a hiccup', async () => {
      github.seed({'a.md': 'a'});
      let failures = 2;
      github.intercept = () => (failures-- > 0 ? {status: 502, headers: {}, text: 'Bad Gateway', base64: ''} : null);
      const {remote, waits} = make(github);
      expect(await remote.list()).toHaveLength(1);
      expect(waits).toEqual([1000, 2000]);
    });

    it("reports a persistent server error with GitHub's own explanation", async () => {
      github.seed({'a.md': 'a'});
      const {remote} = make(github);
      const files = await remote.list();
      github.intercept = (method, path) =>
        method === 'GET' && path.includes('/git/blobs/')
          ? {status: 500, headers: {}, text: '{"message":"Server Error"}', base64: ''}
          : null;
      await expect(remote.download(files[0])).rejects.toThrow('GitHub answered 500 for a.md (Server Error)');
    });

    it('never puts the token in its description or in an address', async () => {
      github.seed({'a.md': 'a'});
      const {remote} = make(github);
      await remote.list();
      expect(remote.id).not.toContain('good-token');
      expect(remote.label).toBe('me/vault');
      expect(github.requests.join('\n')).not.toContain('good-token');
    });

    it('talks to a GitHub Enterprise address when given one', async () => {
      const seen: string[] = [];
      const {remote} = make(
        {
          request: async request => {
            seen.push(request.url);
            return {status: 404, headers: {}, text: '{}', base64: ''};
          },
        } as FakeGitHub,
        {apiBase: 'https://git.example.com/api/v3/'},
      );
      await remote.check();
      expect(seen).toEqual(['https://git.example.com/api/v3/repos/me/vault']);
    });
  });
});

describe('two-way sync with a GitHub repository', () => {
  function setup() {
    const github = new FakeGitHub();
    const fs = new MemoryFs();
    const local = new VaultLocalStore(fs, '/vault', () => NOW);
    const stateStore = new MemoryStateStore();
    const sync = (over: Partial<SyncOptions> = {}) =>
      runSync(
        {
          local,
          remote: make(github).remote,
          stateStore,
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
          ...over,
        },
      );
    const device = () => {
      const out: Record<string, string> = {};
      for (const path of fs.tree('/vault')) {
        if (!path.startsWith('.trash/')) {
          out[path] = fs.text('/vault/' + path) as string;
        }
      }
      return out;
    };
    return {github, fs, sync, device};
  }

  it('mirrors the repository, then sends device changes back as single commits', async () => {
    const ctx = setup();
    ctx.github.seed({
      'Welcome.md': '# Welcome',
      'Daily/2026-12-24.md': '- [ ] buy milk',
      'Projects/Plan.md': 'plan',
      '.obsidian/app.json': '{}',
      '.gitignore': '.obsidian/workspace.json',
    });

    const first = await ctx.sync();
    expect(first.status).toBe('ok');
    expect(ctx.device()).toEqual({
      'Welcome.md': '# Welcome',
      'Daily/2026-12-24.md': '- [ ] buy milk',
      'Projects/Plan.md': 'plan',
    });
    expect(ctx.github.writes()).toEqual([]);

    ctx.fs.seed('/vault/Daily/2026-12-24.md', '- [x] buy milk');
    ctx.fs.seed('/vault/Supernote/Meeting.md', 'exported handwriting');
    ctx.fs.deleteSync('/vault/Projects/Plan.md');
    ctx.github.push(f => f.set('Welcome.md', '# Welcome back'));

    const second = await ctx.sync({massDelete: 'apply'});
    expect(second.status).toBe('ok');
    expect(second.counts).toMatchObject({uploaded: 2, downloaded: 1, deletedRemote: 1, conflicts: 0});
    expect(ctx.github.files()).toEqual({
      'Welcome.md': '# Welcome back',
      'Daily/2026-12-24.md': '- [x] buy milk',
      'Supernote/Meeting.md': 'exported handwriting',
      '.obsidian/app.json': '{}',
      '.gitignore': '.obsidian/workspace.json',
    });
    expect(ctx.github.log()[0]).toBe('Sync from Supernote: 2 updated, 1 deleted');
    expect(ctx.device()['Welcome.md']).toBe('# Welcome back');

    ctx.github.requests.length = 0;
    const third = await ctx.sync();
    expect(third.counts).toMatchObject({uploaded: 0, downloaded: 0, deletedLocal: 0, deletedRemote: 0});
    expect(ctx.github.writes()).toEqual([]);
    // An idle sync costs four small requests.
    expect(ctx.github.requests).toHaveLength(4);
  });

  it('keeps both versions when a note was edited on the device and pushed from the computer', async () => {
    const ctx = setup();
    ctx.github.seed({'Note.md': 'original'});
    await ctx.sync();
    ctx.fs.seed('/vault/Note.md', 'device edit');
    ctx.github.push(f => f.set('Note.md', 'computer edit'));
    const result = await ctx.sync();
    expect(result.counts.conflicts).toBe(1);
    expect(ctx.github.files()).toEqual({
      'Note.md': 'computer edit',
      'Note (conflict Supernote 2026-12-24 1530).md': 'device edit',
    });
    expect(ctx.device()).toEqual(ctx.github.files());
  });

  it('turns a push that lands mid-sync into a conflict on the next sync, losing nothing', async () => {
    const ctx = setup();
    ctx.github.seed({'Note.md': 'original', 'Other.md': 'o'});
    await ctx.sync();
    ctx.fs.seed('/vault/Note.md', 'device edit');
    ctx.fs.seed('/vault/Other.md', 'other device edit');
    ctx.github.beforeRefUpdate = () => {
      ctx.github.push(f => f.set('Note.md', 'computer edit, pushed mid-sync'));
    };
    const first = await ctx.sync();
    expect(first.status).toBe('partial');
    expect(first.skipped).toEqual([
      {path: 'Note.md', message: 'Changed while syncing; it will be picked up next time'},
    ]);
    expect(ctx.github.files()['Note.md']).toBe('computer edit, pushed mid-sync');
    expect(ctx.github.files()['Other.md']).toBe('other device edit');
    expect(ctx.device()['Note.md']).toBe('device edit');

    const second = await ctx.sync();
    expect(second.counts.conflicts).toBe(1);
    expect(ctx.github.files()).toEqual({
      'Note.md': 'computer edit, pushed mid-sync',
      'Note (conflict Supernote 2026-12-24 1530).md': 'device edit',
      'Other.md': 'other device edit',
    });
    expect(ctx.device()).toEqual(ctx.github.files());
  });

  it('fills an empty repository from the device', async () => {
    const ctx = setup();
    ctx.fs.seed('/vault/Inbox.md', '- idea');
    ctx.fs.seed('/vault/Supernote/A.md', 'a');
    ctx.fs.seed('/vault/Supernote/B.md', 'b');
    const result = await ctx.sync();
    expect(result.status).toBe('ok');
    expect(result.counts.uploaded).toBe(3);
    expect(ctx.github.files()).toEqual({'Inbox.md': '- idea', 'Supernote/A.md': 'a', 'Supernote/B.md': 'b'});
    const again = await ctx.sync();
    expect(again.counts).toMatchObject({uploaded: 0, downloaded: 0});
  });

  it('stops cleanly when the token stops working halfway', async () => {
    const ctx = setup();
    ctx.github.seed({'a.md': 'a', 'b.md': 'b', 'c.md': 'c'});
    let blobs = 0;
    ctx.github.intercept = (method, path) =>
      method === 'GET' && path.includes('/git/blobs/') && ++blobs > 1
        ? {status: 401, headers: {}, text: '{"message":"Bad credentials"}', base64: ''}
        : null;
    const result = await ctx.sync();
    expect(result.status).toBe('failed');
    expect(result.message).toBe('GitHub rejected the access token');
    ctx.github.intercept = null;
    expect((await ctx.sync()).status).toBe('ok');
    expect(Object.keys(ctx.device()).sort()).toEqual(['a.md', 'b.md', 'c.md']);
  });
});
