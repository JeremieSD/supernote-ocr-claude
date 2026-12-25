/**
 * Shows the plugin's screens in a browser, on a made-up device.
 *
 *   ?state=fresh|configured|synced   how far the demo device is set up
 *   ?files=ask                       start at the file permission screen
 */

import React from 'react';
import {AppRegistry} from 'react-native';
import {announce, subscribe} from '../../src/app/entry';
import {Root} from '../../src/ui/Root';
import {createDemoDevice, type DemoState} from './demo';

const page: any = globalThis as any;
const params = new page.URLSearchParams(page.location.search);
const state = (params.get('state') ?? 'configured') as DemoState;
const device = createDemoDevice(state);
if (params.get('files') === 'ask') {
  device.granted.files = false;
}

// For driving the preview from the browser console or a script.
page.demo = {
  device,
  lasso: () => announce({kind: 'capture', from: 'lasso', text: device.lassoText()}),
  selection: () => announce({kind: 'capture', from: 'selection', text: device.selectedText()}),
  ask: () => announce({kind: 'ask', selection: device.assistant.readSelection()}),
  settings: () => announce({kind: 'settings'}),
};

function Preview() {
  return <Root device={device} entries={subscribe} />;
}

AppRegistry.registerComponent('Preview', () => Preview);
AppRegistry.runApplication('Preview', {rootTag: page.document.getElementById('root')});
