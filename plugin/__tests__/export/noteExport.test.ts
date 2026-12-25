import {
  DEFAULT_EXPORT,
  buildGeneratedBlock,
  emptyExportState,
  escapeMarkdown,
  exportNote,
  exportPaths,
  isNotebook,
  keywordTag,
  mergeExport,
  noteRelPath,
  noteStatus,
  parseExportState,
  settingsKey,
  type ExportDeps,
  type NoteExportInput,
  type NoteFile,
} from '../../src/core/export/noteExport';
import {inlineText, parseMarkdown, type Block} from '../../src/core/markdown/parse';
import {pathKey} from '../../src/core/paths';
import {FakeNoteSource} from '../../src/dev/fakeNotes';
import {MemoryFs} from '../../src/dev/memoryFs';

const MODIFIED = new Date(2026, 11, 24, 15, 30);

function input(over: Partial<NoteExportInput> = {}): NoteExportInput {
  return {
    sourceLabel: 'Note/Work/Meeting.note',
    title: 'Meeting',
    pages: [
      {page: 0, image: 'Supernote/attachments/Work/Meeting/page-001.png', text: 'First page text', titles: ['Kickoff']},
      {page: 1, image: 'Supernote/attachments/Work/Meeting/page-002.png', text: null, titles: []},
    ],
    keywords: ['budget', 'Q4 plan'],
    modified: MODIFIED,
    ...over,
  };
}

describe('recognised text', () => {
  it('is escaped so handwriting never turns into formatting', () => {
    const tricky = [
      '# 1 priority',
      '*important* and _this_ and `code`',
      '- item',
      '+ plus',
      '1. first',
      '2) second',
      '> quoted',
      '[[Not a link]] and [text](url)',
      '<b>html</b> #tag $x$',
      '~~gone~~ ==marked== %%hidden%%',
      '---',
      '===',
      '| a | b |',
      'C:\\path',
      'plain 3 - 2 = 1, 50% and a_b',
    ].join('\n');
    const escaped = escapeMarkdown(tricky);
    // Read back by the plugin's own reader it is plain paragraphs of the same text.
    const doc = parseMarkdown(escaped);
    const text: string[] = [];
    const visit = (blocks: Block[]) => {
      for (const block of blocks) {
        expect(block.type).toBe('paragraph');
        if (block.type === 'paragraph') {
          for (const node of block.inlines) {
            expect(['text', 'break']).toContain(node.type);
          }
          text.push(inlineText(block.inlines));
        }
      }
    };
    visit(doc.blocks);
    expect(text.join(' ')).toBe(tricky.split('\n').join(' '));
  });

  it('is tidied', () => {
    expect(escapeMarkdown('  line one  \r\n\r\n\r\n\r\nline two \n')).toBe('line one\n\nline two');
    expect(escapeMarkdown('')).toBe('');
  });
});

describe('keywords', () => {
  it('become tags Obsidian accepts', () => {
    expect(keywordTag('budget')).toBe('budget');
    expect(keywordTag('  Q4 plan  ')).toBe('Q4-plan');
    expect(keywordTag('to do: now!')).toBe('to-do-now');
    expect(keywordTag('2026')).toBe('kw-2026');
    expect(keywordTag('日本語 メモ')).toBe('日本語-メモ');
    expect(keywordTag('project/alpha')).toBe('project/alpha');
    expect(keywordTag('#!?')).toBeNull();
    expect(keywordTag('-/-')).toBeNull();
  });
});

