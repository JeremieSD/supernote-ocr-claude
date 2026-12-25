import {opensNatively} from '../app/device';
import {isImagePath, isMarkdownPath} from '../core/markdown/links';
import {errorMessage} from '../core/sync/types';
import type {App} from './context';

/**
 * Opens a file of the vault the best way the device can: notes in the
 * reader, images in the viewer, books and notebooks in the Supernote's own
 * apps. Returns a message when the file cannot be opened.
 */
export async function openVaultPath(app: App, path: string, anchor?: string): Promise<string | null> {
  if (isMarkdownPath(path)) {
    app.nav.push({name: 'reader', path, anchor});
    return null;
  }
  if (isImagePath(path)) {
    app.nav.push({name: 'image', path});
    return null;
  }
  if (opensNatively(path)) {
    try {
      if (await app.device.openNatively(app.session.abs(path))) {
        app.nav.close();
        return null;
      }
      return 'The Supernote could not open ' + path;
    } catch (error) {
      return errorMessage(error);
    }
  }
  return 'This kind of file cannot be opened on the Supernote: ' + path;
}
