/** One question from start to end, on the real wrappers around a made-up SDK. */

import {NativeModules} from 'react-native';
import {PluginFileAPI, PluginManager, PluginNoteAPI} from 'sn-plugin-lib';
import {runAsk, type AskState} from '../../src/ask/askFlow';
import {supernoteAssistant as assistant} from '../../src/platform/assistant';
import {closeView} from '../../src/platform/supernote';

jest.mock('sn-plugin-lib', () => {
  const ok = (result: unknown) => async () => ({success: true, result});
  const rect = {left: 200, top: 300, right: 1500, bottom: 500};
  return {
    PluginManager: {
      getPluginDirPath: async () => '/private',
      hasPermission: async () => 1,
      closePluginView: jest.fn(async () => true),
    },
    PluginCommAPI: {
      getLassoRect: ok(rect),
      generateLassoPreview: ok(true),
      getCurrentFilePath: ok('/note/a.note'),
      getCurrentPageNum: ok(0),
      setLassoBoxState: ok(true),
      getPageDisplaySize: ok({width: 1920, height: 2560}),
    },
    PluginFileAPI: {
      getPageSize: ok({width: 1920, height: 2560}),
      getElements: ok([
        {
          recognizeResult: {
            up_left_point_x: 200,
            up_left_point_y: 520,
            down_right_point_x: 1500,
            down_right_point_y: 800,
          },
          recycle: async () => {},
        },
      ]),
      getLastElement: ok({
        type: 500,
        pageNum: -1,
        textBox: {textContentFull: 'It is 42.', fontSize: 12},
      }),
      modifyElements: jest.fn(ok([0])),
    },
    PluginNoteAPI: {
      insertText: jest.fn(ok(true)),
      saveCurrentNote: ok(true),
    },
  };
});

const native = {
  loadSettings: jest.fn(async () => ({
    provider: 'OPENROUTER',
    ANTHROPIC: {hasKey: false, model: null},
    OPENROUTER: {hasKey: true, model: null},
  })),
  ask: jest.fn(async () => ({text: 'It is 42.', stopReason: 'end_turn', refusal: null})),
  countLines: async () => 1,
  putOnWhite: jest.fn(async () => undefined),
  lockPen: jest.fn(),
};

beforeEach(() => {
  NativeModules.AskClaude = native;
});

test('answers a lassoed question on its page', async () => {
  const states: AskState[] = [];
  await runAsk(
    {
      ...assistant,
      hasKey: async () => true,
      saveToObsidian: async () => null,
    },
    state => states.push(state),
    () => false,
  );
  expect(states.map(state => state.step)).toEqual(['reading', 'thinking', 'done']);
  expect(native.putOnWhite).toHaveBeenCalledWith('/private/lasso.png');
  expect(native.ask).toHaveBeenCalledWith('/private', '/private/lasso.png', 'anthropic/claude-haiku-5.5');

  expect(PluginNoteAPI.insertText).toHaveBeenCalledTimes(1);
  const [box] = jest.mocked(PluginNoteAPI.insertText).mock.calls[0] as any[];
  expect(box.textContentFull).toBe('It is 42.');
  // Below the notes that follow the question.
  expect(box.textRect.top).toBeGreaterThan(800);
  // Written a second time, which makes the notebook apply the text size.
  const [, page, [settled]] = jest.mocked(PluginFileAPI.modifyElements).mock.calls[0] as any[];
  expect(page).toBe(0);
  expect(settled).toMatchObject({
    pageNum: 0,
    textBox: {textRect: box.textRect, fontSize: box.fontSize},
  });
});

test('closing the plugin releases the pen', () => {
  closeView();
  expect(native.lockPen).toHaveBeenCalledWith(false);
  expect(PluginManager.closePluginView).toHaveBeenCalled();
});

test('says so when the native part is missing', async () => {
  delete NativeModules.AskClaude;
  await expect(assistant.loadSettings()).rejects.toThrow('native part of the plugin was not loaded');
  // Closing must work all the same.
  expect(() => closeView()).not.toThrow();
});
