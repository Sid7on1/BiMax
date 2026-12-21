/* global process, require, __dirname */
// Combine the offline receipts without copying package sources, prompts or episodes.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const assert = require('node:assert/strict');
const [dir, output] = process.argv.slice(2);
const json = file => JSON.parse(fs.readFileSync(path.join(dir,file)));
const digest = data => createHash('sha256').update(data).digest('hex');
const hash = data => digest(JSON.stringify(data));
const one = folder => {
  const files = fs.readdirSync(path.join(dir,folder)).filter(f => f.endsWith('.json'));
  assert.equal(files.length,1);
  return json(path.join(folder,files[0]));
};
function tree(folder) {
  const root = path.join(dir,folder);
  return hash(fs.readdirSync(root,{recursive:true,withFileTypes:true})
    .filter(d => d.isFile() && d.name !== '.DS_Store')
    .map(d => path.relative(root,path.join(d.parentPath,d.name))).sort()
    .map(f => [f,digest(fs.readFileSync(path.join(root,f)))]));
}
const sum = (rows,k) => rows.reduce((a,r) => a+r[k],0);
const round = n => Math.round(n*100)/100;
const median = xs => round(xs.sort((a,b) => a-b)[Math.ceil(xs.length/2)-1]);

function evaluate(arm) {
  const tasks = arm+'-tasks/benchmarks/autonomy';
  const repairs = one(tasks+'/results');
  assert.equal(tree(tasks+'/tasks'),tree('suite/benchmarks/autonomy/tasks'));
  assert.equal(repairs.tasks.length,30);
  const edits = [], calls = [];
  let repeats = 0;
  for (const t of repairs.tasks) {
    assert(t.passed && t.episode.chainOk && t.check.exitCode === 0 && t.sourceChanges.length, t.id);
    assert(t.sourceChanges.every(c => c.before && c.after && c.before !== c.after));
    edits.push([t.id,t.sourceChanges]);
    const rows = fs.readFileSync(path.join(dir,arm+'-tasks',t.episode.file),'utf8').trim().split('\n').map(JSON.parse);
    let prev = '';
    for (const {h,...data} of rows) {
      assert.equal(h,digest(prev+'|'+JSON.stringify(data)));
      prev = h;
    }
    assert.equal(rows.shift().id,t.episode.id);
    assert.equal(sum(rows.map(r => r.response.usage),'prompt'),t.totalPromptTokens);
    const sequence = rows.flatMap(r => r.response.toolCalls.map(c => hash([c.name,c.args])));
    assert.equal(sequence.length,t.toolCallCount);
    repeats += sequence.length-new Set(sequence).size;
    calls.push(...sequence);
  }
  const ctx = one(arm+'-context');
  const retrieval = json(arm+'-retrieval.json');
  assert.equal(retrieval.suite,'engine');
  assert.equal(retrieval.version,2);
  assert.equal(retrieval.questionsHash,hash(require('./retrieval.v2.json').engine.map(([query,file]) => ({query,file}))));
  assert.equal(retrieval.network,0);
  assert.equal(retrieval.passes.length,2);
  for (const pass of retrieval.passes) {
    const {rows} = pass;
    assert.equal(rows.length,50);
    assert.equal(new Set(rows.map(r => r.query)).size,50);
    assert.equal(hash(rows.map(({query,file}) => ({query,file}))),retrieval.questionsHash);
    for (const row of rows) {
      assert(row.top.length > 0 && row.top.length <= 5);
      assert.equal(row.rank,row.top.indexOf(row.file) + 1 || null);
    }
    for (const k of [1,3,5]) assert.equal(pass['top'+k],rows.filter(r => r.rank && r.rank <= k).length);
  }
  return {
    sourceHash: tree(arm+'/src'),
    repairs: {accepted: repairs.summary.passed, diffHash:hash(edits), calls:calls.length,
      callSequenceHash:hash(calls), exactRepeats:repeats, estimatedInput:sum(repairs.tasks,'totalPromptTokens'),
      estimatedOutput:sum(repairs.tasks,'totalCompletionTokens')},
    context: {passed:ctx.summary.passed,graded:ctx.summary.graded,measured:ctx.summary.measured,
      outcomes:hash(ctx.cases.map(c => [c.id,c.outcome]))},
    suiteVersion: retrieval.version, questions: retrieval.questionsHash,
    searches: retrieval.passes.map(({rows,phase,top1,top3,top5,p50,p95}) => ({
      duplicates:rows.reduce((n,r) => n + r.top.length - new Set(r.top).size,0),
      phase,top1,top3,top5,p50Ms:round(p50),p95Ms:round(p95),rankingHash:hash(rows.map(r => r.top)),
      misses:rows.filter(r => !r.rank).map(r => r.file),
    })),
  };
}
const base = evaluate('base'), candidate = evaluate('candidate');
assert.deepEqual(candidate.repairs,base.repairs);
assert.deepEqual(candidate.context,base.context);
assert.equal(base.context.graded,base.context.passed);
assert.equal(base.questions,candidate.questions);
if (process.argv[4] === '--improve-retrieval') {
  assert.equal(candidate.searches[0].rankingHash,candidate.searches[1].rankingHash);
  for (const [i,c] of candidate.searches.entries()) {
    const b = base.searches[i];
    assert.equal(c.phase,b.phase);
    assert(c.top1 >= b.top1 && c.top3 >= b.top3);
    assert.equal(c.duplicates,0);
    assert(c.top5 > b.top5 && c.top5 === 50,'expected improved recall on all 50 queries');
  }
} else {
  assert.deepEqual(base.searches.map(p=>p.rankingHash),candidate.searches.map(p=>p.rankingHash));
}

