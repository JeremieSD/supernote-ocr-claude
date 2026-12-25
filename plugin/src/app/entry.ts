/**
 * How the plugin was entered. Button presses arrive from the device outside
 * of React (and possibly before the screen exists), so they are parked here
 * until the app picks them up.
 */

import type {Selection} from '../ask/assistant';

export type Entry =
  /** The toolbar button: show the plugin where it was left. */
  | {kind: 'home'}
  /** The settings button in the device's plugin list. */
  | {kind: 'settings'}
  /** `text` is read the moment the button is pressed, while the selection still exists. */
  | {kind: 'capture'; from: 'lasso' | 'selection'; text: Promise<string>}
  /** A question was lassoed. The selection is read at once, for the same reason. */
  | {kind: 'ask'; selection: Promise<Selection>}
  /** The plugin came back to the front. */
  | {kind: 'resume'};

export type EntryListener = (entry: Entry) => void;
export type EntrySource = (listener: EntryListener) => () => void;

let pending: Entry | null = null;
const listeners = new Set<EntryListener>();

export function announce(entry: Entry): void {
  if (listeners.size === 0) {
    // Nobody is listening yet. A button press is kept for later; "came back
    // to the front" needs no keeping, the screen is drawn fresh anyway.
    if (entry.kind !== 'resume') {
      pending = entry;
    }
    return;
  }
  listeners.forEach(listener => listener(entry));
}

/** Calls `listener` for every entry from now on, starting with one that is waiting. */
export const subscribe: EntrySource = listener => {
  listeners.add(listener);
  if (pending) {
    const entry = pending;
    pending = null;
    listener(entry);
  }
  return () => {
    listeners.delete(listener);
  };
};

let lastPress: {id: unknown; at: number} | null = null;

/**
 * True when this press of a button is the same tap as the one before. The
 * device may report one tap more than once (it tells presses apart in ways
 * it does not document), and a tap must open the plugin once.
 */
export function samePress(id: unknown, nowMs: number): boolean {
  const before = lastPress;
  lastPress = {id, at: nowMs};
  return before !== null && before.id === id && nowMs - before.at >= 0 && nowMs - before.at < 700;
}

/** For tests. */
export function resetEntries(): void {
  pending = null;
  lastPress = null;
  listeners.clear();
}

export const BUTTON_TOOLBAR = 100;
export const BUTTON_LASSO = 200;
export const BUTTON_SELECTION = 300;
export const BUTTON_ASK = 400;
