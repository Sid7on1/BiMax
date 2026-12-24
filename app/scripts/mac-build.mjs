import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const appRoot = path.resolve(import.meta.dirname, '..');
const architectures = { arm64: 'arm64', x64: 'x86_64' };

export function notarizationArguments(env) {
  const key = env.APPLE_API_KEY || env.APPLE_NOTARY_KEY_PATH;
  const id = env.APPLE_API_KEY_ID || env.APPLE_NOTARY_KEY_ID;
  const issuer = env.APPLE_API_ISSUER || env.APPLE_NOTARY_ISSUER_ID;
  if (key && id && issuer) return ['--key', path.resolve(key.replace(/^~(?=\/)/, os.homedir())), '--key-id', id, '--issuer', issuer];
  if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) {
    return ['--apple-id', env.APPLE_ID, '--password', env.APPLE_APP_SPECIFIC_PASSWORD, '--team-id', env.APPLE_TEAM_ID];
  }
  if (env.APPLE_KEYCHAIN_PROFILE) {
    return ['--keychain-profile', env.APPLE_KEYCHAIN_PROFILE, ...(env.APPLE_KEYCHAIN ? ['--keychain', env.APPLE_KEYCHAIN] : [])];
  }
  throw new Error('Set up an Apple notary credential before building a stable release. Run node app/scripts/preflight-release.mjs for credential options.');
}

