import React, {useSyncExternalStore} from 'react';
import {AskScreen} from './src/AskScreen';
import {currentScreen, onScreenChange, openScreen} from './src/navigation';
import {SettingsScreen} from './src/SettingsScreen';

export default function App(): React.JSX.Element {
  const {name, visit} = useSyncExternalStore(onScreenChange, currentScreen);
  return name === 'ask' ? (
    <AskScreen key={visit} onSettings={() => openScreen('settings')} />
  ) : (
    <SettingsScreen key={visit} />
  );
}