describe('the generated note', () => {
  it('has properties, a title and one section per page', () => {
    expect(mergeExport(null, input())).toBe(
      [
        '---',
        'supernote: "Note/Work/Meeting.note"',
        'tags:',
        '  - supernote',
        '---',
        '',
        '# Meeting',
        '',
        '%% supernote:begin \u2014 this block is rewritten on every export; write your own notes outside it %%',
        '*Note/Work/Meeting.note \u00b7 2 pages \u00b7 last changed 2026-12-24 15:30*',
        '',
        'Keywords: #budget #Q4-plan',
        '',
        '## Page 1 \u2014 Kickoff',
        '![[Supernote/attachments/Work/Meeting/page-001.png]]',
        '',
        'First page text',
        '',
        '## Page 2',
        '![[Supernote/attachments/Work/Meeting/page-002.png]]',
        '',
        '%% supernote:end %%',
        '',
      ].join('\n'),
    );
  });

  it("reads well in the plugin's own reader, with the markers hidden", () => {
    const doc = parseMarkdown(mergeExport(null, input()));
    expect(doc.properties).toEqual([
      {key: 'supernote', value: 'Note/Work/Meeting.note'},
      {key: 'tags', value: 'supernote'},
    ]);
    const kinds = doc.blocks.map(b => b.type + (b.type === 'heading' ? b.level : ''));
    expect(kinds).toEqual([
      'heading1',
      'paragraph',
      'paragraph',
      'heading2',
      'paragraph',
      'paragraph',
      'heading2',
      'paragraph',
    ]);
    const all = JSON.stringify(doc.blocks);
    expect(all).not.toContain('supernote:begin');
    expect(all).not.toContain('supernote:end');
  });

  it('is the same when exported twice', () => {
    const once = mergeExport(null, input());
    expect(mergeExport(once, input())).toBe(once);
  });

  it('replaces only its own block and keeps what the user wrote around it', () => {
    const first = mergeExport(null, input());
    const edited = first
      .replace('# Meeting\n', '# Meeting with the team\n\nMy summary: see [[Projects/Plan]].\n')
      .replace('tags:\n  - supernote', 'tags:\n  - supernote\n  - work')
      .concat('\n## Follow-ups\n- [ ] email the client\n');
    const updated = mergeExport(
      edited,
      input({
        pages: [
          {page: 0, image: 'Supernote/attachments/Work/Meeting/page-001.png', text: 'Rewritten page', titles: []},
        ],
        keywords: [],
      }),
    );
    expect(updated).toContain('# Meeting with the team\n\nMy summary: see [[Projects/Plan]].\n');
    expect(updated).toContain('  - work\n');
    expect(updated).toContain('\n## Follow-ups\n- [ ] email the client\n');
    expect(updated).toContain('Rewritten page');
    expect(updated).toContain('\u00b7 1 page \u00b7');
    expect(updated).not.toContain('First page text');
    expect(updated).not.toContain('## Page 2');
    expect(updated).not.toContain('Keywords:');
    // Everything outside the markers is byte-for-byte what it was.
    const outside = (text: string) => {
      const begin = text.indexOf('%% supernote:begin');
      const end = text.indexOf('%% supernote:end %%') + '%% supernote:end %%'.length;
      return text.slice(0, begin) + '\u0000' + text.slice(end);
    };
    expect(outside(updated)).toBe(outside(edited));
  });

  it('adds a new block at the end when the markers were deleted, losing nothing', () => {
    const mine = '# My own note\n\nI removed the generated part.\n';
    const merged = mergeExport(mine, input());
    expect(merged.startsWith('# My own note\n\nI removed the generated part.\n\n%% supernote:begin')).toBe(true);
    expect(merged.endsWith('%% supernote:end %%\n')).toBe(true);
    expect(mergeExport(merged, input())).toBe(merged);
  });

  it('recovers when only one marker is left', () => {
    const broken = '# Note\n\n%% supernote:begin \u2014 x %%\nmy text that must survive\n\nmore of mine\n';
    const merged = mergeExport(broken, input());
    expect(merged).toContain('my text that must survive\n\nmore of mine\n');
    expect(merged.match(/supernote:begin/g)).toHaveLength(1);
    expect(merged.match(/supernote:end/g)).toHaveLength(1);
    expect(mergeExport(merged, input())).toBe(merged);

    const strayEnd = 'mine\n%% supernote:end %%\nalso mine\n';
    const fixed = mergeExport(strayEnd, input());
    expect(fixed.startsWith('mine\nalso mine\n\n%% supernote:begin')).toBe(true);
  });

  it('keeps Windows line endings of a note edited on Windows', () => {
    const first = mergeExport(null, input()).replace(/\n/g, '\r\n') + 'my text\r\n';
    const updated = mergeExport(first, input({keywords: []}));
    expect(updated.split('\r\n').length).toBe(updated.split('\n').length);
    expect(updated.endsWith('%% supernote:end %%\r\nmy text\r\n')).toBe(true);
  });

  it('escapes titles and file names', () => {
    const block = buildGeneratedBlock(
      input({
        sourceLabel: 'Note/a_b*c.note',
        pages: [{page: 0, image: null, text: null, titles: ['# Plan\nfor *Q4*', '  ']}],
        keywords: ['Budget', 'budget', '!!'],
      }),
    );
    expect(block).toContain('*Note/a\\_b\\*c.note \u00b7 1 page');
    expect(block).toContain('## Page 1 \u2014 \\# Plan for \\*Q4\\*\n');
    expect(block).toContain('Keywords: #Budget\n');
  });
});

