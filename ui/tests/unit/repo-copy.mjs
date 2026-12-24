import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
/** Copies what the check of docs/ui-test-mapping.md reads, so that a test can spoil it. */
export function copyRepo(to) {
  const only = (from) => !/node_modules|target|test-results/.test(from.slice(root.length));
  for (const path of ['docs/ui-test-mapping.md', 'docs/ui-test-mapping.cards', 'docs/ui-test-mapping.old.json', 'ui/tests', 'crates/deliver-server/tests']) cpSync(join(root, path), join(to, path), { recursive: true, filter: only });
  return (path, from, into) => {
    const text = readFileSync(join(to, path), 'utf8');
    if (text.split(from).length !== 2) throw new Error(`${path} does not have "${from}" once`);
    writeFileSync(join(to, path), text.replace(from, () => into));
    return () => writeFileSync(join(to, path), text);
  };
}
