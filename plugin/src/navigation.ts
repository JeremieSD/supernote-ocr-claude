/**
 * Which screen the plugin shows. Button presses arrive outside React, possibly
 * before the view is mounted, so the current screen is kept here.
 */
export type Screen = {
  name: 'ask' | 'settings';
  /** Changes on every button press, so that pressing again starts afresh. */
  visit: number;
};

let current: Screen = {name: 'settings', visit: 0};
const listeners = new Set<() => void>();

export function openScreen(name: Screen['name']): void {
  current = {name, visit: current.visit + 1};
  listeners.forEach(listener => listener());
}

const SAME_TAP_MS = 700;
let lastPress = {name: '', at: 0};

/**
 * For button presses from the notebook. It may report one tap more than once,
 * and each report would otherwise start another paid request.
 */
export function openFromButton(name: Screen['name'], now: number): boolean {
  const repeated = name === lastPress.name && now - lastPress.at < SAME_TAP_MS;
  lastPress = {name, at: now};
  if (!repeated) {
    openScreen(name);
  }
  return !repeated;
}

export const currentScreen = (): Screen => current;

export function onScreenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
