/**
 * SHA-1 in plain TypeScript.
 *
 * Used to compute Git blob ids locally, so a file can be compared with its
 * copy in a GitHub repository without downloading it, and as the content
 * fingerprint stored in the sync state. This is change detection, not
 * security.
 */

import {toHex, utf8Encode} from './bytes';

export class Sha1 {
  private h0 = 0x67452301;
  private h1 = 0xefcdab89;
  private h2 = 0x98badcfe;
  private h3 = 0x10325476;
  private h4 = 0xc3d2e1f0;
  private readonly block = new Uint8Array(64);
  private blockLen = 0;
  private totalLen = 0;
  private readonly w = new Int32Array(80);

  update(data: Uint8Array): this {
    const n = data.length;
    this.totalLen += n;
    let i = 0;
    if (this.blockLen > 0) {
      while (i < n && this.blockLen < 64) {
        this.block[this.blockLen++] = data[i++];
      }
      if (this.blockLen < 64) {
        return this;
      }
      this.compress(this.block, 0);
      this.blockLen = 0;
    }
    for (; i + 64 <= n; i += 64) {
      this.compress(data, i);
    }
    while (i < n) {
      this.block[this.blockLen++] = data[i++];
    }
    return this;
  }

  digest(): Uint8Array {
    const bitsHigh = Math.floor(this.totalLen / 0x20000000);
    const bitsLow = (this.totalLen << 3) >>> 0;
    const block = this.block;
    block[this.blockLen++] = 0x80;
    if (this.blockLen > 56) {
      block.fill(0, this.blockLen);
      this.compress(block, 0);
      this.blockLen = 0;
    }
    block.fill(0, this.blockLen, 56);
    block[56] = (bitsHigh >>> 24) & 0xff;
    block[57] = (bitsHigh >>> 16) & 0xff;
    block[58] = (bitsHigh >>> 8) & 0xff;
    block[59] = bitsHigh & 0xff;
    block[60] = (bitsLow >>> 24) & 0xff;
    block[61] = (bitsLow >>> 16) & 0xff;
    block[62] = (bitsLow >>> 8) & 0xff;
    block[63] = bitsLow & 0xff;
    this.compress(block, 0);

    const out = new Uint8Array(20);
    const hs = [this.h0, this.h1, this.h2, this.h3, this.h4];
    for (let i = 0; i < 5; i++) {
      out[i * 4] = (hs[i] >>> 24) & 0xff;
      out[i * 4 + 1] = (hs[i] >>> 16) & 0xff;
      out[i * 4 + 2] = (hs[i] >>> 8) & 0xff;
      out[i * 4 + 3] = hs[i] & 0xff;
    }
    return out;
  }

  private compress(data: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
    }
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = t;
    }
    this.h0 = (this.h0 + a) | 0;
    this.h1 = (this.h1 + b) | 0;
    this.h2 = (this.h2 + c) | 0;
    this.h3 = (this.h3 + d) | 0;
    this.h4 = (this.h4 + e) | 0;
  }
}

export function sha1Hex(data: Uint8Array): string {
  return toHex(new Sha1().update(data).digest());
}

/** The id Git gives a file with this content: sha1("blob <size>\0" + content). */
export function gitBlobSha(content: Uint8Array): string {
  const header = utf8Encode('blob ' + content.length + '\0');
  return toHex(new Sha1().update(header).update(content).digest());
}
