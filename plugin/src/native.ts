import {NativeModules} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import {defaultModel, type Provider} from './models';

type ProviderSettings = {hasKey: boolean; model: string | null};

export type Settings = {provider: Provider} & Record<
  Provider,
  ProviderSettings
>;

export type Answer = {
  text: string;
  stopReason: string | null;
  refusal: string | null;
};

type SettingsChanges = {provider?: Provider; model?: string; key?: string};

/** Implemented in android/.../AskClaudeModule.kt. */
type AskClaudeModule = {
  loadSettings(dir: string): Promise<Settings>;
  saveSettings(dir: string, changes: SettingsChanges): Promise<Settings>;
  importKeys(dir: string): Promise<Settings & {imported: Provider[]}>;
  testKey(dir: string, fallbackModel: string): Promise<string | null>;
  ask(dir: string, image: string, fallbackModel: string): Promise<Answer>;
  cancel(): void;
  measureText(text: string, fontSize: number, width: number): Promise<number>;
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

export const askModel = async (image: string, provider: Provider) =>
  native().ask(await pluginDir(), image, defaultModel(provider));

export const cancelRequest = () => native().cancel();

export const measureText = (text: string, fontSize: number, width: number) =>
  native().measureText(text, fontSize, width);