describe('where exports go', () => {
  it('mirrors the folder of the notebook', () => {
    expect(exportPaths('Work/2026/Meeting.note', DEFAULT_EXPORT)).toEqual({
      note: 'Supernote/Work/2026/Meeting.md',
      images: 'Supernote/attachments/Work/2026/Meeting',
      original: 'Supernote/Work/2026/Meeting.note',
      title: 'Meeting',
    });
    expect(exportPaths('Quick.note', {...DEFAULT_EXPORT, folder: '', attachments: 'img'})).toEqual({
      note: 'Quick.md',
      images: 'img/Quick',
      original: 'Quick.note',
      title: 'Quick',
    });
  });

  it('avoids names other computers cannot store', () => {
    expect(exportPaths('A: B?/What* now.note', DEFAULT_EXPORT).note).toBe('Supernote/A B/What now.md');
    expect(exportPaths('.note', DEFAULT_EXPORT).note).toBe('Supernote/untitled.md');
    // Hidden names would be left out of the sync, so the dot goes.
    expect(exportPaths('.private/.Draft.note', DEFAULT_EXPORT)).toEqual({
      note: 'Supernote/private/Draft.md',
      images: 'Supernote/attachments/private/Draft',
      original: 'Supernote/private/Draft.note',
      title: 'Draft',
    });
    expect(exportPaths('Trip.2026.note', DEFAULT_EXPORT).note).toBe('Supernote/Trip.2026.md');
  });

  it("works out a notebook's place under the Note folder", () => {
    expect(noteRelPath('/storage/emulated/0/Note/Work/A.note', '/storage/emulated/0/Note')).toBe('Work/A.note');
    expect(noteRelPath('/storage/emulated/0/Note/A.note', '/storage/emulated/0/Note/')).toBe('A.note');
    expect(noteRelPath('/storage/1234-5678/Other/B.note', '/storage/emulated/0/Note')).toBe('B.note');
    expect(isNotebook('Work/A.note')).toBe(true);
    expect(isNotebook('Work/A.NOTE')).toBe(true);
    expect(isNotebook('Work/A.note.bak')).toBe(false);
    expect(isNotebook('Work/.hidden.note')).toBe(false);
  });
});

