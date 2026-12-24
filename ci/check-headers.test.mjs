import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkHeaders, REVALIDATED } from './check-headers.mjs';

const answer = (status, cache) => async (request, response) => {
  response.writeHead(status, cache === undefined ? {} : { 'cache-control': cache });
  response.end();
};

test('REST §6.9 accepts revalidated shell, manifest and worker', async () => {
  await checkHeaders(answer(200, 'no-cache'));
});

for (const url of ['/', '/manifest.webmanifest', '/sw.js']) test('REST §6.9 rejects a cached ' + url, async () => {
  await assert.rejects(checkHeaders(async (request, response) => {
    response.writeHead(200, { 'cache-control': request.url === url ? 'public, max-age=31536000, immutable' : 'no-cache' });
    response.end();
  }), error => error.message.includes(url) && /revalidation required/.test(error.message));
});

for (const url of ['/', '/manifest.webmanifest', '/sw.js']) test('REST §6.9 rejects a missing ' + url, async () => {
  await assert.rejects(checkHeaders(async (request, response) => {
    response.writeHead(request.url === url ? 404 : 200, { 'cache-control': 'no-cache' });
    response.end();
  }), error => error.message.includes(url) && /404 !== 200/.test(error.message));
});

test('REST §6.9 checks exactly the shell, manifest and worker', () => {
  assert.deepEqual(REVALIDATED, ['/', '/manifest.webmanifest', '/sw.js']);
});
