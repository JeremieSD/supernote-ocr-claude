import type {ObsidianSettings, VaultEntry} from './native';
import type {Selection} from './notebook';

/** What was asked and answered. The question is empty when it wasn't read. */
export type Exchange = {question: string; answer: string};

const FOLDER = 'Ask Claude';
const PICTURES = `${FOLDER}/attachments`;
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

/** The note for one answer, or null when saving is turned off. */
export function vaultEntry(
  settings: ObsidianSettings,
  selection: Pick<Selection, 'notePath' | 'page' | 'image'>,
  exchange: Exchange,
  now: Date,
): VaultEntry | null {
  const {mode, vault, dailyFolder} = settings;
  if (mode === 'OFF') {
    return null;
  }
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(two)
    .join('-');
  const time = [now.getHours(), now.getMinutes()].map(two).join(':');
  const compact = time.replace(':', '');
  const picture = `${PICTURES}/${day} ${compact}${two(now.getSeconds())}.png`;
  const source = selection.notePath.split('/').pop() ?? '';
  // Pages are counted from 0 by the notebook.
  const page = selection.page + 1;
  const common = {vault, picture, imagePath: selection.image};

  if (mode === 'DAILY') {
    const lines = [
      `[!question] ${exchange.question || 'Question'}`,
      ...exchange.answer.split('\n'),
      '',
      `![[${picture}]]`,
      `${escapeMarkdown(source)}, p. ${page} · ${time}`,
    ];
    return {
      ...common,
      append: true,
      note: [dailyFolder, `${day}.md`].filter(Boolean).join('/'),
      text: lines.map(line => `> ${line}`.trimEnd()).join('\n'),
    };
  }

  const title = fileTitle(exchange.question);
  return {
    ...common,
    append: false,
    note: `${FOLDER}/${day} ${compact}${title && ` ${title}`}.md`,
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
  };
}

const two = (n: number) => String(n).padStart(2, '0');

const escapeMarkdown = (text: string) => text.replace(/[*_[\]`#]/g, '\\$&');

/** Without the characters that Android or Obsidian links don't accept. */
function fileTitle(question: string): string {
  const clean = question
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = [...clean];
  const short =
    characters.length <= MAX_TITLE
      ? clean
      : characters
          .slice(0, MAX_TITLE)
          .join('')
          .replace(/\s\S*$/, '');
  return short.replace(/[. ]+$/, '');
}
