/**
 * Byte helpers written in plain TypeScript.
 *
 * The plugin runs on Hermes inside the Supernote plugin host, where
 * `TextEncoder`, `TextDecoder`, `atob`, `btoa` and `Buffer` cannot be relied
 * on, so everything that touches file content goes through these functions.
 * File content travels through the app as base64 strings because that is the
 * only binary-safe currency the file and network bridges share.
 */

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const B64_LOOKUP: Uint8Array = (() => {
  const table = new Uint8Array(256).fill(255);
  for (let i = 0; i < B64_CHARS.length; i++) {
    table[B64_CHARS.charCodeAt(i)] = i;
  }
  // Accept the URL-safe alphabet too.
  table['-'.charCodeAt(0)] = 62;
  table['_'.charCodeAt(0)] = 63;
  return table;
})();

/** Largest argument list handed to String.fromCharCode in one call. */
const CHUNK = 4096;

function codesToString(codes: number[] | Uint16Array, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += CHUNK) {
    const end = Math.min(i + CHUNK, length);
    const slice = Array.prototype.slice.call(codes, i, end) as number[];
    out += String.fromCharCode.apply(null, slice);
  }
  return out;
}

/** Encodes a JS string as UTF-8. Lone surrogates become U+FFFD. */
export function utf8Encode(text: string): Uint8Array {
  // First pass: exact output size.
  let size = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) {
      size += 1;
    } else if (c < 0x800) {
      size += 2;
    } else if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        size += 4;
        i++;
      } else {
        size += 3;
      }
    } else {
      size += 3;
    }
  }

  const out = new Uint8Array(size);
  let o = 0;
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) {
      out[o++] = c;
      continue;
    }
    if (c < 0x800) {
      out[o++] = 0xc0 | (c >> 6);
      out[o++] = 0x80 | (c & 0x3f);
      continue;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        out[o++] = 0xf0 | (cp >> 18);
        out[o++] = 0x80 | ((cp >> 12) & 0x3f);
        out[o++] = 0x80 | ((cp >> 6) & 0x3f);
        out[o++] = 0x80 | (cp & 0x3f);
        i++;
        continue;
      }
      c = 0xfffd;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      c = 0xfffd;
    }
    out[o++] = 0xe0 | (c >> 12);
    out[o++] = 0x80 | ((c >> 6) & 0x3f);
    out[o++] = 0x80 | (c & 0x3f);
  }
  return out;
}

/**
 * Decodes UTF-8 the way the WHATWG Encoding Standard does: malformed
 * sequences become U+FFFD (one per maximal invalid subpart) instead of
 * throwing, so a damaged note is still readable.
 */
export function utf8Decode(bytes: Uint8Array): string {
  const units = new Uint16Array(CHUNK);
  let u = 0;
  let out = '';
  const n = bytes.length;
  let needed = 0;
  let seen = 0;
  let cp = 0;
  let lower = 0x80;
  let upper = 0xbf;
  for (let i = 0; i < n; i++) {
    if (u > CHUNK - 2) {
      out += codesToString(units, u);
      u = 0;
    }
    const b = bytes[i];
    if (needed === 0) {
      if (b < 0x80) {
        units[u++] = b;
      } else if (b >= 0xc2 && b <= 0xdf) {
        needed = 1;
        cp = b & 0x1f;
      } else if (b >= 0xe0 && b <= 0xef) {
        if (b === 0xe0) {
          lower = 0xa0;
        } else if (b === 0xed) {
          upper = 0x9f;
        }
        needed = 2;
        cp = b & 0x0f;
      } else if (b >= 0xf0 && b <= 0xf4) {
        if (b === 0xf0) {
          lower = 0x90;
        } else if (b === 0xf4) {
          upper = 0x8f;
        }
        needed = 3;
        cp = b & 0x07;
      } else {
        units[u++] = 0xfffd;
      }
      continue;
    }
    if (b < lower || b > upper) {
      // The sequence ends early: emit one replacement and look at this byte again.
      needed = 0;
      seen = 0;
      cp = 0;
      lower = 0x80;
      upper = 0xbf;
      units[u++] = 0xfffd;
      i--;
      continue;
    }
    lower = 0x80;
    upper = 0xbf;
    cp = (cp << 6) | (b & 0x3f);
    seen++;
    if (seen === needed) {
      if (cp < 0x10000) {
        units[u++] = cp;
      } else {
        const v = cp - 0x10000;
        units[u++] = 0xd800 + (v >> 10);
        units[u++] = 0xdc00 + (v & 0x3ff);
      }
      needed = 0;
      seen = 0;
      cp = 0;
    }
  }
  if (needed !== 0) {
    units[u++] = 0xfffd;
  }
  out += codesToString(units, u);
  return out;
}

