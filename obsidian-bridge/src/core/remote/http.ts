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

/** Minimal URL parsing; React Native's URL class implements too little to rely on. */
export function parseUrl(url: string): ParsedUrl | null {
  const match = /^(https?:\/\/[^/?#\s]+)([^?#\s]*)/i.exec(url.trim());
  if (!match) {
    return null;
  }
  const path = match[2].length > 0 ? match[2] : '/';
  return {origin: match[1], path: path.startsWith('/') ? path : '/' + path};
}

export function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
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
