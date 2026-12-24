/**
 * HTTP for the sync remotes, on top of XMLHttpRequest. It is used instead of
 * fetch because WebDAV needs methods such as PROPFIND and MOVE, and binary
 * bodies in both directions, which XMLHttpRequest handles on React Native
 * with nothing but the built-in networking.
 */

import {base64Decode, base64Encode} from '../core/bytes';
import type {HttpClient, HttpRequest, HttpResponse} from '../core/remote/http';
import {SyncError} from '../core/sync/types';

function hostOf(url: string): string {
  const match = /^https?:\/\/([^/?#]+)/i.exec(url);
  return match ? match[1].slice(match[1].lastIndexOf('@') + 1) : 'the server';
}

/** "Name: value" lines into a map with lower-cased names. */
export function parseHeaderLines(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) {
    return out;
  }
  for (const line of raw.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) {
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      out[name] = name in out ? out[name] + ', ' + value : value;
    }
  }
  return out;
}

export class XhrHttpClient implements HttpClient {
  request(request: HttpRequest): Promise<HttpResponse> {
    return new Promise((resolve, reject) => {
      const host = hostOf(request.url);
      let settled = false;
      const fail = (message: string) => {
        if (!settled) {
          settled = true;
          reject(new SyncError('network', message));
        }
      };
      const xhr = new XMLHttpRequest();
      const binary = request.responseType === 'base64';
      try {
        xhr.open(request.method, request.url, true);
        xhr.responseType = binary ? 'arraybuffer' : 'text';
        xhr.timeout = request.timeoutMs ?? 60000;
        // No cookies: every request carries its own sign-in details.
        xhr.withCredentials = false;
        let hasContentType = false;
        const headers = request.headers ?? {};
        for (const name of Object.keys(headers)) {
          xhr.setRequestHeader(name, headers[name]);
          if (name.toLowerCase() === 'content-type') {
            hasContentType = true;
          }
        }
        const hasBody = request.base64 !== undefined || request.text !== undefined;
        if (hasBody && !hasContentType) {
          // Android refuses to send a body without a content type.
          xhr.setRequestHeader(
            'Content-Type',
            request.base64 !== undefined ? 'application/octet-stream' : 'text/plain; charset=utf-8',
          );
        }
        xhr.onload = () => {
          if (settled) {
            return;
          }
          settled = true;
          try {
            let text = '';
            let base64 = '';
            if (binary) {
              const buffer = xhr.response as ArrayBuffer | null;
              base64 = buffer ? base64Encode(new Uint8Array(buffer)) : '';
            } else {
              text = typeof xhr.responseText === 'string' ? xhr.responseText : '';
            }
            resolve({status: xhr.status, headers: parseHeaderLines(xhr.getAllResponseHeaders()), text, base64});
          } catch (error) {
            reject(new SyncError('network', 'The answer from ' + host + ' could not be read'));
          }
        };
        xhr.onerror = () => fail('No connection to ' + host);
        xhr.ontimeout = () => fail(host + ' took too long to answer');
        xhr.onabort = () => fail('The connection to ' + host + ' was interrupted');
        if (request.base64 !== undefined) {
          xhr.send(base64Decode(request.base64));
        } else if (request.text !== undefined) {
          xhr.send(request.text);
        } else {
          xhr.send();
        }
      } catch (error) {
        fail('Could not contact ' + host);
      }
    });
  }
}
