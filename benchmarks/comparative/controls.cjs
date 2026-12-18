const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { tasks, prepare } = require('./tasks.cjs');

function grade(name, cwd, tree) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  assert.equal(git('write-tree'), tree, 'Index differs from baseline');
  const files = git('diff', '--name-only').split('\n').filter(Boolean);
  const allowed = new Set(tasks[name].edits.map(([file]) => file));
  assert(files.every(file => allowed.has(file) && fs.lstatSync(path.join(cwd,file)).isFile()), 'Unexpected changed files');
  assert.equal(git('ls-files','--others','--exclude-standard'), '');
  git('diff','--check');
  const grader = path.join(__dirname,'grade.cjs');
  function execute(args) {
    return spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + cwd, '--allow-fs-read=' + grader, ...args],
      { cwd, timeout: 12000, encoding: 'utf8', env: { PATH: path.dirname(process.execPath), HOME: cwd } });
  }
  const visible = execute(['--test', '--test-isolation=none', '--test-reporter=tap', 'smoke.test.cjs']);
  assert([0,1].includes(visible.status) && /# tests 1\b/.test(visible.stdout), 'Invalid smoke run ' + visible.stderr);
  const check = execute([grader, name]);
  assert([0,1].includes(check.status), 'Grader failure ' + check.stderr);
  const report = JSON.parse(check.stdout);
  assert.equal(report.name, name);
  assert.equal(report.total, {stringify: 8, preferences: 16, records: 9}[name]);
  assert.equal(report.passed + report.failed.length, report.total);
  assert.equal(check.status, Number(report.failed.length > 0));
  return { ...report, files, smoke: visible.status === 0, success: !!files.length && !check.status && !visible.status };
}

function controls(out) {
  fs.mkdirSync(out);
  for (const [name, task] of Object.entries(tasks)) {
    const variants = ['original', 'partial', 'reference'];
    // The live repair handled EOF but lost an exact-length record when
    // the CR and LF were delivered in different writes.
    if (name === 'records') variants.push('split-crlf');
    for (const variant of variants) {
      const dir = path.join(out, name + '-' + variant);
      const {tree} = prepare(name, dir);
      const limit = variant === 'original' ? 0 : variant === 'partial' ? 1 : variant === 'split-crlf' ? 2 : task.edits.length;
      for (const [file, before, after] of task.edits.slice(0,limit)) {
        const target = path.join(dir,file);
        const source = fs.readFileSync(target,'utf8');
        assert.equal(source.split(before).length, 2);
        fs.writeFileSync(target, source.replace(before, () => after));
      }
      const report = grade(name,dir,tree);
      console.log(JSON.stringify({variant, ...report}));
      if (variant === 'split-crlf') assert.deepEqual(report.failed, ['utf8 and boundary']);
      assert.equal(report.smoke, variant !== 'original');
      assert.equal(report.success, variant === 'reference');
    }
  }
}

module.exports = { grade };
if (require.main === module) controls(path.resolve(process.argv[2]));
