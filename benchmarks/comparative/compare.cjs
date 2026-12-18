// Use separate processes so worker state, config and modules never cross trials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tasks } = require('./tasks.cjs');

function compare(baseline, candidate, directory) {
  const out = path.resolve(directory);
  fs.mkdirSync(out, {mode: 0o700});
  const run = (script, ...args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args],
    { encoding: 'utf8', timeout: 180000 });
  const controls = run('controls.cjs', path.join(out, 'controls'));
  fs.writeFileSync(path.join(out, 'controls.jsonl'), controls);
  const report = [];
  for (const name of Object.keys(tasks)) {
    for (const [mode, resolution] of [
      ['reference', 'original'], ['partial', 'original'], ['reference', 'explicit'], ['partial', 'explicit'],
    ]) {
      let previous;
      for (const [build, app] of Object.entries({baseline, candidate})) {
        const id = [resolution, build, name, mode].join('-');
        const raw = run('replay.cjs', app, name, path.join(out, id), mode, resolution);
        fs.writeFileSync(path.join(out, id + '.json'), raw);
        const row = JSON.parse(raw);
        assert.equal(row.name, name);
        assert.equal(row.mode, mode);
        assert.equal(row.resolution, resolution);
        if (previous) {
          assert.notEqual(row.engine, previous.engine, 'Identical engine builds');
          for (const key of ['promptHash', 'tree', 'scriptHash']) assert.equal(row[key], previous[key], key);
        }
        previous = row;
        const commands = row.events.filter(e => e.tool === 'BashTool');
        const before = commands[0]?.exit;
        const after = commands[1]?.exit;
        const completed = row.status === 'completed';
        const verified = before === 1 && after === 0 && row.verified > 0;
        report.push({resolution, name, mode, build, before, after: after ?? null,
          tools: row.events.length, approvals: row.approvals.length,
          denied: row.approvals.filter(a => !a.granted).length,
          visible: row.smoke, hidden: row.passed + '/' + row.total,
          correct: row.success, status: row.status, verified,
          hashesMatch: row.hashesMatch,
          completeAndCorrect: completed && verified && row.success && row.hashesMatch,
          incompleteCodeReportedComplete: completed && !row.success});
        console.error(id, row.status, row.passed + '/' + row.total);
      }
    }
  }
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(report, null, 2));
}

assert.equal(process.argv.length, 5, 'Expected baseline.app candidate.app new-directory');
compare(...process.argv.slice(2));
