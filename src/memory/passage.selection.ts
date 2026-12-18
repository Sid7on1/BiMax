import { contentStems } from './sufficiency';

/**
 * Local weighted coverage. Each query term contributes log(1 + N/df) once.
 * Greedily maximize the additional coverage per slot. This is intentionally
 * sparse: a long source retains only matches, never a vocabulary per line.
 * Input order breaks ties. A caller can pin an already-ranked first result.
 */
export function selectPassages(
  texts: readonly string[], query: string, limit: number, pinFirst = false,
): { picks: number[]; weight: Map<string, number> } {
  const wanted = new Set(contentStems(query));
  const df = new Map<string, number>();
  const hits: { index: number; terms: string[] }[] = [];
  if (wanted.size) {
    for (let i = 0; i < texts.length; i++) {
      const terms = contentStems(texts[i]).filter(term => wanted.has(term));
      if (!terms.length) continue;
      for (const term of terms) df.set(term, (df.get(term) ?? 0) + 1);
      hits.push({ index: i, terms });
    }
  }
  const weight = new Map([...df].map(([term, n]) => [term, Math.log1p(texts.length / n)]));
  const picks: number[] = [];
  if (pinFirst && texts.length && limit > 0) {
    picks.push(0);
    if (hits[0]?.index === 0) for (const term of hits[0].terms) wanted.delete(term);
  }
  while (picks.length < limit && wanted.size) {
    let best: typeof hits[number] | undefined;
    let score = 0;
    for (const hit of hits) {
      let gain = 0;
      for (const term of hit.terms) if (wanted.has(term)) gain += weight.get(term)!;
      if (gain > score) { best = hit; score = gain; }
    }
    if (!best) break;
    picks.push(best.index);
    for (const term of best.terms) wanted.delete(term);
  }
  return { picks, weight };
}

/**
 * Discount repeated code in the short list only. The source index already
 * accounts for paths and query relevance. Compare ordered token triples
 * from the body so wrappers under different filenames still look alike.
 * Rank one is fixed, and even exact copies can fill unused slots.
 */
export function diverseCodeHits(ids: string[], texts: ReadonlyMap<string, string>, limit: number): string[] {
  if (limit <= 1 || ids.length <= limit) return ids.slice(0, limit);
  const pool = ids.map((id, index) => {
    const text = texts.get(id) ?? '';
    const newline = text.indexOf('\n');
    const header = newline > 0 ? text.slice(0, newline) : '';
    const body = header.includes(' :: ') && /\(lines \d+-\d+\)$/.test(header) ? text.slice(newline + 1) : text;
    const words = body.slice(0, 8192).match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
    const grams = new Set<string>();
    for (let i = 2; i < words.length; i++) grams.add(words[i - 2] + ' ' + words[i - 1] + ' ' + words[i]);
    return { id, grams, rank: index + 1, overlap: 0 };
  });
  const selected: string[] = [];
  let best = 0;
  while (selected.length < limit && pool.length) {
    const [last] = pool.splice(best, 1);
    selected.push(last.id);
    if (selected.length === limit) break;
    let value = -1;
    pool.forEach((candidate, index) => {
      const a = last.grams, b = candidate.grams;
      let shared = 0;
      for (const gram of a) if (b.has(gram)) shared++;
      const similarity = shared ? shared / (a.size + b.size - shared) : 0;
      candidate.overlap = Math.max(candidate.overlap, similarity);
      const gain = (1 - candidate.overlap ** 2) / candidate.rank;
      if (gain > value) { value = gain; best = index; }
    });
  }
  return selected;
}
