export function numberSourceLines(text: string): string | undefined {
  if (!text.includes('\n') || text.includes('\0')) return undefined;
  const lines = text.split('\n');
  if (lines.length > 600) return undefined;
  return lines.map((line, i) => !line && i === lines.length - 1 ? '' : (i + 1) + ': ' + line).join('\n');
}

// Choose only from an already authorized complete snapshot. Keep ranges separate
// so an omitted span can never become edit evidence by joining its neighbours.
function identifiers(text: string) {
  return text.match(/[\p{L}_$][\p{L}\p{N}_$]{3,}/gu) ?? [];
}

export function previewTerms(request: string) {
  return new Set(identifiers(request.slice(-16_384)).map(term => term.toLowerCase()));
}

export function focusedPreview(text: string, limit: number, terms: ReadonlySet<string>, compactGroup = false) {
  if (!terms.size || text.length <= limit) return undefined;
  const remaining = new Set(terms);
  for (const word of identifiers(text.slice(0, limit))) remaining.delete(word.toLowerCase());
  if (!remaining.size) return undefined;
  const offset = text.lastIndexOf('\n', limit - 1) + 1;
  const lines = text.slice(offset).split('\n');
  const hits = new Map<string, number>();
  const candidates = new Map<number, Set<string>>();
  for (const [i, line] of lines.entries()) {
    const found = new Set(identifiers(line).map(word => word.toLowerCase()).filter(word => remaining.has(word)));
    if (!found.size) continue;
    candidates.set(i, found);
    for (const word of found) hits.set(word, (hits.get(word) ?? 0) + 1);
  }
  // For broad requests the first page can be almost entirely numbered
  // boilerplate. Spend a little of that same page on distinct lines further
  // down. Explicit matches above always win. Only compare normalized shapes,
  // and return the original lines with their actual offsets.
  if (!candidates.size) {
    // Never look beyond the single-file preview for implicit cues.
    if (!compactGroup) return undefined;
    const shape = (s: string) => s.trim().replace(/\d+/g, '#');
    const prefix = text.slice(0, offset).split('\n').filter(Boolean);
    const seen = new Set(prefix.map(shape));
    if (prefix.length < 2 * seen.size || !seen.size) return undefined;
    for (const [i, line] of lines.entries()) {
      const key = shape(line);
      if (!key || seen.has(key) || !identifiers(line).length) continue;
      hits.set(key, (hits.get(key) ?? 0) + 1);
      if (hits.get(key) === 1) candidates.set(i, new Set([key]));
      remaining.add(key);
    }
    if (!candidates.size) return undefined;
  }
  const first = text.slice(0, offset).split('\n').length;
  const weight = (words: Set<string>) => [...words].reduce((sum, word) => sum + 1 / hits.get(word)!, 0);
  const ordered = [...candidates].map(([i, words]) => ({ i, words, weight: weight(words) }))
    .sort((a, b) => b.weight - a.weight);
  let used = 0;
  const excerpts = [];
  for (const { i, words } of ordered) {
    if (![...words].some(word => remaining.has(word))) continue;
    const firstLine = first + i;
    const display = '\n[Excerpt at line ' + firstLine + ']\n' + lines[i];
    if (used + display.length > limit / 4) continue;
    used += display.length;
    excerpts.push({ text: lines[i], firstLine, display });
    for (const word of words) remaining.delete(word);
    if (!remaining.size) break;
  }
  if (!used) return undefined;
  const end = text.lastIndexOf('\n', limit - used - 1) + 1;
  if (end < limit / 2) return undefined;
  const head = text.slice(0, end);
  // Never drop an already visible requested identifier to fit a new one.
  const kept = new Set(identifiers(head).map(word => word.toLowerCase()));
  if (identifiers(text.slice(end, limit)).some(word => terms.has(word.toLowerCase()) && !kept.has(word.toLowerCase()))) return undefined;
  return { head, excerpts: excerpts.sort((a, b) => a.firstLine - b.firstLine) };
}
