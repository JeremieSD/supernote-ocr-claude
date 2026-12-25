/**
 * A very small XML reader, enough for WebDAV `multistatus` answers.
 *
 * It keeps element names (without namespace prefix, lower-cased), nesting and
 * text. Attributes, comments, processing instructions and doctypes are
 * skipped. It does not validate: malformed input yields a best-effort tree,
 * and callers check for the elements they need.
 */

export interface XmlNode {
  /** Local element name in lower case, e.g. "response" for `<D:response>`. */
  name: string;
  children: XmlNode[];
  /** Concatenated text directly inside this element. */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function codePointToString(cp: number): string {
  if (!(cp >= 0 && cp <= 0x10ffff)) {
    return '';
  }
  if (cp < 0x10000) {
    return String.fromCharCode(cp);
  }
  const v = cp - 0x10000;
  return String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
}

export function decodeEntities(text: string): string {
  if (text.indexOf('&') === -1) {
    return text;
  }
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return codePointToString(cp);
    }
    const known = ENTITIES[body.toLowerCase()];
    return known !== undefined ? known : whole;
  });
}

function localName(raw: string): string {
  const colon = raw.lastIndexOf(':');
  return (colon === -1 ? raw : raw.slice(colon + 1)).toLowerCase();
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = {name: '#root', children: [], text: ''};
  const stack: XmlNode[] = [root];
  const n = xml.length;
  let i = 0;

  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      stack[stack.length - 1].text += decodeEntities(xml.slice(i));
      break;
    }
    if (lt > i) {
      stack[stack.length - 1].text += decodeEntities(xml.slice(i, lt));
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      stack[stack.length - 1].text += xml.slice(lt + 9, end === -1 ? n : end);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }

    // Find the end of the tag, ignoring ">" inside quoted attribute values.
    let j = lt + 1;
    let quote = '';
    while (j < n) {
      const ch = xml[j];
      if (quote) {
        if (ch === quote) {
          quote = '';
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    const inner = xml.slice(lt + 1, j);
    i = j + 1;

    if (inner.startsWith('/')) {
      const name = localName(inner.slice(1).trim());
      // Close the nearest matching open element; ignore stray end tags.
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const nameEnd = body.search(/[\s/]/);
    const rawName = nameEnd === -1 ? body : body.slice(0, nameEnd);
    if (rawName.length === 0) {
      continue;
    }
    const node: XmlNode = {name: localName(rawName), children: [], text: ''};
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }
  return root;
}

export function child(node: XmlNode, name: string): XmlNode | undefined {
  for (const c of node.children) {
    if (c.name === name) {
      return c;
    }
  }
  return undefined;
}

export function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter(c => c.name === name);
}

/** Depth-first search for the first element with this name. */
export function findFirst(node: XmlNode, name: string): XmlNode | undefined {
  for (const c of node.children) {
    if (c.name === name) {
      return c;
    }
    const nested = findFirst(c, name);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}
