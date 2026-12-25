/**
 * A Markdown reader for Obsidian notes.
 *
 * It covers what vault notes actually use - headings, lists and tasks,
 * quotes and callouts, tables, code, wikilinks, embeds, tags, highlights,
 * comments and properties - and turns a note into a flat list of blocks that
 * is cheap to draw on an e-ink screen.
 *
 * Two properties matter more than completeness: it never throws, whatever
 * the input, and its running time stays proportional to the size of the note.
 */

import {normaliseText} from '../bytes';

export type LinkKind = 'wiki' | 'internal' | 'external';

export type Inline =
  | {type: 'text'; text: string}
  | {type: 'strong' | 'em' | 'strike' | 'highlight'; children: Inline[]}
  | {type: 'code'; text: string}
  | {type: 'link'; kind: LinkKind; target: string; anchor: string; children: Inline[]}
  | {type: 'embed'; kind: LinkKind; target: string; anchor: string; alt: string}
  | {type: 'tag'; tag: string}
  | {type: 'footnote'; id: string}
  | {type: 'break'};

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | {type: 'heading'; level: number; inlines: Inline[]; line: number}
  | {type: 'paragraph'; inlines: Inline[]; line: number}
  | {
      type: 'item';
      depth: number;
      marker: 'bullet' | 'number' | 'task';
      number: number;
      checked: boolean;
      inlines: Inline[];
      line: number;
    }
  | {type: 'code'; lang: string; text: string; line: number}
  | {type: 'quote'; blocks: Block[]; line: number}
  | {type: 'callout'; kind: string; title: Inline[]; blocks: Block[]; line: number}
  | {type: 'table'; header: Inline[][]; align: Align[]; rows: Inline[][][]; line: number}
  | {type: 'rule'; line: number}
  | {type: 'footnote'; id: string; inlines: Inline[]; line: number};

export interface Property {
  key: string;
  value: string;
}

export interface Doc {
  /** Properties from the note's front matter, or null if it has none. */
  properties: Property[] | null;
  blocks: Block[];
}

const MAX_QUOTE_DEPTH = 6;
const MAX_INLINE_DEPTH = 6;
const MAX_LINK_TEXT = 1000;
/** Longest link address that is scanned character by character. */
const MAX_DESTINATION = 2048;
/**
 * Characters one block may spend looking ahead for links that turn out not
 * to be links. Ordinary notes use a tiny fraction of it; text built to be
 * slow simply stops getting its brackets examined.
 */
const LOOKAHEAD_BUDGET = 200000;

// ---------------------------------------------------------------------------
// Front matter
// ---------------------------------------------------------------------------

export interface FrontMatterSplit {
  /** The YAML between the fences, or null when the note has no front matter. */
  raw: string | null;
  /** Index of the first line after the front matter. */
  bodyLine: number;
}

/** Finds the front matter in a note already split into lines. */
export function findFrontMatter(lines: string[]): FrontMatterSplit {
  if (lines.length === 0 || !/^---[ \t]*$/.test(lines[0])) {
    return {raw: null, bodyLine: 0};
  }
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i])) {
      return {raw: lines.slice(1, i).join('\n'), bodyLine: i + 1};
    }
  }
  return {raw: null, bodyLine: 0};
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2) {
    const first = v[0];
    const last = v[v.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return v.slice(1, -1);
    }
  }
  return v;
}

/**
 * Reads the simple `key: value` and list properties Obsidian writes. Anything
 * more elaborate is shown as it is written rather than interpreted.
 */
