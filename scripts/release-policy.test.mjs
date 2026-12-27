import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseMode } from '../desktop/scripts/release-policy.mjs';

test('不指定模式或混用参数时停止，本地构建无需联系远端', () => {
  for (const args of [[], ['patch'], ['--upload', '--skip-upload'], ['--upload', '--typo']]) {
    assert.throws(() => releaseMode(args), /显式选择/);
  }
  assert.equal(releaseMode(['minor', '--skip-upload']), 'local');
});

test('只有正式仓干净且已同步的 main 能显式上传', () => {
  const refs = { remote: 'https://github.com/YingJun-1204/Map.git', branch: 'main',
    status: '', 'rev-parse': 'abc', 'ls-remote': 'abc\trefs/heads/main' };
  const check = overrides => releaseMode(['--upload'], name => ({ ...refs, ...overrides })[name]);
  assert.equal(check({}), 'upload');
  assert.throws(() => check({ remote: 'https://github.com/YingJun-1204/MapAdv.git' }), /正式仓/);
  assert.throws(() => check({ branch: 'work' }), /正式仓/);
  assert.throws(() => check({ status: ' M src' }), /工作区/);
  assert.throws(() => check({ 'rev-parse': 'other' }), /工作区/);
});
