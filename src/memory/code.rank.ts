import type { SqliteDB } from '../core/sqlite';

export type SourceFiles = Record<string, { s: number; i?: string[] }>;

// Question grammar adds accidental matches to comments. Exact identifier searches use the
// verbatim index and never pass through this filter.
const grammar = new Set(
  (
    'where what when which who whose why how would will can could should did do does need want ' +
    'have has any same me we get there more very much still about these their been them into our may if not before after ' +
    'than tell make let using across'
  ).split(' '),
);

type Hit = {
  id: string;
  best: number;
  named: number;
  terms: Map<string, { peak: number; total: number; count: number }>;
  callers: number;
  support: number;
  matches: number;
  imports: number;
  size: number;
};

const pathOf = (hit: Hit) => hit.id.slice(5, hit.id.lastIndexOf(':L'));

// A strong passage may be a consumer. Look for implementations reached by
// independent leading files, directly or via one intermediary. No traversal
// beyond indexed imports, no votes for a file without its own body evidence.
function sharedImplementation(leaders: Hit[], files: SourceFiles, hits: Map<string, Hit>, scores: Map<Hit, number>) {
  const roots = leaders.slice(0, 4).map(pathOf);
  const candidates = new Map<string, Set<string>>();
  for (const root of roots) {
    for (const dep of files[root].i ?? []) {
      if (leaders[4] && dep === pathOf(leaders[4])) return undefined; // The diversity slot already covers a dependency.
      const hit = hits.get(dep);
      if (!hit || hit.terms.size < 2 || roots.includes(dep) || scores.get(hit)! < 0.5) continue;
      if (!candidates.has(dep)) candidates.set(dep, new Set());
      candidates.get(dep)!.add(root);
    }
  }
  if (!candidates.size) return undefined;
  // Each root gets at most one vote. Cap indirect evidence and discount
  // common utilities by their total number of callers.
  const indirect = new Set<string>();
  for (const root of roots) {
    for (const via of files[root].i ?? []) {
      if (roots.includes(via)) continue;
      for (const dep of files[via]?.i ?? []) {
        const direct = candidates.get(dep);
        if (!direct || direct.has(root)) continue;
        indirect.add(dep);
      }
    }
  }
  let winner: Hit | undefined;
  let best = 0;
  for (const [dep, direct] of candidates) {
    const hit = hits.get(dep)!;
    // The diversity slot can corroborate the three passage leaders, but a
    // dependency picked by the graph should not cast a full vote of its own.
    const votes = direct.size - (direct.has(roots[3]) ? 0.5 : 0) + (indirect.has(dep) ? 0.5 : 0);
    if (votes <= 1 || votes / hit.callers <= 1 / roots.length) continue;
    const value = scores.get(hit)! * votes / hit.callers;
    if (value > best) { winner = hit; best = value; }
  }
  return winner;
}

