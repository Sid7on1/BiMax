import path from 'node:path';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';
import { fenceUntrusted } from '../mind/taint';
import { fileStateCache, hashFileText } from '../memory/file-state-cache';
import type { EditEvidence } from '../tools/edit.evidence';
import type { IGraphStore } from '../graph/models';
import type { Message } from './llm.provider';

interface Usage { target: string; symbol: string; tag: string; line: number; opening: string; supplied: Set<string> }
interface Definition { symbol: string; reads: Set<string>; type: string; specifier: string; exportedType: string }
interface Facts { calls: Usage[]; definitions: Definition[]; labels: string[] }

// Parse only complete JSX snapshots the model actually saw. No module resolution,
// filesystem lookups or new edit evidence. Retain summaries, never syntax trees.
function summarize({ file, text }: EditEvidence): Facts {
  const ts = loadCompiler();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const imports = new Map<string, { specifier: string; symbol: string }>();
  const calls: Usage[] = [];
  const definitions: Definition[] = [];
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const specifier = stmt.moduleSpecifier.text;
    if (!/^\.{1,2}\/[\w./-]+$/.test(specifier)) continue;
    const clause = stmt.importClause;
    if (clause?.name) imports.set(clause.name.text, { specifier, symbol: 'default' });
    const named = clause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const item of named.elements) {
      imports.set(item.name.text, { specifier, symbol: (item.propertyName ?? item.name).text });
    }
  }
  // Keep a tiny sample of visible copy from these same reads. Do not mine
  // unrelated literals (imports, constants, logs) or invent a sample value.
  const labels: string[] = [];
  function label(text: string) {
    const value = text.trim();
    if (labels.length < 3 && value && value.length <= 80 && !/[\r\n]/.test(value) && !labels.includes(value)) labels.push(value);
  }
  function visit(node: ts.Node) {
    if (ts.isJsxText(node)) label(node.text);
    if (ts.isJsxElement(node)) for (const child of node.children) {
      if (!ts.isJsxExpression(child) || !child.expression) continue;
      const expr = child.expression;
      for (const item of ts.isConditionalExpression(expr) ? [expr.whenTrue, expr.whenFalse] : [expr]) {
        if (ts.isStringLiteral(item)) label(item.text);
      }
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
      const tag = node.tagName.text;
      const binding = imports.get(tag);
      const attributes = node.attributes.properties;
      if (binding && /^[A-Z]/.test(tag) && attributes.every(ts.isJsxAttribute)) {
        const target = path.resolve(path.dirname(file), binding.specifier);
        const start = node.getStart(source);
        const point = source.getLineAndCharacterOfPosition(start);
        const indent = source.text.slice(start - point.character, start);
        const opening = source.text.slice(/^\s*$/.test(indent) ? start - point.character : start, node.end);
        calls.push({ target, opening, symbol: binding.symbol, tag, line: point.line + 1,
          supplied: new Set(attributes.filter(ts.isJsxAttribute).map(a => a.name.getText(source))) });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const stmt of source.statements) {
    if (!ts.isFunctionDeclaration(stmt) || !stmt.body || !stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const symbol = stmt.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : stmt.name?.text;
    const param = stmt.parameters[0];
    if (!symbol || !param || !ts.isIdentifier(param.name) || !param.type || !ts.isTypeReferenceNode(param.type)) continue;
    const name = param.name.text;
    const type = param.type.typeName.getText(source);
    const binding = imports.get(type);
    if (!binding) continue;
    const reads = new Set<string>();
    function collect(node: ts.Node) {
      if (ts.isFunctionLike(node) && node.parameters.some(p => ts.isIdentifier(p.name) && p.name.text === name)) return;
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) reads.add(node.name.text);
      ts.forEachChild(node, collect);
    }
    collect(stmt.body);
    definitions.push({ symbol, reads, type, specifier: binding.specifier, exportedType: binding.symbol });
  }
  return { calls, definitions, labels };
}

function optionalProps(file: string, text: string, impl: Definition, omitted: string[]): string[] {
  const ts = loadCompiler();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const props: string[] = [];
  for (const stmt of source.statements) {
    if (!ts.isInterfaceDeclaration(stmt) || stmt.name.text !== impl.exportedType ||
        !stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const member of stmt.members) {
      if (!ts.isPropertySignature(member) || !member.questionToken || !ts.isIdentifier(member.name) ||
          !omitted.includes(member.name.text)) continue;
      const type = member.type?.getText(source) ?? '';
      if (/^(string|number|boolean)$/.test(type)) props.push(member.name.text + '?: ' + type);
    }
  }
  return props;
}

// Sibling calls are discovery metadata, not a read or proof of the current type.
// Match both the resolved module and the imported export, including local aliases.
function siblingUsage(graph: IGraphStore, root: string, file: string, calls: Usage[]): string | undefined {
  const source = 'file:' + path.relative(root, file);
  const imports = graph.getEdgesFrom(source).filter(edge => edge.type === 'IMPORTS');
  const uses = new Set<string>();
  for (const call of calls) {
    const target = 'file:' + path.relative(root, call.target);
    const edge = imports.find(e => e.targetId === target || e.targetId.replace(/\.[jt]sx?$/, '') === target);
    if (!edge) continue;
    for (const peer of graph.getEdgesTo(edge.targetId)) {
      if (peer.type !== 'IMPORTS' || peer.sourceId === source || !Array.isArray(peer.metadata?.textProps)) continue;
      for (const key of peer.metadata.textProps) {
        if (typeof key !== 'string' || !key.startsWith(call.symbol + '.')) continue;
        const prop = key.slice(call.symbol.length + 1);
        if (!/^[a-zA-Z_]\w{0,63}$/.test(prop) || call.supplied.has(prop)) continue;
        const typed = Array.isArray(peer.metadata.optionalStrings) && peer.metadata.optionalStrings.includes(key);
        const field = typed ? prop + '?: string' : prop;
        uses.add('<' + call.tag + '> line ' + call.line + ' omits ' + field + ' (string literal in another caller)');
        if (uses.size >= 4) break;
      }
      if (uses.size >= 4) break;
    }
    if (uses.size >= 4) break;
  }
  return uses.size ? 'Source navigation (project index): ' + [...uses].join('; ') : undefined;
}

export class ComponentNavigation {
  private readonly recent = new Map<string, Facts & { id: string; text: string }>();

  private route?: {
    caller: string; file: string; hint: string;
    sources: { file: string; hash: string }[];
    props: string[]; excerpt?: EditEvidence; label: string;
    references: Map<string, { stamp: string; text: string }>;
  };
  // A compacted read retains authority only for the exact, revalidated lines
  // actually restored to this provider request. Never restore a released file.
  carried?: EditEvidence;

  clear() { this.recent.clear(); this.route = undefined; this.carried = undefined; }

  invalidate(files: string[]) {
    for (const file of files) this.recent.delete(file);
    if (this.route?.sources.some(source => files.includes(source.file))) {
      this.route = undefined;
      this.carried = undefined;
    }
  }

  private async current() {
    const route = this.route;
    if (!route) return undefined;
    const checks = await Promise.all(route.sources.map(source => fileStateCache.canRestore(source.file, source.hash)));
    if (route !== this.route) return undefined;
    if (!checks.every(Boolean)) { this.clear(); return undefined; }
    return route;
  }

  async forTrace(trace: string, root: string) {
    const route = await this.current();
    if (!route || ![route.file, route.caller].every(file => trace.includes(path.relative(root, file)))) return undefined;
    return { hint: route.hint, props: route.props, references: route.references };
  }

  // Project a bounded excerpt onto a real tool response for this request only.
  // Do not manufacture a call, recreate dropped turns or append to saved history.
  async restore(messages: Message[], fits: (candidate: Message[]) => boolean): Promise<Message[]> {
    this.carried = undefined;
    const route = this.route;
    const last = messages.at(-1);
    if (!route?.excerpt || last?.role !== 'tool' || typeof last.content !== 'string') return messages;
    const excerpt = route.excerpt;
    const visible = (text: string) => messages.some(m => m.role === 'tool' &&
      typeof m.content === 'string' && m.content.includes(text));
    if (visible(excerpt.text) && visible(route.hint)) return messages;
    if (!await this.current()) return messages;
    const block = fenceUntrusted('ReadFileTool', JSON.stringify({ path: route.label }), route.hint + '\n' + excerpt.text);
    const candidate = [...messages.slice(0, -1), { ...last, content: last.content + '\n\n' + block }];
    if (!fits(candidate)) return messages;
    this.carried = excerpt;
    return candidate;
  }

  observe(id: string, excerpts: EditEvidence[], result: string, messages: Message[], root?: string, graph?: IGraphStore | null): string | undefined {
    const origins = new Set<string>();
    const fresh = new Set<string>();
    const types = new Map<string, string>();
    for (const e of excerpts) {
      const prior = this.route?.sources.find(source => source.file === e.file);
      if (prior && prior.hash !== e.hash) this.clear();
      // A narrower range at the same revision does not supersede a complete read.
      if (prior && prior.hash === e.hash && (this.route?.excerpt || hashFileText(e.text) !== e.hash)) continue;
      if (/\.ts$/.test(e.file) && this.recent.size && e.text.length <= 32 * 1024 &&
          result.includes(e.text) && hashFileText(e.text) === e.hash) {
        types.set(e.file, e.text);
      }
      if (!/\.[jt]sx$/.test(e.file)) continue;
      this.recent.delete(e.file);
      if (e.text.length > 64 * 1024 || !result.includes(e.text) || hashFileText(e.text) !== e.hash) continue;
      try {
        const facts = summarize(e);
        this.recent.set(e.file, { ...facts, id, text: e.text });
        fresh.add(e.file);
        if (root && graph) for (const edge of graph.getEdgesFrom('file:' + path.relative(root, e.file))) {
          if (edge.type !== 'IMPORTS' || !Array.isArray(edge.metadata?.dataMembers)) continue;
          for (const item of edge.metadata.dataMembers) {
            if (origins.size >= 4) break;
            if (typeof item?.member !== 'string' || !/^[\w$]+\.[\w$]+$/.test(item.member) ||
                typeof item.file !== 'string' || !/^[\w./()[\]-]+\.json$/.test(item.file)) continue;
            if (e.text.includes(item.member)) origins.add(item.member + ' → ' + item.file);
          }
        }
      } catch { /* Malformed or deeply nested source must never fail a read. */ }
    }
    if (!fresh.size && !types.size) return undefined;
    const origin = origins.size ? 'Indexed JSON properties: ' + [...origins].join(', ') + '.' : '';
    while (this.recent.size > 10) this.recent.delete(this.recent.keys().next().value!);
    for (const [file, prior] of this.recent) {
      if (!fresh.has(file) && !messages.some(m => m.role === 'tool' && m.tool_call_id === prior.id &&
        typeof m.content === 'string' && m.content.includes(prior.text))) this.recent.delete(file);
    }
    for (const [caller, { calls }] of this.recent) for (const call of calls) {
      for (const [file, { definitions }] of this.recent) {
        const newPair = fresh.has(caller) || fresh.has(file);
        if (file !== call.target && file.replace(/\.[jt]sx$/, '') !== call.target) continue;
        const impl = definitions.find(d => d.symbol === call.symbol);
        if (!impl) continue;
        const omitted = [...impl.reads].filter(prop => !call.supplied.has(prop));
        if (!omitted.length || omitted.length > 4) continue;
        const location = path.relative(root ?? path.dirname(file), caller);
        if (!/^[\w./()[\]-]+$/.test(location)) continue;
        const target = path.resolve(path.dirname(file), impl.specifier);
        const typeFile = target.endsWith('.ts') ? target : target + '.ts';
        const typeText = types.get(typeFile);
        const label = root ? path.relative(root, typeFile) : impl.specifier;
        if (!/^[\w./()[\]-]+$/.test(label)) continue;
        const anchor = location + ':' + call.line;
        const remember = (hint: string, props: string[] = []) => {
          const sources = [caller, file].map(file => {
            const fact = this.recent.get(file)!;
            return { file, hash: hashFileText(fact.text) };
          });
          if (typeText) sources.push({ file: typeFile, hash: hashFileText(typeText) });
          const excerpt = props.length && call.opening.length <= 1500
            ? { file: caller, hash: sources[0].hash, text: call.opening } : undefined;
          this.route = { caller, file, hint, sources, props, excerpt, label: location, references: new Map() };
          return origin ? hint + ' ' + origin : hint;
        };
        if (typeText) {
          try {
            const confirmed = optionalProps(typeFile, typeText, impl, omitted);
            if (confirmed.length) {
              // Prefer the caller's own UI over an imported component's fallback/error copy.
              const local = this.recent.get(caller)!.labels;
              const labels = local.length ? local : this.recent.get(file)!.labels;
              const copy = confirmed.some(prop => prop.endsWith(': string')) && labels.length
                ? ' Nearby JSX text: ' + JSON.stringify(labels) + '.' : '';
              return remember('Source navigation: ' + impl.type + ' declares ' + confirmed.join(', ') +
                '. The component reads this input but <' + call.tag + '> at ' + anchor +
                ' omits it.' + copy, confirmed.map(prop => prop.split('?')[0]));
            }
          } catch { /* A type hint is optional. */ }
        }
        // Exploring another caller must not replace a confirmed typed route
        // with a weaker inference about the same component.
        if (!newPair || this.route?.excerpt) continue;
        return remember('Source navigation from these reads: ' + anchor + ' renders <' + call.tag +
          '> without ' + omitted.join(', ') + '. The component already reads ' + omitted.join(', ') +
          '. Its public contract is ' + impl.type + ' in ' + impl.specifier + (root ? ' (' + label + ')' : '') +
          '.');
      }
    }
    if (root && graph) for (const file of fresh) {
      const usage = siblingUsage(graph, root, file, this.recent.get(file)?.calls ?? []);
      if (usage) return origin ? usage + ' ' + origin : usage;
    }
    return origin ? 'Source navigation: ' + origin : undefined;
  }
}
