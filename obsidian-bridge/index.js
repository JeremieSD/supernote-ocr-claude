/**
 * Entry point of the plugin: registers the app and the buttons that open it.
 *
 * @format
 */

import {AppRegistry, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {BUTTON_LASSO, BUTTON_SELECTION, BUTTON_TOOLBAR, announce, samePress} from './src/app/entry';
import {lassoText, selectedText} from './src/platform/supernote';

AppRegistry.registerComponent(appName, () => App);

PluginManager.init();

// The settings button next to the plugin in the device's plugin list.
try {
  const pending = PluginManager.registerConfigButton();
  if (pending && typeof pending.catch === 'function') {
    pending.catch(() => undefined);
  }
  PluginManager.registerConfigButtonListener({
    onClick() {
      announce({kind: 'settings'});
    },
  });
} catch (error) {
  // Older system software has no settings button for plugins.
}

const icon = Image.resolveAssetSource(require('./assets/icon.png')).uri;
const everywhere = ['NOTE', 'DOC'];

/** A failed registration must not stop the others or the app itself. */
function register(type, appTypes, button) {
  try {
    const pending = PluginManager.registerButton(type, appTypes, button);
    if (pending && typeof pending.catch === 'function') {
      pending.catch(() => undefined);
    }
  } catch (error) {
    // The plugin still works from the buttons that did register.
  }
}

// 1: the toolbar of notebooks and documents.
register(1, everywhere, {id: BUTTON_TOOLBAR, name: 'Obsidian', icon, showType: 1});

// 2: the menu that appears after lassoing something.
// editDataTypes: strokes, titles, images, text, links and shapes.
register(2, everywhere, {
  id: BUTTON_LASSO,
  name: 'To Obsidian',
  icon,
  showType: 1,
  editDataTypes: [0, 1, 2, 3, 4, 5],
});

// 3: the menu that appears after selecting text in a document.
register(3, everywhere, {id: BUTTON_SELECTION, name: 'To Obsidian', icon, showType: 1});

/** Starts reading at once; whoever shows the result deals with a failure. */
function early(read) {
  let text;
  try {
    text = read();
  } catch (error) {
    text = Promise.reject(error);
  }
  text.catch(() => undefined);
  return text;
}

PluginManager.registerButtonListener({
  onButtonPress(event) {
    const id = event ? event.id : undefined;
    if (samePress(id, Date.now())) {
      return;
    }
    if (id === BUTTON_LASSO) {
      // The lasso disappears when the plugin opens, so its content is read now.
      announce({kind: 'capture', from: 'lasso', text: early(lassoText)});
    } else if (id === BUTTON_SELECTION) {
      announce({kind: 'capture', from: 'selection', text: early(selectedText)});
    } else {
      announce({kind: 'home'});
    }
  },
});

PluginManager.registerPluginLifeListener({
  onMsg(msg) {
    // 2: the plugin came to the front.
    if (msg && msg.state === 2) {
      announce({kind: 'resume'});
    }
  },
});