export function parseProperties(raw: string): Property[] {
  const out: Property[] = [];
  const lines = raw.split('\n');
  let current: Property | null = null;
  const items: string[] = [];
  const close = () => {
    if (current) {
      if (items.length > 0) {
        current.value = current.value.length > 0 ? current.value + ' ' + items.join(', ') : items.join(', ');
      }
      out.push(current);
    }
    current = null;
    items.length = 0;
  };
  for (const line of lines) {
    if (/^\s*(#.*)?$/.test(line)) {
      continue;
    }
    const top = /^([^\s:#][^:]*):(?:[ \t]+(.*))?$/.exec(line);
    if (top) {
      close();
      let value = (top[2] ?? '').trim();
      const inlineList = /^\[(.*)\]$/.exec(value);
      if (inlineList) {
        value = inlineList[1]
          .split(',')
          .map(unquote)
          .filter(v => v.length > 0)
          .join(', ');
      } else if (value === '|' || value === '>' || value === '|-' || value === '>-') {
        value = '';
      } else {
        value = unquote(value);
      }
      current = {key: top[1].trim(), value};
      continue;
    }
    const item = /^\s*-[ \t]+(.*)$/.exec(line);
    if (item && current) {
      items.push(unquote(item[1]));
      continue;
    }
    if (current) {
      // A continuation line of a multi-line value.
      const extra = line.trim();
      current.value = current.value.length > 0 ? current.value + ' ' + extra : extra;
    }
  }
  close();
  return out;
}

// ---------------------------------------------------------------------------
// Inline text
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  copy: '\u00a9',
  rarr: '\u2192',
  larr: '\u2190',
};

const ESCAPABLE = '\\`*_{}[]()<>#+-.!|~=%$^&:"\'/,;?@';

function isSpace(ch: string | undefined): boolean {
  return ch === undefined || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\u00a0';
}

function isWordChar(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code >= 0x80;
}

function isTagChar(ch: string | undefined): boolean {
  return ch !== undefined && (isWordChar(ch) || ch === '_' || ch === '-' || ch === '/');
}

function safeUriDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Splits `Note#Heading` into the note and the part after the first `#`. */
function splitAnchor(target: string): {target: string; anchor: string} {
  const hash = target.indexOf('#');
  if (hash === -1) {
    return {target: target.trim(), anchor: ''};
  }
  return {target: target.slice(0, hash).trim(), anchor: target.slice(hash + 1).trim()};
}

function classifyHref(href: string): LinkKind {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || href.startsWith('//') ? 'external' : 'internal';
}

interface Scan {
  text: string;
  /** Delimiters for which a search already ran to the end without a match. */
  noCloser: Record<string, boolean>;
  depth: number;
  /** Position of the last ")" and "]" in the text; -2 until looked up. */
  lastParen: number;
  lastBracket: number;
  budget: number;
}

function newScan(text: string, depth: number): Scan {
  return {text, noCloser: {}, depth, lastParen: -2, lastBracket: -2, budget: LOOKAHEAD_BUDGET};
}

/**
 * Like indexOf, but only looks `window` characters ahead, so that text full
 * of openers without closers cannot make every search walk the whole note.
 */
function findWithin(text: string, needle: string, from: number, window: number): number {
  if (from + window >= text.length) {
    return text.indexOf(needle, from);
  }
  const at = text.slice(from, from + window + needle.length - 1).indexOf(needle);
  return at === -1 ? -1 : from + at;
}

/** indexOf that remembers when the needle does not occur any more. */
function findFrom(scan: Scan, needle: string, from: number): number {
  if (scan.noCloser[needle]) {
    return -1;
  }
  const at = scan.text.indexOf(needle, from);
  if (at === -1) {
    scan.noCloser[needle] = true;
  }
  return at;
}

/** Length of the run of `ch` starting at `i`. */
function runLength(text: string, i: number, ch: string): number {
  let n = 0;
  while (text[i + n] === ch) {
    n++;
  }
  return n;
}

/** End index (exclusive) of the code span starting at the backtick run at `i`, or -1. */
function codeSpanEnd(scan: Scan, i: number): {contentStart: number; contentEnd: number; end: number} | null {
  const {text} = scan;
  const open = runLength(text, i, '`');
  const key = '`' + open;
  if (scan.noCloser[key]) {
    return null;
  }
  let j = i + open;
  while (j < text.length) {
    const next = text.indexOf('`', j);
    if (next === -1) {
      break;
    }
    const close = runLength(text, next, '`');
    if (close === open) {
      return {contentStart: i + open, contentEnd: next, end: next + close};
    }
    j = next + close;
  }
  scan.noCloser[key] = true;
  return null;
}

/**
 * Finds where emphasis opened at `i` with `delim` closes. Code spans, escapes
 * and wikilinks in between are skipped so their contents cannot close it.
 */
function findCloser(scan: Scan, from: number, delim: string): number {
  const {text} = scan;
  if (scan.noCloser[delim]) {
    return -1;
  }
  const ch = delim[0];
  const len = delim.length;
  let j = from;
  while (j < text.length) {
    const c = text[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '`') {
      const span = codeSpanEnd(scan, j);
      j = span ? span.end : j + runLength(text, j, '`');
      continue;
    }
    if (c === '[' && text[j + 1] === '[') {
      const end = findWithin(text, ']]', j + 2, MAX_LINK_TEXT);
      if (end !== -1) {
        j = end + 2;
        continue;
      }
    }
    if (c === ch) {
      const run = runLength(text, j, ch);
      // A single delimiter only closes on a single one, so that the strong
      // emphasis in "*a **b** c*" is left for the inner pass.
      const fits = len === 1 ? run === 1 : run >= len;
      if (fits && j > from && !isSpace(text[j - 1])) {
        const closeAt = j + run - len;
        if (ch !== '_' || !isWordChar(text[j + run])) {
          return closeAt;
        }
      }
      j += run;
      continue;
    }
    j++;
  }
  scan.noCloser[delim] = true;
  return -1;
}

const EMPHASIS_TYPE: Record<string, 'strong' | 'em' | 'strike' | 'highlight'> = {
  '**': 'strong',
  __: 'strong',
  '*': 'em',
  _: 'em',
  '~~': 'strike',
  '==': 'highlight',
};

function pushText(out: Inline[], text: string): void {
  if (text.length === 0) {
    return;
  }
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    out.push({type: 'text', text});
  }
}

/** Parses a wikilink body such as `Note#Heading|shown text`. */
function parseWikiBody(body: string): {target: string; anchor: string; label: string} {
  let bar = -1;
  for (let k = 0; k < body.length; k++) {
    if (body[k] === '|') {
      bar = k;
      break;
    }
  }
  let rawTarget = bar === -1 ? body : body.slice(0, bar);
  // Inside tables the bar is written "\|".
  if (rawTarget.endsWith('\\')) {
    rawTarget = rawTarget.slice(0, -1);
  }
  const alias = bar === -1 ? '' : body.slice(bar + 1).trim();
  const {target, anchor} = splitAnchor(rawTarget);
  let label = alias;
  if (label.length === 0) {
    const shownAnchor = anchor.replace(/^\^/, '');
    label = target.length > 0 ? (anchor.length > 0 ? target + ' \u203a ' + shownAnchor : target) : shownAnchor;
  }
  return {target, anchor, label};
}

/** Parses `(destination "title")` starting at the opening parenthesis. */
function parseDestination(scan: Scan, open: number): {href: string; end: number} | null {
  const {text} = scan;
  if (scan.lastParen === -2) {
    scan.lastParen = text.lastIndexOf(')');
  }
  if (scan.lastParen <= open || scan.budget <= 0) {
    return null; // nothing left that could close it
  }
  let j = open + 1;
  while (text[j] === ' ' || text[j] === '\t') {
    j++;
  }
  let href: string;
  if (text.startsWith('data:', j)) {
    // Embedded images can be megabytes long; they contain no brackets or spaces.
    const close = text.indexOf(')', j);
    href = text.slice(j, close);
    j = close;
  } else if (text[j] === '<') {
    const close = findWithin(text, '>', j + 1, MAX_DESTINATION);
    if (close === -1) {
      return null;
    }
    href = text.slice(j + 1, close);
    j = close + 1;
  } else {
    const start = j;
    const limit = Math.min(text.length, start + MAX_DESTINATION);
    let depth = 0;
    while (j < limit) {
      const c = text[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\n') {
        break;
      }
      if (c === '(') {
        depth++;
      } else if (c === ')') {
        if (depth === 0) {
          break;
        }
        depth--;
      }
      j++;
    }
    scan.budget -= j - start;
    href = text.slice(start, Math.min(j, text.length));
  }
  while (text[j] === ' ' || text[j] === '\t' || text[j] === '\n') {
    j++;
  }
  const quote = text[j];
  if (quote === '"' || quote === "'") {
    const close = findWithin(text, quote, j + 1, MAX_LINK_TEXT);
    if (close === -1) {
      return null;
    }
    j = close + 1;
    while (text[j] === ' ' || text[j] === '\t') {
      j++;
    }
  }
  if (text[j] !== ')') {
    return null;
  }
  return {href, end: j + 1};
}

/** Index of the bracket that closes the one at `open`, or -1. */
function matchBracket(scan: Scan, open: number): number {
  const {text} = scan;
  if (scan.lastBracket === -2) {
    scan.lastBracket = text.lastIndexOf(']');
  }
  if (scan.lastBracket <= open || scan.budget <= 0) {
    return -1;
  }
  let depth = 0;
  const limit = Math.min(text.length, open + MAX_LINK_TEXT);
  let j = open + 1;
  for (; j < limit; j++) {
    const c = text[j];
    if (c === '\\') {
      j++;
    } else if (c === '[') {
      depth++;
    } else if (c === ']') {
      if (depth === 0) {
        return j;
      }
      depth--;
    }
  }
  scan.budget -= j - open;
  return -1;
}

export function inlineText(inlines: Inline[]): string {
  let out = '';
  for (const node of inlines) {
    switch (node.type) {
      case 'text':
      case 'code':
        out += node.text;
        break;
      case 'strong':
      case 'em':
      case 'strike':
      case 'highlight':
      case 'link':
        out += inlineText(node.children);
        break;
      case 'embed':
        out += node.alt;
        break;
      case 'tag':
        out += '#' + node.tag;
        break;
      case 'break':
        out += ' ';
        break;
      default:
        break;
    }
  }
  return out;
}

function parseInlineScan(scan: Scan): Inline[] {
  const {text} = scan;
  const out: Inline[] = [];
  const n = text.length;
  let i = 0;
  let plainFrom = 0;
  const flush = (upTo: number) => {
    if (upTo > plainFrom) {
      pushText(out, text.slice(plainFrom, upTo));
    }
  };
  const nested = (inner: string): Inline[] => {
    if (scan.depth >= MAX_INLINE_DEPTH) {
      return inner.length > 0 ? [{type: 'text', text: inner}] : [];
    }
    return parseInlineScan(newScan(inner, scan.depth + 1));
  };

  while (i < n) {
    const ch = text[i];
    switch (ch) {
      case '\\': {
        const next = text[i + 1];
        if (next === '\n') {
          flush(i);
          out.push({type: 'break'});
          i += 2;
          plainFrom = i;
        } else if (next !== undefined && ESCAPABLE.indexOf(next) !== -1) {
          flush(i);
          pushText(out, next);
          i += 2;
          plainFrom = i;
        } else {
          i++;
        }
        continue;
      }
      case '\n': {
        // Trailing spaces before a line break are not shown.
        let end = i;
        while (end > plainFrom && (text[end - 1] === ' ' || text[end - 1] === '\t')) {
          end--;
        }
        flush(end);
        out.push({type: 'break'});
        i++;
        plainFrom = i;
        continue;
      }
      case '`': {
        const span = codeSpanEnd(scan, i);
        if (span) {
          flush(i);
          let code = text.slice(span.contentStart, span.contentEnd).replace(/\n/g, ' ');
          if (code.length > 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim().length > 0) {
            code = code.slice(1, -1);
          }
          out.push({type: 'code', text: code});
          i = span.end;
          plainFrom = i;
        } else {
          i += runLength(text, i, '`');
        }
        continue;
      }
      case '%': {
        if (text[i + 1] === '%') {
          const close = findFrom(scan, '%%', i + 2);
          flush(i);
          // An unclosed comment hides the rest of the block, as in Obsidian.
          i = close === -1 ? n : close + 2;
          plainFrom = i;
          continue;
        }
        i++;
        continue;
      }
      case '!': {
        if (text[i + 1] === '[' && text[i + 2] === '[') {
          const close = findWithin(text, ']]', i + 3, MAX_LINK_TEXT);
          const body = close === -1 ? '' : text.slice(i + 3, close);
          if (body.length > 0 && body.length <= MAX_LINK_TEXT && body.indexOf('\n') === -1) {
            flush(i);
            const wiki = parseWikiBody(body);
            const bar = body.indexOf('|');
            const alias = bar === -1 ? '' : body.slice(bar + 1).trim();
            // An alias that is only a size ("300" or "300x200") is not a caption.
            const alt = /^\d+(x\d+)?$/.test(alias) ? '' : alias;
            out.push({type: 'embed', kind: 'wiki', target: wiki.target, anchor: wiki.anchor, alt});
            i = close + 2;
            plainFrom = i;
            continue;
          }
        } else if (text[i + 1] === '[') {
          const close = matchBracket(scan, i + 1);
          if (close !== -1 && text[close + 1] === '(') {
            const dest = parseDestination(scan, close + 1);
            if (dest) {
              flush(i);
              const kind = classifyHref(dest.href);
              const alt = text.slice(i + 2, close).replace(/\|\d+(x\d+)?$/, '');
              if (kind === 'external') {
                out.push({type: 'embed', kind, target: dest.href, anchor: '', alt});
              } else {
                const parts = splitAnchor(safeUriDecode(dest.href));
                out.push({type: 'embed', kind, target: parts.target, anchor: parts.anchor, alt});
              }
              i = dest.end;
              plainFrom = i;
              continue;
            }
          }
        }
        i++;
        continue;
      }
      case '[': {
        if (text[i + 1] === '[') {
          const close = findWithin(text, ']]', i + 2, MAX_LINK_TEXT);
          const body = close === -1 ? '' : text.slice(i + 2, close);
          if (body.length > 0 && body.length <= MAX_LINK_TEXT && body.indexOf('\n') === -1) {
            flush(i);
            const wiki = parseWikiBody(body);
            out.push({
              type: 'link',
              kind: 'wiki',
              target: wiki.target,
              anchor: wiki.anchor,
              children: [{type: 'text', text: wiki.label}],
            });
            i = close + 2;
            plainFrom = i;
            continue;
          }
          i++;
          continue;
        }
        if (text[i + 1] === '^') {
          const close = findWithin(text, ']', i + 2, 80);
          const id = close === -1 ? '' : text.slice(i + 2, close);
          if (id.length > 0 && id.length <= 64 && !/\s/.test(id)) {
            flush(i);
            out.push({type: 'footnote', id});
            i = close + 1;
            plainFrom = i;
            continue;
          }
          i++;
          continue;
        }
        const close = matchBracket(scan, i);
        if (close !== -1 && text[close + 1] === '(') {
          const dest = parseDestination(scan, close + 1);
          if (dest) {
            flush(i);
            const kind = classifyHref(dest.href);
            const children = nested(text.slice(i + 1, close));
            if (kind === 'external') {
              out.push({type: 'link', kind, target: dest.href, anchor: '', children});
            } else {
              const parts = splitAnchor(safeUriDecode(dest.href));
              out.push({type: 'link', kind, target: parts.target, anchor: parts.anchor, children});
            }
            i = dest.end;
            plainFrom = i;
            continue;
          }
        }
        i++;
        continue;
      }
      case '<': {
        const close = findWithin(text, '>', i + 1, 2000);
        if (close !== -1) {
          const inner = text.slice(i + 1, close);
          if (/^(https?:\/\/|mailto:)[^\s<>]+$/i.test(inner)) {
            flush(i);
            out.push({
              type: 'link',
              kind: 'external',
              target: inner,
              anchor: '',
              children: [{type: 'text', text: inner.replace(/^mailto:/i, '')}],
            });
            i = close + 1;
            plainFrom = i;
            continue;
          }
          if (/^br\s*\/?$/i.test(inner)) {
            flush(i);
            out.push({type: 'break'});
            i = close + 1;
            plainFrom = i;
            continue;
          }
          if (/^\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^<>]*)?\/?$/.test(inner) || inner.startsWith('!--')) {
            // Other HTML is not drawn; its text content still is.
            flush(i);
            i = close + 1;
            plainFrom = i;
            continue;
          }
        }
        i++;
        continue;
      }
      case 'h': {
        if ((text.startsWith('http://', i) || text.startsWith('https://', i)) && !isWordChar(text[i - 1])) {
          let end = i;
          let parens = 0;
          while (end < n) {
            const c = text[end];
            if (c === ' ' || c === '\t' || c === '\n' || c === '<' || c === '>') {
              break;
            }
            if (c === '(') {
              parens++;
            } else if (c === ')') {
              if (parens === 0) {
                break;
              }
              parens--;
            }
            end++;
          }
          while (end > i && '.,;:!?\'"*_~'.indexOf(text[end - 1]) !== -1) {
            end--;
          }
          const url = text.slice(i, end);
          if (url.length > 8) {
            flush(i);
            out.push({
              type: 'link',
              kind: 'external',
              target: url,
              anchor: '',
              children: [{type: 'text', text: url}],
            });
            i = end;
            plainFrom = i;
            continue;
          }
        }
        i++;
        continue;
      }
      case '#': {
        const before = text[i - 1];
        if (
          (before === undefined || isSpace(before) || '([{,;:!?"\'>'.indexOf(before) !== -1) &&
          isTagChar(text[i + 1])
        ) {
          let end = i + 1;
          let hasLetter = false;
          while (end < n && isTagChar(text[end])) {
            const code = text.charCodeAt(end);
            if (code < 48 || code > 57) {
              hasLetter = true;
            }
            end++;
          }
          if (hasLetter) {
            flush(i);
            out.push({type: 'tag', tag: text.slice(i + 1, end)});
            i = end;
            plainFrom = i;
            continue;
          }
        }
        i++;
        continue;
      }
      case '&': {
        const match = /^&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,8});/.exec(text.slice(i, i + 12));
        if (match) {
          const name = match[1];
          let decoded: string | undefined;
          if (name[0] === '#') {
            const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
              decoded = String.fromCodePoint(code);
            }
          } else {
            decoded = ENTITIES[name];
          }
          if (decoded !== undefined) {
            flush(i);
            pushText(out, decoded);
            i += match[0].length;
            plainFrom = i;
            continue;
          }
        }
        i++;
        continue;
      }
      case '$': {
        // Inline maths is shown as written, in the code style.
        if (text[i + 1] !== '$' && !isSpace(text[i + 1])) {
          const lineEnd = findWithin(text, '\n', i, 500);
          const close = findWithin(text, '$', i + 1, 500);
          if (
            close !== -1 &&
            (lineEnd === -1 || close < lineEnd) &&
            !isSpace(text[close - 1]) &&
            !/[0-9]/.test(text[close + 1] ?? '')
          ) {
            flush(i);
            out.push({type: 'code', text: text.slice(i + 1, close)});
            i = close + 1;
            plainFrom = i;
            continue;
          }
        }
        i++;
        continue;
      }
      case '*':
      case '_':
      case '~':
      case '=': {
        const run = runLength(text, i, ch);
        const double = ch === '~' || ch === '=';
        if (double && run < 2) {
          i += run;
          continue;
        }
        const delim = run >= 2 ? ch + ch : ch;
        const opens =
          !isSpace(text[i + run]) && (ch !== '_' || !isWordChar(text[i - 1])) && scan.depth < MAX_INLINE_DEPTH;
        if (opens) {
          // Extra delimiters in front of the pair stay as text ("***" opens strong, then em).
          const start = i + delim.length;
          const close = findCloser(scan, start, delim);
          if (close !== -1 && close > start) {
            flush(i);
            out.push({type: EMPHASIS_TYPE[delim], children: nested(text.slice(start, close))});
            i = close + delim.length;
            plainFrom = i;
            continue;
          }
        }
        // Not emphasis: step over one delimiter so a shorter one can still match.
        i += double ? run : 1;
        continue;
      }
      default:
        i++;
    }
  }
  flush(n);
  return out;
}

