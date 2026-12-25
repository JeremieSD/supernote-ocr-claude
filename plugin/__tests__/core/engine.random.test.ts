/**
 * Random histories. Between syncs each side creates, edits and deletes
 * notes at random, and after every sync the result is compared with what
 * the rules promise:
 *
 *  - a note changed on one side is the same on both afterwards;
 *  - a note changed on both sides is kept twice: the vault's version stays
 *    in place and the device's version gets a "conflict" name;
 *  - an edit beats a deletion;
 *  - a note nobody touched is exactly as it was;
 *  - both sides end up with the same files, and a second sync has nothing
 *    left to do.
 *
 * In the second half of the histories the connection drops, the server
 * answers with errors and the device's storage fails at random moments
 * during a sync. The same rules must hold once a later sync gets through.
 *
 * The histories come from a seed, so a failing one can be replayed.
 */

import {DEFAULT_FILTERS, PathFilter} from '../../src/core/filters';
import {VaultLocalStore} from '../../src/core/fs';
import {runSync} from '../../src/core/sync/engine';
import {SyncError} from '../../src/core/sync/types';
import {MemoryFs} from '../../src/dev/memoryFs';
import {MemoryRemote, MemoryStateStore} from '../../src/dev/memoryRemote';

const NOW = new Date(2026, 11, 24, 15, 30);
const NAMES = ['a.md', 'b.md', 'c.md', 'Notes/d.md', 'Notes/e.md', 'Notes/Deep/f.md', 'Pictures/g.png'];
const SEEDS = Array.from({length: 40}, (_, i) => i + 1);
const ROUNDS = 15;

/** A small seeded generator (mulberry32): the same seed gives the same history. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What one side did to a path since the last sync: its new content, or null for "deleted". */
type Change = string | null;

/** How often each situation came up, so the test cannot quietly stop testing one. */
const seen = {
  bothChanged: 0,
  editAgainstDeletion: 0,
  deletedOnOneSide: 0,
  deletedOnBoth: 0,
  changedOnOneSide: 0,
  interrupted: 0,
};

describe.each([
  ['a WebDAV-like remote', false],
  ['a Git-like remote', true],
])('random histories with %s', (_name, git) => {
  it.each(SEEDS)('seed %i: no edit is lost and both sides end up equal', seed => history(git, seed, false));

  it.each(SEEDS)('seed %i, with failures during the sync: still nothing is lost', seed => history(git, seed, true));
});

