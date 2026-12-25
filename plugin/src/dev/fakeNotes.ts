/**
 * Stand-in for the device's notebooks, for tests and the browser preview.
 */

import {base64FromText} from '../core/bytes';
import type {FsAdapter} from '../core/fs';
import type {NoteSource, PageText} from '../core/export/noteExport';

export interface FakePage {
  /** Stands for the page's ink; the "image" is derived from it. */
  ink: string;
  text?: string | null;
  titles?: string[];
  /** Makes recognition of this page hang, like a device that is busy. */
  slow?: boolean;
  /** Makes recognition of this page fail with this message. */
  fails?: string;
}

export interface FakeNote {
  pages: FakePage[];
  keywords?: string[];
}

/** A 1x1 white PNG, so previews have something real to draw. */
export const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP6DwABBQECz6AuzQAAAABJRU5ErkJggg==';

export class FakeNoteSource implements NoteSource {
  readonly notes = new Map<string, FakeNote>();
  /** Calls made, e.g. "render /Note/A.note 0". */
  readonly calls: string[] = [];
  /** When set, page images are real PNG data instead of readable text. */
  realImages = false;

  constructor(private readonly fs: FsAdapter) {}

  private get(notePath: string): FakeNote {
    const note = this.notes.get(notePath);
    if (!note) {
      throw new Error('Cannot open ' + notePath);
    }
    return note;
  }

  async pageCount(notePath: string): Promise<number> {
    return this.get(notePath).pages.length;
  }

  async renderPage(notePath: string, page: number, pngPath: string, scale: number): Promise<void> {
    this.calls.push('render ' + notePath + ' ' + page);
    if (!pngPath.endsWith('.png')) {
      throw new Error('pngPath must end with .png');
    }
    const ink = this.get(notePath).pages[page].ink;
    await this.fs.writeBase64(pngPath, this.realImages ? TINY_PNG : base64FromText('PNG x' + scale + ': ' + ink));
  }

  async recognisePage(notePath: string, page: number): Promise<PageText | null> {
    this.calls.push('recognise ' + notePath + ' ' + page);
    const data = this.get(notePath).pages[page];
    if (data.slow) {
      return new Promise<PageText | null>(() => undefined);
    }
    if (data.fails) {
      throw new Error(data.fails);
    }
    if (data.text === null || data.text === undefined) {
      return null;
    }
    return {text: data.text, titles: data.titles ?? []};
  }

  async keywords(notePath: string): Promise<string[]> {
    return this.get(notePath).keywords ?? [];
  }
}
