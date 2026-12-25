import {NativeModules} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import {defaultModel, type Provider} from './models';

type ProviderSettings = {hasKey: boolean; model: string | null};

/** Where answers are also kept: nowhere, in a note each, or in the daily note. */
export type ObsidianMode = 'OFF' | 'NOTE' | 'DAILY';

export type ObsidianSettings = {
  mode: ObsidianMode;
  /** The vault's folder on the shared storage, such as Document/Obsidian. */
  vault: string;
  dailyFolder: string;
};

export type Settings = {
  provider: Provider;
  obsidian: ObsidianSettings;
} & Record<Provider, ProviderSettings>;

export type Answer = {
  text: string;
  stopReason: string | null;
  refusal: string | null;
};

type SettingsChanges = {
  provider?: Provider;
  model?: string;
  key?: string;
  obsidianMode?: ObsidianMode;
  vault?: string;
  dailyFolder?: string;
};

export type VaultEntry = {
  vault: string;
  /** Paths in the vault. */
  note: string;
  picture: string;
  text: string;
  /** Add to the note instead of creating a new one. */
  append: boolean;
  /** The picture of the selection. */
  imagePath: string;
};

/** Implemented in android/.../AskClaudeModule.kt. */
type AskClaudeModule = {
  loadSettings(dir: string): Promise<Settings>;
  saveSettings(dir: string, changes: SettingsChanges): Promise<Settings>;
  importKeys(dir: string): Promise<Settings & {imported: Provider[]}>;
  testKey(dir: string, fallbackModel: string): Promise<string | null>;
  ask(
    dir: string,
    image: string,
    fallbackModel: string,
    withQuestion: boolean,
  ): Promise<Answer>;
  cancel(): void;
  countLines(text: string, fontSize: number, width: number): Promise<number>;
  findVaults(): Promise<string[]>;
  saveToVault(entry: VaultEntry): Promise<string>;
  lockPen(locked: boolean): void;
};

function native(): AskClaudeModule {
  const module = NativeModules.AskClaude;
  if (!module) {
    throw new Error('The native part of the plugin was not loaded.');
  }
  return module;
}

/** The plugin's private directory. */
export async function pluginDir(): Promise<string> {
  const dir = await PluginManager.getPluginDirPath();
  if (!dir) {
    throw new Error("Supernote didn't give the plugin a folder.");
  }
  return dir;
}

export const loadSettings = async () =>
  native().loadSettings(await pluginDir());

export const saveSettings = async (changes: SettingsChanges) =>
  native().saveSettings(await pluginDir(), changes);

export const importKeys = async () => native().importKeys(await pluginDir());

export const testKey = async (provider: Provider) =>
  native().testKey(await pluginDir(), defaultModel(provider));

export const askModel = async (
  image: string,
  provider: Provider,
  withQuestion: boolean,
) =>
  native().ask(await pluginDir(), image, defaultModel(provider), withQuestion);

export const cancelRequest = () => native().cancel();

export const countLines = (text: string, fontSize: number, width: number) =>
  native().countLines(text, fontSize, width);

export const findVaults = async () => native().findVaults();

export const saveToVault = async (entry: VaultEntry) =>
  native().saveToVault(entry);

/** Keeps the pen off the notebook while a plugin screen covers it. */
export function lockPen(locked: boolean): void {
  try {
    native().lockPen(locked);
  } catch {
    // Without the native module the plugin says so on its screen.
  }
}
