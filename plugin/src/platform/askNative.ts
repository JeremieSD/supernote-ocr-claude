/** The native module, android/.../AskClaudeModule.kt. */

import {NativeModules} from 'react-native';
import type {AiSettings, AiSettingsChanges, Answer} from '../ask/assistant';
import {defaultModel, type Provider} from '../ask/models';
import {pluginDir} from './supernote';

type AskClaudeModule = {
  loadSettings(dir: string): Promise<AiSettings>;
  saveSettings(dir: string, changes: AiSettingsChanges): Promise<AiSettings>;
  importKeys(dir: string): Promise<AiSettings & {imported: Provider[]}>;
  testKey(dir: string, fallbackModel: string): Promise<string | null>;
  ask(dir: string, image: string, fallbackModel: string): Promise<Answer>;
  cancel(): void;
  countLines(text: string, fontSize: number, width: number): Promise<number>;
  putOnWhite(image: string): Promise<void>;
  lastingFolder(): Promise<string | null>;
  lockPen(locked: boolean): void;
};

function native(): AskClaudeModule {
  const module = NativeModules.AskClaude;
  if (!module) {
    throw new Error('The native part of the plugin was not loaded.');
  }
  return module;
}

async function requirePluginDir(): Promise<string> {
  const dir = await pluginDir();
  if (!dir) {
    throw new Error("Supernote didn't give the plugin a folder.");
  }
  return dir;
}

export const loadSettings = async () => native().loadSettings(await requirePluginDir());

export const saveSettings = async (changes: AiSettingsChanges) =>
  native().saveSettings(await requirePluginDir(), changes);

export const importKeys = async () => native().importKeys(await requirePluginDir());

export const testKey = async (provider: Provider) => native().testKey(await requirePluginDir(), defaultModel(provider));

export const askModel = async (image: string) => {
  const {provider} = await loadSettings();
  return native().ask(await requirePluginDir(), image, defaultModel(provider));
};

export const cancelRequest = () => native().cancel();

export const countLines = (text: string, fontSize: number, width: number) => native().countLines(text, fontSize, width);

export const putOnWhite = (image: string) => native().putOnWhite(image);

/** Where secrets are kept. Supernote empties the plugin's own folder on every update. */
export async function lastingFolder(): Promise<string | null> {
  try {
    return await native().lastingFolder();
  } catch {
    return null;
  }
}

/** Keeps the pen off the notebook while a plugin screen covers it. */
export function lockPen(locked: boolean): void {
  try {
    native().lockPen(locked);
  } catch {
    // Without the native module the plugin says so on its screen.
  }
}
