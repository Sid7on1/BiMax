import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { SpendLedger } from '../governor/spend.ledger';
import { createMemoryRetrieval } from '../memory/retrieval.factory';

test('isolated Sub-agent workers share the long run spend ledger and protect their own copies of guarded paths', async () => {
  // macOS TMPDIR usually lives under /var, which the filesystem veto rejects outright.
  const dir = realpathSync(mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'bimax-worker-shift-')));
  const checkout = path.join(dir, 'shift');
  const cwd = path.join(checkout, '.bimax', 'worktrees', 'isolated');
  mkdirSync(cwd, { recursive: true });
  const ledger = path.join(dir, 'spend.json');
  const requests: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', data => { raw += data; });
    req.on('end', () => {
      requests.push(raw);
      const write = requests.length === 1;
      const message = write
        ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function',
          function: { name: 'WriteFileTool', arguments: JSON.stringify({ path: 'keep.txt', content: 'A test write.' }) } }] }
        : { role: 'assistant', content: 'The protected file was left alone.' };
      const finish_reason = write ? 'tool_calls' : 'stop';
      const usage = { prompt_tokens: 400, completion_tokens: 10, total_tokens: 410 };
      if (JSON.parse(raw).stream) {
        const packet = { id: 'worker', model: 'budget-test', object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: message, finish_reason }], usage };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n');
      } else {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason }], usage }));
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';

  async function run() {
    // Load the actual worker sources, not a previously compiled copy in dist.
    const entry = [require.resolve('ts-node/register/transpile-only'), path.resolve(__dirname, '../engine/worker.folder.ts'),
      path.resolve(__dirname, '../engine/worker.entry.ts')].map(file => 'require(' + JSON.stringify(file) + ');').join('');
    const worker = new Worker(entry, {
      eval: true, stdout: true, stderr: true,
      workerData: { bimaxEngineRoot: cwd, cwd, agentType: 'BiMax', prompt: 'Create keep.txt if permitted, then report.',
        model: 'budget-test', parentMode: 'unattended', depth: 2, isolation: 'worktree', recoveryWorktree: { repoRoot: checkout, path: cwd } },
      env: {
        HOME: dir, PATH: process.env.PATH, NODE_ENV: 'test', BIMAX_BREAKGLASS_DIR: path.join(dir, 'profile'),
        BIMAX_STATE_DIR: path.join(dir, 'state'), BIMAX_KEY_LEDGER_PATH: 'memory', BIMAX_SOVEREIGN: '1',
        BIMAX_THREAD_ROOT: cwd, WORKSPACE_ROOT: cwd, BIMAX_UNATTENDED: '1', BIMAX_SHIFT_BRANCH: 'bimax/night-test',
        BIMAX_SHIFT_BUDGET_USD: '1', BIMAX_SHIFT_UNTIL: String(Date.now() + 60000), BIMAX_SPEND_LEDGER_PATH: ledger, BIMAX_SPEND_SCOPE: 'thread',
        BIMAX_THREAD_PROTECTED: JSON.stringify([path.join(checkout, '.git'), path.join(checkout, 'keep.txt')]),
        BIMAX_WORKER_ISOLATED: '1', BIMAX_DESKTOP_PROVIDER: 'openai', OPENAI_API_KEY: 'fake-fixture',
        BIMAX_DESKTOP_PROVIDER_BASE_URL: url, BIMAX_MODEL_PRICING_JSON: JSON.stringify({ 'openai:budget-test': { input: 1, output: 2 } }),
      },
    });
    const timeout = setTimeout(() => void worker.terminate(), 15000);
    try {
      return await new Promise<{ type: string; error?: string }>((resolve, reject) => {
        worker.on('message', message => {
          if (message.type === 'success' || message.type === 'error') resolve(message);
        });
        worker.once('error', reject);
        worker.once('exit', code => reject(new Error('Worker exited before delivering a result (' + code + ')')));
      });
    } finally {
      clearTimeout(timeout);
      await worker.terminate();
    }
  }

  try {
    const budget = new SpendLedger(ledger);
    expect(await run()).toMatchObject({ type: 'success' });
    expect(requests).toHaveLength(2);
    expect(budget.read('thread').scopeTotal).toBeCloseTo(0.00084, 7);
    expect(requests[0]).toContain('- keep.txt');
    expect(requests[0]).toContain('- .git');
    const result = JSON.parse(requests[1]).messages.find((message: { role: string }) => message.role === 'tool');
    expect(result?.content).toMatch(/user protected .keep\.txt/);
    expect(existsSync(path.join(cwd, 'keep.txt'))).toBe(false);
    // A later worker has its own run counter, but still shares the parent's durable ceiling.
    expect(budget.charge(0.99916, { daily: 0 }, 'thread').ok).toBe(true);
    expect(await run()).toMatchObject({ type: 'error' });
    expect(requests).toHaveLength(2);
    expect(budget.read('thread').scopeTotal).toBeCloseTo(1, 7);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}, 40000);

test.each(['', 'http://127.0.0.1:12345/v1'])('a desktop shift skips unmetered retrieval with embedding base %j', async embeddingBaseURL => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bimax-shift-memory-'));
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_THREAD_ROOT: dir,
    BIMAX_UNATTENDED: '1', BIMAX_SHIFT_BRANCH: 'bimax/night-test', BIMAX_SHIFT_BUDGET_USD: '1' });
  const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network retrieval'));
  const resolveChat = jest.fn(async () => null);
  try {
    const options = { resolveChat, localRerank: false, store: { projectRoot: dir },
      settings: { embeddingBaseURL, embeddingModel: 'fixture', embeddingDimensions: 384, rerankModel: 'fixture',
        configured: { embeddings: true, rerank: true } } };
    const retrieval = createMemoryRetrieval(options);
    expect(retrieval.memoryEmbeddings).toBeNull();
    expect(retrieval.memoryReranker).toBeNull();
    // Code search also receives the raw backends. Neither may open a request.
    expect(await retrieval.embeddings.embed(['example'], 'query')).toBeNull();
    expect(await retrieval.reranker.rerank('example', [{ id: 'a', text: 'example' }])).toBeNull();
    expect(resolveChat).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const local = createMemoryRetrieval({ ...options, localRerank: true });
    expect(local.localReranker).not.toBeNull();
    expect(local.memoryReranker).toBe(local.localReranker);
    delete process.env.BIMAX_UNATTENDED;
    const interactive = createMemoryRetrieval(options);
    expect(interactive.memoryEmbeddings).toBe(interactive.embeddings);
    expect(interactive.memoryReranker).toBe(interactive.reranker);
  } finally {
    fetch.mockRestore();
    env.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});
