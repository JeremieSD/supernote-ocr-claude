import type {Assistant} from '../ask/assistant';
import {
  askModel,
  cancelRequest,
  countLines,
  importKeys,
  loadSettings,
  putOnWhite,
  saveSettings,
  testKey,
} from './askNative';
import {insertAnswer, isStillOpen, readSelection, requireAskPermissions, requireInternet} from './askNotebook';
import {pluginDir} from './supernote';

export const supernoteAssistant: Assistant = {
  loadSettings,
  saveSettings,
  importKeys,
  testKey: async provider => {
    await requireInternet();
    return testKey(provider);
  },
  requirePermissions: requireAskPermissions,
  readSelection: async () => {
    const selection = await readSelection(`${(await pluginDir()) ?? ''}/lasso.png`);
    await putOnWhite(selection.image);
    return selection;
  },
  ask: askModel,
  cancel: cancelRequest,
  countLines,
  isStillOpen,
  insert: insertAnswer,
};
