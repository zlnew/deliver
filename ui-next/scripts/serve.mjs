import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST } from './manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const CACHE = { revalidate: 'no-cache', immutable: 'public, max-age=31536000, immutable' };
/** The same as the real server sends (REST §6.9), so what breaks there breaks here first. */
const SECURITY = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** Serves a finished build from its manifest, nothing else. No API: a page of `dist/` gets 404 there. */
export async function serve(port, { dir = 'dist-mock', host = '127.0.0.1' } = {}) {
  const { files } = JSON.parse(await readFile(join(root, dir, MANIFEST), 'utf8'));
  const known = new Map(files.map((f) => [f.path === 'index.html' ? '/' : `/${f.path}`, f]));
  const server = createServer(async (request, response) => {
    const file = known.get(new URL(request.url, 'http://localhost').pathname);
    if (!file) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY }).end('Not Found');
      return;
    }
    const accepted = request.headers['accept-encoding'] ?? '';
    const [encoding, suffix] = accepted.includes('br') ? ['br', '.br'] : accepted.includes('gzip') ? ['gzip', '.gz'] : [null, ''];
    const body = await readFile(join(root, dir, file.path + suffix));
    response.writeHead(200, {
      'content-type': TYPES[extname(file.path)], 'cache-control': CACHE[file.cache], vary: 'Accept-Encoding',
      ...(encoding ? { 'content-encoding': encoding } : {}), ...SECURITY,
    });
    response.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 7501);
  if (port < 7500 || port > 7599) throw new Error('Use a scratch port from 7500 to 7599');
  await serve(port, { dir: process.env.DIR, host: process.env.HOST });
  console.log(`Deliver on simulated data: http://127.0.0.1:${port}/  (mock controls: Alt+D or ?dev=1)`);
}
