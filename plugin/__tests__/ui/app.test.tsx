/**
 * The whole app on a made-up device: screens, navigation and the entry
 * points (toolbar, lasso, settings button), down to the files they write.
 */

import React from 'react';
import TestRenderer, {act, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';
import {announce, resetEntries, subscribe} from '../../src/app/entry';
import {defaultSettings, serialiseSecrets, serialiseSettings} from '../../src/core/config';
import {FakeDevice} from '../../src/dev/fakeDevice';
import {Root} from '../../src/ui/Root';

// The device's back button. (React Native's own stand-in for tests ignores it.)
jest.mock('react-native/Libraries/Utilities/BackHandler', () => ({
  __esModule: true,
  default: jest.requireActual('react-native/Libraries/Utilities/__mocks__/BackHandler'),
}));

const backHandler = (
  jest.requireMock('react-native/Libraries/Utilities/BackHandler') as {
    default: {mockPressBack(): void; exitApp: jest.Mock};
  }
).default;

const VAULT = '/storage/emulated/0/Document/Obsidian';
const NOTE = '/storage/emulated/0/Note/Meeting.note';

function configuredDevice(): FakeDevice {
  const device = new FakeDevice();
  const settings = defaultSettings();
  settings.remote = 'webdav';
  settings.webdav.url = 'http://192.168.1.10:8080/';
  settings.webdav.username = 'me';
  device.fs.seed(device.paths.dataDir + '/settings.json', serialiseSettings(settings));
  device.fs.seed(device.paths.privateDir + '/secrets.json', serialiseSecrets({webdavPassword: 'pw', githubToken: ''}));
  device.remote.put('Welcome.md', '# Welcome\n\nHello from the vault.\n\n- [ ] Water the plants\n- See [[Plan]]\n');
  device.remote.put('Projects/Plan.md', '# Plan\n\nThe plan.\n');
  device.fs.seed(NOTE, 'notebook');
  device.notes.notes.set(NOTE, {pages: [{ink: 'page one', text: 'Buy seeds', titles: []}]});
  return device;
}

class Harness {
  renderer!: ReactTestRenderer;

  async start(device: FakeDevice): Promise<void> {
    await act(async () => {
      this.renderer = TestRenderer.create(<Root device={device} entries={subscribe} />);
    });
    await this.settle();
  }

  /** Lets promises and timers run, and gives lists a size (there is no real layout here). */
  async settle(): Promise<void> {
    for (let round = 0; round < 4; round++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
      });
      await act(async () => {
        for (const node of this.scope().findAll(n => typeof n.props.onLayout === 'function')) {
          node.props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 700, height: 800}}});
        }
      });
    }
  }

  /** The screen on show (others stay mounted underneath, hidden). */
  scope(): ReactTestInstance {
    const shown = this.renderer.root.findAll(n => n.props.testID === 'screen' && typeof n.type === 'string');
    return shown.length > 0 ? shown[0] : this.renderer.root;
  }

  text(): string {
    const parts: string[] = [];
    const walk = (node: ReactTestInstance | string) => {
      if (typeof node === 'string') {
        parts.push(node);
      } else {
        node.children.forEach(walk);
      }
    };
    walk(this.scope());
    return parts.join(' ').replace(/\s+/g, ' ');
  }

  private pressable(label: string): ReactTestInstance {
    const found = this.scope().findAll(
      n => typeof n.props.onPress === 'function' && n.props.accessibilityLabel === label && n.props.disabled !== true,
    );
    if (found.length === 0) {
      throw new Error('Nothing to press called "' + label + '" in: ' + this.text());
    }
    return found[0];
  }

  async press(label: string): Promise<void> {
    const target = this.pressable(label);
    await act(async () => {
      target.props.onPress();
    });
    await this.settle();
  }

  /** Types into a text box and leaves it. */
  async type(label: string, value: string): Promise<void> {
    const field = this.scope().findAll(
      n => typeof n.props.onChangeText === 'function' && n.props.accessibilityLabel === label,
    )[0];
    await act(async () => {
      field.props.onChangeText(value);
    });
    const again = this.scope().findAll(
      n => typeof n.props.onBlur === 'function' && n.props.accessibilityLabel === label,
    );
    if (again.length > 0) {
      await act(async () => {
        again[0].props.onBlur();
      });
    }
    await this.settle();
  }

  async stop(): Promise<void> {
    await act(async () => {
      this.renderer.unmount();
    });
  }
}

