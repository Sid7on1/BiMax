import fuzzysort from 'fuzzysort';
import { BuiltTool } from './tool.factory';
import { Logger } from '../utils/logger';

export type ContextMode = 'smart' | 'full';

/**
 * The core working set — tool schemas that are ALWAYS sent to the model, even in smart mode.
 * Everything else registered (rare/heavy native tools and every MCP tool) is *deferred*: announced
 * by name only and loaded on demand when the model calls ToolSearchTool. This is bimax's analogue
 * of Claude Code's "Tool Search / deferred tools" mechanism — it keeps the per-turn tool payload
 * small without taking any capability away (a deferred tool still runs once discovered, and the
 * text-tool-call recovery path can still invoke it directly as a safety net).
 */
const CORE_TOOLS = new Set<string>([
  'ReadFileTool', 'WriteFileTool', 'EditFileTool', 'MultiEditTool', 'DeleteTool',
  'CreateDirectoryTool', 'BashTool', 'GrepTool', 'GlobTool', 'TodoWriteTool',
  'ChangeDirectoryTool', 'AskUserTool', 'GitTool', 'OutcomeTool', 'TasksTool',
  // Precision editing and targeted verification are everyday coding primitives. Keeping them in
  // the working set prevents broad text edits and full-suite tests from winning by default.
  'SymbolEditTool', 'RelatedTestsTool',
  // Web lookup is a common, lightweight capability the model reaches for constantly (current facts,
  // docs, errors). Deferring it behind ToolSearch made the model flail — call ToolSearch, then guess
  // at a fetch with no URL — instead of just searching. Keep them in the working set (like Claude Code).
  'WebSearchTool', 'WebFetchTool',
  // BrowserTool was removed here when src/browser/ was deleted in the 2026-09-02 code-only reset.
  // It was inert rather than harmful — every read of this set is intersected with `this.tools`, so
  // a name with no registered tool behind it can never reach the model — but leaving it here said
  // the working set contained something it did not, and the desktop Settings pane was still
  // describing the tool to users on the strength of it.
  // SkillTool is itself the progressive-disclosure entry point (the prompt's AVAILABLE SKILLS
  // section tells the model to call it), so it must always be loaded — never deferred.
  'SkillTool',
  // DocumentTool must be visible for the same reason WebSearch is: deferring it does not make the
  // model search for it, it makes the model do the wrong thing silently. Measured — asked for a
  // Word document with DocumentTool deferred, the model reached for the always-present
  // WriteFileTool and wrote 543 bytes of markdown into a file named `.docx`, which Word cannot
  // open. That is the exact failure DocumentTool was built to remove, and a tool the model never
  // sees removes nothing.
  'DocumentTool', 'ThreadMessageTool', 'SpawnSubagentTool',
  // ReadDocumentTool is the input half of DocumentTool and is deferred for the same reason it
  // must not be: a model that cannot see a PDF reader reaches for ReadFileTool instead, which
  // returns binary noise and then gets summarised as if it were the document.
  'ReadDocumentTool',
  // The engine itself asks the model to call CompletionCheckTool when a task changed files (F3). Deferred, the model
  // was told to call a tool it could not see, and searched the project's files for its name instead (measured live).
  'CompletionCheckTool',
  // "Check back when CI finishes" has to reach the one tool that can do it (F4); deferred, a weak model would not find it.
  'WakeTool',
  // FL1 part 2: registered only in a folder with an outcome, where every run is asked to report with it.
  'FolderStatusTool',
  // FL2: registered only in a desktop thread. "Organize these 300 files" must reach the plan preview, not 300 moves.
  'OrganizePlanTool',
  // FL8: registered only in a desktop thread, whose app can show a contact sheet, a matching table or a name editor.
  'TaskViewTool',
]);

