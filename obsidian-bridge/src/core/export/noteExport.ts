/**
 * Turns a handwritten Supernote notebook into something Obsidian can use: a
 * Markdown note with one section per page, the page images as attachments,
 * and - when the device can recognise the handwriting - the text of each
 * page, so the notebook becomes searchable and linkable in the vault.
 *
 * The Markdown note belongs to the user. Only the block between the two
 * marker lines is rewritten on later exports; anything written around it in
 * Obsidian stays exactly as it is.
 */

import {normaliseText} from '../bytes';
import {atomicCopy, readTextIfExists, rewriteText, type FsAdapter} from '../fs';
import {basename, dirname, joinAbs, joinRel, pathKey, sanitiseName, splitPath, stripExt} from '../paths';
import {SyncError, errorMessage} from '../sync/types';

export interface ExportSettings {
  /** Vault folder the Markdown notes go to. */
  folder: string;
  /** Vault folder the page images go to. */
  attachments: string;
  includeImages: boolean;
  /** 1 = page size, 2 = double resolution. */
  imageScale: number;
  recogniseText: boolean;
  /**
   * Also keep a copy of the notebook file itself next to its Markdown note,
   * as a backup that tools reading the `.note` format can open.
   */
  includeOriginal: boolean;
}

export const DEFAULT_EXPORT: ExportSettings = {
  folder: 'Supernote',
  attachments: 'Supernote/attachments',
  includeImages: true,
  imageScale: 1,
  recogniseText: true,
  includeOriginal: false,
};

export interface PageText {
  text: string;
  /** Recognised text of the headings marked as titles on the page. */
  titles: string[];
}

/** What the platform has to provide to read a notebook. */
export interface NoteSource {
  pageCount(notePath: string): Promise<number>;
  /** Renders a page (0-based) to a PNG at an absolute path ending in `.png`. */
  renderPage(notePath: string, page: number, pngPath: string, scale: number): Promise<void>;
  /**
   * Recognised handwriting of a page; null when the page has none to offer.
   * Fails when recognition itself did not work - the page is then exported as
   * a picture and the reason is passed on to the user.
   */
  recognisePage(notePath: string, page: number): Promise<PageText | null>;
  /** Words marked as keywords anywhere in the notebook. */
  keywords(notePath: string, pages: number): Promise<string[]>;
  /** Stops a recognition that is taking too long. */
  cancelRecognition?(): Promise<void>;
}

export interface PageExport {
  /** 0-based page index. */
  page: number;
  /** Vault path of the page image, or null when images are off. */
  image: string | null;
  text: string | null;
  titles: string[];
}

export interface NoteExportInput {
  /** Notebook path as shown to the user, e.g. `Note/Work/Meeting.note`. */
  sourceLabel: string;
  title: string;
  pages: PageExport[];
  keywords: string[];
  /** When the notebook was last changed. */
  modified: Date;
  /** Vault path of the copy of the notebook file, when one is kept. */
  original?: string | null;
}

export const MARKER_BEGIN = '%% supernote:begin';
export const MARKER_END = '%% supernote:end';
const BEGIN_LINE = MARKER_BEGIN + ' \u2014 this block is rewritten on every export; write your own notes outside it %%';
const END_LINE = MARKER_END + ' %%';

function pad(n: number, width: number): string {
  let s = String(n);
  while (s.length < width) {
    s = '0' + s;
  }
  return s;
}

function stamp(date: Date): string {
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1, 2) +
    '-' +
    pad(date.getDate(), 2) +
    ' ' +
    pad(date.getHours(), 2) +
    ':' +
    pad(date.getMinutes(), 2)
  );
}

/**
 * Makes recognised handwriting safe to put in a note: text such as
 * "# 1 priority" or "*important*" must show up as written instead of turning
 * into a heading, a tag or emphasis.
 */
