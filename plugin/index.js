/**
 * @format
 */

import {AppRegistry, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {openFromButton} from './src/navigation';

const LASSO_TOOLBAR = 2;
const FULL_SCREEN = 1;
const ASK_BUTTON = 1;

AppRegistry.registerComponent(appName, () => App);
PluginManager.init();

PluginManager.registerButtonListener({
  onButtonPress: event => {
    if (event.id === ASK_BUTTON) {
      openFromButton('ask', Date.now());
    }
  },
});
PluginManager.registerConfigButtonListener({
  onClick: () => {
    openFromButton('settings', Date.now());
    PluginManager.showPluginView();
  },
});

const logFailure = error => console.error('[AskClaude] setup failed', error);

PluginManager.registerButton(LASSO_TOOLBAR, ['NOTE'], {
  id: ASK_BUTTON,
  name: 'Ask Claude',
  icon: Image.resolveAssetSource(require('./assets/icon.png')).uri,
  // Strokes, titles, images, text boxes, links and shapes.
  editDataTypes: [0, 1, 2, 3, 4, 5],
  showType: FULL_SCREEN,
}).catch(logFailure);
PluginManager.registerConfigButton().catch(logFailure);
