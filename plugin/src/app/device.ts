/**
 * Everything the app needs from the machine it runs on. The Supernote
 * implementation lives in `src/platform`; tests and the browser preview use
 * the in-memory one in `src/dev`.
 */

import type {Assistant} from '../ask/assistant';
import type {Secrets, Settings} from '../core/config';
import type {NoteSource} from '../core/export/noteExport';
import type {FsAdapter} from '../core/fs';
import type {HttpClient} from '../core/remote/http';
import type {RemoteStore} from '../core/sync/types';

/** `files`: read, write and delete in shared storage. `internet`: network access. */
export type PermissionKind = 'files' | 'internet';

export interface DevicePaths {
  /** Folder for settings, sync state and the log. */
  dataDir: string;
  /** Private folder for the password and token; null when the device offers none. */
  privateDir: string | null;
  /** Folder for temporary files such as page images being drawn. */
  tempDir: string;
  /** Where the device keeps handwritten notebooks. */
  noteRoot: string;
  /** Places a settings file to import is looked for, in order. */
  importCandidates: string[];
}

/** The notebook or document that is open behind the plugin. */
export interface OpenFile {
  path: string;
  /** 0-based page. */
  page: number;
}

export interface Device {
  readonly fs: FsAdapter;
  readonly http: HttpClient;
  readonly notes: NoteSource;
  readonly assistant: Assistant;
  readonly paths: DevicePaths;
  now(): Date;
  hasPermission(kind: PermissionKind): Promise<boolean>;
  /** Asks the user. Resolves true when access was granted. */
  requestPermission(kind: PermissionKind): Promise<boolean>;
  currentFile(): Promise<OpenFile | null>;
  /** Text of the handwriting or text boxes in the current lasso selection. */
  lassoText(): Promise<string>;
  /** Text selected in the open document. */
  selectedText(): Promise<string>;
  /** Writes pending changes of the open notebook to its file. */
  saveCurrentNote(): Promise<void>;
  /** Opens a document or notebook in the device's own viewer. */
  openNatively(path: string): Promise<boolean>;
  /** Closes the plugin and returns to the notebook or document. */
  closeView(): void;
  /** Shows a short message that goes away by itself, also over the notebook. */
  toast(message: string): void;
  /** Address an image file can be displayed from. */
  fileUri(path: string): string;
  /**
   * Checks, once file access is granted, that the storage treats file names
   * as expected. Resolves a sentence for the log, or '' when all is well.
   */
  checkStorage?(): Promise<string>;
  /** Lets tests and the preview supply the vault's remote copy directly. */
  createRemote?(settings: Settings, secrets: Secrets): RemoteStore | null;
}

const NATIVE_TYPES = ['.pdf', '.epub', '.cbz', '.xps', '.fb2', '.note'];

/** File types the Supernote's own viewer can open. */
export function opensNatively(path: string): boolean {
  const lower = path.toLowerCase();
  return NATIVE_TYPES.some(ext => lower.endsWith(ext));
}
