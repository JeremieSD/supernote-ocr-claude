import {placeAnswer, type Rect} from '../../src/ask/placement';

const page = {width: 1920, height: 2560};
const question: Rect = {left: 200, top: 300, right: 1500, bottom: 500};
const row = (top: number, bottom: number): Rect => ({
  left: 200,
  top,
  right: 1500,
  bottom,
});
/** Text that takes `count` lines at any size. */
const lines = (count: number) => async () => count;

test('goes right below the selection when that is blank', async () => {
  const place = await placeAnswer(page, question, [question], lines(5));
  expect(place.overlaps).toBe(false);
  expect(place.fontSize).toBe(40);
  expect(place.rect.top).toBeGreaterThan(question.bottom);
  expect(place.rect.top).toBeLessThan(question.bottom + 40);
  expect(place.rect.left).toBeGreaterThan(0);
  expect(place.rect.right).toBeLessThan(page.width);
});

test('makes the box exactly as tall as the notebook expects', async () => {
  // Otherwise the text changes size when the box is moved.
  const {rect, fontSize} = await placeAnswer(page, question, [], lines(6));
  expect(rect.bottom - rect.top).toBe((6 * fontSize * 5) / 3);
});

test('skips notes below and gaps that are too small', async () => {
  const notes = [row(700, 900), row(560, 650), row(1000, 1200)];
  const place = await placeAnswer(page, question, notes, lines(5));
  expect(place.overlaps).toBe(false);
  expect(place.rect.top).toBeGreaterThan(1200);
});

test('ignores notes above the selection', async () => {
  const place = await placeAnswer(page, question, [row(0, 200)], lines(5));
  expect(place.rect.top).toBeLessThan(question.bottom + 40);
});

test('uses smaller text before giving up', async () => {
  const low = {...question, bottom: 2100};
  const place = await placeAnswer(page, low, [], lines(6));
  expect(place.overlaps).toBe(false);
  expect(place.fontSize).toBeLessThan(40);
  expect(place.rect.bottom).toBeLessThanOrEqual(page.height);
});

test.each([
  ['a full page', question, [row(520, 2540)], 5],
  ['a question at the bottom edge', {...question, bottom: 2560}, [], 3],
  ['an answer longer than the page', question, [], 500],
])('reports %s and still gives a usable box', async (_, sel, notes, count) => {
  const {rect, overlaps} = await placeAnswer(page, sel, notes, lines(count));
  expect(overlaps).toBe(true);
  expect(rect.top).toBeGreaterThanOrEqual(0);
  expect(rect.bottom).toBeLessThanOrEqual(page.height);
  expect(rect.bottom).toBeGreaterThan(rect.top);
});
