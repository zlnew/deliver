import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {test} from 'node:test';

test('AC-016: install from local release files', () => {
  execFileSync('bash', ['tests/get.sh'], {stdio: 'inherit'});
});

test('AC-016: first try with this checkout', () => {
  const dir = resolve(process.env.CARGO_TARGET_DIR || 'target');
  execFileSync('cargo', ['build', '--locked', '-p', 'novalit-cli', '--target-dir', dir], {stdio: 'inherit'});
  for (const page of ['docs/first-try.md', 'README.md']) {
    execFileSync('bash', ['tests/first-try.sh', page], {
      stdio: 'inherit', env: {...process.env, PATH: dir + '/debug:' + process.env.PATH}
    });
  }
});
