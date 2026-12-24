import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import sveltePlugin from 'esbuild-svelte';
import { ico, png, svg } from './icons.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const quiet = process.argv.includes('--quiet');
const started = performance.now();

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'icons'), { recursive: true });

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/main.ts'],
  outdir: 'dist/assets',
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  metafile: true,
  conditions: ['svelte', 'browser', 'production'],
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [sveltePlugin({ compilerOptions: { runes: true, dev: false, css: 'external' } })],
  logLevel: 'warning',
});

const outputs = Object.entries(result.metafile.outputs);
const main = outputs.find(([, o]) => o.entryPoint === 'src/main.ts');
if (!main) throw new Error('esbuild did not report the main entry');
const [mainPath, mainOutput] = main;

/** What the browser must load for the app itself: the entry, its CSS and its static imports. The
 *  mock arrives through a dynamic import and is counted apart. */
const shell = new Set([mainPath, mainOutput.cssBundle]);
const follow = (path) => {
  for (const i of result.metafile.outputs[path]?.imports ?? []) {
    if (i.kind === 'import-statement' && !shell.has(i.path)) {
      shell.add(i.path);
      follow(i.path);
    }
  }
};
follow(mainPath);

const url = (path) => `./assets/${basename(path)}`;
const preload = [...shell].filter((p) => p.endsWith('.js') && p !== mainPath).map((p) => `<link rel="modulepreload" href="${url(p)}" />`);
const html = (await readFile(join(root, 'index.html'), 'utf8')).replace(
  '<!--ASSETS-->',
  [`<link rel="stylesheet" href="${url(mainOutput.cssBundle)}" />`, ...preload, `<script type="module" src="${url(mainPath)}"></script>`].join('\n    '),
);
const files = {
  'index.html': html,
  'manifest.webmanifest': await readFile(join(root, 'manifest.webmanifest')),
  'favicon.svg': svg(),
  'favicon.ico': ico([16, 32, 48]),
  'icons/apple-touch.png': png(180, 0.62),
  'icons/192.png': png(192, 0.7),
  'icons/512.png': png(512, 0.7),
  'icons/512-maskable.png': png(512, 0.5),
};
for (const [name, bytes] of Object.entries(files)) await writeFile(join(dist, name), bytes);
const ms = Math.round(performance.now() - started);

const row = async (path, part) => {
  const bytes = await readFile(join(root, path));
  const [gzip, brotli] = [gzipSync(bytes, { level: 9 }), brotliCompressSync(bytes)];
  // Packed once, here, so that a server only has to pick the right file.
  await Promise.all([writeFile(join(root, `${path}.gz`), gzip), writeFile(join(root, `${path}.br`), brotli)]);
  return { file: path.replace(/^dist\//, ''), part, raw: bytes.length, gzip: gzip.length, brotli: brotli.length };
};
// The mock's stylesheet chunk is unused: esbuild already puts all CSS in the entry's file.
const sizes = [
  await row('dist/index.html', 'shell'),
  ...(await Promise.all(outputs.map(([path]) => row(path, shell.has(path) ? 'shell' : 'mock only')))),
];
const total = (part, packed = 'gzip') => sizes.filter((s) => s.part === part).reduce((sum, s) => sum + s[packed], 0);
const report = { build_ms: ms, shell_gzip: total('shell'), shell_brotli: total('shell', 'brotli'), mock_gzip: total('mock only'), shipped_ui_shell_gzip_kib: 33.9, files: sizes };
await writeFile(join(dist, 'sizes.json'), `${JSON.stringify(report, null, 2)}\n`);

if (!quiet) {
  console.table(sizes);
  console.log(`Built in ${ms} ms. App shell ${(report.shell_gzip / 1024).toFixed(1)} KiB gzip, ${(report.shell_brotli / 1024).toFixed(1)} KiB brotli (shipped UI: 33.9 KiB gzip). Mock layer ${(report.mock_gzip / 1024).toFixed(1)} KiB gzip.`);
}