describe('exporting a notebook', () => {
  const NOTE: NoteFile = {
    abs: '/Note/Work/Meeting.note',
    rel: 'Work/Meeting.note',
    size: 1000,
    mtimeMs: MODIFIED.getTime(),
  };

  function setup() {
    // Files written during the test are newer than the notebook, as on a device.
    const fs = new MemoryFs({startMs: MODIFIED.getTime() + 5000});
    const source = new FakeNoteSource(fs);
    source.notes.set(NOTE.abs, {
      pages: [
        {ink: 'page one ink', text: 'Agenda\n- budget', titles: ['Agenda']},
        {ink: 'page two ink', text: null},
        {ink: 'page three ink', text: '   '},
      ],
      keywords: ['budget'],
    });
    const deps: ExportDeps = {fs, source, vaultRoot: '/vault', tempDir: '/home/tmp', noteRootLabel: 'Note'};
    return {fs, source, deps};
  }

  it('writes the note and one image per page', async () => {
    const {fs, deps} = setup();
    const seen: string[] = [];
    const outcome = await exportNote(deps, DEFAULT_EXPORT, NOTE, {onProgress: p => seen.push(p.page + '/' + p.pages)});
    expect(outcome).toMatchObject({
      note: 'Supernote/Work/Meeting.md',
      pages: 3,
      imagesWritten: 3,
      imagesUnchanged: 0,
      pagesWithText: 1,
      noteChanged: true,
    });
    expect(seen).toEqual(['0/3', '1/3', '2/3', '3/3']);
    expect(fs.tree('/vault')).toEqual([
      'Supernote/Work/Meeting.md',
      'Supernote/attachments/Work/Meeting/page-001.png',
      'Supernote/attachments/Work/Meeting/page-002.png',
      'Supernote/attachments/Work/Meeting/page-003.png',
    ]);
    const note = fs.text('/vault/Supernote/Work/Meeting.md') as string;
    expect(note).toContain(
      '## Page 1 \u2014 Agenda\n![[Supernote/attachments/Work/Meeting/page-001.png]]\n\nAgenda\n\\- budget\n',
    );
    expect(note).toContain('Keywords: #budget');
    // No temporary files are left behind.
    expect(fs.tree('/home')).toEqual([]);
  });

  it('touches nothing when the notebook is exported again unchanged', async () => {
    const {fs, deps} = setup();
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    fs.log.length = 0;
    const again = await exportNote(deps, DEFAULT_EXPORT, NOTE);
    expect(again).toMatchObject({imagesWritten: 0, imagesUnchanged: 3, noteChanged: false});
    // Only temporary files were written; nothing inside the vault changed.
    expect(fs.log.filter(entry => entry.includes('/vault'))).toEqual([]);
  });

  it('rewrites only the pages that changed', async () => {
    const {fs, source, deps} = setup();
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    source.notes.get(NOTE.abs)!.pages[1].ink = 'page two, now with more ink';
    fs.log.length = 0;
    const again = await exportNote(deps, DEFAULT_EXPORT, {...NOTE, size: 1200});
    expect(again).toMatchObject({imagesWritten: 1, imagesUnchanged: 2});
    const written = fs.log.filter(entry => entry.includes('/vault') && entry.includes('.png'));
    expect(written.join(' ')).toContain('page-002.png');
    expect(written.join(' ')).not.toContain('page-001.png');
  });

  it('removes images of pages that were deleted from the notebook', async () => {
    const {fs, source, deps} = setup();
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    source.notes.get(NOTE.abs)!.pages.length = 1;
    fs.seed('/vault/Supernote/attachments/Work/Meeting/my-own-scan.png', 'kept');
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    expect(fs.tree('/vault/Supernote/attachments')).toEqual([
      'Work/Meeting/my-own-scan.png',
      'Work/Meeting/page-001.png',
    ]);
    expect(fs.text('/vault/Supernote/Work/Meeting.md')).not.toContain('## Page 2');
  });

  it('can export text only, or images only', async () => {
    const a = setup();
    await exportNote(a.deps, {...DEFAULT_EXPORT, includeImages: false}, NOTE);
    expect(a.fs.tree('/vault')).toEqual(['Supernote/Work/Meeting.md']);
    expect(a.fs.text('/vault/Supernote/Work/Meeting.md')).not.toContain('![[');
    expect(a.source.calls.some(c => c.startsWith('render'))).toBe(false);

    const b = setup();
    const outcome = await exportNote(b.deps, {...DEFAULT_EXPORT, recogniseText: false}, NOTE);
    expect(outcome.pagesWithText).toBe(0);
    expect(b.source.calls.some(c => c.startsWith('recognise'))).toBe(false);
    expect(b.fs.text('/vault/Supernote/Work/Meeting.md')).not.toContain('Agenda\n\\- budget');
  });

  it('drops the images when images are switched off later', async () => {
    const {fs, deps} = setup();
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    await exportNote(deps, {...DEFAULT_EXPORT, includeImages: false}, NOTE);
    expect(fs.tree('/vault')).toEqual(['Supernote/Work/Meeting.md']);
  });

  it('can keep a copy of the notebook file next to the note', async () => {
    for (const nativeCopy of [true, false]) {
      const {fs, deps} = setup();
      if (!nativeCopy) {
        fs.copyFile = undefined;
      }
      fs.seed(NOTE.abs, 'raw notebook bytes', NOTE.mtimeMs);
      const note = {...NOTE, size: 18};
      const settings = {...DEFAULT_EXPORT, includeOriginal: true};
      const first = await exportNote(deps, settings, note);
      expect(first.originalCopied).toBe(true);
      expect(fs.text('/vault/Supernote/Work/Meeting.note')).toBe('raw notebook bytes');
      expect(fs.text('/vault/Supernote/Work/Meeting.md')).toContain('Notebook file: [[Supernote/Work/Meeting.note]]');
      // Unchanged notebook: the copy is left alone.
      expect((await exportNote(deps, settings, note)).originalCopied).toBe(false);
      // Changed notebook: copied again.
      fs.seed(NOTE.abs, 'raw notebook bytes, longer now', NOTE.mtimeMs + 60000);
      const later = await exportNote(deps, settings, {...note, size: 30, mtimeMs: NOTE.mtimeMs + 60000});
      expect(later.originalCopied).toBe(true);
      expect(fs.text('/vault/Supernote/Work/Meeting.note')).toBe('raw notebook bytes, longer now');
      expect(fs.tree('/vault').filter(f => f.endsWith('.obtmp'))).toEqual([]);
      // Switched off: the link goes, the existing copy is not deleted.
      await exportNote(deps, DEFAULT_EXPORT, {...note, size: 30, mtimeMs: NOTE.mtimeMs + 60000});
      expect(fs.text('/vault/Supernote/Work/Meeting.md')).not.toContain('Notebook file:');
      expect(fs.has('/vault/Supernote/Work/Meeting.note')).toBe(true);
    }
  });

  it('keeps going when recognition hangs or fails on a page, and says why', async () => {
    const {fs, source, deps} = setup();
    source.notes.get(NOTE.abs)!.pages[0].slow = true;
    const outcome = await exportNote({...deps, recogniseTimeoutMs: 20}, DEFAULT_EXPORT, NOTE);
    expect(outcome.pages).toBe(3);
    expect(outcome.pagesWithText).toBe(0);
    expect([outcome.textFailures, outcome.textProblem]).toEqual([1, 'it took longer than 1 seconds']);
    expect(fs.text('/vault/Supernote/Work/Meeting.md')).toContain('## Page 1\n![[');

    // The device refuses (here: recognition was never switched on). Every page
    // is still exported as a picture, and the device's own words are kept.
    const again = setup();
    const activate = 'When first using handwriting recognition, please connect to Wi-Fi to activate it.';
    again.source.notes.get(NOTE.abs)!.pages.forEach(page => {
      page.fails = activate;
    });
    again.source.notes.get(NOTE.abs)!.pages[2].fails = 'something else';
    const refused = await exportNote(again.deps, DEFAULT_EXPORT, NOTE);
    expect([refused.pages, refused.pagesWithText, refused.textFailures]).toEqual([3, 0, 3]);
    expect(refused.textProblem).toBe(activate);
    expect(again.fs.tree('/vault').filter(f => f.endsWith('.png'))).toHaveLength(3);
    const note = again.fs.text('/vault/Supernote/Work/Meeting.md') as string;
    expect(note).toContain('## Page 3\n![[Supernote/attachments/Work/Meeting/page-003.png]]');
    expect(note).not.toContain('Agenda');

    // Pages without handwriting are not failures.
    const fine = setup();
    const ok = await exportNote(fine.deps, DEFAULT_EXPORT, NOTE);
    expect([ok.pagesWithText, ok.textFailures, ok.textProblem]).toEqual([1, 0, null]);
    // And when the text is not wanted, recognition is not even tried.
    const off = setup();
    off.source.notes.get(NOTE.abs)!.pages[0].fails = 'must not be asked';
    const without = await exportNote(off.deps, {...DEFAULT_EXPORT, recogniseText: false}, NOTE);
    expect([without.textFailures, without.textProblem]).toEqual([0, null]);
  });

  it('keeps what the user added to the note in Obsidian', async () => {
    const {fs, source, deps} = setup();
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    const path = '/vault/Supernote/Work/Meeting.md';
    fs.seed(path, (fs.text(path) as string) + '\n## My follow-ups\n- [ ] call back\n');
    source.notes.get(NOTE.abs)!.pages[0].text = 'New agenda';
    await exportNote(deps, DEFAULT_EXPORT, NOTE);
    const note = fs.text(path) as string;
    expect(note).toContain('New agenda');
    expect(note.endsWith('\n## My follow-ups\n- [ ] call back\n')).toBe(true);
  });

  it('stops when asked, without writing a half-finished note', async () => {
    const {fs, deps} = setup();
    const cancel = {cancelled: false};
    await expect(
      exportNote(deps, DEFAULT_EXPORT, NOTE, {
        cancel,
        onProgress: p => {
          if (p.page === 1) {
            cancel.cancelled = true;
          }
        },
      }),
    ).rejects.toMatchObject({code: 'cancelled'});
    expect(fs.has('/vault/Supernote/Work/Meeting.md')).toBe(false);
    expect(fs.tree('/home')).toEqual([]);
  });

  it('fails cleanly when a page cannot be drawn', async () => {
    const {fs, source, deps} = setup();
    source.renderPage = async () => {
      throw new Error('generateNotePng call failed');
    };
    await expect(exportNote(deps, DEFAULT_EXPORT, NOTE)).rejects.toThrow('generateNotePng call failed');
    expect(fs.tree('/vault')).toEqual([]);
    expect(fs.tree('/home')).toEqual([]);
  });

  it('fails cleanly when the notebook cannot be opened', async () => {
    const {deps} = setup();
    await expect(exportNote(deps, DEFAULT_EXPORT, {...NOTE, abs: '/Note/missing.note'})).rejects.toThrow(
      'Cannot open /Note/missing.note',
    );
  });
});