async function history(git: boolean, seed: number, unreliable: boolean): Promise<void> {
  const random = generator(seed * (git ? 7919 : 104729) + (unreliable ? 1 : 0));
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
  const fs = new MemoryFs();
  const local = new VaultLocalStore(fs, '/vault', () => NOW);
  const remote = new MemoryRemote({git});
  const stateStore = new MemoryStateStore();
  const filter = new PathFilter(DEFAULT_FILTERS);
  const sync = () =>
    runSync(
      {local, remote, stateStore, filter, localId: '/vault'},
      {
        direction: 'both',
        conflictPolicy: 'keep-both',
        massDelete: 'apply',
        maxFileSize: 1_000_000,
        deviceName: 'Supernote',
        now: () => NOW,
      },
    );
  const deviceFiles = () => fs.tree('/vault').filter(path => !path.startsWith('.trash/'));
  let version = 0;

  for (let round = 0; round < ROUNDS; round++) {
    const where = 'seed ' + seed + ', round ' + round;
    // Both sides are equal here, so the vault side describes them both.
    const before = new Map(remote.paths().map(path => [path, remote.text(path) as string]));
    const device = new Map<string, Change>();
    const vault = new Map<string, Change>();

    const steps = Math.floor(random() * 7);
    for (let step = 0; step < steps; step++) {
      const onDevice = random() < 0.5;
      const existing = onDevice ? deviceFiles() : remote.paths();
      const path = existing.length > 0 && random() < 0.4 ? pick(existing) : pick(NAMES);
      const exists = onDevice ? fs.has('/vault/' + path) : remote.has(path);
      if (exists && random() < 0.35) {
        if (onDevice) {
          fs.deleteSync('/vault/' + path);
          device.set(path, null);
        } else {
          remote.del(path);
          vault.set(path, null);
        }
      } else {
        const content = 'version ' + ++version + ', written on the ' + (onDevice ? 'device' : 'vault side') + '\n';
        if (onDevice) {
          fs.seed('/vault/' + path, content);
          device.set(path, content);
        } else {
          remote.put(path, content);
          vault.set(path, content);
        }
      }
    }

    if (unreliable && random() < 0.7) {
      // A sync during which things go wrong. Whatever it managed to do, the
      // next one has to finish the job.
      remote.failOn = () => {
        const dice = random();
        if (dice < 0.08) {
          return new SyncError('network', 'connection reset');
        }
        return dice < 0.2 ? new Error('server hiccup') : null;
      };
      fs.failOn = op =>
        (op === 'write' || op === 'move' || op === 'read') && random() < 0.08 ? new Error('I/O error') : null;
      const troubled = await sync();
      if (troubled.status !== 'ok') {
        seen.interrupted++;
      }
      remote.failOn = null;
      fs.failOn = null;
    }
    const result = await sync();
    expect([where, result.status, result.skipped]).toEqual([where, 'ok', []]);

    // Both sides hold the same files with the same content.
    expect([where, deviceFiles()]).toEqual([where, remote.paths()]);
    const after = new Map<string, string>();
    for (const path of remote.paths()) {
      expect([where, path, fs.text('/vault/' + path)]).toEqual([where, path, remote.text(path)]);
      after.set(path, remote.text(path) as string);
    }
    const kept = new Set(after.values());

    // Every path is what the rules say it should be.
    const touched = new Set([...device.keys(), ...vault.keys()]);
    before.forEach((text, path) => {
      if (!touched.has(path)) {
        expect([where, path, after.get(path)]).toEqual([where, path, text]);
      }
    });
    touched.forEach(path => {
      const was = before.get(path);
      // Creating a note and deleting it again before the sync is not a change.
      const d = device.get(path) === null && was === undefined ? undefined : device.get(path);
      const v = vault.get(path) === null && was === undefined ? undefined : vault.get(path);
      let expected: string | undefined;
      if (typeof d === 'string' && typeof v === 'string') {
        seen.bothChanged++;
        expected = v; // changed on both sides: the vault's stays, the device's is kept under another name
        expect([where, path, 'device version kept', kept.has(d)]).toEqual([where, path, 'device version kept', true]);
      } else if (typeof d === 'string' || typeof v === 'string') {
        if (d === null || v === null) {
          seen.editAgainstDeletion++; // an edit beats a deletion
        } else {
          seen.changedOnOneSide++;
        }
        expected = typeof d === 'string' ? d : (v as string);
      } else if (d === null || v === null) {
        if (d === null && v === null) {
          seen.deletedOnBoth++;
        } else {
          seen.deletedOnOneSide++;
        }
        expected = undefined;
      } else {
        expected = was;
      }
      expect([where, path, after.get(path)]).toEqual([where, path, expected]);
    });

    // Nothing is left to do.
    remote.ops.length = 0;
    fs.log.length = 0;
    const again = await sync();
    expect([where, again.status]).toEqual([where, 'ok']);
    expect(again.counts).toMatchObject({downloaded: 0, uploaded: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0});
    expect([where, remote.ops.filter(op => op !== 'list')]).toEqual([where, []]);
    expect([where, fs.log]).toEqual([where, []]);
  }
}

it('the random histories include every situation the rules cover', () => {
  expect(seen.interrupted).toBeGreaterThan(100);
  expect(seen.changedOnOneSide).toBeGreaterThan(100);
  expect(seen.bothChanged).toBeGreaterThan(20);
  expect(seen.editAgainstDeletion).toBeGreaterThan(20);
  expect(seen.deletedOnOneSide).toBeGreaterThan(20);
  expect(seen.deletedOnBoth).toBeGreaterThan(5);
});
