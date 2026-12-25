import {
  DEFAULT_CAPTURE,
  appendCapture,
  captureTargetPath,
  cleanCapture,
  formatCapture,
  saveCapture,
  type CaptureSettings,
} from '../../src/core/capture';
import {parseMarkdown} from '../../src/core/markdown/parse';
import {MemoryFs} from '../../src/dev/memoryFs';

const NOW = new Date(2026, 11, 24, 9, 5);
const S = (over: Partial<CaptureSettings> = {}): CaptureSettings => ({...DEFAULT_CAPTURE, ...over});

describe('where a capture goes', () => {
  it("is the inbox note or today's daily note", () => {
    expect(captureTargetPath(S(), NOW)).toBe('Inbox.md');
    expect(captureTargetPath(S({inboxPath: 'Notes/Capture'}), NOW)).toBe('Notes/Capture.md');
    expect(captureTargetPath(S({inboxPath: '  '}), NOW)).toBe('Inbox.md');
    expect(captureTargetPath(S({target: 'daily'}), NOW)).toBe('Daily/2026-12-24.md');
    expect(captureTargetPath(S({target: 'daily', dailyFolder: ''}), NOW)).toBe('2026-12-24.md');
    expect(captureTargetPath(S({target: 'daily', dailyFolder: 'Journal/2026/'}), NOW)).toBe(
      'Journal/2026/2026-12-24.md',
    );
  });
});

describe('formatting a capture', () => {
  it('makes a bullet with the time and the source', () => {
    expect(formatCapture('Call the plumber', S(), NOW, {name: 'Todo.note', page: 3})).toBe(
      '- 09:05 Call the plumber *(Todo.note, p. 3)*',
    );
    expect(formatCapture('Call the plumber', S({timestamp: false, includeSource: false}), NOW, {name: 'x'})).toBe(
      '- Call the plumber',
    );
    expect(formatCapture('Call the plumber', S(), NOW)).toBe('- 09:05 Call the plumber');
  });

  it('makes a task', () => {
    expect(formatCapture('Book flights', S({format: 'task', timestamp: false}), NOW)).toBe('- [ ] Book flights');
    expect(formatCapture('Book flights', S({format: 'task'}), NOW, {name: 'Trip.note'})).toBe(
      '- [ ] 09:05 Book flights *(Trip.note)*',
    );
  });

  it('makes a quote with a credit line', () => {
    expect(formatCapture('To be,\n\nor not to be.', S({format: 'quote'}), NOW, {name: 'Hamlet.pdf', page: 71})).toBe(
      '> To be,\n>\n> or not to be.\n> \u2014 Hamlet.pdf, p. 71 \u00b7 09:05',
    );
    expect(formatCapture('Plain', S({format: 'quote', timestamp: false, includeSource: false}), NOW)).toBe('> Plain');
  });

  it('keeps a capture of several lines in one list item', () => {
    const entry = formatCapture('First line\n\n\nSecond line\r\nThird   ', S({includeSource: false}), NOW);
    expect(entry).toBe('- 09:05 First line\n  Second line\n  Third');
    const doc = parseMarkdown(entry);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].type).toBe('item');
  });

  it('keeps handwritten tags and links working, and escapes file names', () => {
    expect(
      formatCapture('Idea for [[Project X]] #idea', S({timestamp: false}), NOW, {name: 'My_notes [v2].note'}),
    ).toBe('- Idea for [[Project X]] #idea *(My\\_notes \\[v2\\].note)*');
  });

  it('has nothing to say about empty text', () => {
    expect(formatCapture('  \n \r\n', S(), NOW)).toBe('');
    expect(cleanCapture('  a  \n\n\n\n b ')).toBe('a\n\n b');
  });
});

