// Builds the browser preview and serves it: npm run preview
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join, normalize} from 'node:path';
import {buildPreview} from './build.mjs';

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8'};

export async function servePreview(port = 0) {
  const dist = await buildPreview();
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const file = normalize(join(dist, path === '/' ? 'index.html' : path));
    if (!file.startsWith(dist)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      const type = TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream';
      response.writeHead(200, {'content-type': type, 'cache-control': 'no-store'}).end(body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  return {server, url: 'http://127.0.0.1:' + address.port + '/'};
}

if (process.argv[1] && process.argv[1].endsWith('serve.mjs')) {
  const {url} = await servePreview(Number(process.env.PORT ?? 8099));
  console.log('Obsidian Bridge preview: ' + url);
  console.log('Try ' + url + '?state=fresh or ?state=synced');
}