export function escapeMarkdown(text: string): string {
  return normaliseText(text)
    .split('\n')
    .map(line => {
      let out = line.replace(/[\\`*_[\]<#$]/g, '\\$&').replace(/~~|==|%%/g, m => '\\' + m[0] + '\\' + m[1]);
      // Markers that only mean something at the start of a line.
      out = out.replace(/^(\s*)([>+-])(?=\s|$)/, '$1\\$2');
      out = out.replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, '$1$2\\$3');
      out = out.replace(/^(\s*)(={3,}|-{3,})\s*$/, '$1\\$2');
      out = out.replace(/^(\s*)\|/, '$1\\|');
      return out.replace(/\s+$/, '');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Turns a keyword into a tag Obsidian accepts, or null if nothing usable is left. */
export function keywordTag(keyword: string): string | null {
  let tag = '';
  for (const ch of keyword.trim()) {
    const code = ch.codePointAt(0) as number;
    const ok =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      ch === '_' ||
      ch === '-' ||
      ch === '/' ||
      code >= 0x80;
    if (ok) {
      tag += ch;
    } else if (/\s/.test(ch) && tag.length > 0 && tag[tag.length - 1] !== '-') {
      tag += '-';
    }
  }
  tag = tag.replace(/^[-/]+|[-/]+$/g, '');
  if (tag.length === 0) {
    return null;
  }
  // Obsidian does not treat a number on its own as a tag.
  return /^\d+$/.test(tag) ? 'kw-' + tag : tag;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The block between the markers. */
export function buildGeneratedBlock(input: NoteExportInput): string {
  const lines: string[] = [BEGIN_LINE];
  const count = input.pages.length;
  lines.push(
    '*' +
      escapeMarkdown(input.sourceLabel) +
      ' \u00b7 ' +
      count +
      (count === 1 ? ' page' : ' pages') +
      ' \u00b7 last changed ' +
      stamp(input.modified) +
      '*',
  );
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const keyword of input.keywords) {
    const tag = keywordTag(keyword);
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      tags.push('#' + tag);
    }
  }
  if (tags.length > 0) {
    lines.push('', 'Keywords: ' + tags.join(' '));
  }
  if (input.original) {
    lines.push('', 'Notebook file: [[' + input.original + ']]');
  }
  for (const page of input.pages) {
    const titles = page.titles.map(t => escapeMarkdown(oneLine(t))).filter(t => t.length > 0);
    lines.push('', '## Page ' + (page.page + 1) + (titles.length > 0 ? ' \u2014 ' + titles.join(' \u00b7 ') : ''));
    if (page.image) {
      lines.push('![[' + page.image + ']]');
    }
    const text = page.text ? escapeMarkdown(page.text) : '';
    if (text.length > 0) {
      lines.push('', text);
    }
  }
  lines.push('', END_LINE);
  return lines.join('\n');
}

function isMarker(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith(marker) && trimmed.endsWith('%%') && trimmed.length >= marker.length + 2;
}

/**
 * Puts a freshly generated block into the note. A new note gets properties
 * and a title; an existing note only has its block replaced.
 */
export function mergeExport(existing: string | null, input: NoteExportInput): string {
  const block = buildGeneratedBlock(input);
  if (existing === null || existing.trim().length === 0) {
    return (
      '---\n' +
      'supernote: ' +
      JSON.stringify(input.sourceLabel) +
      '\ntags:\n  - supernote\n---\n\n' +
      '# ' +
      escapeMarkdown(oneLine(input.title)) +
      '\n\n' +
      block +
      '\n'
    );
  }
  const lines = existing.split('\n');
  let begin = -1;
  let end = -1;
  for (let i = 0; i < lines.length; i++) {
    if (begin === -1) {
      if (isMarker(lines[i], MARKER_BEGIN)) {
        begin = i;
      }
    } else if (isMarker(lines[i], MARKER_END)) {
      end = i;
      break;
    }
  }
  if (begin !== -1 && end !== -1) {
    const crlf = lines[begin].endsWith('\r');
    const blockLines = block.split('\n');
    const replacement = crlf ? blockLines.map(l => l + '\r') : blockLines;
    // The line after the block keeps its own ending; the last block line must
    // not carry "\r" if it is also the last line of the file.
    if (crlf && end === lines.length - 1) {
      replacement[replacement.length - 1] = blockLines[blockLines.length - 1];
    }
    return lines
      .slice(0, begin)
      .concat(replacement, lines.slice(end + 1))
      .join('\n');
  }
  // No complete block (the markers were edited away): drop any stray marker
  // and add a new block at the end, leaving everything else untouched.
  const kept = lines.filter(line => !isMarker(line, MARKER_BEGIN) && !isMarker(line, MARKER_END));
  let text = kept.join('\n').replace(/\s+$/, '');
  text = text.length > 0 ? text + '\n\n' : '';
  return text + block + '\n';
}

/** Where a notebook's Markdown note and page images live in the vault. */
export interface ExportPaths {
  /** Vault path of the Markdown note. */
  note: string;
  /** Vault folder of the page images. */
  images: string;
  /** Vault path of the copy of the notebook file. */
  original: string;
  title: string;
}

/**
 * @param noteRel notebook path relative to the device's Note folder, e.g. `Work/Meeting.note`
 */
export function exportPaths(noteRel: string, settings: ExportSettings): ExportPaths {
  // Names starting with a dot are hidden files in a vault and would not sync.
  const visible = (name: string) => sanitiseName(name.replace(/^\.+/, ''));
  const parts = splitPath(noteRel);
  const file = parts.pop() ?? '';
  const stem = visible(/\.note$/i.test(file) ? file.slice(0, -5) : stripExt(file));
  const sub = parts.map(visible).join('/');
  return {
    note: joinRel(settings.folder, sub, stem + '.md'),
    images: joinRel(settings.attachments, sub, stem),
    original: joinRel(settings.folder, sub, stem + '.note'),
    title: stem,
  };
}

export function pageImageName(page: number): string {
  return 'page-' + pad(page + 1, 3) + '.png';
}

// ---------------------------------------------------------------------------
// Remembering what was exported
// ---------------------------------------------------------------------------

export interface ExportRecord {
  size: number;
  mtimeMs: number;
  pages: number;
  /** Settings the export was made with; a change means exporting again. */
  settingsKey: string;
}

export interface ExportState {
  version: 1;
  notes: Record<string, ExportRecord>;
}

export function emptyExportState(): ExportState {
  return {version: 1, notes: {}};
}

export function parseExportState(text: string | null): ExportState {
  if (text === null) {
    return emptyExportState();
  }
  try {
    const raw = JSON.parse(text);
    if (!raw || raw.version !== 1 || typeof raw.notes !== 'object' || raw.notes === null) {
      return emptyExportState();
    }
    const notes: Record<string, ExportRecord> = {};
    for (const key of Object.keys(raw.notes)) {
      const r = raw.notes[key];
      if (
        r &&
        typeof r.size === 'number' &&
        typeof r.mtimeMs === 'number' &&
        typeof r.pages === 'number' &&
        typeof r.settingsKey === 'string'
      ) {
        notes[key] = {size: r.size, mtimeMs: r.mtimeMs, pages: r.pages, settingsKey: r.settingsKey};
      }
    }
    return {version: 1, notes};
  } catch {
    return emptyExportState();
  }
}

export function settingsKey(settings: ExportSettings): string {
  return [
    settings.folder,
    settings.attachments,
    settings.includeImages ? 'img' + settings.imageScale : 'noimg',
    settings.recogniseText ? 'text' : 'notext',
    settings.includeOriginal ? 'orig' : 'noorig',
  ].join('|');
}

export interface NoteFile {
  /** Absolute path of the notebook on the device. */
  abs: string;
  /** Path relative to the Note folder. */
  rel: string;
  size: number;
  mtimeMs: number;
}

export type NoteStatus = 'new' | 'changed' | 'exported';

export function noteStatus(note: NoteFile, state: ExportState, settings: ExportSettings): NoteStatus {
  const record = state.notes[pathKey(note.rel)];
  if (!record) {
    return 'new';
  }
  if (record.size !== note.size || record.mtimeMs !== note.mtimeMs || record.settingsKey !== settingsKey(settings)) {
    return 'changed';
  }
  return 'exported';
}

// ---------------------------------------------------------------------------
// Exporting
// ---------------------------------------------------------------------------

export interface ExportDeps {
  fs: FsAdapter;
  source: NoteSource;
  /** Absolute path of the vault folder on the device. */
  vaultRoot: string;
  /** Absolute path of a folder for temporary files, on the same storage as the vault. */
  tempDir: string;
  /** Label of the Note folder in the generated text, e.g. `Note`. */
  noteRootLabel: string;
  /** Longest a single page may take to recognise. */
  recogniseTimeoutMs?: number;
}

export interface ExportProgress {
  page: number;
  pages: number;
}

export interface ExportOutcome {
  /** Vault path of the Markdown note. */
  note: string;
  pages: number;
  imagesWritten: number;
  imagesUnchanged: number;
  pagesWithText: number;
  /** Pages whose handwriting could not be read (they are in the note as pictures only). */
  textFailures: number;
  /** Why, for the first of those pages. */
  textProblem: string | null;
  noteChanged: boolean;
  /** Whether the copy of the notebook file was written. */
  originalCopied: boolean;
  record: ExportRecord;
}

type Timed<T> = {ok: true; value: T} | {ok: false; reason: string};

/** Waits for `work`, but not for ever. Never fails: what went wrong is part of the answer. */
function withTimeout<T>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<Timed<T>> {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        onTimeout?.();
        resolve({ok: false, reason: 'it took longer than ' + Math.max(1, Math.round(ms / 1000)) + ' seconds'});
      }
    }, ms);
    work.then(
      value => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ok: true, value});
        }
      },
      error => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ok: false, reason: errorMessage(error)});
        }
      },
    );
  });
}

let tempCounter = 0;

/** Exports one notebook into the vault. */
export async function exportNote(
  deps: ExportDeps,
  settings: ExportSettings,
  note: NoteFile,
  options: {onProgress?: (progress: ExportProgress) => void; cancel?: {cancelled: boolean}} = {},
): Promise<ExportOutcome> {
  const {fs, source} = deps;
  const paths = exportPaths(note.rel, settings);
  const pages = await source.pageCount(note.abs);
  if (!(pages >= 0) || pages > 5000) {
    throw new SyncError('storage', 'Could not read the notebook');
  }
  const imagesAbs = joinAbs(deps.vaultRoot, paths.images);
  const exported: PageExport[] = [];
  let imagesWritten = 0;
  let imagesUnchanged = 0;
  let pagesWithText = 0;
  let textFailures = 0;
  let textProblem: string | null = null;

  for (let page = 0; page < pages; page++) {
    if (options.cancel?.cancelled) {
      throw new SyncError('cancelled', 'Export was stopped');
    }
    options.onProgress?.({page, pages});
    let image: string | null = null;
    if (settings.includeImages) {
      const name = pageImageName(page);
      const target = imagesAbs + '/' + name;
      await fs.mkdirp(deps.tempDir);
      const temp = deps.tempDir + '/export-' + Date.now().toString(36) + '-' + ++tempCounter + '.png';
      try {
        await source.renderPage(note.abs, page, temp, settings.imageScale);
        const fresh = await fs.stat(temp);
        if (!fresh || fresh.size === 0) {
          throw new SyncError('storage', 'Page ' + (page + 1) + ' could not be drawn');
        }
        const current = await fs.stat(target);
        // Pages that did not change keep their file, so they are not sent again.
        const same =
          current !== null &&
          !current.isDir &&
          current.size === fresh.size &&
          (await fs.readBase64(target)) === (await fs.readBase64(temp));
        if (same) {
          imagesUnchanged++;
        } else {
          await fs.mkdirp(imagesAbs);
          await fs.move(temp, target);
          imagesWritten++;
        }
      } finally {
        await fs.remove(temp).catch(() => undefined);
      }
      image = paths.images + '/' + name;
    }
    let text: PageText | null = null;
    if (settings.recogniseText) {
      const started = (async () => source.recognisePage(note.abs, page))();
      const read = await withTimeout(started, deps.recogniseTimeoutMs ?? 60000, () => {
        source.cancelRecognition?.().catch(() => undefined);
      });
      if (read.ok) {
        text = read.value;
      } else {
        // The page is still exported, as a picture.
        textFailures++;
        textProblem = textProblem ?? read.reason;
      }
      if (text && text.text.trim().length > 0) {
        pagesWithText++;
      }
    }
    exported.push({page, image, text: text ? text.text : null, titles: text ? text.titles : []});
  }
  if (options.cancel?.cancelled) {
    throw new SyncError('cancelled', 'Export was stopped');
  }
  options.onProgress?.({page: pages, pages});

  // Images of pages that no longer exist.
  const stale = await fs.stat(imagesAbs);
  if (stale && stale.isDir) {
    for (const entry of await fs.readDir(imagesAbs)) {
      const match = /^page-(\d{3,})\.png$/.exec(entry.name);
      if (match && !entry.isDir) {
        const index = parseInt(match[1], 10);
        if (index > pages || !settings.includeImages) {
          await fs.remove(imagesAbs + '/' + entry.name);
        }
      }
    }
    if ((await fs.readDir(imagesAbs)).length === 0) {
      await fs.remove(imagesAbs);
    }
  }

  // A copy of the notebook itself. It is refreshed when the notebook is
  // newer or a different size; an existing copy is otherwise left alone.
  let originalCopied = false;
  if (settings.includeOriginal) {
    const target = joinAbs(deps.vaultRoot, paths.original);
    const have = await fs.stat(target);
    if (!have || have.isDir || have.size !== note.size || have.mtimeMs < note.mtimeMs) {
      await atomicCopy(fs, note.abs, target);
      originalCopied = true;
    }
  }

  const keywords = await source.keywords(note.abs, pages).catch(() => [] as string[]);
  const noteAbs = joinAbs(deps.vaultRoot, paths.note);
  const existing = await readTextIfExists(fs, noteAbs);
  const merged = mergeExport(existing, {
    sourceLabel: joinRel(deps.noteRootLabel, note.rel),
    title: paths.title,
    pages: exported,
    keywords,
    modified: new Date(note.mtimeMs),
    original: settings.includeOriginal ? paths.original : null,
  });
  const noteChanged = merged !== existing;
  if (noteChanged) {
    await rewriteText(fs, noteAbs, merged);
  }
  return {
    note: paths.note,
    pages,
    imagesWritten,
    imagesUnchanged,
    pagesWithText,
    textFailures,
    textProblem,
    noteChanged,
    originalCopied,
    record: {size: note.size, mtimeMs: note.mtimeMs, pages, settingsKey: settingsKey(settings)},
  };
}

/** Notebook path relative to the Note folder; just the file name when it lives elsewhere. */
export function noteRelPath(noteAbs: string, noteRoot: string): string {
  const root = noteRoot.replace(/\/+$/, '');
  if (noteAbs.toLowerCase().startsWith(root.toLowerCase() + '/')) {
    return noteAbs.slice(root.length + 1);
  }
  return basename(noteAbs);
}

export function isNotebook(path: string): boolean {
  return /\.note$/i.test(path) && !basename(path).startsWith('.');
}

/** Folder shown for a notebook in lists; empty for the top level. */
export function noteFolder(rel: string): string {
  return dirname(rel);
}