export function base64Encode(bytes: Uint8Array): string {
  const n = bytes.length;
  if (n === 0) {
    return '';
  }
  const codes = new Uint16Array(CHUNK);
  let c = 0;
  let out = '';
  const whole = n - (n % 3);
  for (let i = 0; i < whole; i += 3) {
    if (c > CHUNK - 4) {
      out += codesToString(codes, c);
      c = 0;
    }
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    codes[c++] = B64_CHARS.charCodeAt(v >> 18);
    codes[c++] = B64_CHARS.charCodeAt((v >> 12) & 63);
    codes[c++] = B64_CHARS.charCodeAt((v >> 6) & 63);
    codes[c++] = B64_CHARS.charCodeAt(v & 63);
  }
  out += codesToString(codes, c);
  const rest = n - whole;
  if (rest === 1) {
    const v = bytes[whole];
    out += B64_CHARS[v >> 2] + B64_CHARS[(v << 4) & 63] + '==';
  } else if (rest === 2) {
    const v = (bytes[whole] << 8) | bytes[whole + 1];
    out += B64_CHARS[v >> 10] + B64_CHARS[(v >> 4) & 63] + B64_CHARS[(v << 2) & 63] + '=';
  }
  return out;
}

/**
 * Decodes base64, ignoring whitespace and padding. Any other character that is
 * not part of the alphabet is an error: silently dropping it would turn a
 * corrupted transfer into a corrupted file.
 */
export function base64Decode(b64: string): Uint8Array {
  const n = b64.length;
  let valid = 0;
  for (let i = 0; i < n; i++) {
    const code = b64.charCodeAt(i);
    if (code < 256 && B64_LOOKUP[code] !== 255) {
      valid++;
    } else if (code !== 61 && code !== 10 && code !== 13 && code !== 32 && code !== 9) {
      throw new Error('Invalid base64 data');
    }
  }
  if (valid % 4 === 1) {
    throw new Error('Invalid base64 data');
  }
  const out = new Uint8Array(Math.floor((valid * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < n; i++) {
    const code = b64.charCodeAt(i);
    const v = code < 256 ? B64_LOOKUP[code] : 255;
    if (v === 255) {
      continue;
    }
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

export function base64FromText(text: string): string {
  return base64Encode(utf8Encode(text));
}

export function textFromBase64(b64: string): string {
  return utf8Decode(base64Decode(b64));
}

/** Number of bytes a base64 string decodes to, without decoding it. */
export function base64ByteLength(b64: string): number {
  let valid = 0;
  for (let i = 0; i < b64.length; i++) {
    const code = b64.charCodeAt(i);
    if (code < 256 && B64_LOOKUP[code] !== 255) {
      valid++;
    }
  }
  return Math.floor((valid * 3) / 4);
}

const HEX = '0123456789abcdef';

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += HEX[bytes[i] >> 4] + HEX[bytes[i] & 15];
  }
  return out;
}

/** Removes a UTF-8 byte order mark and normalises CRLF line endings for display. */
export function normaliseText(text: string): string {
  let t = text;
  if (t.charCodeAt(0) === 0xfeff) {
    t = t.slice(1);
  }
  return t.indexOf('\r') === -1 ? t : t.replace(/\r\n?/g, '\n');
}
