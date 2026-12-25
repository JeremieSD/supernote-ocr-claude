import {answerEntry, saveAnswer, splitQuestion, type AnswerSettings} from '../../src/core/answer';
import {MemoryFs} from '../../src/dev/memoryFs';

const now = new Date(2026, 11, 25, 9, 5, 7);
const selection = {
  notePath: '/storage/emulated/0/Note/Work/Plan_[A].note',
  page: 2,
};
const entryFor = (save: AnswerSettings['save'], asked = exchange) =>
  answerEntry({save, folder: 'Ask Claude'}, 'Daily', selection, asked, now);
const exchange = {question: 'When is the review?', answer: 'Tuesday.\n- 14:00'};

test('takes the question off the reply', () => {
  expect(splitQuestion(' <question> Why\n so? </question>\n\nBecause.')).toEqual({
    question: 'Why so?',
    answer: 'Because.',
  });
  expect(splitQuestion('Because.')).toEqual({question: '', answer: 'Because.'});
  // Cut off in the middle of the tag.
  expect(splitQuestion('<question>Why').answer).toBe('Why');
});

test('writes nothing when saving is off', () => {
  expect(entryFor('off')).toBeNull();
});

test('makes a note with the question, answer and picture', () => {
  const entry = entryFor('note');
  expect(entry).toEqual({
    append: false,
    picture: 'Ask Claude/attachments/2026-12-25 090507.png',
    note: 'Ask Claude/2026-12-25 0905 When is the review.md',
    text: `---
created: 2026-12-25T09:05
source: "Plan_[A].note"
page: 3
tags:
  - ask-claude
---
> When is the review?

Tuesday.
- 14:00

![[Ask Claude/attachments/2026-12-25 090507.png]]
`,
  });
});

test('adds one callout to the daily note', () => {
  const entry = entryFor('daily', {question: '', answer: 'One.\n\nTwo.'});
  expect(entry).toMatchObject({append: true, note: 'Daily/2026-12-25.md'});
  expect(entry?.text).toBe(`> [!question] Question
> One.
>
> Two.
>
> ![[Ask Claude/attachments/2026-12-25 090507.png]]
> Plan\\_\\[A\\].note, p. 3 · 09:05`);
});

test.each([
  ['a/b: "c" [[d]] #e?', 'a b c d e'],
  ['', ''],
  ['word '.repeat(30), 'word '.repeat(12).trim()],
  ['字'.repeat(80), '字'.repeat(60)],
])('makes a usable file name from %j', (question, title) => {
  const entry = entryFor('note', {...exchange, question});
  expect(entry?.note).toBe(`Ask Claude/2026-12-25 0905${title && ` ${title}`}.md`);
});

describe('writing it to the vault', () => {
  const picture = '/vault/Ask Claude/attachments/2026-12-25 090507.png';
  let fs: MemoryFs;

  beforeEach(() => {
    fs = new MemoryFs({startMs: now.getTime()});
    fs.seed('/private/lasso.png', 'picture');
  });

  test('never replaces a note', async () => {
    const entry = entryFor('note')!;
    expect(await saveAnswer(fs, '/vault', entry, '/private/lasso.png')).toBe(entry.note);
    fs.seed('/vault/' + entry.note, 'edited since');
    const second = await saveAnswer(fs, '/vault', entry, '/private/lasso.png');
    expect(second).toBe('Ask Claude/2026-12-25 0905 When is the review 2.md');
    expect(fs.text('/vault/' + entry.note)).toBe('edited since');
    expect(fs.text('/vault/' + second)).toBe(entry.text);
    expect(fs.text(picture)).toBe('picture');
  });

  test('adds to the daily note, apart from what is there', async () => {
    fs.seed('/vault/Daily/2026-12-25.md', '> a quote\n');
    const entry = entryFor('daily')!;
    expect(await saveAnswer(fs, '/vault', entry, '/private/lasso.png')).toBe('Daily/2026-12-25.md');
    expect(fs.text('/vault/Daily/2026-12-25.md')).toBe(`> a quote\n\n${entry.text}\n`);
  });
});