export function parseInline(text: string): Inline[] {
  return parseInlineScan(newScan(text, 0));
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

function indentOf(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') {
      width++;
    } else if (line[i] === '\t') {
      width += 4;
    } else {
      break;
    }
  }
  return width;
}

const RE_BLANK = /^\s*$/;
const RE_FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const RE_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RE_RULE = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const RE_SETEXT = /^ {0,3}(=+|-{2,})[ \t]*$/;
const RE_QUOTE = /^ {0,3}>/;
const RE_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const RE_TASK = /^\[(.)\](?:[ \t]+(.*))?$/;
const RE_TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const RE_FOOTNOTE = /^\[\^([^\]\s]{1,64})\]:[ \t]*(.*)$/;
const RE_CALLOUT = /^\[!([A-Za-z0-9_-]+)\]([+-]?)[ \t]*(.*)$/;

/** Splits a table row into cells on bars that are not escaped or inside code. */
function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) {
    row = row.slice(1);
  }
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '\\' && row[i + 1] === '|') {
      current += '\\|';
      i++;
    } else if (c === '`') {
      inCode = !inCode;
      current += c;
    } else if (c === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
    } else {
      current += c;
    }
  }
  if (current.trim().length > 0) {
    cells.push(current.trim());
  }
  return cells;
}

