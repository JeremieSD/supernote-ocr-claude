import {runAsk, type AskDevice, type AskState} from '../src/askFlow';
import type {Selection} from '../src/notebook';

const selection: Selection = {
  notePath: '/note/a.note',
  page: 3,
  pageSize: {width: 1920, height: 2560},
  rect: {left: 200, top: 300, right: 1500, bottom: 500},
  occupied: [],
  image: '/private/lasso.png',
};
const answer = {text: '**42**', stopReason: 'end_turn', refusal: null};

async function run(
  overrides: Partial<AskDevice> = {},
  isCancelled = () => false,
) {
  const device = {
    hasKey: jest.fn(async () => true),
    requirePermissions: jest.fn(async () => {}),
    readSelection: jest.fn(async () => selection),
    ask: jest.fn(async () => answer),
    countLines: jest.fn(async () => 1),
    saveToObsidian: jest.fn(async (): Promise<string | null> => null),
    isStillOpen: jest.fn(async () => true),
    insert: jest.fn(async () => {}),
    ...overrides,
  };
  const states: AskState[] = [];
  await runAsk(device, state => states.push(state), isCancelled);
  return {device, states, last: states[states.length - 1]};
}

const fails = (message: string) => async () => {
  throw new Error(message);
};

test('writes the answer below the question', async () => {
  const {device, states} = await run();
  expect(states.map(s => s.step)).toEqual(['reading', 'thinking', 'done']);
  expect(device.ask).toHaveBeenCalledWith('/private/lasso.png');
  expect(device.insert).toHaveBeenCalledWith(
    '42',
    expect.objectContaining({overlaps: false}),
  );
});

test('asks for a key before anything else', async () => {
  const {device, last} = await run({hasKey: async () => false});
  expect(last).toEqual({step: 'needsKey'});
  expect(device.requirePermissions).not.toHaveBeenCalled();
  expect(device.ask).not.toHaveBeenCalled();
});

test('sends nothing without permission', async () => {
  const {device, last} = await run({requirePermissions: fails('denied')});
  expect(last).toEqual({step: 'failed', message: 'denied'});
  expect(device.readSelection).not.toHaveBeenCalled();
  expect(device.ask).not.toHaveBeenCalled();
});

test.each([
  ['a network error', {ask: fails('offline')}, 'offline'],
  [
    'a refusal',
    {ask: async () => ({text: 'x', stopReason: 'refusal', refusal: 'policy'})},
    'policy',
  ],
  ['an empty answer', {ask: async () => ({...answer, text: ' \n'})}, 'empty'],
])('reports %s and leaves the page alone', async (_, overrides, message) => {
  const {device, last} = await run(overrides);
  expect(last).toMatchObject({
    step: 'failed',
    message: expect.stringContaining(message),
  });
  expect(device.insert).not.toHaveBeenCalled();
});

test.each([
  ['the page changed', {isStillOpen: async () => false}],
  [
    'it was cut off',
    {ask: async () => ({...answer, stopReason: 'max_tokens'})},
  ],
  ['there is no blank space', {countLines: async () => 9999}],
])('shows the answer instead of inserting it when %s', async (_, overrides) => {
  const {device, last} = await run(overrides);
  expect(last).toMatchObject({step: 'answer', text: '42'});
  expect(device.insert).not.toHaveBeenCalled();
});

test('keeps the answer when writing it fails', async () => {
  const {last} = await run({insert: fails('host said no')});
  expect(last).toMatchObject({
    step: 'answer',
    text: '42',
    note: 'host said no',
    retryPlacement: {overlaps: false},
  });
});

test('saves to Obsidian without the question tag on the page', async () => {
  const {device, last} = await run({
    ask: async () => ({
      ...answer,
      text: '<question>What is\n6 x 7?</question>\n**42**',
    }),
    saveToObsidian: jest.fn(async () => 'Ask Claude/note.md'),
  });
  expect(device.saveToObsidian).toHaveBeenCalledWith(selection, {
    question: 'What is 6 x 7?',
    answer: '**42**',
  });
  expect(device.insert).toHaveBeenCalledWith('42', expect.anything());
  expect(last).toEqual({step: 'done', saved: 'Ask Claude/note.md'});
});

test('still answers on the page when saving to Obsidian fails', async () => {
  const {device, last} = await run({saveToObsidian: fails('no space left')});
  expect(device.insert).toHaveBeenCalled();
  expect(last).toEqual({step: 'done', problem: 'no space left'});
});

test('says where the answer is when it is not on the page', async () => {
  const {last} = await run({
    isStillOpen: async () => false,
    saveToObsidian: async () => 'Ask Claude/note.md',
  });
  expect(last).toMatchObject({
    note: expect.stringContaining('saved in Obsidian: Ask Claude/note.md'),
  });
});

test('never writes after being cancelled', async () => {
  let cancelled = false;
  const {device, states} = await run(
    {
      ask: async () => {
        cancelled = true;
        return answer;
      },
    },
    () => cancelled,
  );
  expect(device.insert).not.toHaveBeenCalled();
  expect(device.saveToObsidian).not.toHaveBeenCalled();
  expect(states.map(s => s.step)).toEqual(['reading', 'thinking']);
});