describe('adding to a note', () => {
  const bullet = '- 09:05 New thing';

  it('starts an inbox with a heading and a daily note without one', () => {
    expect(appendCapture(null, bullet, S(), 'Notes/Inbox.md')).toBe('# Inbox\n\n- 09:05 New thing\n');
    expect(appendCapture('  \n', bullet, S(), 'Inbox.md')).toBe('# Inbox\n\n- 09:05 New thing\n');
    expect(appendCapture(null, bullet, S({target: 'daily'}), 'Daily/2026-12-24.md')).toBe('- 09:05 New thing\n');
  });

  it('continues a list and starts a new block after other text', () => {
    expect(appendCapture('# Inbox\n\n- 08:00 Earlier\n', bullet, S(), 'Inbox.md')).toBe(
      '# Inbox\n\n- 08:00 Earlier\n- 09:05 New thing\n',
    );
    expect(appendCapture('# Inbox\n\n- 08:00 Earlier\n  second line\n\n\n', bullet, S(), 'Inbox.md')).toBe(
      '# Inbox\n\n- 08:00 Earlier\n  second line\n- 09:05 New thing\n',
    );
    expect(appendCapture('# Inbox\n\nSome prose I wrote.', bullet, S(), 'Inbox.md')).toBe(
      '# Inbox\n\nSome prose I wrote.\n\n- 09:05 New thing\n',
    );
  });

  it('keeps quotes apart', () => {
    const settings = S({format: 'quote'});
    const once = appendCapture('# Inbox\n', '> one', settings, 'Inbox.md');
    const twice = appendCapture(once, '> two', settings, 'Inbox.md');
    expect(twice).toBe('# Inbox\n\n> one\n\n> two\n');
    expect(parseMarkdown(twice).blocks.filter(b => b.type === 'quote')).toHaveLength(2);
  });

  it('keeps Windows line endings', () => {
    expect(appendCapture('# Inbox\r\n\r\n- a\r\n', '- b\n  c', S(), 'Inbox.md')).toBe(
      '# Inbox\r\n\r\n- a\r\n- b\r\n  c\r\n',
    );
  });

  it('never loses what is already in the note', () => {
    const existing = '---\ntags: [inbox]\n---\n# Inbox\n\nText\n\n```\ncode\n```\n';
    const out = appendCapture(existing, bullet, S(), 'Inbox.md');
    expect(out.startsWith(existing.trimEnd())).toBe(true);
    expect(out.endsWith('\n\n- 09:05 New thing\n')).toBe(true);
  });
});

describe('saving a capture', () => {
  it('creates the note, then adds to it', async () => {
    const fs = new MemoryFs();
    const first = await saveCapture(fs, '/vault', S(), 'One', NOW, {name: 'A.note', page: 1});
    expect(first).toEqual({path: 'Inbox.md', created: true, entry: '- 09:05 One *(A.note, p. 1)*'});
    const second = await saveCapture(fs, '/vault', S(), 'Two', new Date(2026, 11, 24, 9, 6));
    expect(second.created).toBe(false);
    expect(fs.text('/vault/Inbox.md')).toBe('# Inbox\n\n- 09:05 One *(A.note, p. 1)*\n- 09:06 Two\n');
    expect(fs.tree('/vault')).toEqual(['Inbox.md']);
  });

  it('writes daily notes into their folder', async () => {
    const fs = new MemoryFs();
    fs.seed('/vault/Daily/2026-12-24.md', '# Thursday\n\nMorning pages.\n');
    await saveCapture(fs, '/vault', S({target: 'daily', format: 'task', timestamp: false}), 'Buy milk', NOW);
    expect(fs.text('/vault/Daily/2026-12-24.md')).toBe('# Thursday\n\nMorning pages.\n\n- [ ] Buy milk\n');
  });

  it('refuses empty text and unusable note names', async () => {
    const fs = new MemoryFs();
    await expect(saveCapture(fs, '/vault', S(), '   ', NOW)).rejects.toThrow('There is no text to capture');
    await expect(saveCapture(fs, '/vault', S({inboxPath: '../outside.md'}), 'x', NOW)).rejects.toThrow(
      'not a usable file name',
    );
    expect(fs.tree('/')).toEqual([]);
  });
});