function cellInlines(cell: string): Inline[] {
  // "\|" inside a wikilink stays for the link parser; elsewhere it is a bar.
  return parseInline(cell.replace(/\\\|(?![^[\]]*\]\])/g, '|'));
}

function startsBlock(line: string): boolean {
  return (
    RE_FENCE.test(line) ||
    RE_HEADING.test(line) ||
    RE_QUOTE.test(line) ||
    RE_RULE.test(line) ||
    RE_ITEM.test(line) ||
    /^\s*(%%|\$\$)/.test(line)
  );
}

function hasContent(inlines: Inline[]): boolean {
  for (const node of inlines) {
    if (node.type === 'text') {
      if (node.text.trim().length > 0) {
        return true;
      }
    } else if (node.type !== 'break') {
      return true;
    }
  }
  return false;
}

function trimBreaks(inlines: Inline[]): Inline[] {
  let start = 0;
  let end = inlines.length;
  while (start < end && inlines[start].type === 'break') {
    start++;
  }
  while (end > start && inlines[end - 1].type === 'break') {
    end--;
  }
  return start === 0 && end === inlines.length ? inlines : inlines.slice(start, end);
}

function parseBlocks(src: string[], lineOf: (index: number) => number, depth: number): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  let paraLine = 0;
  let listStack: number[] = [];
  let i = 0;

  const flush = () => {
    if (para.length === 0) {
      return;
    }
    const inlines = trimBreaks(parseInline(para.join('\n')));
    if (hasContent(inlines)) {
      out.push({type: 'paragraph', inlines, line: paraLine});
    }
    para = [];
  };

  while (i < src.length) {
    const line = src[i];

    if (RE_BLANK.test(line)) {
      flush();
      i++;
      continue;
    }

    const fence = RE_FENCE.exec(line);
    if (fence && !(fence[2][0] === '`' && fence[3].indexOf('`') !== -1)) {
      flush();
      const indent = indentOf(fence[1]);
      const marker = fence[2];
      const closer = new RegExp('^\\s*' + (marker[0] === '`' ? '`' : '~') + '{' + marker.length + ',}\\s*$');
      const start = i;
      const body: string[] = [];
      i++;
      while (i < src.length && !closer.test(src[i])) {
        let content = src[i];
        let strip = indent;
        while (strip > 0 && (content[0] === ' ' || content[0] === '\t')) {
          strip -= content[0] === '\t' ? 4 : 1;
          content = content.slice(1);
        }
        body.push(content);
        i++;
      }
      i++; // the closing fence, if any
      out.push({
        type: 'code',
        lang: fence[3].trim().split(/\s+/)[0] ?? '',
        text: body.join('\n'),
        line: lineOf(start),
      });
      if (indent === 0) {
        listStack = [];
      }
      continue;
    }

    const trimmed = line.trim();

    if (trimmed.startsWith('%%')) {
      const second = trimmed.indexOf('%%', 2);
      if (second === -1) {
        // A comment block: hidden up to the line that closes it.
        flush();
        i++;
        while (i < src.length && src[i].indexOf('%%') === -1) {
          i++;
        }
        i++;
        continue;
      }
    }

    if (trimmed.startsWith('<!--') && trimmed.indexOf('-->') === -1) {
      flush();
      i++;
      while (i < src.length && src[i].indexOf('-->') === -1) {
        i++;
      }
      i++;
      continue;
    }

    if (trimmed.startsWith('$$')) {
      flush();
      const start = i;
      const body: string[] = [];
      const rest = trimmed.slice(2);
      if (rest.length > 0 && rest.endsWith('$$')) {
        body.push(rest.slice(0, -2));
        i++;
      } else {
        if (rest.length > 0) {
          body.push(rest);
        }
        i++;
        while (i < src.length && src[i].indexOf('$$') === -1) {
          body.push(src[i]);
          i++;
        }
        if (i < src.length) {
          const last = src[i].slice(0, src[i].indexOf('$$'));
          if (last.trim().length > 0) {
            body.push(last);
          }
        }
        i++;
      }
      out.push({type: 'code', lang: 'math', text: body.join('\n').trim(), line: lineOf(start)});
      listStack = [];
      continue;
    }

    const heading = RE_HEADING.exec(line);
    if (heading) {
      flush();
      out.push({
        type: 'heading',
        level: heading[1].length,
        inlines: parseInline(heading[2] ?? ''),
        line: lineOf(i),
      });
      listStack = [];
      i++;
      continue;
    }

    if (para.length > 0) {
      const setext = RE_SETEXT.exec(line);
      if (setext) {
        const inlines = parseInline(para.join('\n'));
        para = [];
        out.push({type: 'heading', level: setext[1][0] === '=' ? 1 : 2, inlines, line: paraLine});
        listStack = [];
        i++;
        continue;
      }
    }

    if (RE_RULE.test(line)) {
      flush();
      out.push({type: 'rule', line: lineOf(i)});
      listStack = [];
      i++;
      continue;
    }

    if (RE_QUOTE.test(line)) {
      flush();
      const start = i;
      const inner: string[] = [];
      while (i < src.length && RE_QUOTE.test(src[i])) {
        inner.push(src[i].replace(/^ {0,3}> ?/, ''));
        i++;
      }
      const startLine = lineOf(start);
      const innerLine = (index: number) => lineOf(start + index);
      const callout = RE_CALLOUT.exec(inner[0]);
      if (depth >= MAX_QUOTE_DEPTH) {
        out.push({type: 'paragraph', inlines: parseInline(inner.join('\n')), line: startLine});
      } else if (callout) {
        const rest = inner.slice(1);
        out.push({
          type: 'callout',
          kind: callout[1].toLowerCase(),
          title: parseInline(callout[3]),
          blocks: parseBlocks(rest, index => innerLine(index + 1), depth + 1),
          line: startLine,
        });
      } else {
        out.push({type: 'quote', blocks: parseBlocks(inner, innerLine, depth + 1), line: startLine});
      }
      listStack = [];
      continue;
    }

    if (
      line.indexOf('|') !== -1 &&
      i + 1 < src.length &&
      RE_TABLE_DELIM.test(src[i + 1]) &&
      src[i + 1].indexOf('-') !== -1
    ) {
      const header = splitRow(line);
      const delims = splitRow(src[i + 1]);
      if (header.length > 0 && delims.length === header.length) {
        flush();
        const start = i;
        const align: Align[] = delims.map(cell => {
          const left = cell.startsWith(':');
          const right = cell.endsWith(':');
          return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
        });
        const rows: Inline[][][] = [];
        i += 2;
        while (i < src.length && !RE_BLANK.test(src[i]) && src[i].indexOf('|') !== -1) {
          const cells = splitRow(src[i]);
          const row: Inline[][] = [];
          for (let c = 0; c < header.length; c++) {
            row.push(cellInlines(cells[c] ?? ''));
          }
          rows.push(row);
          i++;
        }
        out.push({type: 'table', header: header.map(cellInlines), align, rows, line: lineOf(start)});
        listStack = [];
        continue;
      }
    }

    const item = RE_ITEM.exec(line);
    if (item) {
      flush();
      const indent = indentOf(item[1]);
      while (listStack.length > 0 && indent < listStack[listStack.length - 1]) {
        listStack.pop();
      }
      if (listStack.length === 0 || indent >= listStack[listStack.length - 1] + 2) {
        listStack.push(indent);
      }
      const ordered = item[2].length > 1 || /\d/.test(item[2]);
      let content = item[3] ?? '';
      let marker: 'bullet' | 'number' | 'task' = ordered ? 'number' : 'bullet';
      let checked = false;
      const task = RE_TASK.exec(content);
      if (task) {
        marker = 'task';
        checked = task[1] !== ' ';
        content = task[2] ?? '';
      }
      const start = i;
      const parts = [content];
      i++;
      // Following lines belong to the item until a blank line or a new block.
      while (i < src.length && !RE_BLANK.test(src[i]) && !startsBlock(src[i])) {
        parts.push(src[i].trim());
        i++;
      }
      out.push({
        type: 'item',
        depth: Math.min(listStack.length - 1, 8),
        marker,
        number: ordered ? parseInt(item[2], 10) : 0,
        checked,
        inlines: trimBreaks(parseInline(parts.join('\n'))),
        line: lineOf(start),
      });
      continue;
    }

    const footnote = RE_FOOTNOTE.exec(line);
    if (footnote) {
      flush();
      out.push({type: 'footnote', id: footnote[1], inlines: parseInline(footnote[2]), line: lineOf(i)});
      i++;
      continue;
    }

    if (para.length === 0) {
      paraLine = lineOf(i);
      if (indentOf(line) < 2) {
        listStack = [];
      }
    }
    para.push(trimmed);
    i++;
  }
  flush();
  return out;
}

