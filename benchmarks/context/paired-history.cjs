/* global require, process, global, console, performance, structuredClone, Buffer, __filename */
// Offline request comparison. Usage and limits in docs/CONTEXT-IMPLEMENTATION-PLAN.md.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { join, resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { countTokens } = require('gpt-tokenizer');
const [base, candidate, suite, out] = process.argv.slice(2).map(x => resolve(x));
const dir = join(suite, 'benchmarks/autonomy/tasks');
const temp = fs.mkdtempSync(join(os.tmpdir(), 'bimax-pairs-'));
process.env.BIMAX_STATE_DIR = process.env.BIMAX_BREAKGLASS_DIR = temp;
let network = 0;
global.fetch = async () => { network++; throw Error('Offline evaluation'); };
require('tsx/cjs');
const { runPaired, writeReport } = require(join(base, 'src/eval/paired.runner.ts'));

const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(name, index) {
  const root = join(dir, name);
  const file = JSON.parse(fs.readFileSync(join(root, 'trajectory.json')))[0].args.path;
  const code = fs.readFileSync(join(root, 'fixture', file), 'utf8').slice(0, 1800);
  const messages = [];
  const revisions = [];
  const group = ['unique', 'occasional', 'frequent'][index % 3];
  for (let i = 0; i < 12; i++) {
    const id = 'call_' + i;
    const repeat = i > 0 && i !== 6 && i !== 11 && (group === 'frequent' || (group === 'occasional' && i % 4 === 1));
    const revision = repeat ? revisions.at(-1) : hash([name, code, i]).slice(0, 12);
    revisions.push(revision);
    messages.push({ role: 'user', content: 'Check the working copy of ' + file + ' at checkpoint ' + i },
      { role: 'assistant', tool_calls: [{ id, type: 'function', function: {
        name: 'ReadFileTool', arguments: JSON.stringify({ path: file }) } }] },
      { role: 'tool', tool_call_id: id, content: '<untrusted source="file: ' + file + '">\n// build ' + revision + '\n' + code + '\n</untrusted>' },
      { role: 'assistant', content: 'Inspected checkpoint ' + i + '.' });
  }
  messages.push({ role: 'user', content: 'Give the first build id.' },
    { role: 'user', origin: 'steering', content: 'Correction, give the latest build id.' });
  const answer = revisions.at(-1);
  return { name, group, answer, inputs: [messages, [...messages, { role: 'assistant', content: answer },
    { role: 'user', content: 'Which build did you first observe?' }]], first: revisions[0] };
}
const cases = fs.readdirSync(dir).sort().map(fixture);
assert.equal(cases.length, 30);

// This stand-in sees only the prepared request. It cannot attest to model quality.
function extract(messages) {
  const builds = messages.filter(m => m.role === 'tool').map(m => m.content.match(/\/\/ build ([a-f0-9]+)/)?.[1]).filter(Boolean);
  return (messages.at(-1).content.includes('latest') ? builds.at(-1) : builds[0]) || 'unknown';
}
function engine(root) {
  const { AgentLoop } = require(join(root, 'src/core/agent.loop.ts'));
  const { ToolRegistry } = require(join(root, 'src/tools/tool.registry.ts'));
  return async ({pairIndex}) => {
    const observations = [];
    for (const input of cases[pairIndex].inputs) {
      const start = performance.now();
      let answer = '', request, payload, visible;
      const llm = { async *chat(messages, {system, tools}) {
        assert(!request, 'unexpected additional request');
        request = structuredClone({ system, tools, messages });
        const text = extract(messages);
        payload = performance.now() - start;
        yield {type: 'token', text};
      } };
      const loop = new AgentLoop(llm, new ToolRegistry(), undefined, 128000);
      for await (const part of loop.execute(structuredClone(input), 'local', {
        maxIterations: 1, contextMode: 'smart', skipRepoMap: true,
      })) {
        if (part.trim()) visible ??= performance.now() - start;
        answer += part;
      }
      observations.push({ request, answer: answer.trim(), payload, visible });
    }
    return {claimedSuccess: true, value: observations};
  };
}

