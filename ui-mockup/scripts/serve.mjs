import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
/** Made by the build. Best one first. */
const PACKED = [['br', '.br'], ['gzip', '.gz']];

export function serve(port, host = '127.0.0.1') {
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    const file = path === '/' ? '/index.html' : path;
    try {
      const accepted = request.headers['accept-encoding'] ?? '';
      const packed = /\.(html|js|css)$/.test(file) ? PACKED.find(([name]) => accepted.includes(name)) : undefined;
      const body = await readFile(join(dist, `${file}${packed?.[1] ?? ''}`));
      response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': file.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        vary: 'accept-encoding',
        ...(packed ? { 'content-encoding': packed[0] } : {}),
      });
      response.end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 7491);
  if (port < 7491 || port > 7499) throw new Error('Use a scratch port from 7491 to 7499');
  await serve(port, process.env.HOST ?? '127.0.0.1');
  console.log(`Deliver mockup: http://127.0.0.1:${port}/  (mock controls: Alt+D or ?dev=1)`);
}