describe('remembering exports', () => {
  const note: NoteFile = {abs: '/Note/A.note', rel: 'Work/A.note', size: 10, mtimeMs: 5000};

  it('knows new, changed and exported notebooks apart', () => {
    const state = emptyExportState();
    expect(noteStatus(note, state, DEFAULT_EXPORT)).toBe('new');
    state.notes[pathKey(note.rel)] = {size: 10, mtimeMs: 5000, pages: 2, settingsKey: settingsKey(DEFAULT_EXPORT)};
    expect(noteStatus(note, state, DEFAULT_EXPORT)).toBe('exported');
    expect(noteStatus({...note, size: 11}, state, DEFAULT_EXPORT)).toBe('changed');
    expect(noteStatus({...note, mtimeMs: 6000}, state, DEFAULT_EXPORT)).toBe('changed');
    // Changing how notes are exported means exporting them again.
    expect(noteStatus(note, state, {...DEFAULT_EXPORT, recogniseText: false})).toBe('changed');
    expect(noteStatus(note, state, {...DEFAULT_EXPORT, imageScale: 2})).toBe('changed');
    expect(noteStatus(note, state, {...DEFAULT_EXPORT, includeOriginal: true})).toBe('changed');
  });

  it('survives a damaged state file', () => {
    expect(parseExportState(null)).toEqual(emptyExportState());
    expect(parseExportState('not json')).toEqual(emptyExportState());
    expect(parseExportState('{"version":2,"notes":{}}')).toEqual(emptyExportState());
    expect(
      parseExportState(
        JSON.stringify({
          version: 1,
          notes: {good: {size: 1, mtimeMs: 2, pages: 3, settingsKey: 'k'}, bad: {size: 'x'}},
        }),
      ),
    ).toEqual({version: 1, notes: {good: {size: 1, mtimeMs: 2, pages: 3, settingsKey: 'k'}}});
  });
});
