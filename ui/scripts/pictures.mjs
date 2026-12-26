import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { BRAND_BOX, BRAND_CANVAS, BRAND_COLOR, brandPath } from '../src/lib/brand.ts';
import { sha256, startNovaLit } from '../tests/server/novalit.mjs';
import { fill } from './example.mjs';

/** Makes the pictures in docs/images from the real product. The server has a folder, a database and a
 *  token of its own, and all of it is gone afterwards. */
const ui = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ui, '..', 'docs', 'images');
const LIMIT = 400_000;

await mkdir(OUT, { recursive: true });
const novalit = await startNovaLit(Number(process.env.PORT ?? 7505));
let browser;
try {
  const slug = 'expenses';
  await fill(novalit.call, slug, sha256);
  browser = await chromium.launch();

  /** With less motion the star map stands still, so a second run gives the same picture. */
  async function open(width, height, scale, page) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC', ...(width < 900 ? { isMobile: true, hasTouch: true } : {}) });
    await context.addInitScript((token) => sessionStorage.setItem('deliver.token', token), novalit.token);
    const tab = await context.newPage();
    const wrong = [];
    tab.on('pageerror', (e) => wrong.push(e.message));
    tab.on('console', (m) => m.type() === 'error' && wrong.push(m.text()));
    await tab.goto(`${novalit.base}/#/${slug}/${page}`);
    await tab.locator('main h2').first().waitFor();
    if (page === 'now') await tab.locator('.map ul').waitFor({ state: 'attached' });
    await tab.evaluate(() => document.fonts.ready);
    await tab.waitForTimeout(800);
    if (wrong.length) throw new Error(`${page}: ${wrong.join('\n')}`);
    return tab;
  }
  /** The stars make a PNG too large. The browser can write WebP, so no other tool is needed. */
  async function webp(png) {
    const tab = await browser.newPage();
    const url = await tab.evaluate(async (from) => {
      const image = new Image();
      image.src = from;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/webp', 0.9);
    }, `data:image/png;base64,${png.toString('base64')}`);
    return Buffer.from(url.split(',')[1], 'base64');
  }
  async function keep(name, tab) {
    let picture = await tab.screenshot({ animations: 'disabled' });
    if (name.endsWith('.webp')) picture = await webp(picture);
    if (picture.length > LIMIT) throw new Error(`${name} has ${picture.length} bytes. The limit is ${LIMIT}.`);
    await writeFile(join(OUT, name), picture);
    console.log(`docs/images/${name}  ${Math.round(picture.length / 1000)} KB`);
  }

  const sky = await open(1280, 900, 2, 'now');
  await keep('sky.webp', sky);
  await keep('plan.webp', await open(1280, 870, 2, 'plan/SPEC-002'));
  await keep('phone.webp', await open(390, 844, 2, 'now'));

  // The picture for links: the logo, the name and the sentence over the real star map.
  const map = await sky.locator('.map canvas').evaluate((c) => c.toDataURL());
  const font = (await readFile(join(ui, 'src/styles/archivo.woff2'))).toString('base64');
  const link = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await link.setContent(`<!doctype html><style>
    @font-face { font-family: Archivo; font-weight: 100 900; src: url(data:font/woff2;base64,${font}); }
    body { margin: 0; height: 640px; overflow: hidden; background: ${BRAND_CANVAS}; color: #ece8de; font-family: Archivo; }
    img { position: absolute; left: 0; bottom: -40px; width: 1280px; }
    div { position: absolute; left: 80px; top: 64px; display: flex; align-items: center; gap: 24px; font-size: 76px; font-weight: 620; }
    p { position: absolute; left: 80px; top: 176px; margin: 0; font-size: 42px; line-height: 1.3; }
    b { color: ${BRAND_COLOR}; font-weight: 560; }
  </style><img src="${map}"><div><svg width="88" height="88" viewBox="0 0 ${BRAND_BOX} ${BRAND_BOX}"><path fill="${BRAND_COLOR}" d="${brandPath(88)}"/></svg>Deliver</div>
  <p>Your agent says it is done.<br><b>Deliver shows the proof.</b></p>`);
  await link.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
  await keep('link.png', link);
} finally {
  await browser?.close();
  await novalit.remove();
}