const control = json('control.json'), pair = json('ab.json');
assert.equal(pair.fixtureHash,control.fixtureHash);
assert.equal(pair.configHash,control.configHash);
function observations(report,arm) {
  assert.equal(report.network,0);
  assert.equal(report.runs.length,60);
  assert(report.runs.every(r=>r.status==='accepted'));
  return report.runs.filter(r => r.arm===arm).map(r => r.gradeEvidence);
}
const before = observations(pair,'baseline'), after = observations(pair,'candidate');
for (const arm of ['baseline','candidate']) {
  assert.deepEqual(observations(control,arm).map(e=>e.requestHash),before.map(e=>e.requestHash));
}
for (const [i,a] of after.entries()) {
  const b = before[i];
  assert.equal(a.name,b.name);
  assert(a.tokens<=b.tokens && a.suffixBytes<=b.suffixBytes,a.name);
  if (a.group==='unique') assert.equal(a.requestHash,b.requestHash);
}
function metrics(rows,stats) {
  const times = rows.flatMap(r => [r.payloadMs,r.followPayloadMs]);
  const visible = rows.flatMap(r => [r.visibleMs,r.followVisibleMs]);
  assert([...times,...visible].every(Number.isFinite));
  return {accepted:stats.accepted, requests:times.length, estimatedInput:sum(rows,'tokens'),
    bytes:sum(rows,'bytes'), prefixBytes:sum(rows,'prefixBytes'), secondRequestSuffixBytes:sum(rows,'suffixBytes'),
    payloadMedianMs:median(times), firstTextMedianMs:median(visible),
    pairP50Ms:round(stats.p50Ms), pairP95Ms:round(stats.p95Ms), peakRssDeltaBytes:stats.peakRssDeltaBytes};
}
const report = {
  scope:'Offline scripted repairs, lexical search and synthetic history. Timings include a local stand-in only.',
  node:process.version, packageLock:digest(fs.readFileSync(path.join(__dirname,'../../package-lock.json'))),
  tools:Object.fromEntries(['paired-history.cjs','retrieval.cjs','retrieval.v2.json','compare.cjs','../autonomy/package-repairs.cjs','../autonomy/run.ts']
    .map(f => [f,digest(fs.readFileSync(path.join(__dirname,f)))])),
  taskHash:tree('suite/benchmarks/autonomy/tasks'), base,candidate,
  history:{fixtureHash:pair.fixtureHash,controlPairs:control.comparison.pairedSuccessN,
    pairs:pair.comparison.pairedSuccessN, timingVerdict:pair.comparison.verdict, jointPeakKiB:pair.jointPeakKiB,
    providerUsageCount:0, cacheReadTokens:null, uncachedTokens:null,
    baseline:metrics(before,pair.baseline),candidate:metrics(after,pair.candidate),
    byGroup:['unique','occasional','frequent'].map(group => {
      const a = before.filter(r=>r.group===group), b = after.filter(r=>r.group===group);
      return {group,pairs:a.length,before:sum(a,'tokens'),after:sum(b,'tokens')};
    })},
};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
