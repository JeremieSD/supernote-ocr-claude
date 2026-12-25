import React, {useEffect, useSyncExternalStore} from 'react';
import {AskScreen} from './src/AskScreen';
import {lockPen} from './src/native';
import {currentScreen, onScreenChange, openScreen} from './src/navigation';
import {SettingsScreen} from './src/SettingsScreen';

export default function App(): React.JSX.Element {
  const {name, visit} = useSyncExternalStore(onScreenChange, currentScreen);
  useEffect(() => {
    // Later changes are handled in index.js.
    lockPen(true);
    return () => lockPen(false);
  }, []);
  return name === 'ask' ? (
    <AskScreen key={visit} onSettings={() => openScreen('settings')} />
  ) : (
    <SettingsScreen key={visit} />
  );
}
