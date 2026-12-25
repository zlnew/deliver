import { deflateSync } from 'node:zlib';
import { BRAND_BOX, BRAND_CANVAS, BRAND_COLOR, brandFor, brandPath } from '../src/lib/brand.ts';

/** Draws every icon file from the circles in src/lib/brand.ts. No image tool is needed. */
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const [INK, CANVAS] = [rgb(BRAND_COLOR), rgb(BRAND_CANVAS)];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

const inside = (x, y, [cx, cy, r]) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const lit = (x, y, { ring: [edge, shade], star }) => inside(x, y, star) || (inside(x, y, edge) && !inside(x, y, shade));

/** `scale` is the part of the canvas the mark fills. A maskable icon keeps it in the safe zone. */
export function png(size, scale) {
  const SAMPLES = 4;
  const brand = brandFor(size);
  const raw = Buffer.alloc(size * (1 + size * 3));
  const toBox = (p) => ((p / size - 0.5) / scale + 0.5) * BRAND_BOX;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let hits = 0;
      for (let s = 0; s < SAMPLES * SAMPLES; s += 1) {
        const px = toBox(x + ((s % SAMPLES) + 0.5) / SAMPLES);
        const py = toBox(y + (Math.floor(s / SAMPLES) + 0.5) / SAMPLES);
        if (lit(px, py, brand)) hits += 1;
      }
      const cover = hits / (SAMPLES * SAMPLES);
      const at = y * (1 + size * 3) + 1 + x * 3;
      for (let c = 0; c < 3; c += 1) raw[at + c] = Math.round(CANVAS[c] + (INK[c] - CANVAS[c]) * cover);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function ico(sizes) {
  const images = sizes.map((size) => png(size, 0.86));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    head.set([sizes[i], sizes[i], 0, 0], at);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(24, at + 6);
    head.writeUInt32LE(image.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([head, ...images]);
}

/** The browser shows this one small, in a tab. */
export const svg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-7 -7 78 78"><rect x="-7" y="-7" width="78" height="78" rx="16" fill="${BRAND_CANVAS}"/><path fill="${BRAND_COLOR}" fill-rule="evenodd" d="${brandPath(32)}"/></svg>\n`;
