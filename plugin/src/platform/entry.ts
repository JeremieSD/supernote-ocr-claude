/**
 * How the plugin was entered. Button presses arrive from the device outside
 * of React (and possibly before the screen exists), so they are parked here
 * until the app picks them up.
 */

export type Entry =
  | {kind: 'home'}
  | {kind: 'settings'}
  /** `text` is read the moment the button is pressed, while the selection still exists. */
  | {kind: 'capture'; from: 'lasso' | 'selection'; text: Promise<string>};

type Listener = (entry: Entry) => void;

let pending: Entry | null = null;
const listeners = new Set<Listener>();

export function announce(entry: Entry): void {
  if (listeners.size === 0) {
    pending = entry;
    return;
  }
  listeners.forEach(listener => listener(entry));
}

/** Calls `listener` for every entry from now on, starting with one that is waiting. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  if (pending) {
    const entry = pending;
    pending = null;
    listener(entry);
  }
  return () => {
    listeners.delete(listener);
  };
}

export const BUTTON_TOOLBAR = 100;
export const BUTTON_LASSO = 200;
export const BUTTON_SELECTION = 300;
