import {spawn, spawnSync, type ChildProcess} from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import {base64FromText, textFromBase64} from '../../src/core/bytes';
import {DEFAULT_FILTERS, PathFilter} from '../../src/core/filters';
import {VaultLocalStore} from '../../src/core/fs';
import {
  basicAuth,
  escapePath,
  parseUrl,
  redirectedTo,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
} from '../../src/core/remote/http';
import {WebDavRemote, parseHttpDate} from '../../src/core/remote/webdav';
import {child, decodeEntities, findFirst, parseXml} from '../../src/core/remote/xml';
import {runSync} from '../../src/core/sync/engine';
import {MemoryStateStore} from '../../src/dev/memoryRemote';
import {DavServer, type DavServerOptions} from '../helpers/davServer';
import {NodeFs, NodeHttpClient, readTree, writeTree} from '../helpers/node';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('xml reader', () => {
  it('reads nested elements, ignoring prefixes, attributes and comments', () => {
    const root = parseXml(
      '<?xml version="1.0"?><!-- c --><D:multistatus xmlns:D="DAV:" a=">">' +
        '<D:response><D:href>/a%20b/</D:href><lp1:prop xmlns:lp1="x"><D:empty/></lp1:prop></D:response>' +
        '</D:multistatus>',
    );
    const response = findFirst(root, 'response')!;
    expect(child(response, 'href')!.text).toBe('/a%20b/');
    expect(child(child(response, 'prop')!, 'empty')).toBeDefined();
  });

  it('decodes entities and CDATA', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#233; &#x1F642; &unknown;')).toBe(
      'a & b <c> "d" é 🙂 &unknown;',
    );
    const root = parseXml('<a><![CDATA[x < y & z]]></a>');
    expect(child(root, 'a')!.text).toBe('x < y & z');
  });

  it('copes with malformed input', () => {
    expect(() => parseXml('<a><b>unclosed')).not.toThrow();
    expect(() => parseXml('</stray><a/>')).not.toThrow();
    expect(parseXml('not xml at all').children).toEqual([]);
  });
});

describe('http helpers', () => {
  it('parses HTTP dates', () => {
    expect(parseHttpDate('Thu, 24 Dec 2026 02:41:09 GMT')).toBe(Date.UTC(2026, 11, 24, 2, 41, 9));
    expect(parseHttpDate('Thursday, 24-Dec-2026 02:41:09 GMT')).toBe(Date.UTC(2026, 11, 24, 2, 41, 9));
    expect(parseHttpDate('garbage')).toBeUndefined();
  });

  it('parses URLs and builds Basic credentials', () => {
    expect(parseUrl('https://host:8443/a/b?x=1#f')).toEqual({origin: 'https://host:8443', path: '/a/b'});
    expect(parseUrl('http://192.168.1.5')).toEqual({origin: 'http://192.168.1.5', path: '/'});
    expect(parseUrl('ftp://x')).toBeNull();
    // As people type it, and as some servers answer it.
    expect(parseUrl('  http://nas:8080/My Vault/Notes  ')).toEqual({
      origin: 'http://nas:8080',
      path: '/My Vault/Notes',
    });
    expect(escapePath('/My Vault/Übung/100%/a%20b/"x"')).toBe('/My%20Vault/%C3%9Cbung/100%25/a%20b/%22x%22');
    expect(escapePath('/plain/path-1_2.3~4/')).toBe('/plain/path-1_2.3~4/');
    expect(escapePath('/日本語 ノート/😀')).toBe(
      '/' + encodeURIComponent('日本語 ノート') + '/' + encodeURIComponent('😀'),
    );
    expect(basicAuth('jérémie', 'pässword')).toBe(
      'Basic ' + Buffer.from('jérémie:pässword', 'utf8').toString('base64'),
    );
  });

  it('tells a redirect from another spelling of the same address', () => {
    const sent = 'http://NAS.local:80/My Vault/Notes/Idea%20%231%20100%25.md';
    // What an HTTP client reports back for the same address.
    expect(redirectedTo(sent, 'http://nas.local/My%20Vault/Notes/Idea%20%231%20100%25.md')).toBeNull();
    expect(redirectedTo('https://cloud.example.com:443/dav/', 'https://cloud.example.com/dav/')).toBeNull();
    expect(redirectedTo('http://me:pw@host/dav/a.md', 'http://host/dav/a.md')).toBeNull();
    expect(redirectedTo('http://host/dav/%C3%BCber.md', 'http://host/dav/%c3%bcber.md')).toBeNull();
    // Names that clients rewrite in their own way are compared by path only.
    expect(redirectedTo('http://bücher.example/dav/a.md', 'http://xn--bcher-kva.example/dav/a.md')).toBeNull();
    expect(redirectedTo('http://[FE80::1]:8080/dav/a.md', 'http://[fe80::1]:8080/dav/a.md')).toBeNull();
    expect(redirectedTo('http://host', 'http://host/')).toBeNull();
    expect(redirectedTo('http://host/dav/a%7Eb%28c%29%2B.md', 'http://host/dav/a~b(c)+.md')).toBeNull();
    // A client that does not say where the answer came from.
    expect(redirectedTo(sent, undefined)).toBeNull();
    expect(redirectedTo(sent, '')).toBeNull();

    expect(redirectedTo('http://host/dav/a.md', 'https://host/dav/a.md')).toBe('https://host/dav/a.md');
    expect(redirectedTo('http://host/dav', 'http://host/dav/')).toBe('http://host/dav/');
    expect(redirectedTo('http://host/webdav/a.md', 'http://host/remote.php/dav/files/me/a.md?x=1')).toBe(
      'http://host/remote.php/dav/files/me/a.md',
    );
    expect(redirectedTo('http://host:8080/a.md', 'http://host:9090/a.md')).toBe('http://host:9090/a.md');
    expect(redirectedTo('http://host/a.md', 'http://me:pw@other/a.md')).toBe('http://other/a.md');
  });
});

