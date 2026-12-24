import { createHash } from "node:crypto";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const crcTable = [];
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable.push(c >>> 0);
}
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function pngIcon(size) {
  // Opaque full-bleed maskable icon: canvas background everywhere,
  // two offset brass bars cut on one diagonal inside the safe zone.
  const raw = Buffer.alloc(size * (1 + size * 4));
  const drawBar = (perpMin, perpMax, alongMin, alongMax, dx, dy) => {
    const along = dx * 0.7071 + dy * 0.7071;
    const perp = -dx * 0.7071 + dy * 0.7071;
    return along >= alongMin && along <= alongMax && perp >= perpMin && perp <= perpMax;
  };
  for (let y = 0; y < size; y += 1) {
    const row = y * (1 + size * 4);
    raw[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const dx = x / size - 0.5;
      const dy = y / size - 0.5;
      const brass =
        drawBar(-0.2, -0.04, -0.3, 0.05, dx, dy) || drawBar(0.04, 0.2, -0.05, 0.3, dx, dy);
      const off = row + 1 + x * 4;
      if (brass) {
        raw[off] = 212;
        raw[off + 1] = 184;
        raw[off + 2] = 94;
      } else {
        raw[off] = 9;
        raw[off + 1] = 9;
        raw[off + 2] = 8;
      }
      raw[off + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const bundled = await esbuild.build({
  entryPoints: [join(root, "src/main.ts")],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  write: false,
});
const js = bundled.outputFiles[0].contents;
const cssParts = await Promise.all([
  readFile(join(root, "src/tokens.css")),
  readFile(join(root, "src/mobile.css")),
  readFile(join(root, "src/tablet.css")),
  readFile(join(root, "src/desktop.css")),
]);
const css = Buffer.concat([
  cssParts[0], Buffer.from("\n"),
  cssParts[1], Buffer.from("\n"),
  cssParts[2], Buffer.from("\n"),
  cssParts[3],
]);
const jsName = `${sha256(js)}.js`;
const cssName = `${sha256(css)}.css`;
const jsHref = `/assets/${jsName}`;
const cssHref = `/assets/${cssName}`;

const indexText = (await readFile(join(root, "index.html"), "utf8"))
  .replaceAll("__CSS_HREF__", cssHref)
  .replaceAll("__JS_HREF__", jsHref);
const index = Buffer.from(indexText, "utf8");
const manifest = await readFile(join(root, "manifest.webmanifest"));
const swText = (await readFile(join(root, "sw.js"), "utf8"))
  .replaceAll("__CSS_HREF__", cssHref)
  .replaceAll("__JS_HREF__", jsHref);
const sw = Buffer.from(swText, "utf8");
const icon192 = pngIcon(192);
const icon512 = pngIcon(512);

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "assets"), { recursive: true });
await mkdir(join(dist, "icons"), { recursive: true });

const files = [
  ["index.html", index],
  ["manifest.webmanifest", manifest],
  ["sw.js", sw],
  [`assets/${jsName}`, js],
  [`assets/${cssName}`, css],
  ["icons/192.v2.png", icon192],
  ["icons/512.v2.png", icon512],
];
const describe = bytes => ({ sha256: sha256(bytes), size: bytes.length });
const rows = [];
for (const [path, bytes] of files) {
  const br = brotliCompressSync(bytes);
  const gzip = gzipSync(bytes, { level: 9 });
  await writeFile(join(dist, path), bytes);
  await writeFile(join(dist, path + ".br"), br);
  await writeFile(join(dist, path + ".gz"), gzip);
  rows.push({ path, ...describe(bytes), br: describe(br), gzip: describe(gzip) });
}

const gz = (bytes) => gzipSync(bytes, { level: 9 }).length;
const inline = [...indexText.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
  .reduce((sum, m) => sum + gz(Buffer.from(m[1], "utf8")), 0);
const shellGzip = gz(index) + gz(css) + gz(js);
const precacheGzip = files.reduce((sum, [, bytes]) => sum + gz(bytes), 0);
const manifestJson = {
  files: rows.sort((a, b) => a.path.localeCompare(b.path)),
  budgets: {
    shell_gzip_bytes: shellGzip,
    inline_critical_css_gzip_bytes: inline,
    precache_gzip_bytes: precacheGzip,
  },
};
await writeFile(
  join(dist, "manifest.json"),
  `${JSON.stringify(manifestJson, null, 2)}\n`,
);
