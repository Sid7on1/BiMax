import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VectorStore } from '../memory/vector.store';
import {RemoteEmbeddingBackend} from '../memory/embeddings';
import {capabilitySnapshot,resetCapabilityStatus} from '../core/capability.status';
afterEach(resetCapabilityStatus);
const credentials={apiKey:'private-fixture-key',baseURL:'http://localhost:11434/v1'};
const reason=()=>capabilitySnapshot().find(x=>x.id==='embeddings')!;
test('stopped local service is diagnosed without leaking error text, key or input, then real use can recover',async()=>{
 let healthy=false;
 const backend=new RemoteEmbeddingBackend({resolve:async()=>credentials,model:'all-minilm',dimensions:2,transport:async()=>{
  if(!healthy)throw Object.assign(Error('private raw error'),{cause:{code:'ECONNREFUSED'}});
  return{ok:true,status:200,json:async()=>({data:[{index:0,embedding:[3,4]}]})};
 }});
 expect(await backend.embed(['private document'],'query')).toBeNull();expect(reason().reason).toContain('Open Ollama');
 expect(JSON.stringify(reason())).not.toMatch(/private raw error|private-fixture-key|private document/);
 healthy=true;expect(await backend.embed(['retry'],'query')).toEqual([[0.6,0.8]]);expect(reason().state).toBe('ready');
});
test.each(['timeout','json','network'])('failure class %s is truthful without claiming semantic recovery',async kind=>{
 const backend=new RemoteEmbeddingBackend({resolve:async()=>credentials,model:'fixture',timeoutMs:10,transport:async()=>{
  if(kind==='timeout')return new Promise<any>(()=>{});
  if(kind==='json')return{ok:true,status:200,json:async()=>{throw new SyntaxError('private response');}};
  throw Object.assign(Error('private URL secret'),{cause:{code:'ENOTFOUND'}});
 }});
 expect(await backend.embed(['input'],'query')).toBeNull();expect(reason().state).toBe('degraded');
 expect(reason().reason).toMatch(kind==='timeout'?/timed out/:kind==='json'?/unreadable JSON/:/could not be reached/);
 expect(JSON.stringify(reason())).not.toMatch(/private response|private URL secret/);
});

test('reopening memory preserves observed vectors and rejects other models and widths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bimax-memory-reopen-'));
  const storePath = join(dir, 'memory.json');
  const attempted: string[] = [];
  const open = (model: string, width: number, allowRepair = true) => {
    const backend = new RemoteEmbeddingBackend({
      resolve: async () => credentials, model, dimensions: 2048,
      transport: async (_url, init) => {
        // Query vectors still succeed. Fail the automatic passage repair
        // so a successful re-embedding cannot mask a stale-space match.
        const inputs: string[] = JSON.parse(init.body).input;
        attempted.push(...inputs);
        if (!allowRepair && inputs.includes('apricot'))
          throw new Error('passage unavailable');
        return { ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: Array(width).fill(1) }] }) };
      },
    });
    return new VectorStore(backend, null, { storePath, dedup: false });
  };
  try {
    const first = open('test-model', 64);
    await first.storeDocuments([{ id: 'a', text: 'apricot', tags: [] }]);
    expect(first.stats().embedded).toBe(1);
    for (const other of [open('different-model', 64, false), open('test-model', 32, false)]) {
      attempted.length = 0;
      await other.semanticSearch('unrelated', 1, 0);
      expect(attempted).toContain('apricot');
      expect(attempted.some(text => text.includes('unrelated'))).toBe(true);
      expect(other.stats()).toMatchObject({ embedded: 0, pending: 1, lastMode: { dense: false } });
    }
    const reopened = open('test-model', 64);
    const hits = await reopened.semanticSearch('unrelated', 1, 0);
    expect(hits[0]?.id).toBe('a');
    expect(reopened.stats()).toMatchObject({ embedded: 1, pending: 0, lastMode: { dense: true } });
    const changed = open('different-model', 64);
    expect(await changed.backfillEmbeddings()).toEqual({ embedded: 1, pending: 0 });
    await changed.semanticSearch('unrelated', 1, 0);
    expect(changed.stats().lastMode.dense).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
