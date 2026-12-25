import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {test} from 'node:test';

test('AC-016: install from local release files', () => {
  execFileSync('bash', ['tests/get.sh'], {stdio: 'inherit'});
});

test('AC-016: first try with this checkout', () => {
  const dir = resolve(process.env.CARGO_TARGET_DIR || 'target');
  execFileSync('cargo', ['build', '--locked', '-p', 'deliver-cli', '--target-dir', dir], {stdio: 'inherit'});
  execFileSync('bash', ['tests/first-try.sh'], {
    stdio: 'inherit', env: {...process.env, PATH: dir + '/debug:' + process.env.PATH}
  });
});
