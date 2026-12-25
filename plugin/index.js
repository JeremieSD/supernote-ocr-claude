/**
 * @format
 */

import {AppRegistry, AppState, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {lockPen} from './src/native';
import {openFromButton} from './src/navigation';

const LASSO_TOOLBAR = 2;
const FULL_SCREEN = 1;
const ASK_BUTTON = 1;

AppRegistry.registerComponent(appName, () => App);
PluginManager.init();

// The pen would write on the notebook behind the plugin's screens.
AppState.addEventListener('change', state => lockPen(state === 'active'));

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
