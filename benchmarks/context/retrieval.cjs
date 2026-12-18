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
const desktopQuestions = [
  ["how many conversations can stay loaded under memory pressure", "main/thread.budget.ts"],
  ["where are provider secrets encrypted for storage", "main/provider.credentials.ts"],
  ["how long can a deleted conversation be restored from trash", "main/thread.bin.recovery.ts"],
  ["how are transcripts converted to markdown and html", "main/thread.export.ts"],
  ["where do keyword searches look inside older chat messages", "main/thread.search.ts"],
  ["which worker handles storage off the desktop main thread", "main/thread.storage.worker.ts"],
  ["where can I list local branches and inspect commit changes", "main/git.ts"],
  ["how is a separate working directory created for isolated edits", "main/isolated.project.ts"],
  ["how does the user review a patch before applying isolated changes", "main/isolated.handoff.ts"],
  ["how are installed dependencies copied to an isolated project", "main/isolated.dependencies.ts"],
  ["how is a previous file version restored after an edit", "main/thread.undo.ts"],
  ["how do I browse a folder without leaving the project directory", "main/project.files.ts"],
  ["why does the desktop load earlier history pages in batches", "main/thread.history.pages.ts"],
  ["how is a skill archive checked before import", "main/extension.archive.ts"],
  ["where are extension credentials kept separate from chat transcripts", "main/extension.credentials.ts"],
  ["how are icons loaded for extensions", "main/extension.icons.ts"]
].map(([query, file]) => ({query, file}));

// Keep the production retrieval evaluator untouched. The retired platform helper no longer exists.
const questions = desktop ? desktopQuestions : require(path.join(root, 'memory/code.eval.ts')).CODE_EVAL_CASES.filter(q => q.file !== 'computer/desktop.runtime.ts').concat([
  ['where do stale links outside my working folder get refused', 'tools/thread.scope.ts'],
  ['how does the worker ask the parent chat for permission', 'core/worker.approval.ts'],
  ['where is CPU capacity for spawning child agents calculated', 'core/subagent.capacity.ts'],
  ['how do I prevent two workers from editing overlapping paths', 'core/file.claims.ts'],
  ['why does an old background command still show as running', 'core/task.registry.ts'],
  ['what happens to the recovery checkpoint when an agent crashes', 'core/agent.checkpoint.ts'],
  ['how are results shared with sibling agents on the same team', 'core/subagent.context.ts'],
  ['where is the message budget after the reply reserve calculated', 'context/request.budget.ts'],
  ['how does an interrupted conversation preserve constraints and pending work', 'context/continuation.ts'],
  ['where do I recover archived tool output that was cleared', 'context/output.archive.ts'],
  ['how can I inspect the evidence carried by the latest request', 'context/inspector.ts'],
  ['how are identical shell results shared in conversation history', 'context/history.ts'],
  ['why does high effort retain more of my previous files', 'context/depth.ts'],
  ['where does reading untrusted files restrict later network commands', 'mind/taint.ts'],
  ['where does the app remember that I declined a host', 'security/network.consent.ts'],
  ['which guard refuses outbound provider calls in sovereign mode', 'security/egress.guard.ts'],
  ['where are projects prevented from installing hooks without my permission', 'tools/hooks.loader.ts'],
  ['where are durable conventions stored per project', 'memory/project.memory.ts'],
  ['how does the index notice when a source file is deleted', 'memory/code.index.ts'],
  ['where are reservations settled when a provider rejects a request', 'governor/token.ledger.ts'],
  ['how do I tell how long the model waited before streaming', 'telemetry/perf.ts'],
  ['how are recorded model requests matched to their original answers', 'mind/episode.recorder.ts'],
  ['which checks prevent a candidate winning by doing nothing', 'eval/paired.runner.ts'],
].map(([query, file]) => ({query, file})));
async function main() {
  assert.equal(new Set(questions.map(q => q.query)).size, desktop ? 16 : 50);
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
  fs.writeFileSync(output, JSON.stringify({questionsHash: createHash('sha256').update(JSON.stringify(questions)).digest('hex'),
    backend: 'lexical', network, passes}, null, 2), {flag:'wx'});
  console.log(passes.map(({rows,...summary}) => summary));
}
main().finally(() => fs.rmSync(temp, {recursive:true, force:true}));
