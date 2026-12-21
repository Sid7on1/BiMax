import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CodeIndex } from '../memory/code.index';

const repo = path.resolve(__dirname, '../..');
const suites: Record<'engine' | 'desktop', [string, string][]> = JSON.parse(
  fs.readFileSync(path.join(repo, 'benchmarks/context/retrieval.v2.json'), 'utf8'),
);

// Use the actual caller graph, sources and FTS postings. The signed worker
// independently checks the same questions through CodeSearchTool.
test.each(['engine', 'desktop'] as const)('%s search retains every v2 target in five distinct results', async suite => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-search-v2-'));
  const index = new CodeIndex(null, null, {
    root: path.join(repo, suite === 'desktop' ? 'app/src' : 'src'),
    storePath: path.join(temp, 'code.db'),
    coordinateWrites: true,
    excludePath: file => file.startsWith('__tests__/') || file === 'memory/code.eval.ts',
  });
  try {
    let pending = 1;
    for (let i = 0; pending && i < 40; ++i) ({ pending } = await index.sync(500));
    expect(pending).toBe(0);
    const misses = [];
    for (const [query, target] of suites[suite]) {
      const top = (await index.search(query, 7)).slice(0, 5).map(hit => hit.path);
      expect(new Set(top).size).toBe(top.length);
      if (!top.includes(target)) misses.push({ query, target, top });
    }
    expect(misses).toEqual([]);
  } finally {
    index.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}, 60_000);