describe('the app', () => {
  let app: Harness;

  beforeEach(() => {
    resetEntries();
    app = new Harness();
  });

  afterEach(async () => {
    await app.stop();
  });

  it('asks for file access before anything else', async () => {
    const device = new FakeDevice();
    device.granted.files = false;
    device.grantOnRequest = false;
    await app.start(device);
    expect(app.text()).toContain('Allow access to your files');

    await app.press('Allow file access');
    expect(app.text()).toContain('Access was not given');
    expect(device.fs.tree('/storage')).toEqual([]);

    device.grantOnRequest = true;
    await app.press('Allow file access');
    expect(device.requests).toEqual(['files', 'files']);
    expect(app.text()).toContain('One step to go');
  });

  it('asks again when file access that was given for one time only has ended', async () => {
    const device = configuredDevice();
    await app.start(device);
    await app.press('Sync now');
    await app.press('Done');
    await app.press('Settings');
    expect(app.text()).toContain('Where the vault lives');

    // The plugin was closed, which ended "allow this time only". Now it is opened again.
    device.granted.files = false;
    device.grantOnRequest = false;
    await act(async () => {
      announce({kind: 'resume'});
    });
    await app.settle();
    expect(app.text()).toContain('Allow access to your files again');
    expect(app.text()).toContain('allowed for one time only');
    expect(app.text()).not.toContain('Where the vault lives');

    // The back button does not leaf through the screens underneath; it is left to the device.
    backHandler.exitApp.mockClear();
    await act(async () => {
      backHandler.mockPressBack();
    });
    await app.settle();
    expect(backHandler.exitApp).toHaveBeenCalledTimes(1);

    await app.press('Allow file access');
    expect(app.text()).toContain('Access was not given');

    device.grantOnRequest = true;
    await app.press('Allow file access');
    expect(device.requests).toEqual(['files', 'files']);
    // Back where the user was, with everything still there.
    expect(app.text()).toContain('Where the vault lives');
    // Now the back button works on the screens again.
    await act(async () => {
      backHandler.mockPressBack();
    });
    await app.settle();
    expect(backHandler.exitApp).toHaveBeenCalledTimes(1);
    expect(app.text()).toContain('Browse the vault');
  });

  it('reads the lasso selection once file access is back', async () => {
    const device = configuredDevice();
    device.open = {path: NOTE, page: 0};
    await app.start(device);

    device.granted.files = false;
    device.lasso = 'Order compost';
    // At the press of the button the selection cannot be read yet.
    await act(async () => {
      const text = device.lassoText();
      text.catch(() => undefined);
      announce({kind: 'capture', from: 'lasso', text});
      announce({kind: 'resume'});
    });
    await app.settle();
    expect(app.text()).toContain('Allow access to your files again');

    await app.press('Allow file access');
    expect(app.text()).toContain('Quick capture');
    expect(app.text()).not.toContain('could not be read');
    await app.press('Add to the vault');
    expect(device.fs.text(VAULT + '/Inbox.md')).toContain('Order compost');
  });

  it('goes where the last button press asked once access is back, also when it was given elsewhere', async () => {
    const device = configuredDevice();
    await app.start(device);
    device.granted.files = false;
    await act(async () => {
      announce({kind: 'home'});
      announce({kind: 'resume'});
    });
    await app.settle();
    expect(app.text()).toContain('Allow access to your files again');
    await app.press('Close');
    expect(device.closed).toBe(1);

    await act(async () => {
      announce({kind: 'settings'});
      announce({kind: 'resume'});
    });
    await app.settle();
    expect(app.text()).toContain('Allow access to your files again');

    // Allowed in the device's own settings meanwhile: nothing to ask.
    device.granted.files = true;
    await act(async () => {
      announce({kind: 'resume'});
    });
    await app.settle();
    expect(device.requests).toEqual([]);
    expect(app.text()).toContain('Where the vault lives');
  });

  it('is set up on the device and then syncs', async () => {
    const device = new FakeDevice();
    device.remote.put('Welcome.md', '# Welcome\n');
    await app.start(device);

    await app.press('Set up the connection');
    await app.press('WebDAV');
    await app.type('Address of the vault folder', 'http://192.168.1.10:8080/');
    await app.type('User name', 'me');
    await app.type('Password', 'secret');
    // The password is kept in the plugin's private folder, not with the settings.
    expect(device.fs.text(device.paths.dataDir + '/settings.json')).not.toContain('secret');
    expect(device.fs.text(device.paths.privateDir + '/secrets.json')).toContain('secret');

    await app.press('Test the connection');
    expect(app.text()).toContain('It works');
    await app.press('< Back');

    await app.press('Sync now');
    expect(app.text()).toContain('1 received');
    expect(device.fs.text(VAULT + '/Welcome.md')).toBe('# Welcome\n');
  });

  it('asks for network access when a sync starts', async () => {
    const device = configuredDevice();
    device.granted.internet = false;
    device.grantOnRequest = false;
    await app.start(device);
    await app.press('Sync now');
    expect(app.text()).toContain('Network access is not allowed');
    expect(device.remote.ops).toEqual([]);

    device.grantOnRequest = true;
    await app.press('Ask again');
    expect(app.text()).toContain('2 received');
  });

  it('syncs, browses, reads and ticks a task', async () => {
    const device = configuredDevice();
    await app.start(device);
    await app.press('Sync now');
    expect(app.text()).toContain('Synced');
    await app.press('Done');
    expect(app.text()).toContain('Last sync');

    await app.press('Browse the vault');
    expect(app.text()).toContain('Projects /');
    expect(app.text()).toContain('Welcome');
    await app.press('Welcome');
    expect(app.text()).toContain('Hello from the vault.');

    await app.press('Task');
    expect(device.fs.text(VAULT + '/Welcome.md')).toContain('- [x] Water the plants');

    // The ticked task goes back to the vault with the next sync.
    await app.press('< Back');
    await app.press('< Back');
    await app.press('Sync now');
    expect(app.text()).toContain('1 sent');
    expect(device.remote.text('Welcome.md')).toContain('- [x] Water the plants');
  });

  it('follows a link to another note and comes back', async () => {
    const device = configuredDevice();
    await app.start(device);
    await app.press('Sync now');
    await app.press('Done');
    await app.press('Browse the vault');
    await app.press('Welcome');

    const link = app
      .scope()
      .findAll(n => n.props.accessibilityRole === 'link' && typeof n.props.onPress === 'function')[0];
    await act(async () => {
      link.props.onPress();
    });
    await app.settle();
    expect(app.text()).toContain('The plan.');

    await app.press('< Back');
    expect(app.text()).toContain('Hello from the vault.');
  });

  it('captures a lasso selection into the inbox', async () => {
    const device = configuredDevice();
    device.lasso = 'Call the nursery';
    device.open = {path: NOTE, page: 2};
    await app.start(device);

    await act(async () => {
      announce({kind: 'capture', from: 'lasso', text: device.lassoText()});
    });
    await app.settle();
    expect(app.text()).toContain('Quick capture');

    await app.press('Task');
    await app.press('Add to the vault');
    expect(app.text()).toContain('Added to Inbox.md');
    expect(device.fs.text(VAULT + '/Inbox.md')).toMatch(/- \[ \] (\d\d:\d\d )?Call the nursery/);
    expect(device.fs.text(VAULT + '/Inbox.md')).toContain('Meeting.note, p. 3');

    await app.press('Back to my notebook');
    expect(device.closed).toBe(1);
  });

  it('keeps a button press that arrives before the screen exists', async () => {
    const device = configuredDevice();
    device.selection = 'A line from a book';
    announce({kind: 'capture', from: 'selection', text: Promise.resolve('A line from a book')});
    await app.start(device);
    expect(app.text()).toContain('Quick capture');
    await app.press('Add to the vault');
    expect(device.fs.text(VAULT + '/Inbox.md')).toContain('A line from a book');
  });

  it('says so when the selection holds no text, and lets the user type', async () => {
    const device = configuredDevice();
    await app.start(device);
    await act(async () => {
      announce({kind: 'capture', from: 'lasso', text: Promise.reject(new Error('recognition failed'))});
    });
    await app.settle();
    expect(app.text()).toContain('No text was recognised in the selection');
    await app.type('Text to capture', 'typed instead');
    await app.press('Add to the vault');
    expect(device.fs.text(VAULT + '/Inbox.md')).toContain('typed instead');
  });

  it('exports the open notebook as a note', async () => {
    const device = configuredDevice();
    device.open = {path: NOTE, page: 0};
    await app.start(device);
    await app.press('Handwriting to Obsidian');
    expect(app.text()).toContain('not exported');

    await app.press('Export "Meeting.note" (open now)');
    expect(app.text()).toContain('1 page, 1 with recognised text');
    expect(device.saves).toBe(1);
    expect(device.fs.text(VAULT + '/Supernote/Meeting.md')).toContain('Buy seeds');
    expect(device.fs.has(VAULT + '/Supernote/attachments/Meeting/page-001.png')).toBe(true);

    await app.press('Back to the list');
    expect(app.text()).toContain('up to date');
  });

  it('opens the settings from the device settings button', async () => {
    const device = configuredDevice();
    await app.start(device);
    await act(async () => {
      announce({kind: 'settings'});
    });
    await app.settle();
    expect(app.text()).toContain('Where the vault lives');

    await app.press('Sync options');
    await app.press('Vault to device only');
    expect(device.fs.text(device.paths.dataDir + '/settings.json')).toContain('"direction": "pull"');
  });

  it('returns to the start from the toolbar button, but not in the middle of reading', async () => {
    const device = configuredDevice();
    await app.start(device);
    await app.press('Sync now');
    await app.press('Done');

    await app.press('Settings');
    expect(app.text()).toContain('Where the vault lives');
    await act(async () => {
      announce({kind: 'home'});
    });
    await app.settle();
    expect(app.text()).toContain('Browse the vault');

    await app.press('Browse the vault');
    await app.press('Welcome');
    await act(async () => {
      announce({kind: 'home'});
    });
    await app.settle();
    expect(app.text()).toContain('Hello from the vault.');
  });

  it('holds back a mass deletion until the user decides', async () => {
    const device = configuredDevice();
    for (let i = 0; i < 8; i++) {
      device.remote.put('Notes/n' + i + '.md', 'note ' + i);
    }
    await app.start(device);
    await app.press('Sync now');
    await app.press('Done');

    for (const path of device.remote.paths()) {
      device.remote.del(path);
    }
    await app.press('Sync now');
    expect(app.text()).toContain('10 deletions were held back');
    expect(device.fs.has(VAULT + '/Welcome.md')).toBe(true);

    await app.press('Bring those files back');
    expect(device.remote.paths().length).toBe(10);
  });

  it('closes the plugin from the home screen', async () => {
    const device = configuredDevice();
    await app.start(device);
    await app.press('Close');
    expect(device.closed).toBe(1);
  });

  it('shows a problem instead of a blank screen', async () => {
    const device = configuredDevice();
    device.currentFile = () => {
      throw new Error('the device said no');
    };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await app.start(device);
    quiet.mockRestore();
    expect(app.text()).toContain('This screen ran into a problem');
    expect(app.text()).toContain('the device said no');
  });

  describe('Ask Claude', () => {
    const ask = async (device: FakeDevice) => {
      await act(async () => announce({kind: 'ask', selection: device.assistant.readSelection()}));
      await app.settle();
    };
    const saved = (device: FakeDevice) => device.fs.tree(VAULT + '/Ask Claude');

    it('answers on the page, keeps the answer in the vault and closes', async () => {
      const device = configuredDevice();
      await app.start(device);
      await ask(device);
      expect(device.assistant.inserted.map(item => item.text)).toEqual(['It is 42.']);
      expect(device.closed).toBe(1);
      expect(device.toasts).toEqual(['Saved to Obsidian']);
      expect(saved(device).sort()).toEqual(['2026-12-24 0905 What is 6 x 7.md', 'attachments/2026-12-24 090500.png']);
      // Opened again, the plugin starts at its home screen, not at the old question.
      expect(app.text()).toContain('Browse the vault');
    });

    it('works before a vault is connected, and without saving', async () => {
      const device = new FakeDevice();
      const settings = defaultSettings();
      settings.answers.save = 'off';
      device.fs.seed(device.paths.dataDir + '/settings.json', serialiseSettings(settings));
      await app.start(device);
      await ask(device);
      expect(device.assistant.inserted).toHaveLength(1);
      expect(saved(device)).toEqual([]);
      expect(device.toasts).toEqual([]);
    });

    it('reads the selection again when it could not be read at first', async () => {
      const device = configuredDevice();
      await app.start(device);
      const early = Promise.reject(new Error('not allowed yet'));
      early.catch(() => undefined);
      await act(async () => announce({kind: 'ask', selection: early}));
      await app.settle();
      expect(device.assistant.inserted).toHaveLength(1);
    });

    it('leads to the key, and shows what is chosen there', async () => {
      const device = configuredDevice();
      device.assistant.settings = {
        provider: 'OPENROUTER',
        ANTHROPIC: {hasKey: false, model: null},
        OPENROUTER: {hasKey: false, model: 'my/custom-model'},
      };
      await app.start(device);
      expect(app.text()).toContain('needs an API key');
      await ask(device);
      await app.press('Add an API key');
      expect(app.text()).toContain('my/custom-model');
      await app.type('OpenRouter API key', 'secret');
      expect(device.assistant.settings.OPENROUTER.hasKey).toBe(true);
      await app.press('In the daily note');
      expect(app.text()).toContain('Folder of the daily notes');
      await app.press('< Back');
      expect(app.text()).not.toContain('needs an API key');
    });

    it('shows a failure and tries again', async () => {
      const device = configuredDevice();
      device.assistant.failure = new Error('No connection');
      await app.start(device);
      await ask(device);
      expect(app.text()).toContain('No connection');
      expect(device.closed).toBe(0);
      device.assistant.failure = null;
      await app.press('Try again');
      expect(device.assistant.inserted).toHaveLength(1);
    });
  });
});
