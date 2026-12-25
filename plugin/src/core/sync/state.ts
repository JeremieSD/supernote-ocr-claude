import type {BaseEntry, SyncState} from './types';

export function emptyState(remoteId: string): SyncState {
  return {version: 1, remoteId, entries: {}};
}

/**
 * Parses a saved state file. Anything unexpected yields null: syncing without
 * a base is always safe (files are compared by content and nothing is
 * deleted), whereas trusting a damaged base is not.
 */
export function parseState(json: string): SyncState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1 || typeof obj.remoteId !== 'string') {
    return null;
  }
  if (typeof obj.entries !== 'object' || obj.entries === null || Array.isArray(obj.entries)) {
    return null;
  }
  const entries: Record<string, BaseEntry> = {};
  const source = obj.entries as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    const e = source[key] as Record<string, unknown> | null;
    if (
      typeof e !== 'object' ||
      e === null ||
      typeof e.path !== 'string' ||
      typeof e.size !== 'number' ||
      typeof e.mtimeMs !== 'number' ||
      typeof e.rev !== 'string'
    ) {
      return null;
    }
    const entry: BaseEntry = {path: e.path, size: e.size, mtimeMs: e.mtimeMs, rev: e.rev};
    if (typeof e.localPath === 'string') {
      entry.localPath = e.localPath;
    }
    if (typeof e.hash === 'string') {
      entry.hash = e.hash;
    }
    entries[key] = entry;
  }
  const state: SyncState = {version: 1, remoteId: obj.remoteId, entries};
  if (typeof obj.lastSyncAt === 'number') {
    state.lastSyncAt = obj.lastSyncAt;
  }
  return state;
}

export function serialiseState(state: SyncState): string {
  return JSON.stringify(state);
}
