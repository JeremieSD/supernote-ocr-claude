/**
 * The Supernote plugin SDK (`sn-plugin-lib`), wrapped so the rest of the
 * plugin deals in plain values and readable errors.
 *
 * Every SDK call answers with `{success, result, error}`. `call` turns that
 * into a value or a thrown error with a message a person can act on.
 */

import {PluginCommAPI, PluginDocAPI, PluginFileAPI, PluginManager, PluginNoteAPI} from 'sn-plugin-lib';
import type {OpenFile, PermissionKind} from '../app/device';
import type {NoteSource, PageText} from '../core/export/noteExport';
import {SyncError, errorMessage} from '../core/sync/types';
import {lockPen} from './askNative';

interface ApiAnswer {
  success?: boolean;
  result?: unknown;
  error?: {code?: number; message?: string} | null;
}

interface PageSize {
  width: number;
  height: number;
}

/** The parts of an SDK element this plugin looks at. */
interface PageElement {
  uuid?: string;
  type?: number;
  numInPage?: number;
  recycle?: () => unknown;
}

const TYPE_STROKE = 0;
const TYPE_TEXT_FIRST = 500;
const TYPE_TEXT_LAST = 502;

const FILE_PERMISSIONS = [
  'plugin.permission.FILE:READ',
  'plugin.permission.FILE:WRITE',
  'plugin.permission.FILE:DELETE',
];
const INTERNET_PERMISSION = 'plugin.permission.INTERNET';
const OPEN_FILE_TIMEOUT_MS = 3000;

function problem(what: string, answer: ApiAnswer | null | undefined): SyncError {
  const code = answer?.error?.code;
  if (code === 1501 || code === 1503) {
    return new SyncError('permission', what + ' was not allowed. Allow file access for this plugin and try again.');
  }
  if (code === 1217) {
    return new SyncError('permission', what + ' failed: the file or folder is locked with a password.');
  }
  const detail = answer?.error?.message ? ': ' + answer.error.message : '';
  return new SyncError('storage', what + ' failed' + detail + (code !== undefined ? ' (code ' + code + ')' : ''));
}

async function call<T>(what: string, pending: Promise<unknown>): Promise<T> {
  let answer: ApiAnswer | null | undefined;
  try {
    answer = (await pending) as ApiAnswer | null | undefined;
  } catch (error) {
    throw new SyncError('storage', what + ' failed: ' + errorMessage(error));
  }
  if (answer && answer.success) {
    return answer.result as T;
  }
  throw problem(what, answer);
}

function isText(element: PageElement): boolean {
  const type = element.type ?? -1;
  return type === TYPE_STROKE || (type >= TYPE_TEXT_FIRST && type <= TYPE_TEXT_LAST);
}

/** Frees the device-side copies of page elements once they are no longer needed. */
function release(elements: PageElement[]): void {
  for (const element of elements) {
    try {
      if (typeof element.recycle === 'function') {
        element.recycle();
      } else if (element.uuid) {
        PluginCommAPI.recycleElement(element.uuid);
      }
    } catch {
      // Nothing to do; the device also clears this cache on its own.
    }
  }
}

