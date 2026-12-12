import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildMac, notarizationArguments } from './mac-build.mjs';

function fixture(t, { wrongApp = false, wrongImage = false, notaryStatus = 'Accepted', failedStep } = {}) {
  const directory = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'bimax-mac-build-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'app');
  const output = path.join(directory, 'build version');
  mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.26.7', productName: 'Bimax' }));
  const env = { APPLE_KEYCHAIN_PROFILE: 'fixture-profile', CSC_LINK: 'synthetic-certificate' };
  const calls = [];
  function run(command, args, options) {
    const tool = path.basename(command);
    calls.push({ tool, args, options });
    if (args.includes(failedStep)) throw new Error('simulated stage failure');
    if (tool === 'electron-builder' && args.includes('--dir')) {
      const arch = args.includes('--arm64') !== wrongApp ? 'mac-arm64' : 'mac';
      const bundle = path.join(output, arch, 'Bimax.app', 'Contents');
      mkdirSync(bundle, { recursive: true });
      writeFileSync(path.join(bundle, 'Info.plist'), 'CPU fixture');
    }
    if (tool === 'electron-builder' && args.includes('--prepackaged')) {
      // Leave an attractive old artifact for the orchestrator to ignore.
      writeFileSync(path.join(output, 'Bimax-9.99.9-arm64.dmg'), 'old fixture');
      if (!wrongImage) {
        const filename = args.find(arg => arg.startsWith('-c.dmg.artifactName=')).split('=')[1];
        writeFileSync(path.join(output, filename), 'selected fixture');
      }
    }
    if (tool === 'xcrun' && args[0] === 'notarytool') return JSON.stringify({ status: notaryStatus });
  }
  return { root, output, env, calls, run };
}

for (const [arch, native, bundleDir] of [['arm64', 'arm64', 'mac-arm64'], ['x64', 'x86_64', 'mac']]) {
  test(`stable ${arch} stages every helper and qualifies the exact app and DMG`, t => {
    const f = fixture(t);
    const result = buildMac({ mode: 'stable', arch, output: f.output }, f);
    const app = path.join(f.output, bundleDir, 'Bimax.app');
    const dmg = path.join(f.output, `Bimax-1.26.7-${arch}.dmg`);
    assert.deepEqual(result, { app, dmg });
    for (const helper of ['project-files', 'voice', 'intents']) {
      assert(f.calls.some(call => call.tool === 'bash' && call.args.join(' ') === `scripts/build-${helper}.sh ${native}`));
    }
    const index = predicate => f.calls.findIndex(predicate);
    const pack = index(call => call.args.includes('--dir'));
    assert(pack > index(call => call.tool === 'electron' && call.args.some(arg => arg.endsWith('/engine/index.js'))));
    const packageGate = index(call => call.args[0] === '../scripts/verify-desktop-package.mjs');
    assert.deepEqual(f.calls[packageGate].args, ['../scripts/verify-desktop-package.mjs', app, arch, '1.26.7']);
    const submits = f.calls.filter(call => call.args[0] === 'notarytool');
    assert.deepEqual(submits.map(call => call.args[2]), [path.join(f.output, 'Bimax-app-notary.zip'), dmg]);
    const preflightGate = index(call => call.args.includes('--before-notarization'));
    assert(preflightGate > packageGate && preflightGate < index(call => call.args[0] === 'notarytool'));
    assert(f.calls.some(call => call.args[0] === 'stapler' && call.args[1] === 'staple' && call.args[2] === app));
    assert(f.calls.some(call => call.tool === 'spctl' && call.args.at(-1) === dmg));
    for (const call of f.calls.filter(call => call.tool === 'electron-builder')) {
      assert.equal(call.args[call.args.indexOf('--publish') + 1], 'never');
      assert(call.args.includes(`--${arch}`));
    }
    assert.equal(readFileSync(dmg, 'utf8'), 'selected fixture');
  });
}

test('a local DMG uses the same staging and exact checks without exposing release credentials', t => {
  const f = fixture(t);
  const { app, dmg } = buildMac({ mode: 'local', arch: 'x64', output: f.output, dmg: true }, f);
  assert(f.calls.some(call => call.args[0] === 'scripts/sign-local-mac.mjs' && call.args[1] === app));
  for (const call of f.calls.filter(call => call.tool === 'electron-builder')) {
    assert(!('CSC_LINK' in call.options.env));
    assert(!('APPLE_KEYCHAIN_PROFILE' in call.options.env));
    assert(call.args.includes('-c.mac.identity=null'));
  }
  assert(!f.calls.some(call => call.tool === 'xcrun' || call.args.includes('scripts/preflight-release.mjs')));
  assert(f.calls.some(call => call.tool === 'hdiutil' && call.args[1] === dmg));
});

for (const [options, pattern, submissions] of [
  [{ wrongApp: true }, /Expected app was not built/, 0],
  [{ wrongImage: true }, /Expected DMG was not built/, 1],
  [{ notaryStatus: 'Invalid' }, /did not accept/, 1],
  [{ failedStep: 'scripts/build-intents.sh' }, /simulated stage failure/, 0],
]) {
  test(`refuses ${Object.keys(options)[0]} without a substitute artifact`, t => {
    const f = fixture(t, options);
    assert.throws(() => buildMac({ mode: 'stable', arch: 'arm64', output: f.output }, f), pattern);
    assert.equal(f.calls.filter(call => call.args[0] === 'notarytool').length, submissions);
    assert(!f.calls.some(call => call.tool === 'spctl'));
    assert(!existsSync(path.join(f.root, 'node_modules/.bimax-mac-build')));
  });
}

test('rejects a recycled destination before building and accepts the legacy API-key variable names', t => {
  const f = fixture(t);
  mkdirSync(f.output);
  const old = path.join(f.output, 'Bimax-1.26.7-arm64.dmg');
  writeFileSync(old, 'previous artifact');
  assert.throws(() => buildMac({ mode: 'local', arch: 'arm64', output: f.output }, f), /Output already exists/);
  assert.deepEqual(f.calls, []);
  assert.equal(readFileSync(old, 'utf8'), 'previous artifact');
  assert.deepEqual(notarizationArguments({
    APPLE_NOTARY_KEY_PATH: '/tmp/fixture.p8', APPLE_NOTARY_KEY_ID: 'key', APPLE_NOTARY_ISSUER_ID: 'issuer',
  }), ['--key', '/tmp/fixture.p8', '--key-id', 'key', '--issuer', 'issuer']);
  assert.throws(() => notarizationArguments({}), /Set up an Apple notary credential/);
});
