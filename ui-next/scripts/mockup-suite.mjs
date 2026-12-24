import { spawnSync } from 'node:child_process';
import { cp, readFile, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Runs the test suite of the mockup, unchanged, against this folder. */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const theirs = join(root, '..', 'ui-mockup', 'tests');
const here = join(root, '.mockup-tests');
await rm(here, { recursive: true, force: true });
await cp(theirs, here, { recursive: true });
const names = await readdir(theirs, { recursive: true });
for (const name of names) {
  if (!(await readFile(join(theirs, name))).equals(await readFile(join(here, name)))) throw new Error(`${name} is not the file of the mockup`);
}
console.log(`${names.length} files of ui-mockup/tests, byte for byte: ${names.sort().join(', ')}`);
const { status } = spawnSync('npx', ['playwright', 'test', '-c', 'playwright.mockup.config.ts', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
process.exit(status ?? 1);