export function parseMarkdown(source: string): Doc {
  const lines = normaliseText(source).split('\n');
  const front = findFrontMatter(lines);
  const body = front.bodyLine === 0 ? lines : lines.slice(front.bodyLine);
  return {
    properties: front.raw === null ? null : parseProperties(front.raw),
    blocks: parseBlocks(body, index => index + front.bodyLine, 0),
  };
}

export interface OutlineEntry {
  level: number;
  text: string;
  /** Index into `doc.blocks`. */
  block: number;
}

/** The note's top-level headings, for a table of contents. */
export function outlineOf(doc: Doc): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  doc.blocks.forEach((block, index) => {
    if (block.type === 'heading') {
      out.push({level: block.level, text: inlineText(block.inlines).trim(), block: index});
    }
  });
  return out;
}

/** Normalises heading text the way Obsidian compares link anchors. */
function anchorKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u0080-\uffff]+/g, ' ')
    .trim();
}

/** Index of the block a link anchor (`#Heading` or `#^block-id`) points at, or -1. */
export function findAnchor(doc: Doc, anchor: string, source?: string): number {
  if (anchor.length === 0) {
    return -1;
  }
  if (anchor[0] === '^') {
    if (!source) {
      return -1;
    }
    const lines = normaliseText(source).split('\n');
    const marker = anchor;
    let line = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trimEnd().endsWith(marker)) {
        line = i;
        break;
      }
    }
    if (line === -1) {
      return -1;
    }
    let best = -1;
    doc.blocks.forEach((block, index) => {
      if (block.line <= line) {
        best = index;
      }
    });
    return best;
  }
  // "A#B" style nested anchors point at the last heading named.
  const wanted = anchorKey(anchor.split('#').pop() as string);
  const outline = outlineOf(doc);
  for (const entry of outline) {
    if (anchorKey(entry.text) === wanted) {
      return entry.block;
    }
  }
  return -1;
}
