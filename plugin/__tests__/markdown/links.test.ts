import {VaultIndex, isImagePath, isMarkdownPath} from '../../src/core/markdown/links';
import {parseMarkdown} from '../../src/core/markdown/parse';
import {taskState, toggleTask} from '../../src/core/markdown/tasks';

describe('link resolution', () => {
  const index = new VaultIndex([
    'Welcome.md',
    'Projects/Plan.md',
    'Projects/Notes.md',
    'Projects/Alpha/Notes.md',
    'Archive/2025/Notes.md',
    'Archive/Old Plan.md',
    'Attachments/photo.png',
    'Projects/Alpha/diagram.PNG',
    'Daily/2026-12-24.md',
    'Ünï/Café.md',
    'Files/report.v2.pdf',
    'Files/data.csv',
    'Canvas/board.canvas',
  ]);

  it('finds a note by name from anywhere', () => {
    expect(index.resolve('Welcome', 'Projects/Plan.md')).toBe('Welcome.md');
    expect(index.resolve('Plan', 'Daily/2026-12-24.md')).toBe('Projects/Plan.md');
    expect(index.resolve('old plan', 'Welcome.md')).toBe('Archive/Old Plan.md');
    expect(index.resolve('Welcome.md', 'Welcome.md')).toBe('Welcome.md');
    expect(index.resolve('café', 'Welcome.md')).toBe('Ünï/Café.md');
    // The same name written with a combining accent.
    expect(index.resolve('Cafe\u0301', 'Welcome.md')).toBe('Ünï/Café.md');
  });

  it('prefers the note next to the linking note, then the shallowest', () => {
    expect(index.resolve('Notes', 'Projects/Alpha/diagram.md')).toBe('Projects/Alpha/Notes.md');
    expect(index.resolve('Notes', 'Archive/2025/x.md')).toBe('Archive/2025/Notes.md');
    expect(index.resolve('Notes', 'Projects/Plan.md')).toBe('Projects/Notes.md');
    expect(index.resolve('Notes', 'Welcome.md')).toBe('Projects/Notes.md');
  });

  it('follows full and partial paths', () => {
    expect(index.resolve('Projects/Alpha/Notes', 'Welcome.md')).toBe('Projects/Alpha/Notes.md');
    expect(index.resolve('Alpha/Notes', 'Welcome.md')).toBe('Projects/Alpha/Notes.md');
    expect(index.resolve('2025/Notes', 'Welcome.md')).toBe('Archive/2025/Notes.md');
    expect(index.resolve('/Projects/Notes', 'Archive/2025/Notes.md')).toBe('Projects/Notes.md');
    expect(index.resolve('lpha/Notes', 'Welcome.md')).toBeNull();
  });

  it('follows relative Markdown links', () => {
    expect(index.resolve('../Plan.md', 'Projects/Alpha/Notes.md')).toBe('Projects/Plan.md');
    expect(index.resolve('./Notes.md', 'Projects/Plan.md')).toBe('Projects/Notes.md');
    expect(index.resolve('Alpha/Notes.md', 'Projects/Plan.md')).toBe('Projects/Alpha/Notes.md');
    expect(index.resolve('../../../etc/passwd', 'Projects/Plan.md')).toBeNull();
    expect(index.resolve('./Missing.md', 'Projects/Plan.md')).toBeNull();
    expect(index.resolve('Projects\\Plan.md', 'Welcome.md')).toBe('Projects/Plan.md');
  });

  it('finds attachments and other files by name', () => {
    expect(index.resolve('photo.png', 'Projects/Plan.md')).toBe('Attachments/photo.png');
    expect(index.resolve('diagram.png', 'Welcome.md')).toBe('Projects/Alpha/diagram.PNG');
    expect(index.resolve('report.v2.pdf', 'Welcome.md')).toBe('Files/report.v2.pdf');
    expect(index.resolve('board.canvas', 'Welcome.md')).toBe('Canvas/board.canvas');
    // A dot in a note name is not mistaken for an extension.
    expect(index.resolve('2026-12-24', 'Welcome.md')).toBe('Daily/2026-12-24.md');
    expect(index.resolve('report.v2', 'Welcome.md')).toBeNull();
  });

  it('treats an empty target as the note itself', () => {
    expect(index.resolve('', 'Projects/Plan.md')).toBe('Projects/Plan.md');
    expect(index.resolve('  ', 'Gone.md')).toBeNull();
  });

  it('returns null for notes that do not exist yet', () => {
    expect(index.resolve('Not written yet', 'Welcome.md')).toBeNull();
    expect(index.has('welcome.MD')).toBe(true);
    expect(index.has('nope.md')).toBe(false);
  });

  it('knows which files are images and notes', () => {
    expect(isImagePath('a/b/Photo.JPG')).toBe(true);
    expect(isImagePath('a/b/doc.pdf')).toBe(false);
    expect(isMarkdownPath('Note.MD')).toBe(true);
    expect(isMarkdownPath('Note.md.bak')).toBe(false);
  });
});