function clean(text: unknown): string {
  return typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '';
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

function namesFor(kind: PermissionKind): string[] {
  return kind === 'files' ? FILE_PERMISSIONS : [INTERNET_PERMISSION];
}

/**
 * The device answers 0 (not allowed), 1 (allowed this time only) or 2
 * (always allowed), both when asked what holds and when the user has chosen;
 * -1 means the user closed the question without choosing.
 */
function allowed(answer: unknown): boolean {
  return answer === 1 || answer === 2 || answer === true;
}

export async function hasPermission(kind: PermissionKind): Promise<boolean> {
  for (const name of namesFor(kind)) {
    try {
      if (!allowed(await PluginManager.hasPermission(name))) {
        return false;
      }
    } catch {
      // System software from before plugin permissions existed: nothing to ask.
    }
  }
  return true;
}

export async function requestPermission(kind: PermissionKind): Promise<boolean> {
  const why =
    kind === 'files'
      ? 'This plugin reads your question, writes the answer and keeps a copy of your vault on this device.'
      : 'This plugin needs the network to sync your vault.';
  for (const name of namesFor(kind)) {
    try {
      if (allowed(await PluginManager.hasPermission(name))) {
        continue;
      }
      if (!allowed(await PluginManager.requestPermission(name, why))) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// The open notebook or document
// ---------------------------------------------------------------------------

export async function currentFile(): Promise<OpenFile | null> {
  try {
    // Seen on devices: this call can stay unanswered, and nothing must wait for it.
    const path = await Promise.race([
      call<string>('Finding the open file', PluginCommAPI.getCurrentFilePath()),
      new Promise<null>(resolve => setTimeout(() => resolve(null), OPEN_FILE_TIMEOUT_MS)),
    ]);
    if (typeof path !== 'string' || path.length === 0) {
      return null;
    }
    let page = 0;
    try {
      const n = await call<number>('Finding the open page', PluginCommAPI.getCurrentPageNum());
      page = typeof n === 'number' && n >= 0 ? n : 0;
    } catch {
      // The page is only used for a "p. 3" note next to captured text.
    }
    return {path, page};
  } catch {
    return null;
  }
}

async function currentPageSize(): Promise<PageSize | null> {
  const file = await currentFile();
  if (!file) {
    return null;
  }
  try {
    const size = await call<PageSize>('Reading the page size', PluginFileAPI.getPageSize(file.path, file.page));
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch {
    // Without a size the handwriting cannot be recognised; typed text still can be read.
    return null;
  }
}

/**
 * Text of the current lasso selection: typed text boxes as they are, and
 * handwriting through the device's handwriting recognition.
 */
export async function lassoText(): Promise<string> {
  const parts: string[] = [];
  let elements: PageElement[] = [];
  let failure: unknown = null;
  try {
    elements = (await call<PageElement[] | null>('Reading the selection', PluginCommAPI.getLassoElements())) ?? [];
    const usable = elements.filter(isText);
    if (usable.length > 0) {
      const size = await currentPageSize();
      if (size) {
        parts.push(
          clean(await call<string>('Recognising the handwriting', PluginCommAPI.recognizeElements(usable, size))),
        );
      }
    }
  } catch (error) {
    failure = error;
  } finally {
    release(elements);
  }
  if (parts.join('').length === 0) {
    // Recognition gave nothing: typed text boxes can still be read directly.
    try {
      const boxes =
        (await call<Array<{textContentFull?: string | null}> | null>(
          'Reading the selected text',
          PluginNoteAPI.getLassoText(),
        )) ?? [];
      for (const box of boxes) {
        parts.push(clean(box.textContentFull));
      }
    } catch (error) {
      failure = failure ?? error;
    }
  }
  const text = parts.filter(part => part.length > 0).join('\n');
  if (text.length === 0 && failure) {
    throw failure;
  }
  return text;
}

export async function selectedText(): Promise<string> {
  return clean(await call<string>('Reading the selected text', PluginDocAPI.getLastSelectedText()));
}

export async function saveCurrentNote(): Promise<void> {
  // The call can succeed and still answer "not saved".
  if ((await call<boolean>('Saving the notebook', PluginNoteAPI.saveCurrentNote())) !== true) {
    throw new SyncError('storage', 'The notebook could not be saved');
  }
}

export async function openNatively(path: string): Promise<boolean> {
  // -1 keeps the page the file was last open on.
  return (await call<boolean>('Opening the file', PluginFileAPI.openFile(path, -1))) === true;
}

export function closeView(): void {
  lockPen(false);
  PluginManager.closePluginView().catch(() => undefined);
}

export async function pluginDir(): Promise<string | null> {
  try {
    const dir = await PluginManager.getPluginDirPath();
    return typeof dir === 'string' && dir.length > 1 ? dir.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Notebooks
// ---------------------------------------------------------------------------

export class SupernoteNotes implements NoteSource {
  async pageCount(notePath: string): Promise<number> {
    const pages = await call<number>('Opening the notebook', PluginFileAPI.getNoteTotalPageNum(notePath));
    if (typeof pages !== 'number' || !(pages >= 0)) {
      throw new SyncError('storage', 'The notebook could not be read');
    }
    return pages;
  }

  async renderPage(notePath: string, page: number, pngPath: string, scale: number): Promise<void> {
    const ok = await call<boolean>(
      'Drawing page ' + (page + 1),
      // type 1: white background, as the page looks on the device.
      PluginFileAPI.generateNotePng({notePath, page, times: scale >= 2 ? 2 : 1, pngPath, type: 1}),
    );
    if (ok !== true) {
      throw new SyncError('storage', 'Page ' + (page + 1) + ' could not be drawn');
    }
  }

  async recognisePage(notePath: string, page: number): Promise<PageText | null> {
    let elements: PageElement[] = [];
    try {
      elements =
        (await call<PageElement[] | null>('Reading the page', PluginFileAPI.getElements(page, notePath))) ?? [];
      const usable = elements.filter(isText);
      if (usable.length === 0) {
        return {text: '', titles: []};
      }
      const size = await call<PageSize>('Reading the page size', PluginFileAPI.getPageSize(notePath, page));
      const text = clean(
        await call<string>('Recognising the handwriting', PluginCommAPI.recognizeElements(usable, size)),
      );
      return {text, titles: await this.titles(notePath, page, elements, size)};
    } finally {
      // A failure is passed on: the export keeps the page as a picture and
      // tells the user why its handwriting could not be read (the first use
      // of the recognition needs Wi-Fi to activate it, for one).
      release(elements);
    }
  }

  /** Text of the headings the user marked as titles on a page. */
  private async titles(notePath: string, page: number, elements: PageElement[], size: PageSize): Promise<string[]> {
    const out: string[] = [];
    try {
      const titles =
        (await call<Array<{controlTrailNums?: number[]; Y?: number}> | null>(
          'Reading the titles',
          PluginFileAPI.getTitles(notePath, [page]),
        )) ?? [];
      titles.sort((a, b) => (a.Y ?? 0) - (b.Y ?? 0));
      for (const title of titles.slice(0, 12)) {
        const nums = Array.isArray(title.controlTrailNums) ? title.controlTrailNums : [];
        const strokes = elements.filter(
          element => element.type === TYPE_STROKE && nums.indexOf(element.numInPage as number) !== -1,
        );
        if (strokes.length === 0) {
          continue;
        }
        const text = clean(
          await call<string>('Recognising a title', PluginCommAPI.recognizeElements(strokes, size)),
        ).replace(/\s+/g, ' ');
        if (text.length > 0 && text.length <= 120) {
          out.push(text);
        }
      }
    } catch {
      // Titles are a nicety; the page text is what matters.
    }
    return out;
  }

  async keywords(notePath: string, pages: number): Promise<string[]> {
    const list: number[] = [];
    for (let i = 0; i < pages; i++) {
      list.push(i);
    }
    if (list.length === 0) {
      return [];
    }
    const found =
      (await call<Array<{keyword?: string}> | null>(
        'Reading the keywords',
        PluginFileAPI.getKeyWords(notePath, list),
      )) ?? [];
    return found.map(item => clean(item.keyword)).filter(word => word.length > 0);
  }

  async cancelRecognition(): Promise<void> {
    await PluginCommAPI.cancelRecognize();
  }
}
