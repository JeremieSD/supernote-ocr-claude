/**
 * A vault folder reachable over WebDAV: Nextcloud, a NAS, or the vault folder
 * on a computer served with `rclone serve webdav`.
 *
 * Only the universally supported parts of the protocol are used: PROPFIND
 * with Depth 0/1, GET, PUT, MKCOL, MOVE and DELETE.
 */

import {base64ByteLength} from '../bytes';
import {TRASH_DIR} from '../filters';
import {dirname, encodeRelForUrl, fileStamp, joinRel, splitPath} from '../paths';
import {
  SyncError,
  type RemoteCapabilities,
  type RemoteCheck,
  type RemoteCommitResult,
  type RemoteFile,
  type RemoteListOptions,
  type RemoteStore,
} from '../sync/types';
import {
  basicAuth,
  escapePath,
  httpError,
  parseUrl,
  redirectedTo,
  safeDecode,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
} from './http';
import {child, children, findFirst, parseXml, type XmlNode} from './xml';

export interface WebDavConfig {
  /** Address of the vault folder, e.g. https://cloud.example.com/remote.php/dav/files/me/Vault */
  url: string;
  username: string;
  password: string;
  /** Move deleted files to `.trash` on the server instead of deleting them. */
  trash: boolean;
}

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop>' +
  '<d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/>' +
  '</d:prop></d:propfind>';

