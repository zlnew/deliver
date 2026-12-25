// Exercise the response handler of the UI's test server without opening a port.
// The Rust assets suite separately checks the embedded build over HTTP.
import assert from 'node:assert/strict';
import { pages } from '../ui/scripts/serve.mjs';

export const REVALIDATED = ['/', '/manifest.webmanifest', '/sw.js'];

export async function checkHeaders(respond) {
  for (const url of REVALIDATED) {
    let cache;
    await respond({ url, headers: {} }, {
      writeHead(status, headers) {
        assert.equal(status, 200, url);
        cache = headers['cache-control'];
      },
      end() {}
    });
    assert.equal(cache, 'no-cache', url + ': revalidation required');
  }
}

if (import.meta.main) await checkHeaders(await pages('dist'));
