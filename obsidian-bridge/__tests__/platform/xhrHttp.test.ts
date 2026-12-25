/**
 * The HTTP client the plugin uses on the device, run against a stand-in for
 * React Native's XMLHttpRequest that behaves the way the real one does on
 * Android (see Libraries/Network/XMLHttpRequest_old.js in react-native):
 *
 * - when a request fails, the system's description of the failure is put
 *   where the answer text would be, but only for text requests; reading
 *   `responseText` of a binary request throws;
 * - a request that runs out of time is reported through `onerror` with the
 *   text "timeout", not through `ontimeout`;
 * - `responseURL` is the address that answered after any redirects.
 */

import {base64FromText, textFromBase64} from '../../src/core/bytes';
import {XhrHttpClient, explainFailure, parseHeaderLines} from '../../src/platform/xhrHttp';

type Outcome =
  | {kind: 'load'; status: number; body?: string | ArrayBuffer; headers?: string; url?: string}
  | {kind: 'error'; reason: string}
  | {kind: 'abort'};

class FakeXhr {
  static sent: FakeXhr[] = [];
  static outcome: Outcome = {kind: 'load', status: 200, body: ''};

  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = undefined;
  responseType = '';
  timeout = 0;
  withCredentials = true;
  status = 0;
  response: unknown = '';
  responseURL: string | undefined = undefined;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private text = '';
  private allHeaders = '';

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  get responseText(): string {
    if (this.responseType !== '' && this.responseType !== 'text') {
      throw new Error("The 'responseText' property is only available if 'responseType' is set to '' or 'text'");
    }
    return this.text;
  }

  getAllResponseHeaders(): string {
    return this.allHeaders;
  }

  send(body?: unknown): void {
    this.body = body;
    FakeXhr.sent.push(this);
    const outcome = FakeXhr.outcome;
    Promise.resolve().then(() => {
      if (outcome.kind === 'load') {
        this.status = outcome.status;
        this.allHeaders = outcome.headers ?? '';
        this.responseURL = outcome.url;
        if (this.responseType === 'arraybuffer') {
          this.response = outcome.body ?? new ArrayBuffer(0);
        } else {
          this.text = typeof outcome.body === 'string' ? outcome.body : '';
          this.response = this.text;
        }
        this.onload?.();
      } else if (outcome.kind === 'error') {
        if (this.responseType === '' || this.responseType === 'text') {
          this.text = outcome.reason;
        }
        this.onerror?.();
      } else {
        this.onabort?.();
      }
    });
  }
}

const realXhr = (globalThis as {XMLHttpRequest?: unknown}).XMLHttpRequest;

beforeEach(() => {
  FakeXhr.sent = [];
  FakeXhr.outcome = {kind: 'load', status: 200, body: ''};
  (globalThis as {XMLHttpRequest?: unknown}).XMLHttpRequest = FakeXhr;
});

afterAll(() => {
  (globalThis as {XMLHttpRequest?: unknown}).XMLHttpRequest = realXhr;
});

const client = new XhrHttpClient();

