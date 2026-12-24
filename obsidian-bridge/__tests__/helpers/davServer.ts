/**
 * A small WebDAV server over a real folder, for tests. It implements the
 * methods the plugin uses (PROPFIND depth 0/1, GET, PUT, MKCOL, MOVE,
 * DELETE) with the status codes real servers answer, plus a few knobs to
 * imitate server quirks.
 */

import * as fs from 'fs';
import * as http from 'http';
import type {AddressInfo} from 'net';
import * as path from 'path';

export interface DavServerOptions {
  root: string;
  username?: string;
  password?: string;
  /** Path prefix the vault is mounted at, e.g. "/dav/vault". */
  mount?: string;
  /** Answer hrefs under this prefix instead of the mount (a server-side alias). */
  hrefPrefix?: string;
  /** Use absolute URLs in hrefs, as some servers do. */
  absoluteHrefs?: boolean;
  /** Do not send ETags, so clients must fall back to date and size. */
  noEtags?: boolean;
  /** Namespace prefix used in answers. */
  nsPrefix?: string;
  /** Do not report file sizes. */
  noLength?: boolean;
  /** Store only this many bytes of each upload, like a disk that fills up. */
  truncatePut?: number;
}

export class DavServer {
  private server: http.Server | null = null;
  port = 0;
  readonly requests: string[] = [];
  /** Return a status code to fail a request before it is handled. */
  intercept: ((method: string, rel: string) => number | null) | null = null;

  constructor(private readonly options: DavServerOptions) {}

  get mount(): string {
    return (this.options.mount ?? '/dav').replace(/\/+$/, '');
  }

  get url(): string {
    return 'http://127.0.0.1:' + this.port + this.mount + '/';
  }

