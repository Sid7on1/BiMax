/* global Buffer, ReadableStream, Response, fetch, require */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { modelTrace } = require('./model-trace.cjs');

async function fixture(t, handler) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'bimax-model-trace-'));
  const url = 'https://example.invalid/v1/chat/completions';
  const old = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  globalThis.fetch = handler;
  const finish = modelTrace(path.join(dir, 'trace'), url, ['secret-fixture']);
  const file = name => path.join(dir, 'trace', name + '.json');
  const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  return { url, finish, read, file };
}

test('records tool history, split UTF-8, interleaved calls, timings and usage without modifying the response', async t => {
  const frames = [
    { reasoning_content: 'omit-fixture' }, { content: 'Hello 🌏' },
    { tool_calls: [{ index: 0, id:'one', function:{name:'Read', arguments:'{"pa'} }] },
    { tool_calls: [{ index: 1, id:'two', function:{name:'List', arguments:'{}'} }] },
    { tool_calls: [{ index: 0, function:{arguments:'th":"a"}'} }] },
    { content: 'secret-' }, { content: 'fixture' },
  ];
  const wire = frames.map(delta => 'data: '+JSON.stringify({choices:[{index:0,delta}]})+'\r\n\r\n').join('') +
    'data: {"choices":[],"usage":{"prompt_tokens":77}}\n\ndata: [DONE]\n\n';
  const body = JSON.stringify({ messages:[{role:'tool', content:'source', tool_call_id:'old'},
    {role:'assistant',reasoning_content:'omit-fixture'}], tools:[{function:{name:'Read'}}], model:'m' });
  const { url, finish, read, file } = await fixture(t, async (_, opts) => {
    assert.equal(opts.body, body);
    return new Response(new ReadableStream({start(c) {
      for (const b of Buffer.from(wire)) c.enqueue(Uint8Array.of(b));
      c.close();
    }}),{headers:{'content-type':'text/event-stream'}});
  });
  const res = await fetch(url + '?unsafe=omit-fixture', {body, headers:{authorization:'omit-fixture'}});
  assert.equal(await res.text(), wire);
  await finish();
  const req = read('001.request'), {stream} = read('001.response');
  assert.equal(req.body.messages[0].content,'source');
  assert.equal(req.body.tools[0].function.name,'Read');
  assert.equal(stream.choices[0].content,'Hello 🌏[redacted]');
  assert.deepEqual(stream.choices[0].tool_calls.map(c => c.function.arguments), ['{"path":"a"}','{}']);
  assert.equal(stream.usage.prompt_tokens,77);
  assert.equal(stream.timing.length,6);
  assert.equal(stream.done,true);
  assert.doesNotMatch(JSON.stringify([req,stream]), /secret-fixture|omit-fixture/);
  assert.equal(fs.statSync(file('001.request')).mode & 0o077, 0);
});

test('captures errors and JSON responses while ignoring other network destinations', async t => {
  let calls=0;
  const { url, finish, read } = await fixture(t, async () => {
    if (++calls === 2) throw new TypeError('secret-fixture');
    return Response.json({error:{message:'secret-fixture'}},{status:429});
  });
  await fetch('https://example.org/other');
  await assert.rejects(fetch(url,{body:'{}'}),TypeError);
  const res=await fetch(url,{body:'{}'});
  assert.equal(res.status,429);
  await finish();
  assert.equal(read('001.response').error,'TypeError');
  assert.equal(read('002.response').body.error.message,'[redacted]');
});

test('incomplete events are flagged and never invented as completed output', async t => {
  const { url, finish, read } = await fixture(t,async () =>
    new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {"choices":',
      {headers:{'content-type':'text/event-stream'}}));
  await (await fetch(url,{body:'{}'})).text();
  await finish();
  const {stream}=read('001.response');
  assert.equal(stream.done,false);
  assert.equal(stream.invalid,1);
  assert.equal(stream.choices[0].content,'partial');
});

test('keeps the public effort setting without retaining nested provider output', async t => {
  const { url, finish, read } = await fixture(t, async () => Response.json({
    choices: [{ message: { content: 'visible', reasoning: { effort: 'low', text: 'omit-fixture' } } }],
  }));
  await fetch(url, { body: JSON.stringify({ reasoning: { effort: 'high', trace: 'omit-fixture' } }) });
  await finish();
  assert.deepEqual(read('001.request').body.reasoning, { effort: 'high' });
  const message = read('001.response').body.choices[0].message;
  assert.deepEqual(message, { content: 'visible', reasoning: { effort: 'low' } });
});

test('a solo run fails before dispatch when the spawn tool is visible', async t => {
  let sent = false;
  const { url, finish } = await fixture(t, async () => { sent = true; return Response.json({}); });
  const body = JSON.stringify({ tools: [{ function: { name: 'SpawnSubagentTool' } }] });
  await assert.rejects(fetch(url, { body }), /exposed delegation/);
  await finish();
  assert.equal(sent, false);
});

test('records dispatch before a dropped response and excludes headers', async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'trace-transport-'));
  const server = require('node:http').createServer((request, response) => {
    request.resume();
    request.on('end', () => response.destroy());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const stop = modelTrace(path.join(dir,'trace'), origin);
  t.after(async () => {
    await stop();
    server.close();
    fs.rmSync(dir, {recursive:true,force:true});
  });
  await assert.rejects(fetch(origin + '/v1/chat/completions', {
    method:'POST', body:'{}', headers:{'X-Custom':'private test marker'},
  }));
  const raw = fs.readFileSync(path.join(dir, 'trace', '001.response.json'), 'utf8');
  assert.ok(JSON.parse(raw).transport.sentMs >= 0);
  assert.doesNotMatch(raw,/private test marker/);
});
