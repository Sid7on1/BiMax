import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveReleaseArtifact } from './release-artifact.mjs';

test('release checks select the exact artifact and refuse stale substitutes', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bimax-release-selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = name => {
    const app = path.join(root, name, 'Bimax.app');
    mkdirSync(path.join(app, 'Contents'), { recursive: true });
    writeFileSync(path.join(app, 'Contents', 'Info.plist'), 'fixture');
    return app;
  };
  const installedApp = bundle('installed');
  const appRoot = path.join(root, 'app');
  const options = { appRoot, installedApp, env: {} };
  const missing = path.join(root, 'missing.app');
  assert.throws(() => resolveReleaseArtifact({ ...options, argv: ['--app', missing] }), /Requested.*missing/);
  assert.throws(() => resolveReleaseArtifact({ ...options, env: { BIMAX_APP_PATH: missing } }), /Requested.*missing/);
  assert.throws(() => resolveReleaseArtifact({ ...options, argv: ['--app'] }), /requires a bundle path/);
  assert.throws(() => resolveReleaseArtifact({ ...options, argv: ['--app', '--allow-unsigned'] }), /requires a bundle path/);
  assert.throws(() => resolveReleaseArtifact({ ...options, env: { BIMAX_RELEASE_DIR: path.join(root, 'empty') } }), /No built/);
  const arm = bundle('app/release/mac-arm64');
  assert.equal(resolveReleaseArtifact(options), arm);
  bundle('app/release/mac');
  assert.throws(() => resolveReleaseArtifact(options), /Several built/);
  assert.equal(resolveReleaseArtifact({ ...options, argv: ['--app', arm] }), arm);
});

for (const script of ['check-app-actions.mjs', 'verify-release.mjs']) {
  test(`${script} fails before checking another app when --app is invalid`, () => {
    const result = spawnSync(process.execPath, [path.join(import.meta.dirname, script), '--app', '/no-such-bimax-artifact/Bimax.app'], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Requested Bimax.app is missing/);
    assert.doesNotMatch(result.stdout, /Checking |Verifying |Releasable|action\(s\) present/);
  });
}

test('the pre-notary gate reads successful codesign diagnostics from stderr', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bimax-release-signature-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'Bimax.app');
  const toolDir = path.join(root, 'bin');
  mkdirSync(path.join(app, 'Contents', 'Extensions', 'BimaxIntents.appex'), { recursive: true });
  mkdirSync(toolDir);
  const helper = path.join(app, 'Contents', 'Helpers', 'bimax-mac-cua');
  mkdirSync(path.dirname(helper), { recursive: true });
  // Mach-O arm64 executable header; no executed contents. The real file(1) classifies it as native.
  writeFileSync(helper, Buffer.from('cffaedfe0c000001000000000200000000000000000000000000000000000000', 'hex'), { mode: 0o700 });
  writeFileSync(path.join(app, 'Contents', 'Info.plist'), 'fixture');
  writeFileSync(path.join(toolDir, 'codesign'), `#!/bin/sh
if [ "$1" = "-dv" ]; then
  printf '%s\\n' 'Authority=Developer ID Application: Fixture' 'TeamIdentifier=FIXTURE001' 'flags=0x10000(runtime)' >&2
fi
`, { mode: 0o700 });
  writeFileSync(path.join(toolDir, 'xcrun'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  writeFileSync(path.join(toolDir, 'spctl'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const run = options => spawnSync(process.execPath,
    [path.join(import.meta.dirname, 'verify-release.mjs'), '--app', app, ...options],
    { encoding: 'utf8', env: { ...process.env, PATH: toolDir + path.delimiter + process.env.PATH } });
  const eligible = run(['--before-notarization']);
  assert.equal(eligible.status, 0, eligible.stdout + eligible.stderr);
  assert.match(eligible.stdout, /Signature checks passed for notarization submission/);
  assert.doesNotMatch(eligible.stdout, /Releasable/);
  const release = run([]);
  assert.equal(release.status, 1);
  assert.match(release.stderr, /No stapled notarization ticket/);
  unlinkSync(helper);
  const missingHelper = run(['--before-notarization']);
  assert.equal(missingHelper.status, 1);
  assert.match(missingHelper.stderr, /Missing native Calculator helper/);
});
