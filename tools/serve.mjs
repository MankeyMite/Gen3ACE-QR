import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const root = new URL('../', import.meta.url);
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
const port = Number(process.env.POKEQR_PORT ?? 8080);

createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const asset = path === '/' ? '/index.html' : path;
  if (!['GET', 'HEAD'].includes(request.method) || !/^\/(?:index\.html|styles\.css|src\/[a-z-]+\.js)$/.test(asset)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(new URL(asset.slice(1), root));
    response.writeHead(200, { 'Content-Type': `${types[asset.split('.').at(-1)]}; charset=utf-8`, 'Cache-Control': 'no-store' });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`PokéQR running at http://127.0.0.1:${port}`));
