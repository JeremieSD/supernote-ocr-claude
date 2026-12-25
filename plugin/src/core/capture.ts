/**
 * Quick capture: text picked up on the Supernote (lasso-selected handwriting
 * that the device recognised, or a passage selected in a document) is added
 * to a note in the vault, so it turns up in Obsidian after the next sync.
 */

import {normaliseText} from './bytes';
import {readTextIfExists, rewriteText, type FsAdapter} from './fs';
import {extname, isSafeRelPath, joinAbs, joinRel, normaliseRel} from './paths';
import {SyncError} from './sync/types';

export type CaptureTarget = 'inbox' | 'daily';
export type CaptureFormat = 'bullet' | 'task' | 'quote';

export interface CaptureSettings {
  target: CaptureTarget;
  /** Vault path of the inbox note. */
  inboxPath: string;
  /** Vault folder of the daily notes, named YYYY-MM-DD.md like Obsidian's own. */
  dailyFolder: string;
  format: CaptureFormat;
  /** Put the time of day in front of the captured text. */
  timestamp: boolean;
  /** Mention where the text came from (notebook or document, and page). */
  includeSource: boolean;
}

export const DEFAULT_CAPTURE: CaptureSettings = {
  target: 'inbox',
  inboxPath: 'Inbox.md',
  dailyFolder: 'Daily',
  format: 'bullet',
  timestamp: true,
  includeSource: true,
};

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

export function dayStamp(date: Date): string {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

export function clockStamp(date: Date): string {
  return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

/** Vault path of the note a capture made now goes to. */
export function captureTargetPath(settings: CaptureSettings, now: Date): string {
  if (settings.target === 'daily') {
    return joinRel(settings.dailyFolder.trim(), dayStamp(now) + '.md');
  }
  const path = normaliseRel(settings.inboxPath.trim());
  if (path.length === 0) {
    return DEFAULT_CAPTURE.inboxPath;
  }
  return extname(path) === '' ? path + '.md' : path;
}

/** Where captured text came from, e.g. a notebook page. */
export interface CaptureSource {
  /** File name, e.g. `Meeting.note` or `Book.pdf`. */
  name: string;
  /** 1-based page number, when known. */
  page?: number;
}

function sourceLabel(source: CaptureSource | undefined): string {
  if (!source || source.name.trim().length === 0) {
    return '';
  }
  // Brackets and asterisks in a file name must not break the note's formatting.
  const name = source.name.trim().replace(/[*_[\]`]/g, '\\$&');
  return name + (source.page && source.page > 0 ? ', p. ' + source.page : '');
}

/** Tidies captured text: trimmed, no blank-line runs, no trailing spaces. */
export function cleanCapture(text: string): string {
  return normaliseText(text)
    .split('\n')
    .map(line => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The Markdown for one capture. The text itself is kept as written, so a
 * handwritten `#idea` or `[[Project]]` becomes a real tag or link.
 */
export function formatCapture(text: string, settings: CaptureSettings, now: Date, source?: CaptureSource): string {
  const clean = cleanCapture(text);
  if (clean.length === 0) {
    return '';
  }
  const time = settings.timestamp ? clockStamp(now) : '';
  const from = settings.includeSource ? sourceLabel(source) : '';
  if (settings.format === 'quote') {
    const lines = clean.split('\n').map(line => (line.length > 0 ? '> ' + line : '>'));
    const credit = [from, time].filter(part => part.length > 0).join(' \u00b7 ');
    if (credit.length > 0) {
      lines.push('> \u2014 ' + credit);
    }
    return lines.join('\n');
  }
  // A list item: blank lines would end it, so paragraphs are joined up and
  // further lines are indented to stay part of the item.
  const body = clean.split('\n').filter(line => line.trim().length > 0);
  const lead = (settings.format === 'task' ? '- [ ] ' : '- ') + (time ? time + ' ' : '');
  const first = lead + body[0];
  const rest = body.slice(1).map(line => '  ' + line);
  const suffix = from.length > 0 ? ' *(' + from + ')*' : '';
  const all = [first].concat(rest);
  all[all.length - 1] += suffix;
  return all.join('\n');
}

function isListLine(line: string): boolean {
  return /^\s*([-*+]|\d{1,9}[.)])\s/.test(line) || /^\s{2,}\S/.test(line);
}

/**
 * Adds a capture to the end of a note. Consecutive bullets and tasks form
 * one list; quotes are kept apart by a blank line so they do not merge.
 */
export function appendCapture(
  existing: string | null,
  entry: string,
  settings: Pick<CaptureSettings, 'target' | 'format'>,
  path: string,
): string {
  if (entry.length === 0) {
    return existing ?? '';
  }
  if (existing === null || existing.trim().length === 0) {
    // A daily note is named after its date; an inbox gets a heading.
    if (settings.target === 'daily') {
      return entry + '\n';
    }
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    return '# ' + name + '\n\n' + entry + '\n';
  }
  const eol = /\r\n/.test(existing) ? '\r\n' : '\n';
  const body = existing.replace(/\s+$/, '');
  const lastLine = body.slice(body.lastIndexOf('\n') + 1).replace(/\r$/, '');
  const joinsList = settings.format !== 'quote' && isListLine(lastLine);
  const gap = joinsList ? eol : eol + eol;
  return body + gap + entry.split('\n').join(eol) + eol;
}

export interface CaptureResult {
  /** Vault path of the note the text was added to. */
  path: string;
  /** Whether the note had to be created. */
  created: boolean;
  entry: string;
}

/** Adds captured text to the inbox or daily note in the vault folder. */
export async function saveCapture(
  fs: FsAdapter,
  vaultRoot: string,
  settings: CaptureSettings,
  text: string,
  now: Date,
  source?: CaptureSource,
): Promise<CaptureResult> {
  const entry = formatCapture(text, settings, now, source);
  if (entry.length === 0) {
    throw new SyncError('config', 'There is no text to capture');
  }
  const path = captureTargetPath(settings, now);
  if (!isSafeRelPath(path)) {
    throw new SyncError('config', 'The capture note "' + path + '" is not a usable file name');
  }
  const abs = joinAbs(vaultRoot, path);
  const existing = await readTextIfExists(fs, abs);
  await rewriteText(fs, abs, appendCapture(existing, entry, settings, path));
  return {path, created: existing === null, entry};
}
