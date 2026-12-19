import { tokenize } from './bm25';

/**
 * Whether memory knows what a question is about (record 47 §4, record 50 step 7).
 *
 * Lexical retrieval cannot tell a note that answers from a note that shares one word with the question. "What is the
 * guest wifi password at the office?" retrieved "The office moves to the third floor in May; guests sign in at
 * reception." and recall injected it (context benchmark case S5). Recall checks the question's content terms against
 * each candidate passage, so words scattered across unrelated documents cannot supply lexical evidence for a match.
 * Strong semantic matches may still recover a paraphrase with no exact term overlap.
 */

/** Question and filler words that say nothing about the subject. `tokenize` already drops the commonest English ones. */
const FILLER = new Set([
  'what', 'how', 'do', 'does', 'did', 'done', 'when', 'which', 'why', 'who', 'whom', 'where', 'whose', 'can', 'could',
  'would', 'should', 'will', 'shall', 'may', 'might', 'must', 'there', 'their', 'our', 'your', 'about', 'into', 'any',
  'some', 'not', 'no', 'yes', 'has', 'have', 'had', 'been', 'being', 'me', 'us', 'them', 'they', 'he', 'she', 'his',
  'her', 'its', 'than', 'then', 'so', 'if', 'but', 'tell', 'please', 'explain', 'show', 'know', 'need', 'want', 'just',
  'also', 'really', 'now', 'still', 'again', 'ever', 'there', 'here', 'these', 'those', 'am',
]);

/** A lexical passage must cover more than half of a question's distinct content terms. */
export const UNKNOWN_SUBJECT_SHARE = 0.5;

/** A light English stem, so "blocks", "blocked" and "blocking" are one word. Other scripts are left as they are. */
export function stem(term: string): string {
  if (!/^[a-z]+$/.test(term)) return term;
  if (term.length > 5 && term.endsWith('ing')) return term.slice(0, -3);
  if (term.length > 4 && (term.endsWith('ied') || term.endsWith('ies'))) return `${term.slice(0, -3)}y`;
  if (term.length > 4 && term.endsWith('ed')) return term.slice(0, -2);
  if (term.length > 4 && /(?:ches|shes|sses|xes|zes)$/.test(term)) return term.slice(0, -2);
  if (term.length > 3 && term.endsWith('s') && !term.endsWith('ss')) return term.slice(0, -1);
  return term;
}

/** The distinct stemmed content words of `text`. */
export function contentStems(text: string): string[] {
  return [...new Set(tokenize(text).filter((term) => !FILLER.has(term)).map(stem))];
}

interface RecallCalibration {
  minCosine: number;
  minLead: number;
  clearWinner?: { minCosine: number; minLead: number };
}

/** Calibrated on the installed 32-question development corpus. Unmeasured spaces keep the legacy floor. */
export function recallCalibration(space: string | undefined): RecallCalibration {
  const model = space?.split('/').at(-1)?.toLowerCase() ?? '';
  const nativePrefix = process.env.BIMAX_EMBED_QUERY_INSTRUCTION === undefined;
  if (/^all-minilm(?:-l6-v2)?(?::\w[\w.-]*)?@384$/.test(model)) {
    const rawQuery = !process.env.BIMAX_EMBED_QUERY_INSTRUCTION?.trim();
    return { minCosine: 0.42, minLead: 0.018, clearWinner: rawQuery ? { minCosine: 0.39, minLead: 0.10 } : undefined };
  }
  if (/^nomic-embed-text(?::(?:latest|v1\.5|137m-v1\.5-fp16))?@768$/.test(model)) {
    return { minCosine: 0.57, minLead: nativePrefix ? 0.018 : 0.024 };
  }
  if (/^snowflake-arctic-embed:(?:110m|m|110m-m-fp16)@768$/.test(model)) {
    return nativePrefix ? { minCosine: 0.18, minLead: 0.038 } : { minCosine: 0.475, minLead: 0.038 };
  }
  return { minCosine: 0.42, minLead: 0.025 };
}

/** Below the ordinary floor, an observed rival is required to demonstrate a clear separation. */
export function acceptsSemanticRecall(calibration: RecallCalibration, score: number, runnerUp?: number): boolean {
  if (score >= calibration.minCosine) return runnerUp === undefined || score - runnerUp >= calibration.minLead;
  const clear = calibration.clearWinner;
  return clear !== undefined && runnerUp !== undefined && score >= clear.minCosine && score - runnerUp >= clear.minLead;
}