describe('the HTTP client on the device', () => {
  it('never lets the system cache answer for the server, and keeps nothing in that cache', async () => {
    await client.request({method: 'GET', url: 'http://192.168.1.10:8080/Note.md', responseType: 'base64'});
    await client.request({method: 'PROPFIND', url: 'http://192.168.1.10:8080/', text: '<x/>'});
    await client.request({method: 'PUT', url: 'http://192.168.1.10:8080/Note.md', base64: base64FromText('hi')});
    expect(FakeXhr.sent).toHaveLength(3);
    for (const xhr of FakeXhr.sent) {
      expect([xhr.method, xhr.headers['Cache-Control'], xhr.headers.Pragma]).toEqual([
        xhr.method,
        'no-cache, no-store',
        'no-cache',
      ]);
      expect(xhr.withCredentials).toBe(false);
    }
    // A caller that has its own idea about caching keeps it.
    await client.request({method: 'GET', url: 'http://h/x', headers: {'cache-control': 'max-age=0'}});
    expect(FakeXhr.sent[3].headers).toEqual({'cache-control': 'max-age=0'});
  });

  it('sends text and binary bodies with a content type, and nothing for an empty request', async () => {
    await client.request({method: 'PROPFIND', url: 'http://h/', text: '<x/>'});
    await client.request({method: 'PUT', url: 'http://h/a', base64: base64FromText('héllo')});
    await client.request({method: 'PUT', url: 'http://h/a', base64: '', headers: {'content-type': 'text/markdown'}});
    await client.request({method: 'DELETE', url: 'http://h/a'});
    const [text, binary, typed, none] = FakeXhr.sent;
    expect([text.body, text.headers['Content-Type']]).toEqual(['<x/>', 'text/plain; charset=utf-8']);
    expect(Array.from(binary.body as Uint8Array)).toEqual(Array.from(Buffer.from('héllo', 'utf8')));
    expect(binary.headers['Content-Type']).toBe('application/octet-stream');
    expect((typed.body as Uint8Array).length).toBe(0);
    expect([typed.headers['content-type'], typed.headers['Content-Type']]).toEqual(['text/markdown', undefined]);
    expect([none.body, none.headers['Content-Type']]).toEqual([undefined, undefined]);
  });

  it('returns text, binary content, headers and the address that answered', async () => {
    FakeXhr.outcome = {
      kind: 'load',
      status: 207,
      body: '<multistatus/>',
      headers: 'Content-Type: application/xml\r\nETag: "abc"\r\nX-Two: a\r\nx-two: b\r\n',
      url: 'http://h/dav/',
    };
    expect(await client.request({method: 'PROPFIND', url: 'http://h/dav'})).toEqual({
      status: 207,
      headers: {'content-type': 'application/xml', etag: '"abc"', 'x-two': 'a, b'},
      text: '<multistatus/>',
      base64: '',
      url: 'http://h/dav/',
    });

    const bytes = Buffer.from('binary ✓', 'utf8');
    FakeXhr.outcome = {
      kind: 'load',
      status: 200,
      body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    };
    const binary = await client.request({method: 'GET', url: 'http://h/a.png', responseType: 'base64'});
    expect(textFromBase64(binary.base64)).toBe('binary ✓');
    expect(binary.text).toBe('');
    // No address reported: none is made up.
    expect('url' in binary).toBe(false);

    // An empty answer (204) is not a failure.
    FakeXhr.outcome = {kind: 'load', status: 204};
    expect(await client.request({method: 'DELETE', url: 'http://h/a'})).toMatchObject({status: 204, text: ''});
    expect(await client.request({method: 'GET', url: 'http://h/a', responseType: 'base64'})).toMatchObject({
      status: 204,
      base64: '',
    });
  });

  it('says why no answer came, in words a person can act on', async () => {
    const failure = async (reason: string, responseType: 'text' | 'base64' = 'text') => {
      FakeXhr.outcome = {kind: 'error', reason};
      return client.request({method: 'GET', url: 'http://me:secret@192.168.1.10:8080/dav/', responseType}).then(
        () => 'no error',
        error => [error.code, error.message],
      );
    };
    expect(await failure('CLEARTEXT communication to 192.168.1.10 not permitted by network security policy')).toEqual([
      'network',
      'This device does not allow unencrypted connections (http://) to 192.168.1.10:8080. Use an https:// address.',
    ]);
    expect(await failure('Unable to resolve host "nas.local": No address associated with hostname')).toEqual([
      'network',
      'The name 192.168.1.10:8080 was not found. Check the address and the Wi-Fi; for a computer at home, use its IP address.',
    ]);
    expect(
      await failure('java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.'),
    ).toEqual([
      'network',
      'The secure connection to 192.168.1.10:8080 failed: its certificate is not trusted by this device.',
    ]);
    expect(await failure('Failed to connect to /192.168.1.10:8080')).toEqual([
      'network',
      'Could not reach 192.168.1.10:8080. Is the server running, and is this device on the same network?',
    ]);
    expect(await failure('unexpected end of stream')).toEqual([
      'network',
      'No connection to 192.168.1.10:8080 (unexpected end of stream)',
    ]);
    // Android reports a request that ran out of time as an error called "timeout".
    expect(await failure('timeout')).toEqual(['network', '192.168.1.10:8080 took too long to answer']);
    // Nothing is known about a failed download (asking would throw), and that is fine.
    expect(await failure('Failed to connect to /192.168.1.10:8080', 'base64')).toEqual([
      'network',
      'No connection to 192.168.1.10:8080',
    ]);
    // The sign-in details in an address never reach a message.
    expect(explainFailure('host', '')).toBe('No connection to host');
  });

  it('reports an interrupted request and a request that cannot even be sent', async () => {
    FakeXhr.outcome = {kind: 'abort'};
    await expect(client.request({method: 'GET', url: 'https://cloud.example.com/x'})).rejects.toMatchObject({
      code: 'network',
      message: 'The connection to cloud.example.com was interrupted',
    });
    (globalThis as {XMLHttpRequest?: unknown}).XMLHttpRequest = class extends FakeXhr {
      open(): void {
        throw new Error('Invalid URL');
      }
    };
    await expect(client.request({method: 'GET', url: 'https://cloud.example.com/x'})).rejects.toMatchObject({
      code: 'network',
      message: 'Could not contact cloud.example.com',
    });
  });

  it('reads header lines', () => {
    expect(parseHeaderLines('A: 1\r\nb:2\nBroken line\n: no name\nA: 3')).toEqual({a: '1, 3', b: '2'});
    expect(parseHeaderLines(null)).toEqual({});
  });
});