// Check the two diversity slots against the original passage ranking.
// A relevant caller can explain how a matching dependency is used, and a
// shared helper may delegate most of its vocabulary to those callers.
function balanceShortlist(
  leaders: Hit[], ranked: Hit[], files: SourceFiles, scores: Map<Hit, number>,
  terms: string[], specialist: Hit | undefined,
) {
  if (leaders.length < 5) return;
  const slot = scores.get(leaders[3])! < scores.get(leaders[4])! ? 3 : 4;
  const weakest = leaders[slot];
  const retained = leaders.slice(0, 5).filter(h => h !== weakest);
  const imports = retained.map(h => new Set(files[pathOf(h)].i));
  const votes = (hit: Hit) => imports.filter(deps => deps.has(pathOf(hit))).length;
  let replacement: Hit | undefined;
  for (const [index, hit] of ranked.entries()) {
    if (scores.get(hit)! <= scores.get(weakest)!) break;
    if (leaders.slice(0, 5).includes(hit)) continue;
    const path = pathOf(hit);
    if (index < 5 && hit.terms.size >= 2) {
      // Keep a near-complete implementation reached from the best passage.
      // Also recognize verb → implementation names (parse/parser, collect/collector).
      const direct = files[pathOf(ranked[0])].i?.includes(path) && hit.terms.size >= terms.length - 1;
      const parts = path.toLowerCase().split(/[./_-]/);
      const role = terms.some(t => t.length >= 4 && parts.some(p => p === t + 'or' || p === t + 'er' || t.endsWith('e') && p === t + 'r'));
      if (direct || role) { replacement = hit; break; }
    }
    if (!hit.named) continue;
    const caller = index < 5 && hit.terms.size > weakest.terms.size &&
      retained.some(other => files[path].i?.includes(pathOf(other)));
    const shared = hit.callers >= 2 && hit.callers <= retained.length && votes(hit) === hit.callers;
    if (caller || shared) { replacement = hit; break; }
  }
  // Repeated evidence for the rarest word can rescue a specialist, unless
  // multiple retained callers already corroborate the current suggestion.
  if (!replacement && specialist && votes(weakest) < 2 && !leaders.slice(0, 5).includes(specialist) &&
      scores.get(specialist)! > scores.get(weakest)!) {
    replacement = specialist;
  }
  // A caller just outside the passage slots may corroborate a narrower
  // dependency. Do not promote a common utility over a more specific file.
  if (!replacement && !weakest.named) {
    const near = ranked.slice(0, 5).filter(h => !retained.includes(h));
    replacement = ranked.find(hit => scores.get(hit)! > scores.get(weakest)! && !retained.includes(hit) &&
      hit.terms.size >= 3 && hit.callers < weakest.callers && hit.matches === hit.callers && votes(hit) > 0 &&
      near.some(other => files[pathOf(other)].i?.includes(pathOf(hit))));
  }
  // IPC and worker entry points often lack an import edge. A compound
  // implementation name can connect them to the leading passage. Require
  // both a query term and a distinct shared component in the basename,
  // plus stronger local evidence than the unnamed graph suggestion.
  if (!replacement) {
    const stem = (hit: Hit) => pathOf(hit).split('/').pop()!.replace(/\.[^.]+$/, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
    if (stem(weakest).some(part => weakest.terms.has(part))) return;
    const leading = new Set(stem(leaders[0]).filter(part => part.length >= 4));
    replacement = ranked.find(hit => {
      if (!hit.named || hit.terms.size < 2 || leaders.includes(hit) || scores.get(hit)! <= scores.get(weakest)!) return false;
      const name = stem(hit);
      return name.some(part => hit.terms.has(part) && !leading.has(part)) &&
        name.some(part => leading.has(part) && (!terms.includes(part) || files[pathOf(hit)].i?.includes(pathOf(leaders[0]))));
    });
  }
  if (replacement) {
    leaders[slot] = replacement;
    leaders.splice(5, 0, weakest);
  }
}

// Break close calls using agreement within the shortlist. Only actual
// imports from other ranked files count, never global module popularity.
function preferImplementation(leaders: Hit[], files: SourceFiles, confidence: (h: Hit) => number, termCount: number) {
  const shortlist = leaders.slice(0, 5);
  const first = shortlist[0];
  const imports = (from: Hit, to: Hit) => from !== to && files[pathOf(from)].i?.includes(pathOf(to));
  if (shortlist.some(h => imports(h, first))) return;

  // A single leaf dependency covering the entire query can be the actual
  // implementation even if its caller has a more literal filename. Require
  // comparable passage strength and don't choose arbitrarily between peers.
  const leaves = shortlist.filter(hit => imports(first, hit) && !hit.imports &&
    hit.terms.size === termCount && hit.best >= first.best * 0.9);
  let winner = first;
  let best = confidence(first);
  for (const [i, hit] of shortlist.entries()) {
    if (!i || !hit.named || hit.named < first.named || hit.terms.size < 2) continue;
    // The last two slots are for diversity. Require a direct link to the
    // leading passage before promoting one of those over the main results.
    if (i >= 3 && !imports(first, hit)) continue;
    const callers = shortlist.filter(h => imports(h, hit)).length;
    // In the absence of import votes, a named result must also improve
    // either the strongest passage or distinct query coverage.
    const gain = callers ? 1 + callers / (1 + callers)
      : Math.max(hit.best / first.best, Math.sqrt(hit.terms.size / first.terms.size));
    if (gain <= 1) continue;
    const score = confidence(hit) * gain;
    if (score > best) {
      winner = hit;
      best = score;
    }
  }
  if (leaves.length === 1) winner = leaves[0];
  if (winner !== first) {
    leaders.splice(leaders.indexOf(winner), 1);
    leaders.unshift(winner);
  }
}

/** Use the existing FTS postings, never file contents, to find relevant implementations behind callers. */
export function rankSourceFiles(
  db: SqliteDB,
  files: SourceFiles,
  words: string[],
  allowed: (id: string) => boolean,
  depth: number,
  idsByRow: ReadonlyMap<number, string>,
  locations: Map<string, number>,
): string[] | undefined {
  // Accumulate file and passage evidence together without loading source text.
  const terms = words.filter((word) => !grammar.has(word));
  if (terms.length < 3 || terms.length > 12) return undefined;
  // FTS5 adds the BM25 contribution of each phrase. Accumulate them in one
  // pass over the postings rather than sorting and joining the union again.
  const stmt = db.prepare('SELECT rowid AS rid, -bm25(source_words,0,1,1) AS score FROM source_words WHERE source_words MATCH ? LIMIT 4097');
  const filenames = db.prepare('SELECT rowid AS rid FROM source_words WHERE source_words MATCH ? LIMIT 4097');
  const hits = new Map<string, Hit>();
  const passages = new Map<number, { id: string; file: Hit; sum: number }>();
  const frequencies = new Map<string, number>();
  const pathMatches = new Set<number>();
  for (const term of terms) {
    const named = new Set<number>();
    for (const row of filenames.iterate('filename: "' + term + '"')) {
      named.add(row.rid);
      pathMatches.add(row.rid);
    }
    // Extremely broad queries fall back to ordinary FTS ranking. Never use
    // the first page of an unordered scan as if it were a ranked result.
    if (pathMatches.size > 4096) return undefined;
    let count = 0;
    for (const row of stmt.iterate('{parts body}: "' + term + '"')) {
      if (++count > 4096) return undefined;
      let passage = passages.get(row.rid);
      if (!passage) {
        const id = idsByRow.get(row.rid);
        if (!id || !allowed(id)) continue;
        const file = id.slice(5, id.lastIndexOf(':L'));
        const source = files[file];
        if (!source) continue;
        let hit = hits.get(file);
        if (!hit) {
          hit = { id, best: 0, named: 0, terms: new Map(), callers: 0, matches: 0, support: 0,
            imports: source.i?.length ?? 0, size: 1 + source.s / 2048 };
          hits.set(file, hit);
        }
        passage = { id, file: hit, sum: 0 };
        passages.set(row.rid, passage);
        if (passages.size > 4096) return undefined;
      }
      passage.sum += row.score;
      const score = named.has(row.rid) ? row.score * 1.15 : row.score;
      let v = passage.file.terms.get(term);
      if (!v) {
        if (named.has(row.rid)) passage.file.named++;
        frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
        passage.file.terms.set(term, (v = { peak: score, total: 0, count: 0 }));
      }
      v.peak = Math.max(v.peak, score);
      v.count++;
      v.total += score;
    }
  }
  if (hits.size <= 5) return undefined;
  const sorted = Array.from(passages, ([rid, p]) => ({rid, ...p, score: p.sum * (pathMatches.has(rid) ? 1.15 : 1)}))
    .sort((a, b) => b.score - a.score || a.rid - b.rid);
  const max = sorted[0].score;
  if (!(max > 0)) return undefined;
  const ids: string[] = [];
  for (const { rid, id, file, score } of sorted) {
    if (ids.length < depth) ids.push(id);
    if (!file.best) {
      file.id = id;
      file.best = score;
    }
    locations.set(id, rid);
  }
  for (const [file, entry] of Object.entries(files)) {
    const strength = (hits.get(file)?.best ?? 0) / max;
    for (const dep of entry.i ?? []) {
      const h = hits.get(dep);
      if (h) {
        h.callers++;
        if (strength) h.matches++;
        h.support += strength ** 2;
      }
    }
  }
  // Preserve the strongest passages. Reserve some diversity for dependencies corroborated
  // by several callers and for evidence spread over several declarations in one source.
  let dependency: Hit | undefined, specialist: Hit | undefined, dispersed: Hit | undefined;
  let strongest = 0,
    specificity = 0,
    distributed = 0,
    full = 0;
  const scores = new Map<Hit, number>();
  for (const h of [...hits.values()].sort((a,b) => b.best - a.best)) {
    const local = h.best / max;
    const related = h.callers >= 2 && h.terms.size >= 2;
    const support = related ? h.support / (2 + h.callers) : 0;
    const size = h.size * 2048;
    // Dampen high fan-out and long files so a large barrel module cannot
    // outvote a focused implementation just by mentioning more terms.
    const weight = ((1 + support) * (Math.min(6, 1 + h.callers) / (1 + h.imports)) ** 0.25) / size ** 0.35;
    let breadth = 0,
      mass = 0;
    for (const [term, v] of h.terms) {
      breadth += Math.sqrt(v.total);
      mass += Math.log1p(v.total);
      if (related && v.count > 1) {
        const salience = Math.sqrt((v.total * v.peak) / (h.size * (1 + h.imports))) / frequencies.get(term)! ** 1.5;
        if (salience > specificity) {
          specialist = h;
          specificity = salience;
        }
      }
    }
    if (h.terms.size === terms.length) full++;
    scores.set(h, local + 0.1 * weight * breadth);
    if (!related) continue;
    const centrality = (support * Math.cbrt(h.callers / (h.callers + 2))) / ((1 + h.imports) * h.size) ** 0.125;
    if (h.matches === h.callers && centrality > strongest) {
      strongest = centrality;
      dependency = h;
    }
    const distributedScore = Math.exp(mass / terms.length) * weight * Math.sqrt(1 - local);
    if (distributedScore > distributed) {
      dispersed = h;
      distributed = distributedScore;
    }
  }
  const ranked = [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!);
  // Within the leading passages, reward coverage corroborated across declarations.
  const evidence = (h: Hit) => scores.get(h)! * Math.sqrt(
    [...h.terms.values()].reduce((sum, v) => sum + 1 + Math.log(v.count), 0) / h.size ** 0.25,
  );
  const selected = new Set(ranked.slice(0, 3).sort((a, b) => evidence(b) - evidence(a)));
  // When several pages of sources match every term, prefer direct
  // evidence to indirect votes from callers.
  const fourth = dependency && full < 10 ? dependency : ranked[3];
  selected.add(fourth);
  const extra = full > 1 ? dispersed : specialist;
  // Give an implementation a place next to its callers. A filename alone
  // is never evidence. Require corroborating terms in the passage index.
  let focused: Hit | undefined;
  let bestFocus = 0;
  for (const h of ranked) {
    if (!h.named || h.terms.size < 2 || selected.has(h)) continue;
    let mentions = 0;
    for (const term of h.terms.values()) mentions += term.count;
    // Prefer direct passage evidence, then repeated mentions in a small
    // module over a broad aggregator that imports many other modules.
    const focus = scores.get(h)! ** 2 * h.named * Math.sqrt(Math.log1p(mentions) / (h.size * (1 + h.imports)));
    if (focus > bestFocus) { focused = h; bestFocus = focus; }
  }
  if (focused && (selected.size < 4 || !extra || selected.has(extra) ||
      scores.get(focused)! > scores.get(extra)! + scores.get(fourth)!)) {
    selected.add(focused);
  }
  if (extra) selected.add(extra);
  const leaders = [...selected];
  if (leaders.length >= 4) {
    const shared = sharedImplementation(leaders, files, hits, scores);
    if (shared && leaders.length === 4) leaders.push(shared);
    else if (shared && !selected.has(shared)) {
      const slot = scores.get(leaders[3])! < scores.get(leaders[4])! ? 3 : 4;
      const displaced = leaders[slot];
      leaders[slot] = shared;
      leaders.splice(5, 0, displaced);
    }
  }
  // Reward compound names only when the matching terms occur in the code too.
  const confidence = (h: Hit) => evidence(h) * Math.max(1, h.named);
  const best = leaders.slice(1, 5).reduce((a, b) =>
    b.named > 1 && confidence(b) > confidence(a) ? b : a, leaders[0]);
  if (best !== leaders[0]) {
    leaders.splice(leaders.indexOf(best), 1);
    leaders.unshift(best);
  }
  preferImplementation(leaders, files, confidence, terms.length);
  // Require a repeated anchor and at least one independently repeated term.
  // A common utility or a file repeating one keyword does not qualify.
  const rarest = Math.min(...frequencies.values());
  const repeated = specialist && [...specialist.terms].filter(([, v]) => v.count > 1);
  const anchored = repeated && repeated.length >= 2 && repeated.some(([t]) => frequencies.get(t) === rarest);
  balanceShortlist(leaders, ranked, files, scores, terms, anchored ? specialist : undefined);
  return [...new Set([...leaders.map(h => h.id), ...ranked.slice(0, depth).map((h) => h.id), ...ids])].slice(0, depth);
}
