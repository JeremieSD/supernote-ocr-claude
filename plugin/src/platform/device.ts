/**
 * The real Supernote: puts the file, network and SDK pieces together as the
 * {@link Device} the app runs on.
 */

import {ToastAndroid} from 'react-native';
import type {Device, DevicePaths, OpenFile, PermissionKind} from '../app/device';
import {DEVICE_ROOT, IMPORT_FILE_NAME, NOTE_ROOT} from '../core/config';
import {lastingFolder} from './askNative';
import {supernoteAssistant} from './assistant';
import {DeviceFs} from './deviceFs';
import * as supernote from './supernote';
import {XhrHttpClient} from './xhrHttp';

const DATA_DIR = DEVICE_ROOT + '/MyStyle/ObsidianBridge';

export class SupernoteDevice implements Device {
  readonly fs = new DeviceFs();
  readonly http = new XhrHttpClient();
  readonly notes = new supernote.SupernoteNotes();
  readonly assistant = supernoteAssistant;
  readonly paths: DevicePaths;

  constructor(privateDir: string | null) {
    this.paths = {
      dataDir: DATA_DIR,
      privateDir: privateDir ? privateDir + '/userdata' : null,
      // Page images are drawn by the system, which can only write to shared storage.
      tempDir: DATA_DIR + '/tmp',
      noteRoot: NOTE_ROOT,
      importCandidates: [
        DEVICE_ROOT + '/Document/' + IMPORT_FILE_NAME,
        DEVICE_ROOT + '/INBOX/' + IMPORT_FILE_NAME,
        DEVICE_ROOT + '/EXPORT/' + IMPORT_FILE_NAME,
        DATA_DIR + '/' + IMPORT_FILE_NAME,
      ],
    };
  }

  now(): Date {
    return new Date();
  }

  hasPermission(kind: PermissionKind): Promise<boolean> {
    return supernote.hasPermission(kind);
  }

  requestPermission(kind: PermissionKind): Promise<boolean> {
    return supernote.requestPermission(kind);
  }

  currentFile(): Promise<OpenFile | null> {
    return supernote.currentFile();
  }

  lassoText(): Promise<string> {
    return supernote.lassoText();
  }

  selectedText(): Promise<string> {
    return supernote.selectedText();
  }

  saveCurrentNote(): Promise<void> {
    return supernote.saveCurrentNote();
  }

  openNatively(path: string): Promise<boolean> {
    return supernote.openNatively(path);
  }

  closeView(): void {
    supernote.closeView();
  }

  toast(message: string): void {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  }

  fileUri(path: string): string {
    return 'file://' + path.split('/').map(encodeURIComponent).join('/');
  }

  async checkStorage(): Promise<string> {
    return (await this.fs.selfCheck(this.paths.tempDir)).note;
  }
}

export async function createSupernoteDevice(): Promise<Device> {
  return new SupernoteDevice((await lastingFolder()) ?? (await supernote.pluginDir()));
}
