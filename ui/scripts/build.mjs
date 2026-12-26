import { readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import sveltePlugin from 'esbuild-svelte';
import { ico, png, svg } from './icons.mjs';
import { writeBuild } from './manifest.mjs';

/** `dist/` is what ships. `dist-mock/` is the same app on simulated data, for work on the UI and for
 *  the tests. The real entry imports nothing from `src/mock/`, and only `dist/` has the service worker:
 *  a page for practice must not stay on a device. */
const BUILDS = {
  dist: { entry: 'src/main.ts', dir: 'dist', worker: 'sw.js' },
  mock: { entry: 'src/mock/main.ts', dir: 'dist-mock' },
};
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The plugin gives the styles of a component an absolute path. This makes it one from this folder. */
const fromHere = (plugin) => ({
  ...plugin,
  setup: (build) => plugin.setup({
    ...build,
    onResolve: (options, find) => build.onResolve(options, async (args) => {
      const found = await find(args);
      return found?.namespace === 'fakecss' ? { ...found, path: relative(root, found.path) } : found;
    }),
    onLoad: (options, load) => build.onLoad(options, (args) => load(args.namespace === 'fakecss' ? { ...args, path: join(root, args.path) } : args)),
  }),
});

/** Svelte's messages for developers are about 5 kB of the download and are never used here. `DEV` is false in
 *  both builds, but esbuild does not carry a constant from one module to another, so without this they ship.
 *  An update of Svelte that writes this in another way must not bring them back in silence. */
function noDevText() {
  let changed = 0;
  return {
    name: 'no-dev-text',
    setup(build) {
      build.onLoad({ filter: /node_modules\/svelte\/src\/.*\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const contents = source.replace(/^import \{(.*?),? ?\bDEV \} from 'esm-env';$/m, "import {$1 } from 'esm-env';");
        if (contents === source) return undefined;
        changed += 1;
        return { contents: contents.replace(/\bDEV\b/g, 'false'), loader: 'js' };
      });
      build.onEnd(({ errors, outputFiles = [] }) => {
        if (errors.length) return undefined;
        const left = outputFiles.some((f) => f.path.endsWith('.js') && f.text.includes('%c[svelte]'));
        return changed && !left ? undefined : { errors: [{ text: `Svelte's messages for developers would ship (${changed} modules changed). Svelte writes its DEV switch in another way now: look at noDevText in scripts/build.mjs.` }] };
      });
    },
  };
}

async function build({ entry, dir, worker }) {
  const started = performance.now();
  const dist = join(root, dir);
  await rm(dist, { recursive: true, force: true });
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [entry],
    outdir: `${dir}/assets`,
    entryNames: '[name]-[hash]',
    chunkNames: '[name]-[hash]',
    assetNames: '[name]-[hash]',
    loader: { '.woff2': 'file' },
    bundle: true,
    splitting: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    metafile: true,
    write: false,
    conditions: ['svelte', 'browser', 'production'],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [noDevText(), fromHere(sveltePlugin({ compilerOptions: { runes: true, dev: false, css: 'external' } }))],
    logLevel: 'warning',
  });

  // The path of every module counts for the names of the files. `dist/` is committed, so the names must
  // not depend on the folder that it was built in.
  const absolute = Object.keys(result.metafile.inputs).find((path) => path.includes(root));
  if (absolute) throw new Error(`The build depends on its folder: ${absolute.replace(root, '…')}`);
  const outputs = result.metafile.outputs;
  const [mainPath, main] = Object.entries(outputs).find(([, o]) => o.entryPoint === entry) ?? [];
  if (!main) throw new Error('esbuild did not report the main entry');
  /** Loaded together with the entry, so the page asks for them at once. */
  const early = new Set();
  const follow = (path) => {
    for (const i of outputs[path]?.imports ?? []) {
      if (i.kind === 'import-statement' && i.path !== mainPath && !early.has(i.path)) {
        early.add(i.path);
        follow(i.path);
      }
    }
  };
  follow(mainPath);

  const url = (path) => `./assets/${basename(path)}`;
  const html = (await readFile(join(root, 'index.html'), 'utf8')).replace(
    '<!--ASSETS-->',
    [
      // Asked for at once, or the page would be drawn in another font first.
      ...Object.keys(outputs).filter((p) => p.endsWith('.woff2')).map((p) => `<link rel="preload" href="${url(p)}" as="font" type="font/woff2" crossorigin />`),
      `<link rel="stylesheet" href="${url(main.cssBundle)}" />`,
      ...[...early].map((p) => `<link rel="modulepreload" href="${url(p)}" />`),
      `<script type="module" src="${url(mainPath)}"></script>`,
    ].join('\n    '),
  );
  const rows = await writeBuild(dist, {
    'index.html': html,
    'manifest.webmanifest': await readFile(join(root, 'manifest.webmanifest')),
    'favicon.svg': svg(),
    'favicon.ico': ico([16, 32, 48]),
    'icons/apple-touch.png': png(180, 0.62),
    'icons/192.png': png(192, 0.7),
    'icons/512.png': png(512, 0.7),
    'icons/512-maskable.png': png(512, 0.5),
    ...Object.fromEntries(result.outputFiles.map((f) => [`assets/${basename(f.path)}`, f.contents])),
  }, worker ? await readFile(join(root, worker), 'utf8') : null);
  return { dir, rows, ms: Math.round(performance.now() - started) };
}

const args = process.argv.slice(2);
const wanted = args.includes('--all') ? Object.values(BUILDS) : [BUILDS[args.includes('--mock') ? 'mock' : 'dist']];
for (const { dir, rows, ms } of await Promise.all(wanted.map(build))) {
  if (args.includes('--quiet')) continue;
  console.table(rows.map((r) => ({ file: r.path, cache: r.cache, raw: r.size, gzip: r.gzip.size, brotli: r.br.size })));
  // What the first visit loads: the page, its styles and its code. The worker comes after it.
  const shell = rows.filter((r) => /\.(html|js|css)$/.test(r.path) && r.path !== 'sw.js');
  const kib = (part) => (shell.reduce((sum, r) => sum + r[part].size, 0) / 1024).toFixed(1);
  console.log(`${dir}/ in ${ms} ms. App shell ${kib('gzip')} KiB gzip, ${kib('br')} KiB brotli.`);
}
