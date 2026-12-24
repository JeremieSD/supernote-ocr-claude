/**
 * The app: waits for the device, asks for file access, loads the settings
 * and then shows the screens. Navigation is a plain stack of routes.
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {BackHandler, View} from 'react-native';
import type {Device} from '../app/device';
import type {Entry, EntrySource} from '../app/entry';
import {Session} from '../app/session';
import {errorMessage} from '../core/sync/types';
import {AppContext, type App, type Nav, type Route} from './context';
import {Button, Gap, Notice, Screen, T} from './kit';
import {Browser, Search} from './screens/Browser';
import {Capture} from './screens/Capture';
import {Export} from './screens/Export';
import {Help} from './screens/Help';
import {Home} from './screens/Home';
import {Log} from './screens/Log';
import {Permissions} from './screens/Permissions';
import {ImageScreen, Reader} from './screens/Reader';
import {SettingsScreen} from './screens/Settings';
import {Sync} from './screens/Sync';
import {styles} from './theme';

/** Screens kept alive underneath the one on show, so going back is instant and keeps its place. */
const MAX_DEPTH = 12;

interface StackEntry {
  key: number;
  route: Route;
}

type Boot =
  | {stage: 'starting'}
  | {stage: 'permission'; device: Device}
  | {stage: 'loading'; device: Device}
  | {stage: 'failed'; device: Device | null; message: string}
  | {stage: 'ready'; device: Device; session: Session};

function RouteView({route}: {route: Route}): React.JSX.Element {
  switch (route.name) {
    case 'sync':
      return <Sync massDelete={route.massDelete} preview={route.preview} />;
    case 'browser':
      return <Browser folder={route.folder} />;
    case 'search':
      return <Search />;
    case 'reader':
      return <Reader path={route.path} anchor={route.anchor} />;
    case 'image':
      return <ImageScreen path={route.path} />;
    case 'capture':
      return <Capture text={route.text} pending={route.pending} from={route.from} />;
    case 'export':
      return <Export />;
    case 'settings':
      return <SettingsScreen section={route.section} />;
    case 'log':
      return <Log />;
    case 'help':
      return <Help />;
    default:
      return <Home />;
  }
}

/** Shows a problem in a screen instead of a blank page; there is no console on the device. */
class Catch extends React.Component<
  {onReset: () => void; onError: (message: string) => void; children?: React.ReactNode},
  {message: string | null}
> {
  state: {message: string | null} = {message: null};

  static getDerivedStateFromError(error: unknown) {
    return {message: errorMessage(error)};
  }

  componentDidCatch(error: unknown) {
    this.props.onError(errorMessage(error));
  }

  render() {
    if (this.state.message === null) {
      return this.props.children;
    }
    return (
      <Screen title="Obsidian Bridge">
        <Notice warn title="This screen ran into a problem">
          {this.state.message}
        </Notice>
        <Button
          label="Back to the start"
          kind="primary"
          onPress={() => {
            this.setState({message: null});
            this.props.onReset();
          }}
        />
      </Screen>
    );
  }
}

let nextKey = 1;

