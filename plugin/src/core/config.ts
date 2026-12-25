/**
 * Settings: their shape, defaults, and reading them back safely.
 *
 * Settings live in a JSON file on the device. They are read tolerantly - a
 * missing or wrong value falls back to the default instead of breaking the
 * plugin - because the file may be hand-edited or written by an older or
 * newer version.
 *
 * Passwords and tokens are not part of the settings file. They are kept
 * separately ({@link Secrets}) so that the settings can be shown, exported
 * and synced without leaking them.
 */

import {DEFAULT_ANSWERS, type AnswerSettings} from './answer';
import {DEFAULT_CAPTURE, captureTargetPath, type CaptureSettings} from './capture';
import {DEFAULT_EXPORT, type ExportSettings} from './export/noteExport';
import {DEFAULT_FILTERS, PathFilter, type FilterSettings} from './filters';
import {isSafeRelPath, normaliseRel, sanitiseName} from './paths';
import {GitHubRemote} from './remote/github';
import {parseUrl, type HttpClient} from './remote/http';
import {WebDavRemote} from './remote/webdav';
import type {ConflictPolicy, RemoteStore, SyncDirection} from './sync/types';

/** Shared storage of the Supernote, as plugins see it. */
export const DEVICE_ROOT = '/storage/emulated/0';
/** Folders under {@link DEVICE_ROOT} that plugins are allowed to use. */
export const SHARED_FOLDERS = ['Document', 'EXPORT', 'INBOX', 'MyStyle', 'Note', 'SCREENSHOT'];
export const DEFAULT_VAULT_PATH = DEVICE_ROOT + '/Document/Obsidian';
/** Where the device keeps handwritten notebooks. */
export const NOTE_ROOT = DEVICE_ROOT + '/Note';

export type RemoteKind = 'none' | 'webdav' | 'github';

export interface WebDavSettings {
  url: string;
  username: string;
  /** Move files deleted by a sync to `.trash` on the server instead of deleting them. */
  trash: boolean;
}

export interface GitHubSettings {
  owner: string;
  repo: string;
  /** Empty for the repository's default branch. */
  branch: string;
  /** Folder in the repository that holds the vault; empty for the whole repository. */
  subdir: string;
  /** Empty for github.com. */
  apiBase: string;
}

export interface SyncSettings {
  direction: SyncDirection;
  conflictPolicy: ConflictPolicy;
  maxFileSizeMb: number;
  filters: FilterSettings;
}

export interface NoteExportSettings extends ExportSettings {
  /** Export notebooks that changed before every sync. */
  beforeSync: boolean;
}

export interface ReaderSettings {
  /** Multiplier for the text size of the note reader. */
  textScale: number;
}

export interface Settings {
  version: 1;
  /** Shown in the names of conflict copies and in commit messages. */
  deviceName: string;
  /** Folder on the device that holds the copy of the vault. */
  vaultPath: string;
  remote: RemoteKind;
  webdav: WebDavSettings;
  github: GitHubSettings;
  sync: SyncSettings;
  export: NoteExportSettings;
  capture: CaptureSettings;
  answers: AnswerSettings;
  reader: ReaderSettings;
}

export interface Secrets {
  webdavPassword: string;
  githubToken: string;
}

export const TEXT_SCALES = [0.85, 1, 1.15, 1.3, 1.5, 1.75];

export function defaultSettings(): Settings {
  return {
    version: 1,
    deviceName: 'Supernote',
    vaultPath: DEFAULT_VAULT_PATH,
    remote: 'none',
    webdav: {url: '', username: '', trash: true},
    github: {owner: '', repo: '', branch: '', subdir: '', apiBase: ''},
    sync: {
      direction: 'both',
      conflictPolicy: 'keep-both',
      maxFileSizeMb: 25,
      filters: {
        ...DEFAULT_FILTERS,
        includeFolders: [],
        exclude: [],
      },
    },
    export: {...DEFAULT_EXPORT, beforeSync: false},
    capture: {...DEFAULT_CAPTURE},
    answers: {...DEFAULT_ANSWERS},
    reader: {textScale: 1},
  };
}

export function emptySecrets(): Secrets {
  return {webdavPassword: '', githubToken: ''};
}

// ---------------------------------------------------------------------------
// Tolerant reading
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Control characters have no place in a setting and can break paths and headers.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function str(value: unknown, fallback: string, max = 2000): string {
  return typeof value === 'string' && value.length <= max ? value.replace(CONTROL_CHARS, '').trim() : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).indexOf(value) !== -1 ? (value as T) : fallback;
}

function strList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const out: string[] = [];
  for (const item of value) {
    const s = str(item, '', 500);
    if (s.length > 0 && out.length < 200) {
      out.push(s);
    }
  }
  return out;
}

