import {
  basename,
  conflictCopyPath,
  dirname,
  encodeRelForUrl,
  extname,
  fileStamp,
  isInside,
  isSafeRelPath,
  joinAbs,
  joinRel,
  normaliseRel,
  pathKey,
  sanitiseName,
  stripExt,
} from '../../src/core/paths';
import {DEFAULT_FILTERS, PathFilter, compilePattern} from '../../src/core/filters';

describe('paths', () => {
  it('normalises relative paths', () => {
    expect(normaliseRel('/a//b/./c/')).toBe('a/b/c');
    expect(normaliseRel('a\\b')).toBe('a/b');
    expect(normaliseRel('')).toBe('');
    expect(joinRel('a', '', 'b/', '/c.md')).toBe('a/b/c.md');
    expect(joinAbs('/root/', 'a/b')).toBe('/root/a/b');
    expect(joinAbs('/root', '')).toBe('/root');
  });

  it('splits names', () => {
    expect(dirname('a/b/c.md')).toBe('a/b');
    expect(dirname('c.md')).toBe('');
    expect(basename('a/b/c.md')).toBe('c.md');
    expect(extname('a/b/C.MD')).toBe('.md');
    expect(extname('a/.hidden')).toBe('');
    expect(extname('a/noext')).toBe('');
    expect(stripExt('a/b.tar.gz')).toBe('a/b.tar');
    expect(stripExt('a.b/c')).toBe('a.b/c');
  });

  it('matches names regardless of case and Unicode form', () => {
    expect(pathKey('Notes/Café.md')).toBe(pathKey('notes/cafe\u0301.MD'));
    expect(pathKey('a.md')).not.toBe(pathKey('b.md'));
  });

  it('rejects paths that could leave the vault folder', () => {
    for (const bad of ['', '/abs', '../x', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a/', 'a\u0000b', 'a\nb']) {
      expect(isSafeRelPath(bad)).toBe(false);
    }
    expect(isSafeRelPath('x'.repeat(256))).toBe(false);
    expect(isSafeRelPath('é'.repeat(128))).toBe(false);
    for (const good of ['a.md', 'Folder/Sub folder/Note (1).md', '日本語/ノート.md', '..hidden', 'a..b']) {
      expect(isSafeRelPath(good)).toBe(true);
    }
  });

  it('encodes paths for URLs segment by segment', () => {
    expect(encodeRelForUrl('My Notes/a&b #1?.md')).toBe('My%20Notes/a%26b%20%231%3F.md');
  });

  it('builds conflict copy names and avoids taken ones', () => {
    const date = new Date(2026, 11, 24, 15, 30);
    expect(fileStamp(date)).toBe('2026-12-24 1530');
    expect(conflictCopyPath('Notes/Idea.md', 'Supernote', date, () => false)).toBe(
      'Notes/Idea (conflict Supernote 2026-12-24 1530).md',
    );
    const taken = new Set(['Idea (conflict Supernote 2026-12-24 1530).md']);
    expect(conflictCopyPath('Idea.md', 'Supernote', date, c => taken.has(c))).toBe(
      'Idea (conflict Supernote 2026-12-24 1530 2).md',
    );
    expect(conflictCopyPath('noext', 'A/B:C', date, () => false)).toBe('noext (conflict A B C 2026-12-24 1530)');
  });

  it('cleans names', () => {
    expect(sanitiseName(' a/b:c*?  ')).toBe('a b c');
    expect(sanitiseName('...')).toBe('untitled');
  });

  it('tests containment case-insensitively', () => {
    expect(isInside('Supernote/a.md', 'supernote')).toBe(true);
    expect(isInside('Supernote2/a.md', 'supernote')).toBe(false);
    expect(isInside('a.md', '')).toBe(true);
  });
});

describe('filters', () => {
  const filter = (over: Partial<typeof DEFAULT_FILTERS> = {}, always: string[] = []) =>
    new PathFilter({...DEFAULT_FILTERS, ...over}, always);

  it('syncs ordinary notes and attachments by default', () => {
    const f = filter();
    for (const path of ['Note.md', 'Folder/Deep/Note.md', 'img/pic.PNG', 'doc.pdf', 'board.canvas']) {
      expect(f.includesFile(path)).toBe(true);
    }
  });

  it('never syncs trash, git data, temp files or OS litter', () => {
    const f = filter({excludeHidden: false, excludeObsidianConfig: false});
    for (const path of [
      '.trash/old.md',
      '.git/config',
      'sub/.git/HEAD',
      'Note.md.obtmp',
      'a/b.partial',
      '.DS_Store',
      'img/Thumbs.db',
      '~$report.docx',
      '.obsidian/workspace.json',
      '.obsidian/workspace-mobile.json',
      '.obsidian/cache',
    ]) {
      expect(f.includesFile(path)).toBe(false);
    }
    expect(f.mayContain('.trash')).toBe(false);
    expect(f.mayContain('.git')).toBe(false);
    expect(f.includesFile('.obsidian/app.json')).toBe(true);
    expect(f.includesFile('.obsidian/plugins/x/.hotreload')).toBe(true);
  });

  it('skips Obsidian settings and hidden files unless asked', () => {
    const f = filter();
    expect(f.includesFile('.obsidian/app.json')).toBe(false);
    expect(f.mayContain('.obsidian')).toBe(false);
    expect(f.includesFile('.hidden/note.md')).toBe(false);
    expect(f.includesFile('Folder/.secret.md')).toBe(false);

    const open = filter({excludeHidden: false});
    expect(open.includesFile('.hidden/note.md')).toBe(true);
    expect(open.includesFile('.obsidian/app.json')).toBe(false);

    const config = filter({excludeObsidianConfig: false});
    expect(config.includesFile('.obsidian/app.json')).toBe(true);
    expect(config.includesFile('.hidden/note.md')).toBe(false);
  });

  it('applies user patterns', () => {
    const f = filter({exclude: ['*.pdf', 'Archive/', 'Private/**', 'draft-?.md', '/Top.md', '# comment', '']});
    expect(f.includesFile('a.pdf')).toBe(false);
    expect(f.includesFile('deep/b.PDF')).toBe(false);
    expect(f.includesFile('Archive/x.md')).toBe(false);
    expect(f.includesFile('Work/Archive/x.md')).toBe(false);
    expect(f.mayContain('Work/Archive')).toBe(false);
    expect(f.includesFile('Archive.md')).toBe(true);
    expect(f.includesFile('Private/a/b.md')).toBe(false);
    expect(f.includesFile('Work/Private/a.md')).toBe(true);
    expect(f.includesFile('draft-1.md')).toBe(false);
    expect(f.includesFile('draft-10.md')).toBe(true);
    expect(f.includesFile('Top.md')).toBe(false);
    expect(f.includesFile('Sub/Top.md')).toBe(true);
  });

  it('limits sync to chosen folders but keeps the plugin’s own folders', () => {
    const f = filter({includeFolders: ['Work', 'Journal/2026']}, ['Supernote', 'Inbox']);
    expect(f.includesFile('Work/a.md')).toBe(true);
    expect(f.includesFile('work/deep/a.md')).toBe(true);
    expect(f.includesFile('Journal/2026/01.md')).toBe(true);
    expect(f.includesFile('Journal/2025/01.md')).toBe(false);
    expect(f.includesFile('Other/a.md')).toBe(false);
    expect(f.includesFile('root.md')).toBe(false);
    expect(f.includesFile('Supernote/Meeting.md')).toBe(true);
    expect(f.includesFile('Inbox/x.md')).toBe(true);
    // Walks must be able to reach an included folder through its parents.
    expect(f.mayContain('Journal')).toBe(true);
    expect(f.mayContain('Journal/2026')).toBe(true);
    expect(f.mayContain('Journal/2025')).toBe(false);
    expect(f.mayContain('Other')).toBe(false);
  });

  it('compiles patterns', () => {
    expect(compilePattern('  ')).toBeNull();
    expect(compilePattern('#x')).toBeNull();
    expect(compilePattern('a/**/b.md')!.regex.test('a/b.md')).toBe(true);
    expect(compilePattern('a/**/b.md')!.regex.test('a/x/y/b.md')).toBe(true);
    expect(compilePattern('a+b.md')!.regex.test('a+b.md')).toBe(true);
    expect(compilePattern('a+b.md')!.regex.test('aab.md')).toBe(false);
  });
});
