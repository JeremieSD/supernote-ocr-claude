/**
 * Works out what a sync has to do by comparing three views of the vault:
 * the device copy, the remote copy, and the state remembered from the last
 * sync ("base"). The base is what makes deletions and conflicts detectable:
 * without it a file that exists on one side only could be either new there
 * or deleted on the other.
 *
 * This module only looks at sizes, dates and revisions. The engine refines
 * the plan with content hashes when it carries an action out.
 */

import {isSafeRelPath, pathKey} from '../paths';
import type {
  BaseEntry,
  LocalFile,
  MassDeletePolicy,
  Plan,
  PlannedAction,
  RemoteFile,
  SyncDirection,
  SyncState,
} from './types';

export interface PlanOptions {
  direction: SyncDirection;
  /** Files larger than this many bytes are never transferred. */
  maxFileSize: number;
  massDelete: MassDeletePolicy;
}

/** Deleting more than this many files at once is treated as suspicious... */
const MASS_DELETE_MIN = 5;
/** ...when it is also more than this share of all known files... */
const MASS_DELETE_RATIO = 0.25;
/** ...or more than this many files outright. */
const MASS_DELETE_ABSOLUTE = 200;

function sortByPath<T extends {path: string}>(files: T[]): T[] {
  return files.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function localChanged(local: LocalFile, base: BaseEntry): boolean {
  return local.size !== base.size || local.mtimeMs !== base.mtimeMs;
}

function remoteChanged(remote: RemoteFile, base: BaseEntry): boolean {
  return remote.rev !== base.rev;
}

function isMassDelete(count: number, known: number): boolean {
  if (count <= MASS_DELETE_MIN) {
    return false;
  }
  return count > MASS_DELETE_ABSOLUTE || count > known * MASS_DELETE_RATIO;
}

export function planSync(
  localFiles: LocalFile[],
  remoteFiles: RemoteFile[],
  state: SyncState,
  options: PlanOptions,
): Plan {
  const actions: PlannedAction[] = [];
  let unchanged = 0;

  // Index both sides by case-folded key. Two files whose names differ only
  // by letter case cannot both exist on the device, so only the first is
  // synced and the others are reported.
  const local = new Map<string, LocalFile>();
  for (const file of sortByPath(localFiles)) {
    const key = pathKey(file.path);
    if (local.has(key)) {
      actions.push({kind: 'skip', key, path: file.path, reason: 'case-collision'});
    } else {
      local.set(key, file);
    }
  }

  const remote = new Map<string, RemoteFile>();
  for (const file of sortByPath(remoteFiles)) {
    const key = pathKey(file.path);
    if (!isSafeRelPath(file.path)) {
      actions.push({kind: 'skip', key, path: file.path, reason: 'unsafe-path'});
    } else if (remote.has(key)) {
      actions.push({kind: 'skip', key, path: file.path, reason: 'case-collision'});
    } else {
      remote.set(key, file);
    }
  }

  const keys = new Set<string>();
  local.forEach((_, key) => keys.add(key));
  remote.forEach((_, key) => keys.add(key));
  Object.keys(state.entries).forEach(key => keys.add(key));

  const pull = options.direction === 'pull';
  const tooLarge = (size: number) => size > options.maxFileSize;

  for (const key of Array.from(keys).sort()) {
    const l = local.get(key);
    const r = remote.get(key);
    const base: BaseEntry | undefined = state.entries[key];

    if (!l && !r) {
      // Known from the last sync and gone from both sides since.
      actions.push({kind: 'forget', key});
      continue;
    }

    if (l && !r) {
      if (!base) {
        actions.push({kind: 'upload', key, local: l, remotePath: l.path, why: 'new'});
      } else if (localChanged(l, base)) {
        // Deleted remotely but edited here: the edit wins.
        actions.push({kind: 'upload', key, local: l, remotePath: base.path, why: 'restore'});
      } else {
        actions.push({kind: 'delete-local', key, local: l});
      }
      continue;
    }

    if (!l && r) {
      if (!base) {
        actions.push({kind: 'download', key, remote: r, localPath: r.path, why: 'new'});
      } else if (remoteChanged(r, base)) {
        // Deleted here but edited remotely: the edit wins.
        actions.push({
          kind: 'download',
          key,
          remote: r,
          localPath: base.localPath ?? r.path,
          why: 'restore',
        });
      } else {
        actions.push({
          kind: 'delete-remote',
          key,
          remote: r,
          localPath: base.localPath ?? base.path,
        });
      }
      continue;
    }

    if (l && r) {
      if (!base) {
        actions.push({kind: 'conflict', key, local: l, remote: r, why: 'both-new'});
        continue;
      }
      const lc = localChanged(l, base);
      const rc = remoteChanged(r, base);
      if (!lc && !rc) {
        unchanged++;
      } else if (lc && !rc) {
        actions.push({kind: 'upload', key, local: l, remotePath: r.path, remote: r, why: 'changed'});
      } else if (!lc && rc) {
        actions.push({kind: 'download', key, remote: r, localPath: l.path, local: l, why: 'changed'});
      } else {
        actions.push({kind: 'conflict', key, local: l, remote: r, why: 'both-changed'});
      }
    }
  }

  // Pull mode: the device mirrors the vault; nothing is written remotely.
  let result = actions;
  if (pull) {
    result = result.map((action): PlannedAction => {
      if (action.kind === 'upload') {
        return {kind: 'skip', key: action.key, path: action.local.path, reason: 'pull-only'};
      }
      if (action.kind === 'delete-remote') {
        return {
          kind: 'download',
          key: action.key,
          remote: action.remote,
          localPath: action.localPath,
          why: 'restore',
        };
      }
      return action;
    });
  }

  // Mass-deletion guard. A wiped vault folder, an unmounted card or a wrong
  // server folder all look like "everything was deleted"; never act on that
  // without the user saying so.
  const known = Object.keys(state.entries).length;
  const localDeletes = result.filter(a => a.kind === 'delete-local').length;
  const remoteDeletes = result.filter(a => a.kind === 'delete-remote').length;
  const held = {local: 0, remote: 0, samples: [] as string[]};
  const guardLocal = isMassDelete(localDeletes, known);
  const guardRemote = isMassDelete(remoteDeletes, known);

  if ((guardLocal || guardRemote) && options.massDelete !== 'apply') {
    const kept: PlannedAction[] = [];
    for (const action of result) {
      if (action.kind === 'delete-local' && guardLocal) {
        if (options.massDelete === 'restore') {
          const base = state.entries[action.key];
          kept.push({
            kind: 'upload',
            key: action.key,
            local: action.local,
            remotePath: base ? base.path : action.local.path,
            why: 'restore',
          });
        } else {
          held.local++;
          if (held.samples.length < 10) {
            held.samples.push(action.local.path);
          }
        }
      } else if (action.kind === 'delete-remote' && guardRemote) {
        if (options.massDelete === 'restore') {
          kept.push({
            kind: 'download',
            key: action.key,
            remote: action.remote,
            localPath: action.localPath,
            why: 'restore',
          });
        } else {
          held.remote++;
          if (held.samples.length < 10) {
            held.samples.push(action.remote.path);
          }
        }
      } else {
        kept.push(action);
      }
    }
    result = kept;
  }

  // Size limit, applied last and to transfers only: an oversized file is
  // left alone on both sides and is never mistaken for a deletion.
  result = result.map((action): PlannedAction => {
    if (action.kind === 'download' && tooLarge(action.remote.size)) {
      return {kind: 'skip', key: action.key, path: action.remote.path, reason: 'too-large'};
    }
    if (action.kind === 'upload' && tooLarge(action.local.size)) {
      return {kind: 'skip', key: action.key, path: action.local.path, reason: 'too-large'};
    }
    if (action.kind === 'conflict' && (tooLarge(action.local.size) || tooLarge(action.remote.size))) {
      return {kind: 'skip', key: action.key, path: action.local.path, reason: 'too-large'};
    }
    return action;
  });

  return {actions: result, unchanged, held};
}

export interface PlanSummary {
  download: number;
  upload: number;
  deleteLocal: number;
  deleteRemote: number;
  conflict: number;
  skip: number;
}

export function summarisePlan(plan: Plan): PlanSummary {
  const summary: PlanSummary = {
    download: 0,
    upload: 0,
    deleteLocal: 0,
    deleteRemote: 0,
    conflict: 0,
    skip: 0,
  };
  for (const action of plan.actions) {
    switch (action.kind) {
      case 'download':
        summary.download++;
        break;
      case 'upload':
        summary.upload++;
        break;
      case 'delete-local':
        summary.deleteLocal++;
        break;
      case 'delete-remote':
        summary.deleteRemote++;
        break;
      case 'conflict':
        summary.conflict++;
        break;
      case 'skip':
        summary.skip++;
        break;
      default:
        break;
    }
  }
  return summary;
}
