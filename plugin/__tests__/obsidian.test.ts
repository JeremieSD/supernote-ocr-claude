import {splitQuestion, vaultEntry} from '../src/obsidian';

const now = new Date(2026, 11, 25, 9, 5, 7);
const selection = {
  notePath: '/storage/emulated/0/Note/Work/Plan_[A].note',
  page: 2,
  image: '/private/lasso.png',
};
const settings = {vault: 'Document/Obsidian', dailyFolder: 'Daily'};
const exchange = {question: 'When is the review?', answer: 'Tuesday.\n- 14:00'};

test('takes the question off the reply', () => {
  expect(
    splitQuestion(' <question> Why\n so? </question>\n\nBecause.'),
  ).toEqual({
    question: 'Why so?',
    answer: 'Because.',
  });
  expect(splitQuestion('Because.')).toEqual({question: '', answer: 'Because.'});
  // Cut off in the middle of the tag.
  expect(splitQuestion('<question>Why').answer).toBe('Why');
});

test('writes nothing when saving is off', () => {
  expect(
    vaultEntry({...settings, mode: 'OFF'}, selection, exchange, now),
  ).toBeNull();
});

test('makes a note with the question, answer and picture', () => {
  const entry = vaultEntry(
    {...settings, mode: 'NOTE'},
    selection,
    exchange,
    now,
  );
  expect(entry).toEqual({
    vault: 'Document/Obsidian',
    append: false,
    imagePath: '/private/lasso.png',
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
  const entry = vaultEntry(
    {...settings, mode: 'DAILY'},
    selection,
    {question: '', answer: 'One.\n\nTwo.'},
    now,
  );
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
  const entry = vaultEntry(
    {...settings, mode: 'NOTE'},
    selection,
    {...exchange, question},
    now,
  );
  expect(entry?.note).toBe(
    `Ask Claude/2026-12-25 0905${title && ` ${title}`}.md`,
  );
});
