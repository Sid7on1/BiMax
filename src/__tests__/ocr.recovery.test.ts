import { readVisionPages } from '../documents/ocr';

const record = (path: string, text: string, error?: string) => JSON.stringify({ path, text, error, lines: text ? 1 : 0 }) + '\n';

test('a stalled native reader loses no completed results and only retries unfinished pages', async () => {
  const runs: string[][] = [];
  let total = 0;
  const pages = await readVisionPages(['a','b','c'], async (paths, mode, timeout) => {
    runs.push([mode, ...paths]);
    total += timeout;
    if (mode === 'normal') throw Object.assign(new Error(), { killed: true, stdout: record('a', 'first') + '{"path":' });
    if (mode === 'cpu') throw Object.assign(new Error(), { killed: true, stdout: record('b', 'second') });
    return record('c', 'third');
  });
  expect(total).toBeLessThan(180_000);
  expect(runs).toEqual([['normal','a','b','c'], ['cpu','b','c'], ['fast','c']]);
  expect(pages.map(p => p.text)).toEqual(['first','second','third']);
  expect(pages.every(p => p.confidence === undefined)).toBe(true);
});

test('page errors and unrecovered timeouts remain explicit in their original positions', async () => {
  const pages = await readVisionPages(['a','b','c'], async (_, mode) => {
    if (mode === 'normal') throw Object.assign(new Error(), {
      stdout: record('a', '', 'Unreadable image') + record('b', 'second'),
    });
    throw Object.assign(new Error(), { killed: true });
  });
  expect(pages).toMatchObject([{ error: 'Unreadable image' }, { text: 'second' }, { imagePath: 'c', error: expect.any(String) }]);
  await expect(readVisionPages(['a'], async () => record('b', 'wrong'))).rejects.toThrow(/out of order/);
});
