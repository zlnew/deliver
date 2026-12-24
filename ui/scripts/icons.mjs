import { deflateSync } from 'node:zlib';
import { BRAND_BARS, BRAND_BOX, BRAND_CANVAS, BRAND_COLOR, brandPath } from '../src/lib/brand.ts';

/** Draws every icon file from the brand points in src/lib/brand.ts. No image tool is needed. */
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

const inside = (x, y, bar) => {
  let hit = false;
  for (let i = 0, j = bar.length - 1; i < bar.length; j = i, i += 1) {
    const [xi, yi] = bar[i];
    const [xj, yj] = bar[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};

/** `scale` is the part of the canvas the mark fills. A maskable icon keeps it in the safe zone. */
export function png(size, scale) {
  const SAMPLES = 4;
  const raw = Buffer.alloc(size * (1 + size * 3));
  const toBox = (p) => ((p / size - 0.5) / scale + 0.5) * BRAND_BOX;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let hits = 0;
      for (let s = 0; s < SAMPLES * SAMPLES; s += 1) {
        const px = toBox(x + ((s % SAMPLES) + 0.5) / SAMPLES);
        const py = toBox(y + (Math.floor(s / SAMPLES) + 0.5) / SAMPLES);
        if (BRAND_BARS.some((bar) => inside(px, py, bar))) hits += 1;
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

export const svg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-3 -3 34 34"><rect x="-3" y="-3" width="34" height="34" rx="7" fill="${BRAND_CANVAS}"/><path fill="${BRAND_COLOR}" d="${brandPath()}"/></svg>\n`;