/**
 * An HTTP client that deals with redirects the way Android's does (OkHttp,
 * which React Native uses): it follows them without telling, and on the way
 * turns every method except GET and PROPFIND into a GET without a body.
 */
class RedirectFollowingClient implements HttpClient {
  private readonly inner = new NodeHttpClient();

  constructor(private readonly from: string, private readonly to: string) {}

  async request(request: HttpRequest): Promise<HttpResponse> {
    if (!request.url.startsWith(this.from)) {
      return this.inner.request(request);
    }
    const url = this.to + request.url.slice(this.from.length);
    const keeps = request.method === 'GET' || request.method === 'PROPFIND';
    const followed: HttpRequest = keeps
      ? {...request, url}
      : {method: 'GET', url, headers: request.headers, responseType: request.responseType};
    return {...(await this.inner.request(followed)), url};
  }
}

const VARIANTS: Array<[string, Partial<DavServerOptions> & {typed?: boolean}]> = [
  ['a plain server', {}],
  ['a server with a password', {username: 'me', password: 'sécret pass'}],
  ['a server that answers absolute addresses in lower-case tags', {absoluteHrefs: true, nsPrefix: 'd'}],
  ['a server without ETags', {noEtags: true}],
  ['a server that reports a different internal path', {hrefPrefix: '/internal/files/me/Vault'}],
  ['a vault in a folder with spaces', {mount: '/remote.php/dav/files/me/My Vault'}],
  ['an address typed with spaces and accents as they are', {mount: '/dav/My Vault/Übung 100%', typed: true}],
];

