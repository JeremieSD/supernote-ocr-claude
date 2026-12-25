/**
 * Answered questions in the vault: a note for each one, or a callout in the
 * daily note, with a picture of what was lassoed.
 */

import {appendCapture, clockStamp, dayStamp} from './capture';
import {atomicCopy, exists, readTextIfExists, rewriteText, type FsAdapter} from './fs';
import {basename, joinAbs, joinRel} from './paths';

export interface AnswerSettings {
  save: 'off' | 'note' | 'daily';
  /** Vault folder for the notes, and for the pictures in `attachments` below it. */
  folder: string;
}

export const DEFAULT_ANSWERS: AnswerSettings = {save: 'note', folder: 'Ask Claude'};

/** What was asked and answered. The question is empty when it wasn't read. */
export interface Exchange {
  question: string;
  answer: string;
}

/** What goes into the vault, and where. Paths are vault paths. */
export interface AnswerEntry {
  /** Add to this note, instead of creating a new one. */
  append: boolean;
  note: string;
  text: string;
  picture: string;
}

const MAX_TITLE = 60;

/** Takes the question tag off the front of a reply. */
export function splitQuestion(reply: string): Exchange {
  const match = /^\s*<question>([\s\S]*?)<\/question>/i.exec(reply);
  return {
    question: match ? match[1].replace(/\s+/g, ' ').trim() : '',
    answer: reply
      .slice(match ? match[0].length : 0)
      .replace(/<\/?question>/gi, '')
      .trim(),
  };
}

/** The entry for one answer, or null when saving is turned off. */
export function answerEntry(
  settings: AnswerSettings,
  dailyFolder: string,
  from: {notePath: string; page: number},
  exchange: Exchange,
  now: Date,
): AnswerEntry | null {
  if (settings.save === 'off') {
    return null;
  }
  const day = dayStamp(now);
  const time = clockStamp(now);
  const stamp = `${day} ${time.replace(':', '')}`;
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const picture = joinRel(settings.folder, `attachments/${stamp}${seconds}.png`);
  const source = basename(from.notePath);
  // The notebook counts pages from 0.
  const page = from.page + 1;

  if (settings.save === 'daily') {
    const lines = [
      `[!question] ${exchange.question || 'Question'}`,
      ...exchange.answer.split('\n'),
      '',
      `![[${picture}]]`,
      `${source.replace(/[*_[\]`#]/g, '\\$&')}, p. ${page} \u00b7 ${time}`,
    ];
    return {
      append: true,
      note: joinRel(dailyFolder, day + '.md'),
      text: lines.map(line => `> ${line}`.trimEnd()).join('\n'),
      picture,
    };
  }

  const title = fileTitle(exchange.question);
  return {
    append: false,
    note: joinRel(settings.folder, `${stamp}${title && ' ' + title}.md`),
    text: [
      '---',
      `created: ${day}T${time}`,
      // A JSON string is also a valid YAML string.
      `source: ${JSON.stringify(source)}`,
      `page: ${page}`,
      'tags:',
      '  - ask-claude',
      '---',
      ...(exchange.question ? [`> ${exchange.question}`, ''] : []),
      exchange.answer,
      '',
      `![[${picture}]]`,
      '',
    ].join('\n'),
    picture,
  };
}

/** Writes the entry and the picture at `image`. Resolves to the note's vault path. */
export async function saveAnswer(fs: FsAdapter, vaultRoot: string, entry: AnswerEntry, image: string): Promise<string> {
  // First the picture, so that the note never shows a broken one.
  await atomicCopy(fs, image, joinAbs(vaultRoot, entry.picture));
  if (entry.append) {
    const abs = joinAbs(vaultRoot, entry.note);
    const existing = await readTextIfExists(fs, abs);
    const asQuote = {target: 'daily', format: 'quote'} as const;
    await rewriteText(fs, abs, appendCapture(existing, entry.text, asQuote, entry.note));
    return entry.note;
  }
  const base = entry.note.replace(/\.md$/, '');
  let note = entry.note;
  for (let n = 2; await exists(fs, joinAbs(vaultRoot, note)); n++) {
    note = `${base} ${n}.md`;
  }
  await rewriteText(fs, joinAbs(vaultRoot, note), entry.text);
  return note;
}

/** Without the characters that Android or Obsidian links don't accept. */
function fileTitle(question: string): string {
  const clean = question
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(clean);
  const short =
    characters.length <= MAX_TITLE
      ? clean
      : characters
          .slice(0, MAX_TITLE)
          .join('')
          .replace(/\s\S*$/, '');
  return short.replace(/[. ]+$/, '');
}