const SERVICE = 'The WebDAV server';
const LIST_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 60000;
const TRANSFER_TIMEOUT_MS = 300000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Parses an HTTP date such as "Thu, 24 Dec 2026 02:41:09 GMT". */
export function parseHttpDate(text: string): number | undefined {
  const match = /(\d{1,2})[ -]([A-Za-z]{3})[ -](\d{4})\s+(\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (match) {
    const month = MONTHS.indexOf(match[2].toLowerCase());
    if (month !== -1) {
      return Date.UTC(+match[3], month, +match[1], +match[4], +match[5], +match[6]);
    }
  }
  const parsed = Date.parse(text);
  return isNaN(parsed) ? undefined : parsed;
}

interface DavEntry {
  /** Decoded path segments of the entry's address on the server. */
  segments: string[];
  isDir: boolean;
  size: number;
  mtimeMs?: number;
  etag: string;
}

function hrefSegments(href: string): string[] {
  const parsed = parseUrl(href);
  const path = parsed ? parsed.path : href.split(/[?#]/)[0];
  return splitPath(path).map(safeDecode);
}

function parseMultistatus(xml: string): DavEntry[] {
  const root = parseXml(xml);
  const multistatus = findFirst(root, 'multistatus');
  if (!multistatus) {
    throw new SyncError('http', SERVICE + ' sent an answer that is not a WebDAV listing');
  }
  const entries: DavEntry[] = [];
  for (const response of children(multistatus, 'response')) {
    const href = child(response, 'href');
    if (!href) {
      continue;
    }
    let prop: XmlNode | undefined;
    for (const propstat of children(response, 'propstat')) {
      const status = child(propstat, 'status');
      if (!status || /\s2\d\d(\s|$)/.test(status.text)) {
        prop = child(propstat, 'prop');
        if (prop) {
          break;
        }
      }
    }
    if (!prop) {
      continue;
    }
    const resourceType = child(prop, 'resourcetype');
    const isDir = resourceType ? child(resourceType, 'collection') !== undefined : false;
    const length = child(prop, 'getcontentlength');
    const modified = child(prop, 'getlastmodified');
    const etag = child(prop, 'getetag');
    // -1: the server does not say how large the file is.
    const size = length ? parseInt(length.text.trim(), 10) : -1;
    entries.push({
      segments: hrefSegments(href.text.trim()),
      isDir,
      size: isNaN(size) || size < 0 ? -1 : size,
      mtimeMs: modified ? parseHttpDate(modified.text.trim()) : undefined,
      etag: etag ? etag.text.trim() : '',
    });
  }
  return entries;
}

function startsWithSegments(full: string[], prefix: string[], foldCase: boolean): boolean {
  if (full.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    const a = foldCase ? full[i].toLowerCase() : full[i];
    const b = foldCase ? prefix[i].toLowerCase() : prefix[i];
    if (a !== b) {
      return false;
    }
  }
  return true;
}

export class WebDavRemote implements RemoteStore {
  readonly id: string;
  readonly label: string;
  readonly caps: RemoteCapabilities = {
    gitBlobRevs: false,
    batched: false,
    downloadConcurrency: 3,
    uploadConcurrency: 2,
  };

  private readonly baseUrl: string;
  private readonly origin: string;
  private readonly headers: Record<string, string>;
  /**
   * Path segments of the vault folder as the server reports them. Usually
   * the path of the configured address, but some servers answer with a
   * different internal path, so it is learned from the first listing.
   */
  private rootSegments: string[];
  private readonly knownDirs = new Set<string>(['']);

  constructor(
    private readonly http: HttpClient,
    private readonly config: WebDavConfig,
    private readonly now: () => Date = () => new Date(),
  ) {
    const parsed = parseUrl(config.url);
    if (!parsed) {
      throw new SyncError('config', 'The WebDAV address must start with http:// or https://');
    }
    const path = escapePath(parsed.path.replace(/\/+$/, ''));
    this.origin = parsed.origin;
    this.baseUrl = parsed.origin + path + '/';
    this.rootSegments = splitPath(path).map(safeDecode);
    this.id = 'webdav:' + this.baseUrl;
    this.label = this.baseUrl.replace(/^https?:\/\//i, '').replace(/^[^/@]*@/, '');
    this.headers = {};
    if (config.username.length > 0) {
      this.headers.Authorization = basicAuth(config.username, config.password);
    }
  }

  private urlFor(rel: string, isDir = false): string {
    const encoded = encodeRelForUrl(rel);
    if (encoded.length === 0) {
      return this.baseUrl;
    }
    return this.baseUrl + encoded + (isDir ? '/' : '');
  }

  /**
   * Sends a request that changes something on the server. If the server
   * redirected it, the answer is not trusted: on the way to the new address
   * most clients (Android's among them) turn PUT, DELETE, MKCOL and MOVE
   * into a plain GET, which "succeeds" without having changed anything.
   */
  private async change(request: HttpRequest): Promise<HttpResponse> {
    const response = await this.http.request(request);
    const moved = redirectedTo(request.url, response.url);
    if (moved !== null) {
      throw new SyncError(
        'config',
        SERVICE +
          ' redirects to ' +
          moved +
          '. Nothing was changed. Enter the address it redirects to in the settings.',
      );
    }
    return response;
  }

  private async propfind(rel: string, depth: '0' | '1', isDir: boolean): Promise<HttpResponse> {
    return this.http.request({
      method: 'PROPFIND',
      url: this.urlFor(rel, isDir),
      headers: {
        ...this.headers,
        Depth: depth,
        'Content-Type': 'application/xml; charset=utf-8',
        Accept: 'application/xml, text/xml',
      },
      text: PROPFIND_BODY,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  }

  async check(): Promise<RemoteCheck> {
    try {
      const url = this.urlFor('', true);
      const response = await this.propfind('', '0', true);
      if (response.status === 207) {
        // Reading follows a redirect, but writing does not survive one.
        const moved = redirectedTo(url, response.url);
        if (moved !== null) {
          return {
            ok: false,
            message: 'The server redirects this address to ' + moved + '. Enter that address instead.',
          };
        }
        return {ok: true, message: 'Connected to ' + this.label};
      }
      if (response.status === 401 || response.status === 403) {
        return {ok: false, message: 'The server rejected the user name or password'};
      }
      if (response.status === 404) {
        return {ok: false, message: 'The folder does not exist on the server'};
      }
      if (response.status === 405 || response.status === 501) {
        return {ok: false, message: 'This address does not speak WebDAV'};
      }
      return {ok: false, message: 'The server answered ' + response.status};
    } catch (error) {
      return {ok: false, message: error instanceof Error ? error.message : 'Connection failed'};
    }
  }

  /** Vault-relative path of a listed entry, or null if it lies outside the vault folder. */
  private relOf(entry: DavEntry): string | null {
    if (startsWithSegments(entry.segments, this.rootSegments, false)) {
      return entry.segments.slice(this.rootSegments.length).join('/');
    }
    if (startsWithSegments(entry.segments, this.rootSegments, true)) {
      return entry.segments.slice(this.rootSegments.length).join('/');
    }
    return null;
  }

  private toRemoteFile(rel: string, entry: DavEntry): RemoteFile {
    const rev = entry.etag.length > 0 ? entry.etag : (entry.mtimeMs ?? 0) + '-' + entry.size;
    const file: RemoteFile = {path: rel, size: entry.size, rev};
    if (entry.mtimeMs !== undefined) {
      file.mtimeMs = entry.mtimeMs;
    }
    return file;
  }

  async list(options: RemoteListOptions = {}): Promise<RemoteFile[]> {
    const files: RemoteFile[] = [];
    this.knownDirs.clear();
    this.knownDirs.add('');

    // The vault folder itself first: learn how the server names it.
    const rootResponse = await this.propfind('', '1', true);
    if (rootResponse.status !== 207) {
      const error = httpError(rootResponse.status, 'the vault folder', SERVICE);
      throw new SyncError(error.code, error.message, {fatal: true, status: rootResponse.status});
    }
    const rootEntries = parseMultistatus(rootResponse.text);
    const self = rootEntries.filter(e => e.isDir).sort((a, b) => a.segments.length - b.segments.length)[0];
    if (self && !startsWithSegments(self.segments, this.rootSegments, true)) {
      this.rootSegments = self.segments;
    }

    let queue: string[] = [];
    const take = (dir: string, entries: DavEntry[]) => {
      for (const entry of entries) {
        const rel = this.relOf(entry);
        if (rel === null) {
          throw new SyncError('http', SERVICE + ' listed a file outside the vault folder', {
            fatal: true,
          });
        }
        if (rel === dir) {
          continue; // the folder itself
        }
        if (entry.isDir) {
          if (!options.mayContain || options.mayContain(rel)) {
            this.knownDirs.add(rel);
            queue.push(rel);
          }
        } else {
          files.push(this.toRemoteFile(rel, entry));
        }
      }
    };
    take('', rootEntries);

    while (queue.length > 0) {
      const batch = queue;
      queue = [];
      let next = 0;
      const lanes: Promise<void>[] = [];
      const lane = async () => {
        for (;;) {
          const index = next++;
          if (index >= batch.length) {
            return;
          }
          const dir = batch[index];
          const response = await this.propfind(dir, '1', true);
          if (response.status === 404) {
            continue; // removed while listing
          }
          if (response.status !== 207) {
            const error = httpError(response.status, 'folder "' + dir + '"', SERVICE);
            throw new SyncError(error.code, error.message, {fatal: true, status: response.status});
          }
          take(dir, parseMultistatus(response.text));
        }
      };
      for (let i = 0; i < Math.min(LIST_CONCURRENCY, batch.length); i++) {
        lanes.push(lane());
      }
      await Promise.all(lanes);
    }
    return files;
  }

  async download(file: RemoteFile): Promise<string> {
    const response = await this.http.request({
      method: 'GET',
      url: this.urlFor(file.path),
      headers: this.headers,
      responseType: 'base64',
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
    if (response.status !== 200) {
      throw httpError(response.status, file.path, SERVICE);
    }
    return response.base64;
  }

  private async ensureDir(dir: string): Promise<void> {
    if (this.knownDirs.has(dir)) {
      return;
    }
    const parts = splitPath(dir);
    let current = '';
    for (const part of parts) {
      current = joinRel(current, part);
      if (this.knownDirs.has(current)) {
        continue;
      }
      const response = await this.change({
        method: 'MKCOL',
        url: this.urlFor(current, true),
        headers: this.headers,
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      // 201 created; 405 (and on some servers 301 or 409) means it already exists.
      if (response.status !== 201 && response.status !== 405 && response.status !== 200) {
        if (response.status === 409 || response.status === 301) {
          const probe = await this.propfind(current, '0', true);
          if (probe.status === 207) {
            this.knownDirs.add(current);
            continue;
          }
        }
        throw httpError(response.status, 'folder "' + current + '"', SERVICE);
      }
      this.knownDirs.add(current);
    }
  }

  /** What the server has at a path right now, or null if there is no file. */
  private async statFile(path: string): Promise<RemoteFile | null> {
    const response = await this.propfind(path, '0', false);
    if (response.status === 404) {
      return null;
    }
    if (response.status !== 207) {
      throw httpError(response.status, path, SERVICE);
    }
    const entry = parseMultistatus(response.text).filter(e => !e.isDir)[0];
    return entry ? this.toRemoteFile(path, entry) : null;
  }

  /**
   * Makes sure a file is still the one that was listed before it is
   * overwritten or removed, so an edit made in the vault while the sync was
   * running is never lost. Returns false if the file is gone.
   */
  private async stillAsListed(listed: RemoteFile): Promise<boolean> {
    const current = await this.statFile(listed.path);
    if (!current) {
      return false;
    }
    if (current.rev !== listed.rev) {
      throw new SyncError('stale', '"' + listed.path + '" changed in the vault during the sync');
    }
    return true;
  }

  async upload(path: string, base64: string, info: {mtimeMs?: number; previous?: RemoteFile}): Promise<RemoteFile> {
    if (info.previous) {
      await this.stillAsListed(info.previous);
    }
    await this.ensureDir(dirname(path));
    const headers: Record<string, string> = {
      ...this.headers,
      'Content-Type': 'application/octet-stream',
    };
    if (info.mtimeMs !== undefined && info.mtimeMs > 0) {
      // Understood by Nextcloud, ownCloud and rclone; ignored elsewhere.
      headers['X-OC-Mtime'] = String(Math.floor(info.mtimeMs / 1000));
    }
    const response = await this.change({
      method: 'PUT',
      url: this.urlFor(path),
      headers,
      base64,
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
    if (response.status !== 200 && response.status !== 201 && response.status !== 204) {
      throw httpError(response.status, path, SERVICE);
    }
    // Ask the server what it now has: the revision returned by PUT is not
    // reliable across servers, and some do not return one at all.
    const stored = await this.statFile(path);
    if (!stored) {
      throw new SyncError('http', SERVICE + ' did not report "' + path + '" after it was written');
    }
    if (stored.size >= 0 && stored.size !== base64ByteLength(base64)) {
      throw new SyncError('http', SERVICE + ' did not store "' + path + '" completely');
    }
    return stored;
  }

  async remove(file: RemoteFile): Promise<void> {
    if (!(await this.stillAsListed(file))) {
      return; // already gone
    }
    if (this.config.trash) {
      await this.moveToTrash(file.path);
      return;
    }
    const response = await this.change({
      method: 'DELETE',
      url: this.urlFor(file.path),
      headers: this.headers,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    if (response.status !== 200 && response.status !== 204 && response.status !== 404) {
      throw httpError(response.status, file.path, SERVICE);
    }
  }

  private async moveToTrash(path: string): Promise<void> {
    const move = async (target: string, overwrite: boolean): Promise<number> => {
      await this.ensureDir(dirname(target));
      const response = await this.change({
        method: 'MOVE',
        url: this.urlFor(path),
        headers: {
          ...this.headers,
          Destination: this.urlFor(target),
          Overwrite: overwrite ? 'T' : 'F',
        },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      return response.status;
    };
    let status = await move(joinRel(TRASH_DIR, path), false);
    if (status === 412) {
      // Something with that name is already in the trash: keep both.
      const dot = path.lastIndexOf('.');
      const slash = path.lastIndexOf('/');
      const stamp = ' ' + fileStamp(this.now()) + ' ' + this.now().getTime();
      const renamed = dot > slash + 1 ? path.slice(0, dot) + stamp + path.slice(dot) : path + stamp;
      status = await move(joinRel(TRASH_DIR, renamed), false);
    }
    if (status === 201 || status === 204 || status === 200 || status === 404) {
      return;
    }
    throw httpError(status, path, SERVICE);
  }

  async commit(): Promise<RemoteCommitResult> {
    return {dropped: []};
  }

  /** Full address of a file, for messages. Contains no credentials. */
  describe(path: string): string {
    return this.origin + '/' + this.rootSegments.concat(splitPath(path)).join('/');
  }
}