function execute(command, args, options) {
  const { cwd, env, capture } = options;
  const result = spawnSync(command, args, { cwd, env, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`${path.basename(command)} failed (${result.error?.code ?? result.signal ?? result.status}).`);
  return capture ? result.stdout : undefined;
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function freshOutput(requested, mode, root) {
  if (!requested) return mkdtempSync(path.join(realpathSync(os.tmpdir()), `bimax-mac-${mode}-`));
  const output = path.resolve(root, requested);
  if (existsSync(output)) throw new Error(`Output already exists: ${output}. Choose a fresh build directory.`);
  mkdirSync(path.dirname(output), { recursive: true });
  const canonical = path.join(realpathSync(path.dirname(output)), path.basename(output));
  if (mode === 'local' && [root, path.join(os.homedir(), 'Desktop'), path.join(os.homedir(), 'Documents')]
    .some(parent => isInside(parent, canonical))) {
    throw new Error(`Choose a local build output outside the app, Desktop, and Documents directories: ${canonical}`);
  }
  mkdirSync(canonical, { mode: 0o700 });
  return canonical;
}

function helpers(root, run, env) {
  const atApp = (command, args, options = {}) => run(command, args, { cwd: root, env, ...options });
  return {
    atApp,
    node: (script, args = [], options) => atApp(process.execPath, [script, ...args], options),
    bash: (script, args) => atApp('bash', [script, ...args]),
    binary: (name, args, options) => atApp(path.join(root, 'node_modules', '.bin', name), args, options),
  };
}

export function stageMac(arch, { root = appRoot, run = execute, env = process.env, probeDir } = {}) {
  if (!Object.hasOwn(architectures, arch)) throw new Error('Architecture must be arm64 or x64.');
  const native = architectures[arch];
  const { node, bash, binary } = helpers(root, run, env);
  node('scripts/mobile.integration.mjs', ['--prepare']);
  bash('scripts/build-project-files.sh', [native]);
  bash('scripts/build-voice.sh', [native]);
  bash('scripts/build-mac-cua.sh', [native]);
  bash('scripts/build-intents.sh', [native]);
  binary('electron-vite', ['build']);
  bash('scripts/prepare-engine.sh', [`darwin-${arch}`]);
  // The engine is architecture-independent. Use the host Electron, even when targeting another CPU.
  const probeEnv = { ...env, BIMAX_BREAKGLASS_DIR: path.join(probeDir, 'config') };
  binary('electron', ['scripts/verify-engine.js', path.join(root, 'engine/index.js'),
    `--user-data-dir=${path.join(probeDir, 'profile')}`], { env: probeEnv });
}

export function buildMac({ mode, arch, output, dmg = mode === 'stable' }, { root = appRoot, run = execute, env = process.env } = {}) {
  if (!['stable', 'local'].includes(mode) || !Object.hasOwn(architectures, arch)) {
    throw new Error('usage: node scripts/mac-build.mjs stable|local arm64|x64 [--dmg]');
  }
  const stable = mode === 'stable';
  const notary = stable ? notarizationArguments(env) : [];
  if (stable && notary[0] === '--key' && !existsSync(notary[1])) throw new Error('The Apple notary API key file does not exist.');
  const { atApp, node, binary } = helpers(root, run, env);
  if (stable) node('scripts/preflight-release.mjs', [], {
    env: notary[0] === '--key' ? { ...env, APPLE_API_KEY: notary[1] } : env,
  });
  const directory = freshOutput(output, mode, root);
  console.log(`Building ${arch} ${mode} artifacts in ${directory}`);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const app = path.join(directory, arch === 'arm64' ? 'mac-arm64' : 'mac', `${pkg.productName}.app`);
  const imageName = `${pkg.productName}-${pkg.version}-${arch}.dmg`;
  const image = path.join(directory, imageName);
  const args = ['--publish', 'never', `-c.directories.output=${directory}`, '-c.mac.defaultArch=x64', '-c.mac.notarize=false'];
  const localArgs = stable ? [] : ['-c.mac.hardenedRuntime=false', '-c.mac.identity=null'];
  const lock = path.join(root, 'node_modules', '.bimax-mac-build');
  try { mkdirSync(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Another Mac build owns ${lock}. If it was forcibly stopped, check that it exited before clearing the lock.`);
    throw error;
  }

  const notarize = file => {
    const report = atApp('xcrun', ['notarytool', 'submit', file, ...notary, '--wait', '--output-format', 'json'], { capture: true });
    const { status, id } = JSON.parse(report);
    if (status !== 'Accepted') throw new Error(`Apple did not accept the notarization submission${id ? ` ${id}` : ''}.`);
  };

  try {
    const probeDir = path.join(directory, '.engine-probe');
    try { stageMac(arch, { root, run, env, probeDir }); }
    finally { rmSync(probeDir, { recursive: true, force: true }); }

    const builderEnv = stable ? env : Object.fromEntries(Object.entries(env).filter(([key]) => !/^(CSC_|APPLE_)/.test(key)));
    binary('electron-builder', ['--mac', `--${arch}`, '--dir', ...args, ...localArgs], { env: builderEnv });
    if (!statSync(path.join(app, 'Contents', 'Info.plist'), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Expected app was not built: ${app}`);
    }
    if (!stable) {
      const cache = env.BIMAX_LOCAL_SIGNING_CACHE ?? path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'bimax', 'local-signing');
      node('scripts/sign-local-mac.mjs', [app], { env: { ...env, BIMAX_LOCAL_SIGNING_CACHE: cache } });
      atApp('codesign', ['--verify', '--deep', '--strict', app]);
    }
    node('../scripts/verify-desktop-package.mjs', [app, arch, pkg.version]);
    node('scripts/check-app-actions.mjs', ['--app', app]);
    if (stable) {
      node('scripts/verify-release.mjs', ['--app', app, '--before-notarization']);
      const archive = path.join(directory, 'Bimax-app-notary.zip');
      try {
        atApp('ditto', ['-c', '-k', '--keepParent', app, archive]);
        notarize(archive);
      } finally { rmSync(archive, { force: true }); }
      atApp('xcrun', ['stapler', 'staple', app]);
      node('scripts/verify-release.mjs', ['--app', app]);
    }
    if (dmg || stable) {
      binary('electron-builder', ['--mac', 'dmg', `--${arch}`, '--prepackaged', app, ...args, ...localArgs,
        `-c.dmg.artifactName=${imageName}`, `-c.dmg.sign=${stable}`], { env: builderEnv });
      if (!statSync(image, { throwIfNoEntry: false })?.isFile()) throw new Error(`Expected DMG was not built: ${image}`);
      atApp('hdiutil', ['verify', image]);
      if (stable) {
        atApp('codesign', ['--verify', '--strict', image]);
        notarize(image);
        atApp('xcrun', ['stapler', 'staple', image]);
        atApp('xcrun', ['stapler', 'validate', image]);
        atApp('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', image]);
      }
    }
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
  return { app, ...(dmg || stable ? { dmg: image } : {}) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, arch, option, extra] = process.argv.slice(2);
    if (extra || (option && option !== '--dmg')) throw new Error('usage: node scripts/mac-build.mjs stable|local arm64|x64 [--dmg]');
    const output = mode === 'stable' ? process.env.BIMAX_RELEASE_DIR
      : process.env.BIMAX_LOCAL_BUILD_DIR || (option === '--dmg' ? process.env.BIMAX_RELEASE_DIR : undefined);
    const result = buildMac({ mode, arch, output, dmg: option === '--dmg' || mode === 'stable' });
    console.log(`Built app: ${result.app}`);
    if (result.dmg) console.log(`Built DMG: ${result.dmg}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