function Shell(props: {device: Device; session: Session; entries?: EntrySource}) {
  const {device, session, entries} = props;
  const [stack, setStack] = useState<StackEntry[]>(() => [{key: nextKey++, route: {name: 'home'}}]);
  const [tick, setTick] = useState(0);
  const depth = useRef(1);
  depth.current = stack.length;

  const changed = useCallback(() => setTick(value => value + 1), []);

  const nav = useMemo<Nav>(
    () => ({
      push: route =>
        setStack(current => {
          const next = current.concat([{key: nextKey++, route}]);
          // Never drop the first screen; drop the oldest above it.
          return next.length > MAX_DEPTH ? [next[0]].concat(next.slice(next.length - MAX_DEPTH + 1)) : next;
        }),
      replace: route => setStack(current => current.slice(0, -1).concat([{key: nextKey++, route}])),
      back: () => {
        if (depth.current > 1) {
          setStack(current => (current.length > 1 ? current.slice(0, -1) : current));
        } else {
          device.closeView();
        }
      },
      close: () => device.closeView(),
    }),
    [device],
  );

  useEffect(() => {
    if (!entries) {
      return;
    }
    return entries((entry: Entry) => {
      if (entry.kind === 'home') {
        // The toolbar button returns to the start, except when it would
        // interrupt reading (or something that is still running).
        setStack(current => {
          const top = current[current.length - 1].route.name;
          const reading = top === 'reader' || top === 'image' || top === 'browser' || top === 'search';
          return reading || session.busy !== null || current.length === 1 ? current : [current[0]];
        });
      } else if (entry.kind === 'settings') {
        setStack(current =>
          current[current.length - 1].route.name === 'settings'
            ? current
            : current.concat([{key: nextKey++, route: {name: 'settings', section: 'menu'}}]),
        );
      } else if (entry.kind === 'capture') {
        const route: Route = {name: 'capture', pending: entry.text, from: entry.from};
        setStack(current => {
          // A new selection replaces a capture screen that is still open.
          const below = current[current.length - 1].route.name === 'capture' ? current.slice(0, -1) : current;
          return below.concat([{key: nextKey++, route}]);
        });
      }
      // Whatever brought the plugin to the front: files may have changed meanwhile.
      setTick(value => value + 1);
    });
  }, [entries, session]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (depth.current > 1) {
        nav.back();
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [nav]);

  const app = useMemo<App>(() => ({session, device, nav, changed, tick}), [session, device, nav, changed, tick]);

  return (
    <AppContext.Provider value={app}>
      <View style={styles.fill}>
        {stack.map((entry, i) => (
          <View
            key={entry.key}
            testID={i === stack.length - 1 ? 'screen' : undefined}
            style={i === stack.length - 1 ? styles.fill : {display: 'none'}}>
            <Catch
              onError={message => {
                session.log.error('Screen "' + entry.route.name + '" failed: ' + message);
                session.log.flush().catch(() => undefined);
              }}
              onReset={() => setStack([{key: nextKey++, route: {name: 'home'}}])}>
              <RouteView route={entry.route} />
            </Catch>
          </View>
        ))}
      </View>
    </AppContext.Provider>
  );
}

export function Root(props: {device: Device | Promise<Device>; entries?: EntrySource}) {
  const [boot, setBoot] = useState<Boot>({stage: 'starting'});
  const alive = useRef(true);

  const load = useCallback(async (device: Device) => {
    setBoot({stage: 'loading', device});
    try {
      const session = new Session(device);
      await session.load();
      if (alive.current) {
        setBoot({stage: 'ready', device, session});
      }
    } catch (error) {
      if (alive.current) {
        setBoot({stage: 'failed', device, message: errorMessage(error)});
      }
    }
  }, []);

  const start = useCallback(async () => {
    let device: Device | null = null;
    try {
      device = await props.device;
      if (!(await device.hasPermission('files'))) {
        if (alive.current) {
          setBoot({stage: 'permission', device});
        }
        return;
      }
      await load(device);
    } catch (error) {
      if (alive.current) {
        setBoot({stage: 'failed', device, message: errorMessage(error)});
      }
    }
  }, [props.device, load]);

  useEffect(() => {
    alive.current = true;
    start();
    return () => {
      alive.current = false;
    };
  }, [start]);

  if (boot.stage === 'ready') {
    return <Shell device={boot.device} session={boot.session} entries={props.entries} />;
  }
  if (boot.stage === 'permission') {
    const device = boot.device;
    return (
      <Permissions
        onClose={() => device.closeView()}
        onAllow={async () => {
          const granted = await device.requestPermission('files');
          if (granted) {
            await load(device);
          }
          return granted;
        }}
      />
    );
  }
  if (boot.stage === 'failed') {
    const device = boot.device;
    return (
      <Screen title="Obsidian Bridge">
        <Notice warn title="The plugin could not start">
          {boot.message}
        </Notice>
        <Button label="Try again" kind="primary" onPress={start} />
        <Gap size={1} />
        {device ? <Button label="Close" onPress={() => device.closeView()} /> : null}
      </Screen>
    );
  }
  return (
    <View style={[styles.fill, styles.pad]}>
      <T>Obsidian Bridge</T>
    </View>
  );
}
