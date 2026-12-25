/**
 * Decides which vault paths take part in sync.
 *
 * Filters are purely path-based on purpose: the same rule gives the same
 * answer for the device copy, the remote copy and the remembered state. A
 * rule that depended on size or dates could make a file "disappear" from one
 * side only, which the sync engine would read as a deletion.
 */

import {basename, isInside, normaliseRel, pathKey, splitPath} from './paths';

export interface FilterSettings {
  /** Skip the `.obsidian` settings folder (themes, plugins, workspace). */
  excludeObsidianConfig: boolean;
  /** Skip every other file or folder whose name starts with a dot. */
  excludeHidden: boolean;
  /** When non-empty, only these top-level folders (and what is inside them) sync. */
  includeFolders: string[];
  /** Extra exclusion patterns: `*.pdf`, `Archive/`, `Private/**`, `draft-?.md`. */
  exclude: string[];
}

export const DEFAULT_FILTERS: FilterSettings = {
  excludeObsidianConfig: true,
  excludeHidden: true,
  includeFolders: [],
  exclude: [],
};

/** Suffix of the temporary files this plugin writes before renaming them into place. */
export const TEMP_SUFFIX = '.obtmp';

/** Folder, inside the vault, that deleted files are moved to. Obsidian uses the same name. */
export const TRASH_DIR = '.trash';

/** Folders that never sync, whatever the settings say. */
const ALWAYS_EXCLUDED_DIRS = [TRASH_DIR, '.git', '.stfolder', '.stversions', '.sync'];

/** Files that never sync: operating-system litter and partial transfers. */
const ALWAYS_EXCLUDED_NAMES = ['.ds_store', 'thumbs.db', 'desktop.ini'];
const ALWAYS_EXCLUDED_SUFFIXES = [TEMP_SUFFIX, '.partial', '.crdownload', '.tmp'];

/** Per-device Obsidian files that would conflict on every sync if shared. */
const OBSIDIAN_VOLATILE = [
  '.obsidian/workspace.json',
  '.obsidian/workspace-mobile.json',
  '.obsidian/workspaces.json',
  '.obsidian/cache',
];

interface CompiledPattern {
  /** Matches the full relative path. */
  regex: RegExp;
  /** A pattern ending in "/" only excludes folders (and so everything inside them). */
  dirOnly: boolean;
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compiles a gitignore-style pattern. Without a slash it matches a name at
 * any depth; with one (including a leading one) it is anchored at the vault
 * root. `*` stays within one name, `**` crosses folders, `?` is a single
 * character.
 */
export function compilePattern(raw: string): CompiledPattern | null {
  let pattern = raw.trim().replace(/\\/g, '/');
  if (pattern.length === 0 || pattern.startsWith('#')) {
    return null;
  }
  const dirOnly = pattern.endsWith('/');
  const rooted = pattern.startsWith('/');
  pattern = pattern.replace(/^\/+/, '').replace(/\/+$/, '');
  if (pattern.length === 0) {
    return null;
  }
  const anchored = rooted || pattern.indexOf('/') !== -1;
  let body = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') {
          i++;
          body += '(?:.*/)?';
        } else {
          body += '.*';
        }
      } else {
        body += '[^/]*';
      }
    } else if (ch === '?') {
      body += '[^/]';
    } else {
      body += escapeRegex(ch);
    }
  }
  const prefix = anchored ? '^' : '^(?:.*/)?';
  // A match on a folder excludes everything below it.
  return {regex: new RegExp(prefix + body + '(?:/.*)?$', 'i'), dirOnly};
}

export class PathFilter {
  private readonly patterns: CompiledPattern[];
  private readonly includeKeys: string[];
  private readonly alwaysIncludeKeys: string[];

  /**
   * @param alwaysInclude folders the plugin itself writes to (handwriting
   *   export, capture inbox); they sync even when `includeFolders` would
   *   leave them out, otherwise exported notes would never reach the vault.
   */
  constructor(private readonly settings: FilterSettings, alwaysInclude: string[] = []) {
    this.patterns = settings.exclude.map(compilePattern).filter((p): p is CompiledPattern => p !== null);
    this.includeKeys = settings.includeFolders.map(f => pathKey(normaliseRel(f))).filter(f => f.length > 0);
    this.alwaysIncludeKeys = alwaysInclude.map(f => pathKey(normaliseRel(f))).filter(f => f.length > 0);
  }

  /** Whether a file at this vault-relative path takes part in sync. */
  includesFile(path: string): boolean {
    const rel = normaliseRel(path);
    if (rel.length === 0) {
      return false;
    }
    return !this.excluded(rel, false) && this.withinIncluded(rel, false);
  }

  /**
   * Whether a folder may contain files that sync. Used to prune directory
   * walks, so `.obsidian` or `.git` trees are never listed at all.
   */
  mayContain(dir: string): boolean {
    const rel = normaliseRel(dir);
    if (rel.length === 0) {
      return true;
    }
    return !this.excluded(rel, true) && this.withinIncluded(rel, true);
  }

  private withinIncluded(rel: string, isDir: boolean): boolean {
    if (this.includeKeys.length === 0) {
      return true;
    }
    const key = pathKey(rel);
    const inside = (folder: string) => key === folder || key.startsWith(folder + '/');
    // While walking down towards an included folder, its parents must stay open.
    const leadsTo = (folder: string) => isDir && folder.startsWith(key + '/');
    for (const folder of this.includeKeys) {
      if (inside(folder) || leadsTo(folder)) {
        return true;
      }
    }
    for (const folder of this.alwaysIncludeKeys) {
      if (inside(folder) || leadsTo(folder)) {
        return true;
      }
    }
    return false;
  }

  private excluded(rel: string, isDir: boolean): boolean {
    const parts = splitPath(rel);
    const lowerParts = parts.map(p => p.toLowerCase());

    for (let i = 0; i < lowerParts.length; i++) {
      const part = lowerParts[i];
      const partIsDir = isDir || i < lowerParts.length - 1;
      if (partIsDir && ALWAYS_EXCLUDED_DIRS.indexOf(part) !== -1) {
        return true;
      }
      if (part.startsWith('.')) {
        if (part === '.obsidian' && i === 0) {
          if (this.settings.excludeObsidianConfig) {
            return true;
          }
        } else if (this.settings.excludeHidden && lowerParts[0] !== '.obsidian') {
          return true;
        }
      }
    }

    if (!isDir) {
      const name = basename(rel).toLowerCase();
      if (ALWAYS_EXCLUDED_NAMES.indexOf(name) !== -1 || name.startsWith('~$')) {
        return true;
      }
      for (const suffix of ALWAYS_EXCLUDED_SUFFIXES) {
        if (name.endsWith(suffix)) {
          return true;
        }
      }
    }

    for (const volatile of OBSIDIAN_VOLATILE) {
      if (isInside(rel, volatile)) {
        return true;
      }
    }

    for (const pattern of this.patterns) {
      if (pattern.dirOnly) {
        // "Archive/" excludes the folder: test the path as a folder, or the
        // file's parent chain.
        const target = isDir ? rel : parts.slice(0, -1).join('/');
        if (target.length > 0 && pattern.regex.test(target)) {
          return true;
        }
      } else if (pattern.regex.test(rel)) {
        return true;
      }
    }
    return false;
  }
}
