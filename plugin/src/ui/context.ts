import React from 'react';
import type {Device} from '../app/device';
import type {Selection} from '../ask/assistant';
import type {Session} from '../app/session';
import type {MassDeletePolicy} from '../core/sync/types';

export type SettingsSection =
  | 'menu'
  | 'claude'
  | 'connection'
  | 'sync'
  | 'export'
  | 'capture'
  | 'device'
  | 'maintenance';

export type Route =
  | {name: 'home'}
  | {name: 'sync'; massDelete?: MassDeletePolicy; preview?: boolean}
  | {name: 'browser'; folder: string}
  | {name: 'search'}
  | {name: 'reader'; path: string; anchor?: string}
  | {name: 'image'; path: string}
  | {name: 'capture'; text?: string; pending?: Promise<string>; from?: 'lasso' | 'selection'}
  | {name: 'export'}
  | {name: 'ask'; selection?: Promise<Selection>}
  | {name: 'settings'; section: SettingsSection}
  | {name: 'log'}
  | {name: 'help'};

export interface Nav {
  push(route: Route): void;
  replace(route: Route): void;
  back(): void;
  /** Leaves the plugin and returns to the notebook or document. */
  close(): void;
}

export interface App {
  session: Session;
  device: Device;
  nav: Nav;
  /** Call after changing settings or files, so screens showing them refresh. */
  changed(): void;
  /** Increases with every `changed()`. */
  tick: number;
}

export const AppContext = React.createContext<App | null>(null);

export function useApp(): App {
  const app = React.useContext(AppContext);
  if (!app) {
    throw new Error('AppContext is missing');
  }
  return app;
}