describe('ticking tasks', () => {
  const source = [
    '---',
    'title: x',
    '---',
    '# List',
    '- [ ] buy milk',
    '    - [x] nested done',
    '* [ ] star',
    '1. [ ] numbered',
    '> - [ ] quoted',
    '> > 2) [X] deep',
    '- [/] in progress',
    '- not a task [ ]',
    'text - [ ] not a task either',
    '- [ ]',
  ].join('\n');

  it('changes only the one character', () => {
    const ticked = toggleTask(source, 4)!;
    expect(ticked.checked).toBe(true);
    expect(ticked.text).toBe(source.replace('- [ ] buy milk', '- [x] buy milk'));
    const back = toggleTask(ticked.text, 4)!;
    expect(back.checked).toBe(false);
    expect(back.text).toBe(source);
  });

  it('works for every kind of task line', () => {
    expect(toggleTask(source, 5)!.text.split('\n')[5]).toBe('    - [ ] nested done');
    expect(toggleTask(source, 6)!.text.split('\n')[6]).toBe('* [x] star');
    expect(toggleTask(source, 7)!.text.split('\n')[7]).toBe('1. [x] numbered');
    expect(toggleTask(source, 8)!.text.split('\n')[8]).toBe('> - [x] quoted');
    expect(toggleTask(source, 9)!.text.split('\n')[9]).toBe('> > 2) [ ] deep');
    expect(toggleTask(source, 10)!.text.split('\n')[10]).toBe('- [ ] in progress');
    expect(toggleTask(source, 13)!.text.split('\n')[13]).toBe('- [x]');
  });

  it('refuses lines that are not tasks', () => {
    for (const line of [0, 3, 11, 12, -1, 99]) {
      expect(toggleTask(source, line)).toBeNull();
    }
  });

  it('agrees with the reader about which lines are tasks', () => {
    const doc = parseMarkdown(source);
    const found: Array<[number, boolean]> = [];
    const visit = (blocks: typeof doc.blocks) => {
      for (const block of blocks) {
        if (block.type === 'item' && block.marker === 'task') {
          found.push([block.line, block.checked]);
        } else if (block.type === 'quote' || block.type === 'callout') {
          visit(block.blocks);
        }
      }
    };
    visit(doc.blocks);
    expect(found).toEqual([
      [4, false],
      [5, true],
      [6, false],
      [7, false],
      [8, false],
      [9, true],
      [10, true],
      [13, false],
    ]);
    for (const [line, checked] of found) {
      expect(taskState(source, line)).toBe(checked);
      expect(toggleTask(source, line)!.checked).toBe(!checked);
    }
  });

  it('keeps Windows line endings and a byte order mark', () => {
    const windows = '\ufeff- [ ] first\r\n- [ ] second\r\n';
    expect(toggleTask(windows, 0)!.text).toBe('\ufeff- [x] first\r\n- [ ] second\r\n');
    expect(toggleTask(windows, 1)!.text).toBe('\ufeff- [ ] first\r\n- [x] second\r\n');
  });
});