const WORD = /[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu;
// A single exact code symbol can locate a project note even when surrounding
// prose dilutes lexical coverage. Never drop a second identifier or a version.
export function projectSymbolMatcher(query: string): ((text: string) => boolean) | undefined {
  const words = [...query.matchAll(WORD)].map(match => match[0]);
  const symbols = new Set(words.filter(w => /\p{Ll}\p{Lu}|\p{L}_\p{L}/u.test(w)));
  if (symbols.size !== 1) return undefined;
  const [symbol] = symbols;
  const qualifiers = words.filter(w => /\p{N}/u.test(w));
  return text => {
    const tokens = new Set([...text.matchAll(WORD)].map(word => word[0]));
    return tokens.has(symbol) && qualifiers.every(word => tokens.has(word));
  };
}

const IDENTIFIER = /^(?=.{3,}$)(?=[\p{L}])[\p{L}\p{N}_-]*\p{N}/u;
const QUESTION_GRAMMAR = new Set([
  'many', 'much', 'use', 'go', 'get', 'current', 'latest', 'actual', 'right', 'called',
].flatMap(contentStems));
const IDENTIFIER_GRAMMAR = new Set(contentStems('identifier ID mean'));
const IDENTIFIER_CONTEXT_CHARS = 160;

interface RecallQueryEvidence {
  /** Named subjects and explicit identifiers require corroboration in the passage. */
  anchored: boolean;
  hasTerms: boolean;
  /** Resolve competing notes for the same identifier independently for each clause. */
  exactFacets: boolean[];
  /** Number of supported query terms per clause, or zero for a weak or off-topic clause. */
  coverage(text: string): number[];
}

// A localized month next to a year is a date qualifier. Requiring it as
// a literal name would exclude the same subject stored with ISO dates.
const months = new Set(['long', 'short'].flatMap(width => {
  const formatter = new Intl.DateTimeFormat('en', { month: width as 'long' | 'short', timeZone: 'UTC' });
  return Array.from({ length: 12 }, (_, i) => formatter.format(Date.UTC(2000, i)));
}));

export function recallQueryEvidence(query: string): RecallQueryEvidence {
  const words = [...query.matchAll(WORD)];
  const identifiers = [...new Set(words.map(match => match[0]).filter(word => IDENTIFIER.test(word)).map(word => word.toLowerCase()))];
  const names = [...new Set(words.slice(1)
    .filter((match, index) => !months.has(match[0]) || !/^\d{4}$/.test(words[index + 2]?.[0] ?? ''))
    .map(match => match[0])
    .filter(word => /^\p{Lu}\p{Ll}+/u.test(word) && !IDENTIFIER.test(word)).flatMap(contentStems))];
  const anchored = identifiers.length > 0 || names.length > 0;
  const anchors = new Set([...names, ...identifiers.flatMap(contentStems)]);
  const requested = contentStems(query).filter(term => !QUESTION_GRAMMAR.has(term));
  const clauses = (anchored ? query.split(/\band\b/iu) : [query]).map(clause => {
    const words = new Set([...clause.matchAll(WORD)].map(word => word[0].toLowerCase()));
    const stems = contentStems(clause);
    return {
      ids: identifiers.filter(id => words.has(id)),
      names: names.filter(name => stems.includes(name)),
      terms: stems.filter(term => !QUESTION_GRAMMAR.has(term) && !anchors.has(term) &&
        !(identifiers.length && IDENTIFIER_GRAMMAR.has(term))),
    };
  });
  const independentlyScoped = clauses.length > 1 && clauses.every(clause => clause.ids.length || clause.names.length);
  const facets = clauses.filter(clause => clause.terms.length || independentlyScoped);
  if (!facets.length && requested.length) facets.push({ ids: identifiers, names, terms: [] });
  const scoped = facets.map(facet => independentlyScoped ? facet : { ...facet, ids: identifiers, names });

  return {
    anchored,
    hasTerms: requested.length > 0,
    exactFacets: scoped.map(facet => facet.ids.length > 0),
    coverage(text) {
      const present = new Set(contentStems(text));
      const exact = identifiers.length ? [...text.matchAll(WORD)] : [];
      return scoped.map(facet => {
        if (facet.names.some(name => !present.has(name))) return 0;
        const score = (terms: Set<string>): number => {
          if (!facet.terms.length) return 1; // A bare identifier or name can be looked up as a whole.
          const matches = facet.terms.filter(term => terms.has(term)).length;
          const enough = anchored
            ? matches >= Math.ceil(facet.terms.length * 2 / 3)
            : matches > facet.terms.length * (1 - UNKNOWN_SUBJECT_SHARE);
          return enough ? matches : 0;
        };
        if (!facet.ids.length) return score(present);
        if (facet.ids.some(id => !exact.some(word => word[0].toLowerCase() === id))) return 0;
        let best = 0;
        for (const word of exact) {
          if (!facet.ids.includes(word[0].toLowerCase())) continue;
          const nearby = text.slice(Math.max(0, word.index! - IDENTIFIER_CONTEXT_CHARS),
            word.index! + word[0].length + IDENTIFIER_CONTEXT_CHARS);
          best = Math.max(best, score(new Set(contentStems(nearby))));
        }
        return best;
      });
    },
  };
}

/** Pure semantic recall needs enough text to carry an answer. Oversized legacy chunks need a lexical anchor. */
export function semanticRecallPassage(text: string): boolean {
  return text.length <= 1_200 && contentStems(text).length >= 4;
}