  start(): Promise<void> {
    return new Promise(resolve => {
      this.server = http.createServer((req, res) => {
        this.handle(req, res).catch(error => {
          res.statusCode = 500;
          res.end(String(error));
        });
      });
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server!.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise(resolve => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.closeAllConnections?.();
      this.server.close(() => resolve());
    });
  }

  private relOf(urlPath: string): string | null {
    const decoded = urlPath
      .split('/')
      .map(part => decodeURIComponent(part))
      .join('/');
    const mount = this.mount;
    if (decoded !== mount && !decoded.startsWith(mount + '/')) {
      return null;
    }
    const rel = decoded.slice(mount.length).replace(/^\/+/, '').replace(/\/+$/, '');
    if (rel.split('/').some(part => part === '..')) {
      return null;
    }
    return rel;
  }

  private etag(stat: fs.Stats): string {
    return '"' + Math.round(stat.mtimeMs).toString(16) + '-' + stat.size.toString(16) + '"';
  }

  private href(rel: string, isDir: boolean): string {
    const prefix = (this.options.hrefPrefix ?? this.mount).replace(/\/+$/, '');
    const encoded = rel
      .split('/')
      .filter(p => p.length > 0)
      .map(encodeURIComponent)
      .join('/');
    const p = prefix + '/' + encoded + (isDir && encoded.length > 0 ? '/' : '');
    return this.options.absoluteHrefs ? 'http://127.0.0.1:' + this.port + p : p;
  }

  private entryXml(rel: string, stat: fs.Stats): string {
    const d = this.options.nsPrefix ?? 'D';
    const isDir = stat.isDirectory();
    const props = [
      isDir ? `<${d}:resourcetype><${d}:collection/></${d}:resourcetype>` : `<${d}:resourcetype/>`,
      `<${d}:getlastmodified>${new Date(stat.mtimeMs).toUTCString()}</${d}:getlastmodified>`,
    ];
    if (!isDir) {
      if (!this.options.noLength) {
        props.push(`<${d}:getcontentlength>${stat.size}</${d}:getcontentlength>`);
      }
      if (!this.options.noEtags) {
        props.push(`<${d}:getetag>${this.etag(stat).replace(/"/g, '&quot;')}</${d}:getetag>`);
      }
    }
    const href = this.href(rel, isDir).replace(/&/g, '&amp;');
    return (
      `<${d}:response><${d}:href>${href}</${d}:href>` +
      `<${d}:propstat><${d}:prop>${props.join('')}</${d}:prop>` +
      `<${d}:status>HTTP/1.1 200 OK</${d}:status></${d}:propstat>` +
      // Servers also report the properties they do not have.
      `<${d}:propstat><${d}:prop><${d}:quota-used-bytes/></${d}:prop>` +
      `<${d}:status>HTTP/1.1 404 Not Found</${d}:status></${d}:propstat>` +
      `</${d}:response>`
    );
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const urlPath = (req.url ?? '/').split('?')[0];
    const body = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

    const {username, password} = this.options;
    if (username) {
      const expected = 'Basic ' + Buffer.from(username + ':' + (password ?? '')).toString('base64');
      if (req.headers.authorization !== expected) {
        res.statusCode = 401;
        res.setHeader('WWW-Authenticate', 'Basic realm="dav"');
        res.end();
        this.requests.push(method + ' ' + urlPath + ' -> 401');
        return;
      }
    }

    const rel = this.relOf(urlPath);
    const done = (status: number, payload?: string | Buffer, headers: Record<string, string> = {}) => {
      res.statusCode = status;
      for (const [name, value] of Object.entries(headers)) {
        res.setHeader(name, value);
      }
      res.end(payload);
      this.requests.push(method + ' ' + (rel ?? urlPath) + ' -> ' + status);
    };
    if (rel === null) {
      done(404);
      return;
    }
    const forced = this.intercept ? this.intercept(method, rel) : null;
    if (forced !== null) {
      done(forced);
      return;
    }

    const abs = path.join(this.options.root, rel);
    const stat = fs.existsSync(abs) ? fs.statSync(abs) : null;

    switch (method) {
      case 'PROPFIND': {
        if (!stat) {
          done(404);
          return;
        }
        const depth = req.headers.depth ?? 'infinity';
        if (depth === 'infinity') {
          done(403);
          return;
        }
        const d = this.options.nsPrefix ?? 'D';
        let xml = `<?xml version="1.0" encoding="utf-8"?><${d}:multistatus xmlns:${d}="DAV:">`;
        xml += this.entryXml(rel, stat);
        if (stat.isDirectory() && depth === '1') {
          for (const name of fs.readdirSync(abs)) {
            xml += this.entryXml(rel ? rel + '/' + name : name, fs.statSync(path.join(abs, name)));
          }
        }
        xml += `</${d}:multistatus>`;
        done(207, xml, {'Content-Type': 'application/xml; charset=utf-8'});
        return;
      }
      case 'GET': {
        if (!stat || stat.isDirectory()) {
          done(404);
          return;
        }
        done(200, fs.readFileSync(abs), {ETag: this.etag(stat)});
        return;
      }
      case 'PUT': {
        if (stat && stat.isDirectory()) {
          done(405);
          return;
        }
        if (!fs.existsSync(path.dirname(abs))) {
          done(409);
          return;
        }
        const limit = this.options.truncatePut;
        fs.writeFileSync(abs, limit === undefined ? body : body.subarray(0, limit));
        const mtime = req.headers['x-oc-mtime'];
        if (typeof mtime === 'string' && /^\d+$/.test(mtime)) {
          const when = new Date(parseInt(mtime, 10) * 1000);
          fs.utimesSync(abs, when, when);
        }
        done(stat ? 204 : 201);
        return;
      }
      case 'MKCOL': {
        if (stat) {
          done(405);
          return;
        }
        if (!fs.existsSync(path.dirname(abs))) {
          done(409);
          return;
        }
        fs.mkdirSync(abs);
        done(201);
        return;
      }
      case 'DELETE': {
        if (!stat) {
          done(404);
          return;
        }
        fs.rmSync(abs, {recursive: true});
        done(204);
        return;
      }
      case 'MOVE': {
        if (!stat) {
          done(404);
          return;
        }
        const destination = String(req.headers.destination ?? '');
        const destPath = destination.replace(/^https?:\/\/[^/]+/, '');
        const destRel = this.relOf(destPath);
        if (destRel === null) {
          done(502);
          return;
        }
        const destAbs = path.join(this.options.root, destRel);
        if (!fs.existsSync(path.dirname(destAbs))) {
          done(409);
          return;
        }
        const existed = fs.existsSync(destAbs);
        if (existed && req.headers.overwrite === 'F') {
          done(412);
          return;
        }
        fs.renameSync(abs, destAbs);
        done(existed ? 204 : 201);
        return;
      }
      default:
        done(405);
    }
  }
}
