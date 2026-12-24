// Exercise the actual next-build response handler without opening a port.
// The Rust assets suite separately checks the embedded build over HTTP.
import assert from 'node:assert/strict';
import { pages } from '../ui-next/scripts/serve.mjs';

const respond = await pages('dist');
for (const url of ['/', '/manifest.webmanifest', '/sw.js']) {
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