/** A vault-relative folder or file setting: tidy it, and refuse unusable ones. */
function relPath(value: unknown, fallback: string, allowEmpty: boolean): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const rel = normaliseRel(str(value, ''));
  if (rel.length === 0) {
    return allowEmpty ? '' : fallback;
  }
  return isSafeRelPath(rel) ? rel : fallback;
}

function absPath(value: unknown, fallback: string): string {
  const s = str(value, '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!s.startsWith('/') || s.length < 2) {
    return fallback;
  }
  for (const part of s.split('/')) {
    if (part === '.' || part === '..') {
      return fallback;
    }
  }
  return s;
}

/**
 * Lays `raw` over `base`: every value present and well-formed in `raw` wins,
 * everything else keeps the value from `base`.
 */
export function mergeSettings(base: Settings, raw: unknown): Settings {
  if (!isObject(raw)) {
    return base;
  }
  const webdav = isObject(raw.webdav) ? raw.webdav : {};
  const github = isObject(raw.github) ? raw.github : {};
  const sync = isObject(raw.sync) ? raw.sync : {};
  const filters = isObject(sync.filters) ? sync.filters : {};
  const exp = isObject(raw.export) ? raw.export : {};
  const capture = isObject(raw.capture) ? raw.capture : {};
  const answers = isObject(raw.answers) ? raw.answers : {};
  const reader = isObject(raw.reader) ? raw.reader : {};
  return {
    version: 1,
    deviceName: sanitiseName(str(raw.deviceName, base.deviceName, 40)).slice(0, 40) || base.deviceName,
    vaultPath: absPath(raw.vaultPath, base.vaultPath),
    remote: oneOf(raw.remote, ['none', 'webdav', 'github'] as const, base.remote),
    webdav: {
      url: str(webdav.url, base.webdav.url),
      username: str(webdav.username, base.webdav.username, 200),
      trash: bool(webdav.trash, base.webdav.trash),
    },
    github: {
      owner: str(github.owner, base.github.owner, 100),
      repo: str(github.repo, base.github.repo, 100),
      branch: str(github.branch, base.github.branch, 250),
      subdir: relPath(github.subdir, base.github.subdir, true),
      apiBase: str(github.apiBase, base.github.apiBase),
    },
    sync: {
      direction: oneOf(sync.direction, ['both', 'pull'] as const, base.sync.direction),
      conflictPolicy: oneOf(
        sync.conflictPolicy,
        ['keep-both', 'prefer-local', 'prefer-remote'] as const,
        base.sync.conflictPolicy,
      ),
      maxFileSizeMb: num(sync.maxFileSizeMb, base.sync.maxFileSizeMb, 1, 95),
      filters: {
        excludeObsidianConfig: bool(filters.excludeObsidianConfig, base.sync.filters.excludeObsidianConfig),
        excludeHidden: bool(filters.excludeHidden, base.sync.filters.excludeHidden),
        includeFolders: strList(filters.includeFolders, base.sync.filters.includeFolders),
        exclude: strList(filters.exclude, base.sync.filters.exclude),
      },
    },
    export: {
      folder: relPath(exp.folder, base.export.folder, true),
      attachments: relPath(exp.attachments, base.export.attachments, false),
      includeImages: bool(exp.includeImages, base.export.includeImages),
      imageScale: num(exp.imageScale, base.export.imageScale, 1, 2) >= 1.5 ? 2 : 1,
      recogniseText: bool(exp.recogniseText, base.export.recogniseText),
      includeOriginal: bool(exp.includeOriginal, base.export.includeOriginal),
      beforeSync: bool(exp.beforeSync, base.export.beforeSync),
    },
    capture: {
      target: oneOf(capture.target, ['inbox', 'daily'] as const, base.capture.target),
      inboxPath: relPath(capture.inboxPath, base.capture.inboxPath, false),
      dailyFolder: relPath(capture.dailyFolder, base.capture.dailyFolder, true),
      format: oneOf(capture.format, ['bullet', 'task', 'quote'] as const, base.capture.format),
      timestamp: bool(capture.timestamp, base.capture.timestamp),
      includeSource: bool(capture.includeSource, base.capture.includeSource),
    },
    answers: {
      save: oneOf(answers.save, ['off', 'note', 'daily'] as const, base.answers.save),
      folder: relPath(answers.folder, base.answers.folder, false),
    },
    reader: {
      textScale: num(reader.textScale, base.reader.textScale, 0.7, 2.5),
    },
  };
}

