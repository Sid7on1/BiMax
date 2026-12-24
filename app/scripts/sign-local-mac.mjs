#!/usr/bin/env node

import path from 'node:path';
import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { signAsync } from '@electron/osx-sign';
import { localFrameworkCache } from './local-framework-cache.mjs';

const appArgument = process.argv[2];
if (!appArgument) throw new Error('usage: node scripts/sign-local-mac.mjs /path/to/Bimax.app');
const app = path.resolve(appArgument);
if (!app.endsWith('.app') || !existsSync(app)) throw new Error(`not an app bundle: ${app}`);

const DEFAULT_LOCAL_IDENTITY = 'Bimax Local Code Signing';

function availableSigningIdentities() {
  try {
    return execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8', timeout: 5_000,
    });
  } catch (error) {
    return String(error?.stdout || '');
  }
}

const requestedIdentity = process.env.BIMAX_LOCAL_SIGNING_IDENTITY?.trim();
const identities = availableSigningIdentities();
if (requestedIdentity && !identities.includes(`\"${requestedIdentity}\"`)) {
  throw new Error(`requested local signing identity was not found: ${requestedIdentity}`);
}
const identity = requestedIdentity
  || (identities.includes(`\"${DEFAULT_LOCAL_IDENTITY}\"`) ? DEFAULT_LOCAL_IDENTITY : '-');

function codesignFacts(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8', timeout: 5_000 });
  if (result.status !== 0) {
    throw new Error(String(result.stderr || result.stdout || `codesign exited ${result.status}`));
  }
  return `${result.stdout || ''}\n${result.stderr || ''}`;
}

// A stable local certificate gives successive development builds the same designated requirement,
// so macOS can associate Accessibility and Screen Recording with the current Bimax host. This is
// still a manual-alpha identity: it is neither Developer ID nor notarized and must never be called
// a release signature. Hardened runtime remains disabled because a local certificate has no Apple
// Team ID and Electron's mapped frameworks otherwise fail library validation at launch.
//
// There is no nested XPC service any more. Bimax has shipped code-only since the 2026-09-02
// reset and electron-builder.yml packages exactly one extraResource (engine/). This file used to
// codesign and then verify Contents/XPCServices/BimaxCuService.xpc, a path the packaged app no
// longer contains, which made local signing fail as soon as a real identity was in the keychain.
// Bind reuse to the keychain certificate fingerprint, since a certificate name can be reused.
const identityLine = identities.split('\n').find(line => line.includes(`"${identity}"`));
const fingerprint = identityLine?.match(/\b[A-F0-9]{40}\b/i)?.[0];
const cachePath = process.env.BIMAX_LOCAL_SIGNING_CACHE?.trim();
const cache = cachePath && fingerprint ? await localFrameworkCache(app, path.resolve(cachePath), fingerprint) : undefined;
const reusedFrameworks = await cache?.restore();
if (reusedFrameworks) console.log('Reusing identical locally signed Electron frameworks');
await signAsync({
  app,
  identity,
  // osx-sign's validator intentionally filters for Apple-issued identities on the `darwin`
  // platform. Local manual-alpha signing uses a non-Apple certificate, so validate its exact
  // keychain name above and let codesign plus the post-sign requirement checks validate the result.
  identityValidation: false,
  platform: 'darwin',
  type: 'development',
  preAutoEntitlements: false,
  preEmbedProvisioningProfile: false,
  strictVerify: true,
  ...(reusedFrameworks && cache ? { ignore: file => {
    const relative = path.relative(cache.frameworks, file);
    return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
  } } : {}),
  optionsForFile: () => ({
    hardenedRuntime: false,
    timestamp: 'none',
    signatureFlags: [],
  }),
});

if (identity === '-') {
  console.warn(
    `warning: ${DEFAULT_LOCAL_IDENTITY} was not found; this ad-hoc build will need fresh macOS `
    + 'permission grants after every rebuild',
  );
} else {
  const requirement = codesignFacts(['--display', '--requirements', '-', app]);
  if (/designated\s*=>\s*cdhash/i.test(requirement)) {
    throw new Error('stable local signing produced a cdhash-only designated requirement');
  }
}

// osx-sign recursively discovers the Mach-O in Contents/Helpers, outside the cached Frameworks.
const calculatorHelper = path.join(app, 'Contents', 'Helpers', 'bimax-mac-cua');
if (!existsSync(calculatorHelper)) throw new Error('The bundle is missing the Calculator helper.');
codesignFacts(['--verify', '--strict', calculatorHelper]);

// Only publish a cache entry after osx-sign finishes its full bundle verification.
if (cache && !reusedFrameworks) await cache.save();

console.log(
  `local app signed without hardened runtime (${identity === '-' ? 'ad-hoc' : identity}): ${app}`,
);
