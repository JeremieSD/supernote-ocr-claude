import React from 'react';
import {subscribe} from './src/app/entry';
import {createSupernoteDevice} from './src/platform/device';
import {Root} from './src/ui/Root';

// Created once: the app can be shown and hidden many times while the plugin lives.
const device = createSupernoteDevice();

export default function App(): React.JSX.Element {
  return <Root device={device} entries={subscribe} />;
}
