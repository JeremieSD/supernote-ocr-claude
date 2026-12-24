import React from 'react';
import {NativeModules, Text} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {PluginManager, PluginNoteAPI} from 'sn-plugin-lib';
import App from '../App';
import {openScreen} from '../src/navigation';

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
      generateLassoPreview: ok({}),
      getCurrentFilePath: ok('/note/a.note'),
      getCurrentPageNum: ok(0),
      setLassoBoxState: ok(true),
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
    },
    PluginNoteAPI: {insertText: jest.fn(ok(true))},
  };
});

const withKey = {
  provider: 'ANTHROPIC',
  ANTHROPIC: {hasKey: true, model: null},
  OPENROUTER: {hasKey: false, model: 'my/custom-model'},
};

let app: ReactTestRenderer;
const shownText = () =>
  app.root
    .findAllByType(Text)
    .map(t => [t.props.children].flat().join(''))
    .join('\n');

async function open(screen: 'ask' | 'settings', settings = withKey) {
  NativeModules.AskClaude = {
    loadSettings: async () => settings,
    ask: async () => ({text: 'It is 42.', stopReason: 'end_turn'}),
    measureText: async () => 100,
    cancel: jest.fn(),
  };
  await act(async () => {
    openScreen(screen);
    app = create(<App />);
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}

afterEach(() => act(async () => app.unmount()));

test('answers a lassoed question and returns to the page', async () => {
  await open('ask');
  expect(PluginNoteAPI.insertText).toHaveBeenCalledTimes(1);
  const [box] = jest.mocked(PluginNoteAPI.insertText).mock.calls[0] as any[];
  expect(box.textContentFull).toBe('It is 42.');
  // Below the notes that follow the question.
  expect(box.textRect.top).toBeGreaterThan(800);
  expect(PluginManager.closePluginView).toHaveBeenCalled();
});

test('leads to the settings when there is no key', async () => {
  await open('ask', {...withKey, provider: 'OPENROUTER'});
  expect(shownText()).toContain('Add an API key first');
  await act(async () => openScreen('settings'));
  expect(shownText()).toContain('No key saved yet.');
  expect(shownText()).toContain('my/custom-model');
});

test('says so when the native part is missing', async () => {
  await open('settings');
  delete NativeModules.AskClaude;
  await act(async () => openScreen('settings'));
  expect(shownText()).toContain('native part of the plugin was not loaded');
});
