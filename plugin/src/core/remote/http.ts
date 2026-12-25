import {base64FromText} from '../bytes';
import {SyncError} from '../sync/types';

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  /** Text body, sent as UTF-8. */
  text?: string;
  /** Binary body, given as base64. */
  base64?: string;
  /** How the response body should be returned. Defaults to text. */
  responseType?: 'text' | 'base64';
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  /** Header names are lower-cased. */
  headers: Record<string, string>;
  /** Response body when `responseType` is text, otherwise ''. */
  text: string;
  /** Response body when `responseType` is base64, otherwise ''. */
  base64: string;
  /**
   * The address that answered in the end, where the client knows it. It
   * differs from the requested one when the server redirected the request.
   */
  url?: string;
}

/**
 * The network as the remotes see it. Implementations reject with a
 * `SyncError('network')` when no HTTP response was received at all, and
 * resolve for every HTTP status, including errors.
 */
export interface HttpClient {
  request(request: HttpRequest): Promise<HttpResponse>;
}

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function basicAuth(username: string, password: string): string {
  return 'Basic ' + base64FromText(username + ':' + password);
}

export interface ParsedUrl {
  /** scheme://host[:port] */
  origin: string;
  /** Path starting with "/", without query or fragment. */
  path: string;
}

/**
 * Minimal URL parsing; React Native's URL class implements too little to
 * rely on. The path is returned as it was written: people type addresses
 * such as "http://nas/My Vault/", and some servers answer that way too.
 */
export function parseUrl(url: string): ParsedUrl | null {
  const match = /^(https?:\/\/[^/?#\s]+)([^?#]*)/i.exec(url.trim());
  if (!match) {
    return null;
  }
  const path = match[2].length > 0 ? match[2] : '/';
  return {origin: match[1], path: path.startsWith('/') ? path : '/' + path};
}

/**
 * Escapes what may not stand as it is in the path of an address (spaces,
 * accented letters, a few symbols) and keeps what is escaped already, so
 * "/My Vault/Übung" and "/My%20Vault/%C3%9Cbung" come out the same.
 */
export function escapePath(path: string): string {
  return path.replace(/%(?![0-9A-Fa-f]{2})/g, '%25').replace(/[^\x21-\x7e]+|["<>\\^`{|}]/g, run => {
    try {
      return encodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

export function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function comparable(url: string): {origin: string | null; path: string} | null {
  const match = /^(https?):\/\/([^/?#\s]*)([^?#]*)/i.exec(url.trim());
  if (!match) {
    return null;
  }
  const scheme = match[1].toLowerCase();
  let host = match[2].slice(match[2].lastIndexOf('@') + 1).toLowerCase();
  const standardPort = scheme === 'https' ? ':443' : ':80';
  if (host.endsWith(standardPort)) {
    host = host.slice(0, -standardPort.length);
  }
  // Clients rewrite international names and IPv6 addresses in their own
  // way; those are not compared, only the path is.
  const plain = /^[a-z0-9.:-]+$/.test(host);
  return {origin: plain ? scheme + '://' + host : null, path: safeDecode(match[3].length > 0 ? match[3] : '/')};
}

/**
 * Where a request ended up, if that is not where it was sent: the address a
 * redirect led to, without any sign-in details. Null when the answer came
 * from the requested address, or when the client does not say.
 *
 * Differences in spelling only (upper and lower case in the host, the
 * standard port, how characters are escaped) are not a redirect.
 */
export function redirectedTo(requested: string, answered: string | null | undefined): string | null {
  if (typeof answered !== 'string' || answered.length === 0) {
    return null;
  }
  const from = comparable(requested);
  const to = comparable(answered);
  if (!from || !to) {
    return null;
  }
  const sameOrigin = from.origin === null || to.origin === null || from.origin === to.origin;
  if (sameOrigin && from.path === to.path) {
    return null;
  }
  return answered
    .trim()
    .replace(/^(https?:\/\/)[^/?#@]*@/i, '$1')
    .split(/[?#]/)[0];
}

/** Turns an HTTP error status into an error the user can act on. */
export function httpError(status: number, what: string, service: string): SyncError {
  if (status === 401) {
    return new SyncError('auth', service + ' rejected the sign-in details', {status, fatal: true});
  }
  if (status === 403) {
    return new SyncError('permission', service + ' refused access to ' + what, {status});
  }
  if (status === 404) {
    return new SyncError('not-found', what + ' was not found on ' + service, {status});
  }
  if (status === 423) {
    return new SyncError('http', what + ' is locked on ' + service, {status});
  }
  if (status === 507) {
    return new SyncError('storage', service + ' is out of storage space', {status, fatal: true});
  }
  if (status === 429) {
    return new SyncError('rate-limit', service + ' is limiting requests; try again later', {status});
  }
  return new SyncError('http', service + ' answered ' + status + ' for ' + what, {status});
}
