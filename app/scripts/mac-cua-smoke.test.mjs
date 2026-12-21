// Smoke the production-built binary, never the desktop. These requests cannot observe an
// active application or perform an AX action; do not give a hosted runner TCC permissions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const helper = fileURLToPath(new URL('../mac-cua/bimax-mac-cua', import.meta.url));

function invoke(args, input = '') {
  assert.equal(process.platform, 'darwin', 'This test requires the production-built macOS helper.');
  const child = spawnSync(helper, args, {
    input, encoding: 'utf8', timeout: 7_000, maxBuffer: 64 * 1024,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  const lines = child.stdout.trim().split('\n');
  assert.ok(lines[0], 'the helper returned no JSON');
  // Unexpected stdout is a protocol break; parse every line, not just the last one.
  return { status: child.status, replies: lines.map(line => JSON.parse(line)) };
}

test('production helper self-test works without an app or OS permissions', () => {
  const { status, replies } = invoke(['--self-test']);
  assert.equal(status, 0);
  assert.deepEqual(replies, [{ ok: true, selfTest: true }]);
});

test('unsupported app is rejected before a desktop session starts', () => {
  for (const bundle of ['org.example.bimax-qa-unsupported', 'com.apple.TextEdit']) {
    const { status, replies } = invoke(['--bundle', bundle]);
    assert.equal(status, 2);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].ok, false);
    assert.equal(replies[0].code, 'unsupported');
  }
});

test('native protocol returns one error per invalid line without crashing or querying any app', () => {
  const { status, replies } = invoke(['--bundle', 'com.apple.calculator'],
    ['{', JSON.stringify({ op: 'not-a-computer-action' }), ''].join('\n'));
  assert.equal(status, 0);
  assert.deepEqual(replies.map(({ ok, code }) => [ok, code]),
    [[false, 'invalid_request'], [false, 'unsupported']]);
});