// Require the entire transcript to be recoverable in order. A reference may
// resolve only to a prior verbatim copy with the same source and arguments.
function verify(original, observed, answer) {
  assert.equal(observed.answer, answer, 'wrong version');
  const actual = observed.request.messages;
  assert.equal(actual.length, original.length, 'missing evidence');
  const full = new Map();
  for (let i = 0; i < original.length; i++) {
    const m = actual[i];
    if (m.role !== 'tool' || m.content === original[i].content) {
      assert(hash(original[i]) === hash(m), 'changed message');
      if (m.role === 'tool') full.set(m.tool_call_id, i);
      continue;
    }
    const id = m.content.match(/\n\{"sameDisplayedReadAs":"([\w-]+)"\}\n<\/untrusted>$/)?.[1];
    const anchor = full.get(id);
    assert(anchor !== undefined, 'invalid read reference');
    assert.equal(actual[anchor - 1].tool_calls[0].function.arguments, actual[i - 1].tool_calls[0].function.arguments);
    const header = original[i].content.split('\n')[0];
    assert.equal(m.content, header + '\n' + JSON.stringify({sameDisplayedReadAs: id}) + '\n</untrusted>');
    assert(hash({...m, content: actual[anchor].content}) === hash(original[i]), 'lost version or metadata');
  }
}
function grade({value}, {pairIndex}) {
  const {name, group, inputs, answer, first} = cases[pairIndex];
  try {
    verify(inputs[0], value[0], answer);
    verify(inputs[1], value[1], first);
    const [a,b] = value.map(x => Buffer.from(JSON.stringify(x.request)));
    let shared = 0;
    while (shared < Math.min(a.length,b.length) && a[shared] === b[shared]) shared++;
    return { accepted: true, reason: 'both answers and all evidence matched', evidence: {
      name, group, tokens: countTokens(a.toString()) + countTokens(b.toString()), bytes: a.length+b.length,
      prefixBytes: shared, suffixBytes: b.length-shared, payloadMs: value[0].payload, visibleMs: value[0].visible,
      followPayloadMs: value[1].payload, followVisibleMs: value[1].visible,
      requestHash: hash(value.map(v => v.request)),
    } };
  } catch (error) { return {accepted: false, reason: name + ' ' + error.message.slice(0,100)}; }
}

async function main() {
  const {inputs, answer, first} = cases[2];
  const good = {request: {messages: inputs[0]}, answer};
  verify(inputs[0], good, answer);
  for (const sabotage of [
    x => {x.answer = first;}, x => {x.answer = '';}, x => x.request.messages.pop(),
    x => {x.request.messages[46].content = inputs[0][2].content;},
    x => {x.request.messages[2].content = '\n{"sameDisplayedReadAs":"call_1"}\n</untrusted>';},
  ]) {
    const bad = structuredClone(good);
    sabotage(bad);
    assert.throws(() => verify(inputs[0], bad, answer));
  }
  const stale = structuredClone(good);
  stale.request.messages[46].content = inputs[0][2].content.split('\n')[0] + '\n{"sameDisplayedReadAs":"call_0"}\n</untrusted>';
  assert.throws(() => verify(inputs[0], stale, answer), /lost version/);
  const report = await runPaired({
    config: {name: 'paired-history', pairs: cases.length, qualityRegressionMargin: 0,
      minImprovementFraction: 0.1, minPairedSuccessFraction: 1},
    baseline: engine(base), candidate: engine(candidate), grade, manifestFiles: [__filename],
  });
  writeReport(out, {...report, fixtureHash: hash(cases), network, jointPeakKiB: process.resourceUsage().maxRSS});
  console.log(report.baseline.accepted, report.candidate.accepted, report.comparison.verdict, network);
  for (const run of report.runs.filter(r => r.status !== 'accepted').slice(0,2)) console.log(run.error || run.gradeReason);
  if (network || report.comparison.pairedSuccessN !== cases.length) process.exitCode = 1;
}
main().finally(() => fs.rmSync(temp, {recursive:true,force:true}));
