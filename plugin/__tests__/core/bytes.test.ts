import {
  base64ByteLength,
  base64Decode,
  base64Encode,
  base64FromText,
  normaliseText,
  textFromBase64,
  toHex,
  utf8Decode,
  utf8Encode,
} from '../../src/core/bytes';
import {gitBlobSha, sha1Hex} from '../../src/core/sha1';
import {createHash, randomBytes} from 'crypto';

const SAMPLES = [
  '',
  'plain ascii',
  'Zürich — naïve café',
  '日本語のノート',
  'emoji 🙂 and 👩‍💻 and 🇫🇷',
  'math 𝒳 ∑ ∫',
  '\u0000\u0001 control',
  'a'.repeat(10000) + 'é'.repeat(5000) + '🙂'.repeat(3000),
];

describe('utf8', () => {
  it('encodes exactly like the platform encoder', () => {
    for (const text of SAMPLES) {
      expect(Buffer.from(utf8Encode(text)).equals(Buffer.from(text, 'utf8'))).toBe(true);
    }
  });

  it('decodes what it encodes', () => {
    for (const text of SAMPLES) {
      expect(utf8Decode(utf8Encode(text))).toBe(text);
    }
  });

  it('decodes text that straddles its internal buffer boundaries', () => {
    for (const lead of [4090, 4093, 4094, 4095, 4096, 8191]) {
      const text = 'x'.repeat(lead) + '🙂é日' + 'y'.repeat(50);
      expect(utf8Decode(Buffer.from(text, 'utf8'))).toBe(text);
    }
  });

  it('replaces lone surrogates instead of producing invalid bytes', () => {
    expect(utf8Decode(utf8Encode('a\ud800b'))).toBe('a\ufffdb');
    expect(utf8Decode(utf8Encode('a\udc00b'))).toBe('a\ufffdb');
  });

  it('survives malformed input without throwing', () => {
    const cases: number[][] = [
      [0xff],
      [0xc3],
      [0xe2, 0x82],
      [0xf0, 0x9f, 0x99],
      [0xc0, 0xaf],
      [0xed, 0xa0, 0x80],
      [0x41, 0x80, 0x42],
      [0xf5, 0x80, 0x80, 0x80],
    ];
    for (const bytes of cases) {
      const text = utf8Decode(new Uint8Array(bytes));
      expect(text).toContain('\ufffd');
    }
    expect(utf8Decode(new Uint8Array([0x41, 0x80, 0x42]))).toBe('A\ufffdB');
  });

  it('matches the platform decoder on random bytes', () => {
    const decoder = new TextDecoder('utf-8');
    for (let i = 0; i < 200; i++) {
      const bytes = randomBytes(1 + (i % 40));
      expect(utf8Decode(bytes)).toBe(decoder.decode(bytes));
    }
  });
});

describe('base64', () => {
  it('matches the platform for every length up to 300', () => {
    for (let n = 0; n <= 300; n++) {
      const bytes = randomBytes(n);
      const encoded = base64Encode(bytes);
      expect(encoded).toBe(bytes.toString('base64'));
      expect(Buffer.from(base64Decode(encoded)).equals(bytes)).toBe(true);
      expect(base64ByteLength(encoded)).toBe(n);
    }
  });

  it('round-trips a megabyte of binary data', () => {
    const bytes = randomBytes(1024 * 1024 + 7);
    const encoded = base64Encode(bytes);
    expect(encoded).toBe(bytes.toString('base64'));
    expect(Buffer.from(base64Decode(encoded)).equals(bytes)).toBe(true);
  });

  it('ignores line breaks, as GitHub inserts them', () => {
    const bytes = randomBytes(200);
    const wrapped = (bytes.toString('base64').match(/.{1,60}/g) as string[]).join('\n') + '\n';
    expect(Buffer.from(base64Decode(wrapped)).equals(bytes)).toBe(true);
    expect(base64ByteLength(wrapped)).toBe(200);
  });

  it('accepts the URL-safe alphabet and missing padding', () => {
    expect(textFromBase64('aGk_')).toBe('hi?');
    expect(textFromBase64('aGk')).toBe('hi');
  });

  it('rejects corrupted input rather than silently dropping bytes', () => {
    expect(() => base64Decode('aGk*')).toThrow();
    expect(() => base64Decode('a')).toThrow();
  });

  it('converts text both ways', () => {
    for (const text of SAMPLES) {
      expect(textFromBase64(base64FromText(text))).toBe(text);
    }
  });
});

describe('sha1', () => {
  it('matches known vectors', () => {
    expect(sha1Hex(utf8Encode(''))).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    expect(sha1Hex(utf8Encode('abc'))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(sha1Hex(utf8Encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
      '84983e441c3bd26ebaae4aa1f95129e5e54670f1',
    );
  });

  it('matches the platform for every length around the block boundaries', () => {
    for (let n = 0; n <= 200; n++) {
      const bytes = randomBytes(n);
      expect(sha1Hex(bytes)).toBe(createHash('sha1').update(bytes).digest('hex'));
    }
  });

  it('hashes a few megabytes correctly', () => {
    const bytes = randomBytes(3 * 1024 * 1024 + 11);
    expect(sha1Hex(bytes)).toBe(createHash('sha1').update(bytes).digest('hex'));
  });

  it('computes the ids Git gives to blobs', () => {
    // `git hash-object` of an empty file and of "hello\n".
    expect(gitBlobSha(new Uint8Array(0))).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    expect(gitBlobSha(utf8Encode('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });
});

describe('misc', () => {
  it('formats hex', () => {
    expect(toHex(new Uint8Array([0, 15, 16, 255]))).toBe('000f10ff');
  });

  it('normalises text for display', () => {
    expect(normaliseText('\ufeffa\r\nb\rc')).toBe('a\nb\nc');
  });
});
