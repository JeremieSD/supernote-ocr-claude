/**
 * Node implementations of the platform interfaces, so the same sync code that
 * runs on the device can be exercised against real sockets and a real disk.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import type {FsAdapter, FsEntry, FsStat} from '../../src/core/fs';
import type {HttpClient, HttpRequest, HttpResponse} from '../../src/core/remote/http';
import {SyncError} from '../../src/core/sync/types';

export class NodeHttpClient implements HttpClient {
  /** Every request made, as "METHOD url". */
  readonly log: string[] = [];

  request(request: HttpRequest): Promise<HttpResponse> {
    this.log.push(request.method + ' ' + request.url);
    return new Promise((resolve, reject) => {
      const url = new URL(request.url);
      const lib = url.protocol === 'https:' ? https : http;
      const body =
        request.base64 !== undefined
          ? Buffer.from(request.base64, 'base64')
          : request.text !== undefined
          ? Buffer.from(request.text, 'utf8')
          : undefined;
      const headers: Record<string, string> = {...(request.headers ?? {})};
      if (body) {
        headers['Content-Length'] = String(body.length);
      }
      const req = lib.request(url, {method: request.method, headers, timeout: request.timeoutMs ?? 30000}, res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const all = Buffer.concat(chunks);
          const outHeaders: Record<string, string> = {};
          for (const [name, value] of Object.entries(res.headers)) {
            outHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
          }
          const asBase64 = request.responseType === 'base64';
          resolve({
            status: res.statusCode ?? 0,
            headers: outHeaders,
            text: asBase64 ? '' : all.toString('utf8'),
            base64: asBase64 ? all.toString('base64') : '',
          });
        });
      });
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', error => reject(new SyncError('network', 'No connection: ' + error.message)));
      if (body) {
        req.write(body);
      }
      req.end();
    });
  }
}

/** FsAdapter over the real disk. */
export class NodeFs implements FsAdapter {
  async readDir(dir: string): Promise<FsEntry[]> {
    const names = await fs.promises.readdir(dir);
    const out: FsEntry[] = [];
    for (const name of names) {
      const stat = await fs.promises.stat(path.join(dir, name));
      out.push({name, isDir: stat.isDirectory(), size: stat.size, mtimeMs: stat.mtimeMs});
    }
    return out;
  }

  async stat(file: string): Promise<FsStat | null> {
    try {
      const stat = await fs.promises.stat(file);
      return {isDir: stat.isDirectory(), size: stat.size, mtimeMs: stat.mtimeMs};
    } catch {
      return null;
    }
  }

  readText(file: string): Promise<string> {
    return fs.promises.readFile(file, 'utf8');
  }

  async readBase64(file: string): Promise<string> {
    return (await fs.promises.readFile(file)).toString('base64');
  }

  writeText(file: string, text: string): Promise<void> {
    return fs.promises.writeFile(file, text, 'utf8');
  }

  writeBase64(file: string, base64: string): Promise<void> {
    return fs.promises.writeFile(file, Buffer.from(base64, 'base64'));
  }

  async mkdirp(dir: string): Promise<void> {
    await fs.promises.mkdir(dir, {recursive: true});
  }

  move(from: string, to: string): Promise<void> {
    return fs.promises.rename(from, to);
  }

  async remove(file: string): Promise<void> {
    try {
      const stat = await fs.promises.stat(file);
      if (stat.isDirectory()) {
        await fs.promises.rmdir(file);
      } else {
        await fs.promises.unlink(file);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
  }

  async setMtime(file: string, mtimeMs: number): Promise<void> {
    const when = new Date(mtimeMs);
    await fs.promises.utimes(file, when, when);
  }
}

export function readTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const childRel = rel ? rel + '/' + name : name;
      if (fs.statSync(abs).isDirectory()) {
        walk(abs, childRel);
      } else {
        out[childRel] = fs.readFileSync(abs, 'utf8');
      }
    }
  };
  if (fs.existsSync(root)) {
    walk(root, '');
  }
  return out;
}

export function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), {recursive: true});
    fs.writeFileSync(abs, text);
  }
}
