/* global require, process, global, console */
// node benchmarks/context/retrieval.cjs <engine root> <frozen corpus root> <new report.json> [--desktop]
// For desktop questions the corpus root is app/.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {performance} = require('node:perf_hooks');
const [engine, corpus, output] = process.argv.slice(2).map(x => path.resolve(x));
const root = path.join(corpus, 'src');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-code-baseline-'));
process.env.BIMAX_STATE_DIR = process.env.BIMAX_BREAKGLASS_DIR = temp;
let network = 0;
global.fetch = async () => { network++; throw Error('Offline evaluation'); };
require('tsx/cjs');
const {CodeIndex} = require(path.join(engine, 'src/memory/code.index.ts'));
const desktop = process.argv[5] === '--desktop';
// Frozen separately from the corpus. Never execute evaluator code from the tree being searched.
const suite = desktop ? 'desktop' : 'engine';
const questions = require('./retrieval.v2.json')[suite].map(([query, file]) => ({query, file}));
async function main() {
  assert.equal(questions.length, desktop ? 16 : 50);
  assert.equal(new Set(questions.map(q => q.query)).size, questions.length);
  for (const {file} of questions) assert(fs.statSync(path.join(root, file)).isFile());
  const index = new CodeIndex(null, null, {root, storePath: path.join(temp, 'index.json'),
    contextualHeaders: true, excludePath: rel => rel.startsWith('__tests__/') || rel === 'memory/code.eval.ts'});
  let pending = 1;
  for (let i = 0; pending && i < 40; i++) ({pending} = await index.sync(500));
  assert.equal(pending, 0);
  const passes = [];
  for (const phase of ['first', 'repeat']) {
    const rows = [];
    for (const {query, file} of questions) {
      const start = performance.now();
      const hits = await index.search(query, 7);
      const top = hits.slice(0, 5).map(h => h.path);
      rows.push({query, file, top, rank: top.indexOf(file) + 1 || null, ms: performance.now() - start});
    }
    const score = k => rows.filter(r => r.rank && r.rank <= k).length;
    const times = rows.map(r => r.ms).sort((a,b) => a-b);
    passes.push({phase, top1: score(1), top3: score(3), top5: score(5), p50: times[Math.ceil(times.length * 0.5) - 1], p95: times[Math.ceil(times.length * 0.95) - 1], rows});
  }
  assert.equal(network, 0);
  fs.writeFileSync(output, JSON.stringify({suite, version: 2, questionsHash: createHash('sha256').update(JSON.stringify(questions)).digest('hex'),
    backend: 'lexical', network, passes}, null, 2), {flag:'wx'});
  console.log(passes.map(({rows,...summary}) => summary));
}
main().finally(() => fs.rmSync(temp, {recursive:true, force:true}));
