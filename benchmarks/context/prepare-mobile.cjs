/* global __dirname, console, module, process, require */
// Preflight for an offline, disposable Mac audit clone. Never build against the
// developer's installed workspace links. Clones already contain their own npm dependencies.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

function prepare(arm) {
  const root = fs.realpathSync(arm);
  const mobile = path.join(root, 'bimax-mobile');
  const desktop = path.join(root, 'desktop');
  const dest = path.join(desktop, 'app');
  const source = path.resolve(__dirname, '../..');
  const installed = path.join(source, 'app');
  assert.equal(process.platform, 'darwin');
  assert.equal(fs.realpathSync(mobile), mobile);
  assert.equal(fs.realpathSync(path.join(mobile, 'node_modules')), path.join(mobile, 'node_modules'));
  assert.equal(fs.readFileSync(path.join(mobile, '.nvmrc'), 'utf8').trim(), process.versions.node);
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], {cwd:mobile});
  assert.equal(git('remote').length, 0, 'Only detached benchmark clones without remotes are eligible');
  assert.equal(git('rev-parse','--show-toplevel').toString().trim(), mobile);
  assert.equal(fs.existsSync(path.join(mobile,'.bimax-desktop-link.json')),false);
  const diff = git('diff','HEAD','--binary');
  fs.mkdirSync(desktop);
  fs.mkdirSync(dest);
  const cp = (...files) => execFileSync('/bin/cp', ['-cRP', ...files, dest]);
  cp(...['scripts','src','package.json','package-lock.json','tsconfig.json','node_modules'].map(p=>path.join(installed,p)));
  execFileSync('/bin/cp', ['-cRP',path.join(source,'src'),desktop]);
  for (const [pkg,rel] of [['desktop-responder','apps/desktop-responder'],['@bimax/protocol','packages/protocol']]) {
    const link = path.join(dest,'node_modules',pkg);
    assert.equal(fs.realpathSync(path.dirname(link)),path.dirname(link));
    assert(fs.lstatSync(link).isSymbolicLink());
    assert.equal(fs.realpathSync(path.join(mobile,rel)),path.join(mobile,rel));
    fs.unlinkSync(link);
    fs.symlinkSync(path.join(mobile,rel),link);
  }
  const home = fs.mkdtempSync(path.join(root,'build-home-'));
  const policy = '(version 1)(allow default)(deny network*)(deny file-write*)' +
    '(allow file-write* (subpath '+ JSON.stringify(root) +') (literal "/dev/null"))';
  const run = (...args) => execFileSync('/usr/bin/sandbox-exec',['-p',policy,...args],{
    cwd:mobile,stdio:'inherit',timeout:120000,env:{HOME:home, TMPDIR:home, PATH:path.dirname(process.execPath)+':/usr/bin:/bin',
      BIMAX_MOBILE_REPO:mobile,npm_config_offline:'true',npm_config_audit:'false',npm_config_update_notifier:'false'}});
  for (const project of ['packages/core','apps/relay','apps/desktop-responder'])
    run(process.execPath,'node_modules/typescript/bin/tsc','-p',project+'/tsconfig.json');
  run(process.execPath,path.join(dest,'scripts/build-mobile-renderer.mjs'));
  for (const check of ['check:renderer','typecheck','lint']) run('npm','run',check);
  assert.deepEqual(git('diff','HEAD','--binary'),diff);
  const artifact = fs.readFileSync(path.join(mobile,'apps/mobile/generated/chat-renderer.json'));
  console.log('renderer digest', createHash('sha256').update(artifact).digest('hex'));
}
if (require.main === module) prepare(process.argv[2]);
