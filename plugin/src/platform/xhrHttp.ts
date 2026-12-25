/**
 * HTTP for the sync remotes, on top of XMLHttpRequest. It is used instead of
 * fetch because WebDAV needs methods such as PROPFIND and MOVE, and binary
 * bodies in both directions, which XMLHttpRequest handles on React Native
 * with nothing but the built-in networking.
 *
 * Three things about React Native's networking on Android shape this file
 * (all read from its source, `NetworkingModule` and `OkHttpClientProvider`):
 *
 * - It keeps a 10 MB cache of answers on disk and serves a file from it
 *   without asking the server, for a tenth of the file's age when the server
 *   names no lifetime. A note changed in the vault would then arrive in its
 *   old state. Every request therefore says not to use or fill the cache.
 * - A request that runs out of time is reported as a plain error, not as a
 *   timeout, so the two are told apart here.
 * - It follows redirects by itself. The address that answered is passed on,
 *   so a caller can notice (see `redirectedTo`).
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

/**
 * Says why no answer came, from the system's own description of the failure.
 * There is no console on the device, so this text is all there is to go on.
 */
export function explainFailure(host: string, reason: string): string {
  const detail = reason.replace(/\s+/g, ' ').trim();
  if (/cleartext/i.test(detail)) {
    return 'This device does not allow unencrypted connections (http://) to ' + host + '. Use an https:// address.';
  }
  if (/unable to resolve host|no address associated|unknownhost/i.test(detail)) {
    return (
      'The name ' +
      host +
      ' was not found. Check the address and the Wi-Fi; for a computer at home, use its IP address.'
    );
  }
  if (/certpath|trust anchor|certificate|sslhandshake|ssl handshake/i.test(detail)) {
    return 'The secure connection to ' + host + ' failed: its certificate is not trusted by this device.';
  }
  if (/refused|failed to connect|unreachable|no route/i.test(detail)) {
    return 'Could not reach ' + host + '. Is the server running, and is this device on the same network?';
  }
  return 'No connection to ' + host + (detail.length > 0 ? ' (' + detail.slice(0, 160) + ')' : '');
}

export class XhrHttpClient implements HttpClient {
  request(request: HttpRequest): Promise<HttpResponse> {
    return new Promise((resolve, reject) => {
      const host = hostOf(request.url);
      const timeoutMs = request.timeoutMs ?? 60000;
      const started = Date.now();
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
        xhr.timeout = timeoutMs;
        // No cookies: every request carries its own sign-in details.
        xhr.withCredentials = false;
        let hasContentType = false;
        let hasCacheControl = false;
        const headers = request.headers ?? {};
        for (const name of Object.keys(headers)) {
          xhr.setRequestHeader(name, headers[name]);
          const lower = name.toLowerCase();
          if (lower === 'content-type') {
            hasContentType = true;
          } else if (lower === 'cache-control') {
            hasCacheControl = true;
          }
        }
        if (!hasCacheControl) {
          // Always ask the server, and keep no copy of the vault in a cache.
          xhr.setRequestHeader('Cache-Control', 'no-cache, no-store');
          xhr.setRequestHeader('Pragma', 'no-cache');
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
            const response: HttpResponse = {
              status: xhr.status,
              headers: parseHeaderLines(xhr.getAllResponseHeaders()),
              text,
              base64,
            };
            if (typeof xhr.responseURL === 'string' && xhr.responseURL.length > 0) {
              response.url = xhr.responseURL;
            }
            resolve(response);
          } catch (error) {
            reject(new SyncError('network', 'The answer from ' + host + ' could not be read'));
          }
        };
        xhr.onerror = () => {
          // For text requests React Native leaves the system's description of
          // the failure where the answer would have been. (Asking for it on a
          // binary request throws.)
          let reason = '';
          if (!binary) {
            try {
              reason = typeof xhr.responseText === 'string' ? xhr.responseText : '';
            } catch {
              reason = '';
            }
          }
          if (/^\s*timeout\s*$/i.test(reason) || Date.now() - started >= timeoutMs) {
            fail(host + ' took too long to answer');
          } else {
            fail(explainFailure(host, reason));
          }
        };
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
