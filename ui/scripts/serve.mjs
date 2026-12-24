import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST, cacheOf } from './manifest.mjs';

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

/** Answers requests from a finished build and its manifest, nothing else. No API: that is 404 here. */
export async function pages(dir) {
  const { csp, files } = JSON.parse(await readFile(resolve(root, dir, MANIFEST), 'utf8'));
  const { 'content-security-policy': policy, ...rest } = SECURITY;
  // As the server does: the old UI in `ui/` does not ask for the strict policy.
  const security = { ...(csp === 'strict' ? { 'content-security-policy': policy } : {}), ...rest };
  const known = new Map(files.map((f) => [f.path === 'index.html' ? '/' : `/${f.path}`, f]));
  return async (request, response) => {
    const file = known.get(new URL(request.url, 'http://localhost').pathname);
    if (!file) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...security }).end('Not Found');
      return;
    }
    const accepted = request.headers['accept-encoding'] ?? '';
    const [encoding, suffix] = accepted.includes('br') ? ['br', '.br'] : accepted.includes('gzip') ? ['gzip', '.gz'] : [null, ''];
    const body = await readFile(resolve(root, dir, file.path + suffix));
    response.writeHead(200, {
      'content-type': TYPES[extname(file.path)], 'cache-control': CACHE[file.cache ?? cacheOf(file.path)], vary: 'Accept-Encoding',
      ...(encoding ? { 'content-encoding': encoding } : {}), ...security,
    });
    response.end(body);
  };
}

export async function serve(port, { dir = 'dist-mock', host = '127.0.0.1' } = {}) {
  const server = createServer(await pages(dir));
  return new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => done(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 7501);
  if (port < 7500 || port > 7599) throw new Error('Use a scratch port from 7500 to 7599');
  await serve(port, { dir: process.env.DIR, host: process.env.HOST });
  console.log(`Deliver on simulated data: http://127.0.0.1:${port}/  (mock controls: Alt+D or ?dev=1)`);
}
