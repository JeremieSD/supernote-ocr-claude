/**
 * What asking a question needs from the machine: the AI provider, and the
 * notebook page the question is on. The Supernote's is in `src/platform`,
 * the made-up one for tests and the preview in `src/dev`.
 */

import type {Provider} from './models';
import type {Placement, Rect, Size} from './placement';

type ProviderSettings = {hasKey: boolean; model: string | null};

/** API keys go in, but only whether there is one comes back out. */
export type AiSettings = {provider: Provider} & Record<Provider, ProviderSettings>;

/** Changes apply to the chosen provider. An empty key or model removes it. */
export type AiSettingsChanges = {provider?: Provider; model?: string; key?: string};

export type Answer = {
  text: string;
  stopReason: string | null;
  refusal: string | null;
};

/** A lasso selection and the page it is on. */
export type Selection = {
  notePath: string;
  /** 0-based. */
  page: number;
  pageSize: Size;
  rect: Rect;
  occupied: Rect[];
  /** Path of a picture of the selection. */
  image: string;
};

export interface Assistant {
  loadSettings(): Promise<AiSettings>;
  saveSettings(changes: AiSettingsChanges): Promise<AiSettings>;
  /** Takes API keys from text files on the shared storage. */
  importKeys(): Promise<AiSettings & {imported: Provider[]}>;
  /** Resolves to null when the key works, otherwise to a readable problem. */
  testKey(provider: Provider): Promise<string | null>;

  /** Asks the user for what a question needs; rejects when it is refused. */
  requirePermissions(): Promise<void>;
  readSelection(): Promise<Selection>;
  /** The reply starts with the question in a tag, see `splitQuestion`. */
  ask(image: string): Promise<Answer>;
  cancel(): void;
  /** Lines the text takes when wrapped to `width`, both in page pixels. */
  countLines(text: string, fontSize: number, width: number): Promise<number>;
  isStillOpen(selection: Selection): Promise<boolean>;
  insert(text: string, place: Placement): Promise<void>;
}
