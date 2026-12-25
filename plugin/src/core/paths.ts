/**
 * Vault-relative paths. They always use forward slashes, never start with a
 * slash, and are compared through {@link pathKey} because the Supernote's
 * shared storage (like Windows and macOS) is case-insensitive while a Git
 * repository or a Linux WebDAV server is not.
 */

/** Longest file or folder name Android's storage accepts, in UTF-8 bytes. */
const MAX_SEGMENT_BYTES = 255;

export function splitPath(path: string): string[] {
  return path.split('/').filter(part => part.length > 0);
}

/** Cleans a relative path: forward slashes, no leading, trailing or doubled slashes, no "." parts. */
export function normaliseRel(path: string): string {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter(part => part.length > 0 && part !== '.')
    .join('/');
}

export function joinRel(...parts: string[]): string {
  return normaliseRel(parts.filter(p => p.length > 0).join('/'));
}

/** Joins an absolute directory and a relative path. */
export function joinAbs(root: string, rel: string): string {
  const cleanRoot = root.replace(/\/+$/, '');
  const cleanRel = normaliseRel(rel);
  return cleanRel.length > 0 ? cleanRoot + '/' + cleanRel : cleanRoot;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

/** Lower-cased extension including the dot, or '' when there is none. */
export function extname(path: string): string {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i).toLowerCase();
}

export function stripExt(path: string): string {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  if (i <= 0) {
    return path;
  }
  return path.slice(0, path.length - (name.length - i));
}

function nfc(text: string): string {
  // Hermes ships String.prototype.normalize; guard anyway so a runtime
  // without it degrades to plain case folding instead of crashing.
  return typeof text.normalize === 'function' ? text.normalize('NFC') : text;
}

/**
 * Identity of a path for matching local files, remote files and sync state:
 * Unicode-normalised and case-folded, so "Café.md" from a Mac and "café.md"
 * on the device are the same file.
 */
export function pathKey(path: string): string {
  return nfc(path).toLowerCase();
}

function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) {
      n += 1;
    } else if (c < 0x800) {
      n += 2;
    } else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else {
      n += 3;
    }
  }
  return n;
}

/**
 * Whether a path coming from a server is safe to create under the vault
 * folder. Anything that could escape the folder or that no filesystem would
 * accept is rejected and the file is skipped.
 */
export function isSafeRelPath(path: string): boolean {
  if (path.length === 0 || path.length > 1024) {
    return false;
  }
  if (path.startsWith('/') || path.endsWith('/') || path.indexOf('\\') !== -1) {
    return false;
  }
  const parts = path.split('/');
  for (const part of parts) {
    if (part.length === 0 || part === '.' || part === '..') {
      return false;
    }
    if (utf8Length(part) > MAX_SEGMENT_BYTES) {
      return false;
    }
    for (let i = 0; i < part.length; i++) {
      const c = part.charCodeAt(i);
      if (c < 0x20 || c === 0x7f) {
        return false;
      }
    }
  }
  return true;
}

/** Percent-encodes each segment of a relative path for use in a URL. */
export function encodeRelForUrl(path: string): string {
  return splitPath(path).map(encodeURIComponent).join('/');
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

/** 2026-12-24 1530 — local time, safe in file names on every platform. */
export function fileStamp(date: Date): string {
  return (
    date.getFullYear() +
    '-' +
    pad2(date.getMonth() + 1) +
    '-' +
    pad2(date.getDate()) +
    ' ' +
    pad2(date.getHours()) +
    pad2(date.getMinutes())
  );
}

/** Strips characters that are not allowed in file names on common platforms. */
export function sanitiseName(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return cleaned.length > 0 ? cleaned : 'untitled';
}

/**
 * "Notes/Idea.md" -> "Notes/Idea (conflict Supernote 2026-12-24 1530).md".
 * `taken` reports whether a candidate is already in use; a counter is added
 * until the name is free.
 */
export function conflictCopyPath(
  path: string,
  label: string,
  date: Date,
  taken: (candidate: string) => boolean,
): string {
  const dir = dirname(path);
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const tag = 'conflict ' + sanitiseName(label) + ' ' + fileStamp(date);
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? '' : ' ' + i;
    const candidate = joinRel(dir, stem + ' (' + tag + suffix + ')' + ext);
    if (!taken(candidate)) {
      return candidate;
    }
  }
  return joinRel(dir, stem + ' (' + tag + ' ' + date.getTime() + ')' + ext);
}

/** True when `path` is `folder` itself or lies inside it (case-insensitive). */
export function isInside(path: string, folder: string): boolean {
  const p = pathKey(normaliseRel(path));
  const f = pathKey(normaliseRel(folder));
  if (f.length === 0) {
    return true;
  }
  return p === f || p.startsWith(f + '/');
}