/**
 * Index-gated tools: they only work against a built dependency graph, so we DISABLE them (don't send
 * their schemas, don't let ToolSearch surface them) until the repo is indexed — otherwise the model
 * wastes a turn calling a tool that just answers "the graph is empty." Once the graph has nodes they
 * are PROMOTED: always sent in both modes (so the model reaches for them first), and the prompt steers
 * it to prefer them over reading whole files, since they return exactly the relevant code far cheaper.
 */
const INDEX_GATED_TOOLS = new Set<string>(['GraphQueryTool', 'GraphContextTool']);

const TOOL_SEARCH_TOOL = 'ToolSearchTool';

function toSchema(t: BuiltTool) {
  return { name: t.name, description: t.description, input_schema: t.schema };
}

export class ToolRegistry {
  private tools: Map<string, BuiltTool> = new Map();
  /**
   * Deferred tools the model has surfaced via ToolSearchTool this session. Once discovered, a tool's
   * full schema is sent on every subsequent turn (mirrors Claude Code's `tool_reference` tracking),
   * so the model never has to re-search for it.
   */
  private discovered: Set<string> = new Set();

  /**
   * Live "is the repo indexed?" check. Wired by the container to the graph store (lazy so it always
   * reflects the current graph, including a graph built mid-session). Defaults to "not indexed" so
   * index-gated tools stay disabled until something proves the graph exists.
   */
  private graphReadyFn: () => boolean = () => false;
  public setGraphReadyCheck(fn: () => boolean): void { this.graphReadyFn = fn; }
  public isGraphReady(): boolean {
    try { return !!this.graphReadyFn(); } catch { return false; }
  }

  /** A tool that requires the dependency graph (gated until indexed, then promoted + preferred). */
  public isIndexGated(name: string): boolean { return INDEX_GATED_TOOLS.has(name); }

