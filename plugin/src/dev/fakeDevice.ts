/**
 * A Supernote that exists only in memory: a file system, notebooks, a remote
 * vault, permission prompts and the lasso. Used by the tests and by the
 * browser preview of the screens.
 */

import type {Device, DevicePaths, OpenFile, PermissionKind} from '../app/device';
import type {Secrets, Settings} from '../core/config';
import type {HttpClient} from '../core/remote/http';
import {SyncError, type RemoteStore} from '../core/sync/types';
import {FakeAssistant} from './fakeAssistant';
import {FakeNoteSource} from './fakeNotes';
import {MemoryFs} from './memoryFs';
import {MemoryRemote} from './memoryRemote';

export const FAKE_PATHS: DevicePaths = {
  dataDir: '/storage/emulated/0/MyStyle/ObsidianBridge',
  privateDir: '/data/plugin',
  tempDir: '/data/plugin/tmp',
  noteRoot: '/storage/emulated/0/Note',
  importCandidates: [
    '/storage/emulated/0/Document/obsidian-bridge.json',
    '/storage/emulated/0/INBOX/obsidian-bridge.json',
    '/storage/emulated/0/MyStyle/ObsidianBridge/obsidian-bridge.json',
  ],
};

export class FakeDevice implements Device {
  readonly fs: MemoryFs;
  readonly notes: FakeNoteSource;
  readonly assistant = new FakeAssistant();
  readonly paths: DevicePaths;
  /** The vault as the computer sees it. */
  readonly remote: MemoryRemote;
  readonly http: HttpClient = {
    request: async () => {
      throw new SyncError('network', 'No connection');
    },
  };

  clock: Date;
  granted: Record<PermissionKind, boolean> = {files: true, internet: true};
  /** What the user answers when asked for a permission. */
  grantOnRequest = true;
  readonly requests: PermissionKind[] = [];
  open: OpenFile | null = null;
  lasso = '';
  selection = '';
  readonly opened: string[] = [];
  closed = 0;
  saves = 0;
  readonly toasts: string[] = [];

  constructor(options: {now?: Date; paths?: Partial<DevicePaths>} = {}) {
    this.clock = options.now ?? new Date(2026, 11, 24, 9, 5);
    this.fs = new MemoryFs({startMs: this.clock.getTime()});
    this.notes = new FakeNoteSource(this.fs);
    this.fs.seed(this.assistant.selection.image, 'picture of the question');
    this.remote = new MemoryRemote();
    this.paths = {...FAKE_PATHS, ...(options.paths ?? {})};
  }

  now(): Date {
    return new Date(this.clock.getTime());
  }

  async hasPermission(kind: PermissionKind): Promise<boolean> {
    return this.granted[kind];
  }

  async requestPermission(kind: PermissionKind): Promise<boolean> {
    this.requests.push(kind);
    if (this.grantOnRequest) {
      this.granted[kind] = true;
    }
    return this.granted[kind];
  }

  async currentFile(): Promise<OpenFile | null> {
    return this.open;
  }

  async lassoText(): Promise<string> {
    this.mustReadFiles('Reading the selection');
    return this.lasso;
  }

  async selectedText(): Promise<string> {
    this.mustReadFiles('Reading the selected text');
    return this.selection;
  }

  /** Like the device: what is selected in a notebook cannot be read without file access. */
  private mustReadFiles(what: string): void {
    if (!this.granted.files) {
      throw new SyncError('permission', what + ' was not allowed. Allow file access for this plugin and try again.');
    }
  }

  async saveCurrentNote(): Promise<void> {
    this.saves++;
  }

  async openNatively(path: string): Promise<boolean> {
    this.opened.push(path);
    return true;
  }

  closeView(): void {
    this.closed++;
  }

  toast(message: string): void {
    this.toasts.push(message);
  }

  fileUri(path: string): string {
    return 'file://' + path;
  }

  createRemote(settings: Settings, _secrets: Secrets): RemoteStore | null {
    return settings.remote === 'none' ? null : this.remote;
  }
}