function parseJson(text: string | null): unknown {
  if (text === null) {
    return undefined;
  }
  try {
    // A byte-order mark in front (Windows Notepad adds one) is not an error.
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

/** Reads a settings file; anything unusable falls back to the defaults. */
export function parseSettings(text: string | null): Settings {
  return mergeSettings(defaultSettings(), parseJson(text));
}

export function serialiseSettings(settings: Settings): string {
  return JSON.stringify(settings, null, 2) + '\n';
}

export function parseSecrets(text: string | null): Secrets {
  const raw = parseJson(text);
  if (!isObject(raw)) {
    return emptySecrets();
  }
  return {
    webdavPassword: typeof raw.webdavPassword === 'string' ? raw.webdavPassword : '',
    githubToken: typeof raw.githubToken === 'string' ? raw.githubToken.trim() : '',
  };
}

export function serialiseSecrets(secrets: Secrets): string {
  return JSON.stringify(secrets) + '\n';
}

// ---------------------------------------------------------------------------
// Import from a file
// ---------------------------------------------------------------------------

/**
 * Typing a server address and a long token on an e-ink keyboard is slow, so
 * the settings can also come from a JSON file copied to the device. It has
 * the shape of {@link Settings} (every part optional), plus the secrets:
 * `webdav.password` and `github.token`.
 */
export interface ImportResult {
  settings: Settings;
  secrets: Secrets;
  /** Which secrets the file contained. */
  importedSecrets: Array<keyof Secrets>;
  /** The same file with the secrets blanked, to write back; null when it held none. */
  redacted: string | null;
}

export const IMPORT_FILE_NAME = 'obsidian-bridge.json';
const REDACTED_NOTE = 'Passwords and tokens were moved into the plugin and removed from this file.';

export function parseImport(text: string, current: Settings, currentSecrets: Secrets): ImportResult | null {
  const raw = parseJson(text);
  if (!isObject(raw)) {
    return null;
  }
  const settings = mergeSettings(current, raw);
  const secrets: Secrets = {...currentSecrets};
  const importedSecrets: Array<keyof Secrets> = [];
  const webdav = isObject(raw.webdav) ? raw.webdav : null;
  const github = isObject(raw.github) ? raw.github : null;
  if (webdav && typeof webdav.password === 'string' && webdav.password.length > 0) {
    secrets.webdavPassword = webdav.password;
    importedSecrets.push('webdavPassword');
  }
  if (github && typeof github.token === 'string' && github.token.trim().length > 0) {
    secrets.githubToken = github.token.trim();
    importedSecrets.push('githubToken');
  }
  let redacted: string | null = null;
  if (importedSecrets.length > 0) {
    const copy: Raw = {...raw, _note: REDACTED_NOTE};
    if (webdav && typeof webdav.password === 'string') {
      copy.webdav = {...webdav, password: ''};
    }
    if (github && typeof github.token === 'string') {
      copy.github = {...github, token: ''};
    }
    redacted = JSON.stringify(copy, null, 2) + '\n';
  }
  return {settings, secrets, importedSecrets, redacted};
}

/** A starting point for the import file, with nothing secret in it. */
export function importTemplate(kind: RemoteKind): string {
  const base: Raw = {deviceName: 'Supernote', remote: kind === 'none' ? 'webdav' : kind};
  if (kind !== 'github') {
    base.webdav = {url: 'http://192.168.1.10:8080/', username: 'obsidian', password: ''};
  }
  if (kind !== 'webdav') {
    base.github = {owner: '', repo: '', branch: '', subdir: '', token: ''};
  }
  return JSON.stringify(base, null, 2) + '\n';
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function isPrivateHost(host: string): boolean {
  const h = host
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) {
    return true;
  }
  if (h.indexOf('.') === -1 && h.indexOf(':') === -1) {
    return true; // a bare machine name on the home network
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    return (
      a === 10 ||
      a === 127 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return /^(fc|fd|fe80)/.test(h) || h === '::1';
}

function hostOf(url: string): string {
  const m = /^https?:\/\/([^/?#]*)/i.exec(url);
  if (!m) {
    return '';
  }
  return m[1].slice(m[1].lastIndexOf('@') + 1);
}

/** Problems that make a sync impossible. Empty when everything needed is there. */
export function syncProblems(settings: Settings, secrets: Secrets): string[] {
  const problems: string[] = [];
  if (settings.remote === 'none') {
    problems.push('Choose where your vault lives (WebDAV or GitHub) in Settings.');
    return problems;
  }
  if (settings.remote === 'webdav') {
    if (settings.webdav.url.length === 0) {
      problems.push('Enter the WebDAV address of your vault in Settings.');
    } else if (!parseUrl(settings.webdav.url)) {
      problems.push('The WebDAV address must start with http:// or https://.');
    }
    if (settings.webdav.username.length > 0 && secrets.webdavPassword.length === 0) {
      problems.push('Enter the WebDAV password in Settings.');
    }
  } else {
    if (settings.github.owner.length === 0 || settings.github.repo.length === 0) {
      problems.push('Enter the GitHub repository (owner and name) in Settings.');
    } else if (!/^[A-Za-z0-9_.-]+$/.test(settings.github.owner) || !/^[A-Za-z0-9_.-]+$/.test(settings.github.repo)) {
      problems.push('The GitHub owner and repository name can only contain letters, digits, ".", "-" and "_".');
    }
    if (settings.github.apiBase.length > 0 && !/^https?:\/\//i.test(settings.github.apiBase)) {
      problems.push('The GitHub API address must start with https://.');
    }
    if (secrets.githubToken.length === 0 && settings.sync.direction !== 'pull') {
      problems.push('Enter a GitHub access token in Settings (needed to send changes).');
    }
  }
  return problems;
}

/** Things worth knowing that do not stop a sync. */
export function settingsWarnings(settings: Settings): string[] {
  const warnings: string[] = [];
  const vault = settings.vaultPath;
  const shared = SHARED_FOLDERS.map(name => DEVICE_ROOT + '/' + name);
  if (!shared.some(folder => vault === folder || vault.startsWith(folder + '/'))) {
    warnings.push(
      'The vault folder is outside the folders plugins may use (' +
        SHARED_FOLDERS.join(', ') +
        '); the device may refuse to read or write it.',
    );
  } else if (shared.indexOf(vault) !== -1) {
    warnings.push(
      'The vault folder is a whole system folder. Everything in it would be synced; a folder inside it, such as ' +
        DEFAULT_VAULT_PATH +
        ', is safer.',
    );
  }
  if (settings.remote === 'webdav' && /^http:\/\//i.test(settings.webdav.url)) {
    const host = hostOf(settings.webdav.url);
    if (!isPrivateHost(host)) {
      warnings.push(
        'This WebDAV address is not encrypted (http). Over the internet your password and notes can be read by others; use https.',
      );
    }
  }
  if (settings.remote === 'github' && /^http:\/\//i.test(settings.github.apiBase)) {
    warnings.push('The GitHub API address is not encrypted (http); your token can be read by others.');
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Building the pieces a sync needs
// ---------------------------------------------------------------------------

/** The remote copy of the vault for these settings, or null when none is chosen. */
export function createRemote(settings: Settings, secrets: Secrets, http: HttpClient): RemoteStore | null {
  if (settings.remote === 'webdav') {
    return new WebDavRemote(http, {
      url: settings.webdav.url,
      username: settings.webdav.username,
      password: secrets.webdavPassword,
      trash: settings.webdav.trash,
    });
  }
  if (settings.remote === 'github') {
    return new GitHubRemote(http, {
      owner: settings.github.owner,
      repo: settings.github.repo,
      branch: settings.github.branch,
      subdir: settings.github.subdir,
      token: secrets.githubToken,
      apiBase: settings.github.apiBase,
    });
  }
  return null;
}

/**
 * Which files sync. Whatever the plugin itself writes - exported notebooks,
 * the capture inbox - always syncs, even when the user limits sync to some
 * folders, otherwise it would never reach Obsidian.
 */
export function createFilter(settings: Settings): PathFilter {
  const own = [settings.export.folder, settings.export.attachments, settings.answers.folder];
  if (settings.capture.target === 'daily' || settings.answers.save === 'daily') {
    own.push(settings.capture.dailyFolder);
  }
  if (settings.capture.target === 'inbox') {
    own.push(captureTargetPath(settings.capture, new Date()));
  }
  return new PathFilter(
    settings.sync.filters,
    own.filter(path => path.length > 0),
  );
}

export function maxFileSizeBytes(settings: Settings): number {
  return Math.round(settings.sync.maxFileSizeMb * 1024 * 1024);
}

/** One line describing where the vault lives, without secrets. */
export function describeRemote(settings: Settings): string {
  if (settings.remote === 'webdav') {
    const url = settings.webdav.url.replace(/^https?:\/\//i, '').replace(/^[^/@]*@/, '');
    return url.length > 0 ? 'WebDAV \u00b7 ' + url : 'WebDAV (no address yet)';
  }
  if (settings.remote === 'github') {
    const g = settings.github;
    if (g.owner.length === 0 || g.repo.length === 0) {
      return 'GitHub (no repository yet)';
    }
    return (
      'GitHub \u00b7 ' +
      g.owner +
      '/' +
      g.repo +
      (g.branch ? ' (' + g.branch + ')' : '') +
      (g.subdir ? ' /' + g.subdir : '')
    );
  }
  return 'Not set up';
}
