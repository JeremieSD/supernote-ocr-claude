import {toPlainText} from '../src/plainText';

test('removes common Markdown', () => {
  expect(
    toPlainText(
      '## Plan\r\n\r\n\r\n* **Buy** `milk`\n* Call Ann\n```\nx\n```\n',
    ),
  ).toBe('Plan\n\n- Buy milk\n- Call Ann\n\nx');
});

test.each(['2 * 3 * 4 = 24', 'a ** b', 'snake_case_name', '#1 priority'])(
  'leaves %j alone',
  text => expect(toPlainText(text)).toBe(text),
);
