import {pathKey} from '../../src/core/paths';
import {planSync, summarisePlan, type PlanOptions} from '../../src/core/sync/planner';
import type {BaseEntry, LocalFile, PlannedAction, RemoteFile, SyncState} from '../../src/core/sync/types';

const OPTIONS: PlanOptions = {direction: 'both', maxFileSize: 1000, massDelete: 'hold'};

const local = (path: string, size = 10, mtimeMs = 100): LocalFile => ({path, size, mtimeMs});
const remote = (path: string, rev = 'r1', size = 10): RemoteFile => ({path, size, rev});

function state(entries: Array<[string, Partial<BaseEntry>]>): SyncState {
  const out: SyncState = {version: 1, remoteId: 'x', entries: {}};
  for (const [path, partial] of entries) {
    out.entries[pathKey(path)] = {path, size: 10, mtimeMs: 100, rev: 'r1', ...partial};
  }
  return out;
}

function kinds(actions: PlannedAction[]): string[] {
  return actions.map(a => a.kind + (a.kind === 'upload' || a.kind === 'download' ? ':' + a.why : ''));
}

describe('planSync: one file, every combination', () => {
  const base = state([['a.md', {}]]);
  const none = state([]);

  it('new on the device -> upload', () => {
    const plan = planSync([local('a.md')], [], none, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['upload:new']);
  });

  it('new in the vault -> download', () => {
    const plan = planSync([], [remote('a.md')], none, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['download:new']);
  });

  it('on both sides with no history -> compare contents', () => {
    const plan = planSync([local('a.md')], [remote('a.md')], none, OPTIONS);
    expect(plan.actions).toMatchObject([{kind: 'conflict', why: 'both-new'}]);
  });

  it('unchanged on both sides -> nothing', () => {
    const plan = planSync([local('a.md')], [remote('a.md')], base, OPTIONS);
    expect(plan.actions).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('edited on the device -> upload', () => {
    const plan = planSync([local('a.md', 11, 200)], [remote('a.md')], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['upload:changed']);
  });

  it('touched on the device (same size, new time) -> upload candidate', () => {
    const plan = planSync([local('a.md', 10, 200)], [remote('a.md')], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['upload:changed']);
  });

  it('edited in the vault -> download', () => {
    const plan = planSync([local('a.md')], [remote('a.md', 'r2')], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['download:changed']);
  });

  it('edited on both sides -> conflict', () => {
    const plan = planSync([local('a.md', 11, 200)], [remote('a.md', 'r2')], base, OPTIONS);
    expect(plan.actions).toMatchObject([{kind: 'conflict', why: 'both-changed'}]);
  });

  it('deleted in the vault, untouched here -> delete here', () => {
    const plan = planSync([local('a.md')], [], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['delete-local']);
  });

  it('deleted in the vault, edited here -> the edit wins', () => {
    const plan = planSync([local('a.md', 12, 300)], [], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['upload:restore']);
  });

  it('deleted here, untouched in the vault -> delete there', () => {
    const plan = planSync([], [remote('a.md')], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['delete-remote']);
  });

  it('deleted here, edited in the vault -> the edit wins', () => {
    const plan = planSync([], [remote('a.md', 'r2')], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['download:restore']);
  });

  it('deleted on both sides -> forget', () => {
    const plan = planSync([], [], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['forget']);
  });
});

describe('planSync: names', () => {
  it('treats names that differ only by case as the same file', () => {
    const base = state([['Notes/A.md', {}]]);
    const plan = planSync([local('notes/a.md')], [remote('Notes/A.md')], base, OPTIONS);
    expect(plan.actions).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('keeps the first of two remote files that collide on the device', () => {
    const plan = planSync([], [remote('Note.md'), remote('note.md', 'r9')], state([]), OPTIONS);
    expect(plan.actions).toMatchObject([
      {kind: 'skip', path: 'note.md', reason: 'case-collision'},
      {kind: 'download', remote: {path: 'Note.md'}},
    ]);
  });

  it('never downloads a path that could escape the vault folder', () => {
    const plan = planSync([], [remote('../outside.md'), remote('a/../../b.md'), remote('ok.md')], state([]), OPTIONS);
    const downloads = plan.actions.filter(a => a.kind === 'download');
    expect(downloads).toHaveLength(1);
    expect(plan.actions.filter(a => a.kind === 'skip' && a.reason === 'unsafe-path')).toHaveLength(2);
  });

  it('restores to the path the device used before', () => {
    const base = state([['Notes/A.md', {localPath: 'notes/a.md'}]]);
    const plan = planSync([], [remote('Notes/A.md', 'r2')], base, OPTIONS);
    expect(plan.actions).toMatchObject([{kind: 'download', localPath: 'notes/a.md'}]);
  });
});

describe('planSync: size limit', () => {
  it('skips oversized transfers without treating them as deletions', () => {
    const plan = planSync([local('big-local.bin', 5000)], [remote('big-remote.bin', 'r1', 5000)], state([]), OPTIONS);
    expect(plan.actions).toMatchObject([
      {kind: 'skip', path: 'big-local.bin', reason: 'too-large'},
      {kind: 'skip', path: 'big-remote.bin', reason: 'too-large'},
    ]);
  });

  it('still deletes an oversized file that was deleted on the other side', () => {
    const base = state([['big.bin', {size: 5000}]]);
    const plan = planSync([local('big.bin', 5000)], [], base, OPTIONS);
    expect(kinds(plan.actions)).toEqual(['delete-local']);
  });

  it('leaves a file alone when it grows past the limit', () => {
    const base = state([['a.bin', {}]]);
    const plan = planSync([local('a.bin', 5000, 200)], [remote('a.bin')], base, OPTIONS);
    expect(plan.actions).toMatchObject([{kind: 'skip', reason: 'too-large'}]);
  });
});

describe('planSync: pull only', () => {
  const pull: PlanOptions = {...OPTIONS, direction: 'pull'};

  it('never plans a change to the vault', () => {
    const base = state([
      ['edited.md', {}],
      ['deleted-here.md', {}],
      ['deleted-there.md', {}],
      ['remote-edit.md', {}],
    ]);
    const plan = planSync(
      [local('edited.md', 11, 200), local('new-here.md'), local('deleted-there.md'), local('remote-edit.md')],
      [remote('edited.md'), remote('deleted-here.md'), remote('remote-edit.md', 'r2'), remote('new-there.md')],
      base,
      pull,
    );
    expect(plan.actions.some(a => a.kind === 'upload' || a.kind === 'delete-remote')).toBe(false);
    const byPath = (p: string) =>
      plan.actions.find(
        a =>
          ('path' in a ? a.path === p : false) ||
          ('remote' in a && a.remote?.path === p) ||
          ('local' in a && a.local?.path === p),
      );
    expect(byPath('edited.md')).toMatchObject({kind: 'skip', reason: 'pull-only'});
    expect(byPath('new-here.md')).toMatchObject({kind: 'skip', reason: 'pull-only'});
    // A file deleted on the device comes back: the device mirrors the vault.
    expect(byPath('deleted-here.md')).toMatchObject({kind: 'download', why: 'restore'});
    expect(byPath('deleted-there.md')).toMatchObject({kind: 'delete-local'});
    expect(byPath('remote-edit.md')).toMatchObject({kind: 'download', why: 'changed'});
    expect(byPath('new-there.md')).toMatchObject({kind: 'download', why: 'new'});
  });
});

describe('planSync: mass-deletion guard', () => {
  const many = (n: number) => Array.from({length: n}, (_, i) => 'f' + i + '.md');

  it('holds back deletions when the device copy has vanished', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const plan = planSync(
      [],
      paths.map(p => remote(p)),
      base,
      OPTIONS,
    );
    expect(plan.actions).toEqual([]);
    expect(plan.held.remote).toBe(40);
    expect(plan.held.local).toBe(0);
    expect(plan.held.samples.length).toBe(10);
  });

  it('holds back deletions when the vault looks empty', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const plan = planSync(
      paths.map(p => local(p)),
      [],
      base,
      OPTIONS,
    );
    expect(plan.actions).toEqual([]);
    expect(plan.held.local).toBe(40);
  });

  it('lets a handful of deletions through', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const plan = planSync(
      paths.slice(5).map(p => local(p)),
      paths.map(p => remote(p)),
      base,
      OPTIONS,
    );
    expect(summarisePlan(plan).deleteRemote).toBe(5);
    expect(plan.held.remote).toBe(0);
  });

  it('holds back more than a quarter of the vault', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const plan = planSync(
      paths.slice(11).map(p => local(p)),
      paths.map(p => remote(p)),
      base,
      OPTIONS,
    );
    expect(summarisePlan(plan).deleteRemote).toBe(0);
    expect(plan.held.remote).toBe(11);
  });

  it('holds back more than 200 deletions even in a large vault', () => {
    const paths = many(2000);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const plan = planSync(
      paths.slice(201).map(p => local(p)),
      paths.map(p => remote(p)),
      base,
      OPTIONS,
    );
    expect(plan.held.remote).toBe(201);
  });

  it('applies them when told to', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const plan = planSync(
      [],
      paths.map(p => remote(p)),
      base,
      {...OPTIONS, massDelete: 'apply'},
    );
    expect(summarisePlan(plan).deleteRemote).toBe(40);
    expect(plan.held.remote).toBe(0);
  });

  it('restores the files instead when told to', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    const down = planSync(
      [],
      paths.map(p => remote(p)),
      base,
      {...OPTIONS, massDelete: 'restore'},
    );
    expect(summarisePlan(down).download).toBe(40);
    const up = planSync(
      paths.map(p => local(p)),
      [],
      base,
      {...OPTIONS, massDelete: 'restore'},
    );
    expect(summarisePlan(up).upload).toBe(40);
  });

  it('does not hold back deletions on the side that is fine', () => {
    const paths = many(40);
    const base = state(paths.map(p => [p, {}] as [string, Partial<BaseEntry>]));
    // The device lost everything except f0, and the vault deleted f0.
    const plan = planSync(
      [local('f0.md')],
      paths.slice(1).map(p => remote(p)),
      base,
      OPTIONS,
    );
    expect(plan.held.remote).toBe(39);
    expect(summarisePlan(plan).deleteLocal).toBe(1);
  });
});
