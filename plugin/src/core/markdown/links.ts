/**
 * Resolves the links in a note to files in the vault, the way Obsidian does:
 * a link names a note by its file name, by a path, or by the end of a path,
 * and when several notes share a name the one closest to the linking note
 * wins.
 */

import {basename, dirname, extname, pathKey, splitPath} from '../paths';

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'];

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.indexOf(extname(path)) !== -1;
}

export function isMarkdownPath(path: string): boolean {
  return extname(path) === '.md';
}

/** Resolves "." and ".." in a path; null if it climbs out of the vault. */
function normaliseSegments(path: string): string | null {
  const out: string[] = [];
  for (const part of splitPath(path.replace(/\\/g, '/'))) {
    if (part === '.') {
      continue;
    }
    if (part === '..') {
      if (out.length === 0) {
        return null;
      }
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}

function depthOf(path: string): number {
  let depth = 0;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === '/') {
      depth++;
    }
  }
  return depth;
}

export class VaultIndex {
  /** Exact path lookup, ignoring letter case. */
  private readonly byPath = new Map<string, string>();
  /** File name (with extension) to every path that has it. */
  private readonly byName = new Map<string, string[]>();
  readonly size: number;

  constructor(paths: string[]) {
    this.size = paths.length;
    for (const path of paths) {
      const key = pathKey(path);
      if (!this.byPath.has(key)) {
        this.byPath.set(key, path);
      }
      const name = pathKey(basename(path));
      const list = this.byName.get(name);
      if (list) {
        list.push(path);
      } else {
        this.byName.set(name, [path]);
      }
    }
  }

  has(path: string): boolean {
    return this.byPath.has(pathKey(path));
  }

  /** Every path in the vault. */
  all(): string[] {
    return Array.from(this.byPath.values());
  }

  /**
   * The vault file a link target refers to, or null if there is none.
   *
   * @param target what the link says, e.g. `Note`, `Folder/Note`, `pic.png`,
   *   `../Other/Note.md`
   * @param fromPath vault path of the note that contains the link
   */
  resolve(target: string, fromPath: string): string | null {
    const cleaned = target.trim().replace(/\\/g, '/');
    if (cleaned.length === 0) {
      // "[[#Heading]]": a link within the same note.
      return this.byPath.get(pathKey(fromPath)) ?? null;
    }
    const fromDir = dirname(fromPath);
    const candidates = extname(cleaned).length > 0 ? [cleaned, cleaned + '.md'] : [cleaned + '.md', cleaned];
    for (const candidate of candidates) {
      const found = this.resolveExact(candidate, fromDir);
      if (found) {
        return found;
      }
    }
    return null;
  }

  private resolveExact(target: string, fromDir: string): string | null {
    const explicitRelative = target.startsWith('./') || target.startsWith('../');
    const rooted = target.startsWith('/');

    if (!rooted) {
      // Relative to the folder of the linking note.
      const relative = normaliseSegments(fromDir.length > 0 ? fromDir + '/' + target : target);
      if (relative !== null) {
        const hit = this.byPath.get(pathKey(relative));
        if (hit) {
          return hit;
        }
      }
    }
    if (explicitRelative) {
      return null;
    }

    const fromRoot = normaliseSegments(target);
    if (fromRoot === null || fromRoot.length === 0) {
      return null;
    }
    const exact = this.byPath.get(pathKey(fromRoot));
    if (exact) {
      return exact;
    }
    if (rooted) {
      return null;
    }

    // By file name, or by the tail of a path, anywhere in the vault.
    const named = this.byName.get(pathKey(basename(fromRoot)));
    if (!named) {
      return null;
    }
    const tail = '/' + pathKey(fromRoot);
    const matches = named.filter(path => ('/' + pathKey(path)).endsWith(tail));
    if (matches.length === 0) {
      return null;
    }
    if (matches.length === 1) {
      return matches[0];
    }
    const fromKey = pathKey(fromDir);
    let best = matches[0];
    let bestScore = Infinity;
    for (const path of matches) {
      // Same folder first, then the shallowest, then alphabetical.
      const sameFolder = pathKey(dirname(path)) === fromKey ? 0 : 1;
      const score = sameFolder * 1000 + depthOf(path);
      if (score < bestScore || (score === bestScore && path < best)) {
        best = path;
        bestScore = score;
      }
    }
    return best;
  }
}