  public register(tool: BuiltTool) {
    if (this.tools.has(tool.name)) {
      Logger.warn(`[ToolRegistry] Overwriting existing tool: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
    Logger.info(`[ToolRegistry] Registered tool: ${tool.name} (Destructive: ${tool.isDestructive})`);
  }

  /** A trusted embedded host makes its compact capability visible without external tool search. */
  public discover(name: string): void { if (this.tools.has(name)) this.discovered.add(name); }

  public getTool(name: string): BuiltTool | undefined {
    const exact = this.tools.get(name);
    if (exact) return exact.disabledReason?.() ? undefined : exact;
    // Fallback for mangled/aliased names (MiniMax in particular emits these: snake_case, missing the
    // "Tool" suffix, wrong case, a duplicated word like "ReadFileFile", or a bare "Read"). Match on a
    // normalized form so a near-miss runs the right tool instead of erroring "tool not found".
    const norm = (s: string) => s.toLowerCase().replace(/tool$/, '').replace(/[^a-z0-9]/g, '');
    const q = norm(name);
    if (q.length < 3) return undefined;
    let best: BuiltTool | undefined;
    for (const [k, t] of this.tools) {
      const nk = norm(k);
      // Either name contains the other (e.g. "readfile" ⊂ "readfilefile", or "read" ⊂ "readfile").
      if (nk === q || nk.startsWith(q) || q.startsWith(nk)) {
        if (!best || norm(best.name).length < nk.length) best = t; // prefer the most specific match
      }
    }
    // Check after resolving the alias. A disabled match must never fall
    // through to a shorter, unrelated tool with a similar name.
    return best?.disabledReason?.() ? undefined : best;
  }

  /** Remove a tool (e.g. when an MCP server is disconnected). No-op if absent. */
  public unregister(name: string): boolean {
    this.discovered.delete(name);
    return this.tools.delete(name);
  }

  /** Administrative cleanup must also remove tools that could be enabled later. */
  public getToolNames(opts?: { includeDisabled?: boolean }): string[] {
    return Array.from(this.tools.values())
      .filter(t => opts?.includeDisabled || !t.disabledReason?.())
      .map(t => t.name);
  }

  /**
   * Is this tool deferred in smart mode? Deferred = registered, not part of the core working set,
   * and not ToolSearch itself. All MCP tools (`mcp__*`) fall through to deferred automatically since
   * they are never in CORE_TOOLS.
   */
  public isDeferred(name: string): boolean {
    const tool = this.tools.get(name);
    if (!tool || tool.scopeOnly || tool.disabledReason?.()) return false;
    // Index-gated tools are never "deferred" (load-on-demand): they're either fully sent (indexed) or
    // fully hidden (not indexed), never advertised in the LOAD-ON-DEMAND list.
    return !CORE_TOOLS.has(name) && name !== TOOL_SEARCH_TOOL && !INDEX_GATED_TOOLS.has(name);
  }

  /**
   * Whether a tool's full schema is sent to the model this turn — the single source of truth shared by
   * getSchemas (what goes on the wire) and the persona prompt (what it lists), so they never drift.
   */
  public isSent(name: string, mode: ContextMode): boolean {
    const tool = this.tools.get(name);
    if (!tool || tool.scopeOnly || tool.disabledReason?.()) return false;
    // Gated tools ride entirely on index readiness, in BOTH modes.
    if (INDEX_GATED_TOOLS.has(name)) return this.isGraphReady();
    if (mode === 'full') return name !== TOOL_SEARCH_TOOL;
    // smart: the core working set + ToolSearch + anything already discovered this session.
    return CORE_TOOLS.has(name) || name === TOOL_SEARCH_TOOL || this.discovered.has(name);
  }

  /** Mark deferred tools as surfaced so their schemas are sent on subsequent turns. */
  public markDiscovered(names: string[]): void {
    for (const n of names) if (this.tools.has(n)) this.discovered.add(n);
  }

  public isDiscovered(name: string): boolean {
    return this.discovered.has(name);
  }

  /**
   * Deferred tools not yet discovered — `{ name, summary }` for the "load on demand" prompt section
   * and for ToolSearch's "nothing matched" hint.
   */
  public deferredSummary(): { name: string; summary: string }[] {
    return Array.from(this.tools.values())
      .filter(t => this.isDeferred(t.name) && !this.discovered.has(t.name))
      .map(t => ({ name: t.name, summary: (t.description || '').split('\n')[0] }));
  }

  /**
   * Rank a pool of tools against a free-text query, best match first. Uses fuzzysort's typo-tolerant
   * scorer over each tool's name AND description, then re-weights so a hit in the NAME dominates an
   * incidental mention in the description — a query like "graph" should surface GraphQueryTool ahead of
   * some unrelated tool whose prose happens to say "dependency graph". Falls back to substring-token
   * scoring when fuzzysort returns nothing (very short/odd queries), so this never matches *fewer*
   * tools than the old naive `includes()` scan it replaced. Empty query → [].
   */
  private rank(query: string, pool: BuiltTool[], max: number): BuiltTool[] {
    const q = (query || '').trim();
    if (!q || pool.length === 0) return [];

    const results = fuzzysort.go(q, pool, { keys: ['name', 'description'], limit: max * 4 });
    if (results.length > 0) {
      return results
        .map(r => {
          const nameScore = r[0] ? r[0].score : 0;
          const descScore = r[1] ? r[1].score : 0;
          return { tool: r.obj as BuiltTool, score: nameScore * 2 + descScore };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, max)
        .map(s => s.tool);
    }

    const terms = q.toLowerCase().split(/[\s,+]+/).filter(Boolean);
    return pool
      .map(t => ({ t, s: terms.reduce((n, term) => n + (`${t.name} ${t.description}`.toLowerCase().includes(term) ? 1 : 0), 0) }))
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, max)
      .map(x => x.t);
  }

  /**
   * Search across tools that are already callable (core set + already-discovered deferred tools).
   * Used by ToolSearchTool to detect when the model is looping — asking for a tool it already has.
   * Returns matching tool names (not schemas — the model already has them).
   */
  public findCallable(query: string, max = 5): string[] {
    const q = (query || '').trim();
    if (!q) return [];
    if (q.toLowerCase().startsWith('select:')) {
      const wanted = new Set(q.slice('select:'.length).split(',').map(s => s.trim()).filter(Boolean));
      return Array.from(this.tools.keys()).filter(name => wanted.has(name) && this.isSent(name, 'smart')).slice(0, max);
    }
    const callable = Array.from(this.tools.values())
      .filter(t => t.name !== TOOL_SEARCH_TOOL && this.isSent(t.name, 'smart'));
    return this.rank(q, callable, max).map(t => t.name);
  }

  /**
   * Resolve a ToolSearch query to deferred tools and mark them discovered. Supports
   * `select:Name1,Name2` for exact lookup, otherwise keyword-ranks across names + descriptions.
   * Returns the matched tools' schemas (also surfaced as text by ToolSearchTool).
   */
  public searchDeferred(query: string, max = 8): any[] {
    const q = (query || '').trim();
    const deferred = Array.from(this.tools.values()).filter(t => this.isDeferred(t.name));

    let matched: BuiltTool[];
    if (q.toLowerCase().startsWith('select:')) {
      const wanted = new Set(q.slice('select:'.length).split(',').map(s => s.trim()).filter(Boolean));
      matched = deferred.filter(t => wanted.has(t.name)).slice(0, max);
    } else if (q === '') {
      // No query at all → advertise the deferred set (bounded), matching the prior behavior.
      matched = deferred.slice(0, max);
    } else {
      // Typo-tolerant, name-weighted ranking (see rank()).
      matched = this.rank(q, deferred, max);
    }
    this.markDiscovered(matched.map(t => t.name));
    return matched.map(toSchema);
  }

  /**
   * The tool schemas to send to the model this turn.
   *   - 'full'  → every registered tool (minus ToolSearch, which is pointless without deferral).
   *   - 'smart' → core working set + ToolSearch + any deferred tools already discovered this session.
   */
  public getSchemas(opts?: { mode?: ContextMode }): any[] {
    const mode = opts?.mode ?? 'full';
    return Array.from(this.tools.values())
      .filter(t => this.isSent(t.name, mode))
      .map(t => {
        const schema = toSchema(t);
        // The built-ins lead with a synopsis. Keep full argument contracts and
        // on-demand tool descriptions without repeating tutorials every round.
        if (mode === 'smart' && !this.isDeferred(t.name) && !t.scopeOnly) {
          schema.description = schema.description.trim().split('\n', 1)[0];
        }
        return schema;
      });
  }

  /** Back-compat: the full, unfiltered schema list. */
  public getAllSchemas(): any[] {
    // Explicit turn scopes resolve host tools even when hidden from the ordinary working set.
    return Array.from(this.tools.values()).filter(t => t.scopeOnly ? !t.disabledReason?.() : this.isSent(t.name, 'full')).map(toSchema);
  }
}

/**
 * The registry the interactive container built, for the few callers that need the DENOMINATOR —
 * "which tools exist" — rather than a tool to run. `/usage` needs it to tell a tool that has never
 * been called from a tool that was never registered in the first place.
 *
 * Deliberately a single slot set by the container, not a global the registry constructor claims:
 * sub-agent workers and the learning/background proofs each build their own throwaway registry
 * (worker.entry.ts, learning.proof.ts, background.proof.ts), and none of those should be able to
 * overwrite what the interactive session is holding. Null until the container runs, and every
 * consumer must degrade rather than assume.
 */
let activeRegistry: ToolRegistry | null = null;

export function setActiveToolRegistry(registry: ToolRegistry | null): void {
  activeRegistry = registry;
}

export function getActiveToolRegistry(): ToolRegistry | null {
  return activeRegistry;
}