describe.each(VARIANTS)('WebDavRemote against %s', (_name, variant) => {
  let root: string;
  let server: DavServer;
  let http: NodeHttpClient;
  let remote: WebDavRemote;

  beforeEach(async () => {
    root = tempDir('dav-root-');
    const {typed, ...options} = variant;
    server = new DavServer({root, ...options});
    await server.start();
    http = new NodeHttpClient();
    // Usually the address is written with its escapes; "typed" leaves it as a
    // person would enter it on the device.
    const url = typed
      ? server.url
      : server.url
          .split('/')
          .map((part, i) => (i < 3 ? part : encodeURIComponent(part)))
          .join('/');
    remote = new WebDavRemote(http, {
      url,
      username: variant.username ?? '',
      password: variant.password ?? '',
      trash: true,
    });
  });

  afterEach(async () => {
    await server.stop();
    fs.rmSync(root, {recursive: true, force: true});
  });

  it('connects', async () => {
    expect(await remote.check()).toMatchObject({ok: true});
  });

  it('lists a nested vault with awkward names', async () => {
    writeTree(root, {
      'Welcome.md': 'hi',
      'Projects/Plan & Budget #1.md': 'plan',
      'Projects/Deep/Deeper/note.md': 'deep',
      'Ünïcödé/日本語 ノート.md': 'unicode',
      'percent%20literal.md': 'tricky',
      'empty.md': '',
    });
    fs.mkdirSync(path.join(root, 'EmptyFolder'));
    const files = await remote.list();
    expect(files.map(f => f.path).sort()).toEqual(
      [
        'Welcome.md',
        'Projects/Plan & Budget #1.md',
        'Projects/Deep/Deeper/note.md',
        'Ünïcödé/日本語 ノート.md',
        'percent%20literal.md',
        'empty.md',
      ].sort(),
    );
    const plan = files.find(f => f.path === 'Projects/Plan & Budget #1.md')!;
    expect(plan.size).toBe(4);
    expect(plan.rev.length).toBeGreaterThan(0);
    expect(typeof plan.mtimeMs).toBe('number');
  });

  it('does not even list folders the filter excludes', async () => {
    writeTree(root, {
      'Note.md': 'n',
      '.obsidian/plugins/big/main.js': 'x',
      '.git/objects/aa/bb': 'x',
      '.trash/old.md': 'x',
    });
    const filter = new PathFilter(DEFAULT_FILTERS);
    const files = await remote.list({mayContain: dir => filter.mayContain(dir)});
    expect(files.map(f => f.path)).toEqual(['Note.md']);
    expect(server.requests.some(r => r.includes('.obsidian') || r.includes('.git'))).toBe(false);
  });

  it('round-trips binary content exactly', async () => {
    const bytes = Buffer.from(Array.from({length: 5000}, (_, i) => (i * 31 + 7) % 256));
    const uploaded = await remote.upload('Attachments/img/pic.png', bytes.toString('base64'), {});
    expect(fs.readFileSync(path.join(root, 'Attachments/img/pic.png')).equals(bytes)).toBe(true);
    expect(uploaded.size).toBe(5000);
    const downloaded = await remote.download(uploaded);
    expect(Buffer.from(downloaded, 'base64').equals(bytes)).toBe(true);
  });

  it('uploads into new folders, keeps the file time, and reports a stable revision', async () => {
    const when = Date.UTC(2025, 5, 15, 10, 30, 0);
    const file = await remote.upload('New/Sub/note.md', base64FromText('hello'), {mtimeMs: when});
    expect(file.path).toBe('New/Sub/note.md');
    expect(fs.statSync(path.join(root, 'New/Sub/note.md')).mtimeMs).toBe(when);
    const listed = (await remote.list()).find(f => f.path === 'New/Sub/note.md')!;
    expect(listed.rev).toBe(file.rev);
    expect(listed.mtimeMs).toBe(when);
  });

  it('gives a file a new revision when its content changes', async () => {
    const first = await remote.upload('a.md', base64FromText('one'), {mtimeMs: Date.UTC(2025, 0, 1)});
    const second = await remote.upload('a.md', base64FromText('two!'), {
      mtimeMs: Date.UTC(2025, 0, 2),
      previous: first,
    });
    expect(second.rev).not.toBe(first.rev);
    expect(textFromBase64(await remote.download(second))).toBe('two!');
  });

  it('handles empty files', async () => {
    const file = await remote.upload('empty.md', '', {});
    expect(file.size).toBe(0);
    expect(await remote.download(file)).toBe('');
  });

  it('moves deleted files to .trash on the server', async () => {
    writeTree(root, {'Folder/gone.md': 'bye', 'Folder/also.md': 'bye2'});
    const files = await remote.list();
    await remote.remove(files.find(f => f.path === 'Folder/gone.md')!);
    expect(fs.existsSync(path.join(root, 'Folder/gone.md'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.trash/Folder/gone.md'), 'utf8')).toBe('bye');
    // Deleting a file of the same name again keeps both copies in the trash.
    writeTree(root, {'Folder/gone.md': 'bye again'});
    const again = (await remote.list()).find(f => f.path === 'Folder/gone.md')!;
    await remote.remove(again);
    const trashed = fs.readdirSync(path.join(root, '.trash/Folder'));
    expect(trashed).toHaveLength(2);
    expect(trashed).toContain('gone.md');
    const other = trashed.find(name => name !== 'gone.md') as string;
    expect(other).toMatch(/^gone \d{4}-\d{2}-\d{2} \d{4} \d+\.md$/);
    expect(fs.readFileSync(path.join(root, '.trash/Folder', other), 'utf8')).toBe('bye again');
  });

  it('treats an already missing file as deleted', async () => {
    await expect(remote.remove({path: 'never-existed.md', size: 0, rev: 'x'})).resolves.toBeUndefined();
  });

  it('will not overwrite a note that was edited in the vault after it was listed', async () => {
    writeTree(root, {'Note.md': 'as listed'});
    const listed = (await remote.list())[0];
    // Someone saves the note on the computer while the sync is running.
    fs.writeFileSync(path.join(root, 'Note.md'), 'edited on the computer meanwhile');
    fs.utimesSync(path.join(root, 'Note.md'), new Date(), new Date(Date.now() + 5000));
    await expect(remote.upload('Note.md', base64FromText('from the device'), {previous: listed})).rejects.toMatchObject(
      {code: 'stale'},
    );
    expect(fs.readFileSync(path.join(root, 'Note.md'), 'utf8')).toBe('edited on the computer meanwhile');
  });

  it('will not delete a note that was edited in the vault after it was listed', async () => {
    writeTree(root, {'Note.md': 'as listed'});
    const listed = (await remote.list())[0];
    fs.writeFileSync(path.join(root, 'Note.md'), 'edited on the computer meanwhile');
    fs.utimesSync(path.join(root, 'Note.md'), new Date(), new Date(Date.now() + 5000));
    await expect(remote.remove(listed)).rejects.toMatchObject({code: 'stale'});
    expect(fs.readFileSync(path.join(root, 'Note.md'), 'utf8')).toBe('edited on the computer meanwhile');
    expect(fs.existsSync(path.join(root, '.trash'))).toBe(false);
  });

  it('still uploads an edited note that was deleted in the vault meanwhile', async () => {
    writeTree(root, {'Note.md': 'as listed'});
    const listed = (await remote.list())[0];
    fs.rmSync(path.join(root, 'Note.md'));
    await remote.upload('Note.md', base64FromText('from the device'), {previous: listed});
    expect(fs.readFileSync(path.join(root, 'Note.md'), 'utf8')).toBe('from the device');
  });
});

describe('WebDavRemote errors', () => {
  let root: string;
  let server: DavServer;

  beforeEach(async () => {
    root = tempDir('dav-root-');
    server = new DavServer({root, username: 'me', password: 'right'});
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
    fs.rmSync(root, {recursive: true, force: true});
  });

  const make = (over: Partial<{url: string; password: string; trash: boolean}> = {}) =>
    new WebDavRemote(new NodeHttpClient(), {
      url: over.url ?? server.url,
      username: 'me',
      password: over.password ?? 'right',
      trash: over.trash ?? true,
    });

  it('refuses to write through a redirect, and says which address to use', async () => {
    fs.writeFileSync(path.join(root, 'Note.md'), 'original');
    // The address in the settings is an old one that the server redirects.
    const old = server.url.replace(/\/$/, '') + '-old/';
    const remote = new WebDavRemote(new RedirectFollowingClient(old, server.url), {
      url: old,
      username: 'me',
      password: 'right',
      trash: false,
    });

    // Reading works through the redirect, so the connection test has to say it.
    expect(await remote.check()).toEqual({
      ok: false,
      message: 'The server redirects this address to ' + server.url + '. Enter that address instead.',
    });
    const [listed] = await remote.list();
    expect(listed.path).toBe('Note.md');
    expect(textFromBase64(await remote.download(listed))).toBe('original');

    // Writing would have been turned into reading: nothing may be reported as done.
    await expect(remote.upload('Note.md', base64FromText('rewritten'), {previous: listed})).rejects.toMatchObject({
      code: 'config',
      fatal: true,
      message: expect.stringContaining('redirects to ' + server.url + 'Note.md'),
    });
    await expect(remote.upload('New/Idea.md', base64FromText('new'), {})).rejects.toMatchObject({code: 'config'});
    await expect(remote.remove(listed)).rejects.toMatchObject({code: 'config'});
    expect(fs.readFileSync(path.join(root, 'Note.md'), 'utf8')).toBe('original');
    expect(fs.readdirSync(root)).toEqual(['Note.md']);

    // With the address the server redirects to, everything works.
    const direct = new WebDavRemote(new RedirectFollowingClient(old, server.url), {
      url: server.url,
      username: 'me',
      password: 'right',
      trash: false,
    });
    expect((await direct.check()).ok).toBe(true);
    await direct.upload('Note.md', base64FromText('rewritten'), {previous: (await direct.list())[0]});
    expect(fs.readFileSync(path.join(root, 'Note.md'), 'utf8')).toBe('rewritten');
  });

  it('explains a wrong password', async () => {
    const remote = make({password: 'wrong'});
    expect(await remote.check()).toEqual({ok: false, message: 'The server rejected the user name or password'});
    await expect(remote.list()).rejects.toMatchObject({code: 'auth', fatal: true});
  });

  it('explains a missing folder', async () => {
    const remote = make({url: server.url + 'missing/'});
    expect(await remote.check()).toEqual({ok: false, message: 'The folder does not exist on the server'});
    await expect(remote.list()).rejects.toMatchObject({code: 'not-found', fatal: true});
  });

  it('explains an unreachable server', async () => {
    const remote = make({url: 'http://127.0.0.1:1/dav/'});
    const result = await remote.check();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/No connection/);
  });

  it('rejects an address that is not a URL', () => {
    expect(() => make({url: 'cloud.example.com/dav'})).toThrow(/must start with http/);
  });

  it('aborts the listing if any folder fails, rather than returning a partial one', async () => {
    writeTree(root, {'a.md': 'a', 'Broken/b.md': 'b', 'Fine/c.md': 'c'});
    server.intercept = (method, rel) => (method === 'PROPFIND' && rel === 'Broken' ? 500 : null);
    await expect(make().list()).rejects.toMatchObject({fatal: true});
  });

  it('reports a failed upload and a failed download', async () => {
    writeTree(root, {'a.md': 'a'});
    const remote = make();
    const files = await remote.list();
    server.intercept = method => (method === 'PUT' ? 507 : method === 'GET' ? 404 : null);
    await expect(remote.upload('b.md', base64FromText('b'), {})).rejects.toMatchObject({
      code: 'storage',
      fatal: true,
    });
    await expect(remote.download(files[0])).rejects.toMatchObject({code: 'not-found'});
  });

  it('refuses to delete for good when the trash move is not possible', async () => {
    writeTree(root, {'a.md': 'a'});
    const remote = make();
    const files = await remote.list();
    server.intercept = method => (method === 'MOVE' ? 403 : null);
    await expect(remote.remove(files[0])).rejects.toMatchObject({code: 'permission'});
    expect(fs.existsSync(path.join(root, 'a.md'))).toBe(true);
  });

  it('deletes outright when the server trash is turned off', async () => {
    writeTree(root, {'a.md': 'a'});
    const remote = make({trash: false});
    const files = await remote.list();
    await remote.remove(files[0]);
    expect(fs.existsSync(path.join(root, 'a.md'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.trash'))).toBe(false);
  });

  it('notices when the server stores an upload only partly', async () => {
    await server.stop();
    server = new DavServer({root, username: 'me', password: 'right', truncatePut: 3});
    await server.start();
    await expect(make().upload('a.md', base64FromText('longer than three bytes'), {})).rejects.toThrow(
      /did not store "a.md" completely/,
    );
  });

  it('works with a server that does not report file sizes', async () => {
    await server.stop();
    server = new DavServer({root, username: 'me', password: 'right', noLength: true});
    await server.start();
    writeTree(root, {'a.md': 'content'});
    const remote = make();
    const files = await remote.list();
    expect(files[0].size).toBe(-1);
    expect(textFromBase64(await remote.download(files[0]))).toBe('content');
    const uploaded = await remote.upload('b.md', base64FromText('new'), {});
    expect(uploaded.size).toBe(-1);
  });

  it('never puts the password in its description', () => {
    const remote = make();
    expect(remote.id).not.toContain('right');
    expect(remote.label).not.toContain('right');
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>(resolve => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
    if (ok) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

interface Backend {
  name: string;
  available: boolean;
  start(root: string): Promise<{url: string; username: string; password: string; stop(): Promise<void>}>;
}

/**
 * A real rclone, if one is installed (set RCLONE_BIN to point at a specific
 * one). It is the server the README suggests for a vault folder on a computer,
 * so when it is available the sync is also run against it.
 */
function findRclone(): string | undefined {
  const candidates = [process.env.RCLONE_BIN, 'rclone'].filter(
    (c): c is string => typeof c === 'string' && c.length > 0,
  );
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['serve', 'webdav', '--help'], {stdio: 'ignore', timeout: 20000});
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  }
  return undefined;
}

const RCLONE = findRclone();

const BACKENDS: Backend[] = [
  {
    name: 'the built-in test server',
    available: true,
    async start(root) {
      const server = new DavServer({root, username: 'me', password: 'pw'});
      await server.start();
      return {url: server.url, username: 'me', password: 'pw', stop: () => server.stop()};
    },
  },
  {
    // The setup the README recommends for a vault folder on a computer.
    name: 'rclone serve webdav',
    available: RCLONE !== undefined,
    async start(root) {
      const port = await freePort();
      const server: ChildProcess = spawn(
        RCLONE as string,
        // The same options the README gives. Without --dir-cache-time, rclone
        // keeps serving a folder listing for five minutes after it changed.
        [
          'serve',
          'webdav',
          root,
          '--addr',
          '127.0.0.1:' + port,
          '--user',
          'me',
          '--pass',
          'pw',
          '--dir-cache-time',
          '1s',
        ],
        {stdio: 'ignore'},
      );
      server.on('error', () => undefined);
      if (!(await waitForPort(port, 15000))) {
        server.kill();
        throw new Error('rclone did not start');
      }
      return {
        url: 'http://127.0.0.1:' + port + '/',
        username: 'me',
        password: 'pw',
        stop: () =>
          new Promise<void>(resolve => {
            server.on('exit', () => resolve());
            server.kill();
          }),
      };
    },
  },
];

describe.each(BACKENDS.filter(b => b.available).map(b => [b.name, b] as [string, Backend]))(
  'two-way sync of a folder on disk through %s',
  (_name, backend) => {
    let vaultOnComputer: string;
    let deviceRoot: string;
    let running: Awaited<ReturnType<Backend['start']>>;
    let stateStore: MemoryStateStore;
    const NOW = new Date(2026, 11, 24, 15, 30);

    const sync = () => {
      const remote = new WebDavRemote(new NodeHttpClient(), {
        url: running.url,
        username: running.username,
        password: running.password,
        trash: true,
      });
      return runSync(
        {
          local: new VaultLocalStore(new NodeFs(), deviceRoot, () => NOW),
          remote,
          stateStore,
          filter: new PathFilter(DEFAULT_FILTERS),
          localId: deviceRoot,
        },
        {
          direction: 'both',
          conflictPolicy: 'keep-both',
          massDelete: 'hold',
          maxFileSize: 10_000_000,
          deviceName: 'Supernote',
          now: () => NOW,
        },
      );
    };

    const visible = (tree: Record<string, string>) =>
      Object.fromEntries(Object.entries(tree).filter(([p]) => !p.startsWith('.trash/') && !p.startsWith('.obsidian/')));

    beforeEach(async () => {
      vaultOnComputer = tempDir('vault-pc-');
      deviceRoot = path.join(tempDir('device-'), 'Document', 'Obsidian');
      stateStore = new MemoryStateStore();
      running = await backend.start(vaultOnComputer);
    });

    afterEach(async () => {
      await running.stop();
      fs.rmSync(vaultOnComputer, {recursive: true, force: true});
      fs.rmSync(path.dirname(path.dirname(deviceRoot)), {recursive: true, force: true});
    });

    it('mirrors a vault to the device and carries later changes both ways', async () => {
      writeTree(vaultOnComputer, {
        'Welcome.md': '# Welcome',
        'Projects/Plan & Budget.md': 'plan',
        'Daily/2026-12-24.md': '- [ ] buy milk',
        'Ünïcödé/日本語.md': 'こんにちは',
        '.obsidian/app.json': '{}',
      });

      const first = await sync();
      expect(first.status).toBe('ok');
      expect(first.counts.downloaded).toBe(4);
      expect(readTree(deviceRoot)).toEqual(visible(readTree(vaultOnComputer)));
      // Obsidian's own settings are left alone.
      expect(fs.existsSync(path.join(deviceRoot, '.obsidian'))).toBe(false);

      const idle = await sync();
      expect(idle.counts).toMatchObject({downloaded: 0, uploaded: 0, deletedLocal: 0, deletedRemote: 0});

      // Later: a task ticked on the device, a handwriting export added there,
      // a note edited and another deleted on the computer.
      await new Promise(resolve => setTimeout(resolve, 1100));
      writeTree(deviceRoot, {
        'Daily/2026-12-24.md': '- [x] buy milk',
        'Supernote/Meeting.md': 'exported handwriting',
      });
      writeTree(vaultOnComputer, {'Welcome.md': '# Welcome back'});
      fs.rmSync(path.join(vaultOnComputer, 'Projects/Plan & Budget.md'));

      const second = await sync();
      expect(second.status).toBe('ok');
      expect(second.counts).toMatchObject({uploaded: 2, downloaded: 1, deletedLocal: 1, conflicts: 0});
      expect(fs.readFileSync(path.join(vaultOnComputer, 'Daily/2026-12-24.md'), 'utf8')).toBe('- [x] buy milk');
      expect(fs.readFileSync(path.join(vaultOnComputer, 'Supernote/Meeting.md'), 'utf8')).toBe('exported handwriting');
      expect(fs.readFileSync(path.join(deviceRoot, 'Welcome.md'), 'utf8')).toBe('# Welcome back');
      expect(fs.readFileSync(path.join(deviceRoot, '.trash/Projects/Plan & Budget.md'), 'utf8')).toBe('plan');
      expect(visible(readTree(deviceRoot))).toEqual(visible(readTree(vaultOnComputer)));

      const settled = await sync();
      expect(settled.counts).toMatchObject({downloaded: 0, uploaded: 0, deletedLocal: 0, deletedRemote: 0});
    });

    it('keeps both versions of a note edited on both sides, and trashes remote deletions', async () => {
      writeTree(vaultOnComputer, {
        'Note.md': 'original',
        'Old.md': 'old',
        'Keep1.md': '1',
        'Keep2.md': '2',
        'Keep3.md': '3',
        'Keep4.md': '4',
      });
      await sync();
      await new Promise(resolve => setTimeout(resolve, 1100));
      writeTree(deviceRoot, {'Note.md': 'device edit'});
      writeTree(vaultOnComputer, {'Note.md': 'computer edit!'});
      fs.rmSync(path.join(deviceRoot, 'Old.md'));

      const result = await sync();
      expect(result.counts.conflicts).toBe(1);
      const computer = readTree(vaultOnComputer);
      expect(computer['Note.md']).toBe('computer edit!');
      expect(computer['Note (conflict Supernote 2026-12-24 1530).md']).toBe('device edit');
      // The note deleted on the device is in the vault's trash, not gone.
      expect(computer['Old.md']).toBeUndefined();
      expect(computer['.trash/Old.md']).toBe('old');
      expect(visible(readTree(deviceRoot))).toEqual(visible(computer));
    });
  },
);
