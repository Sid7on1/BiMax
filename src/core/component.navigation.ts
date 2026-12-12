import path from 'node:path';
import * as ts from 'typescript';
import { hashFileText } from '../memory/file-state-cache';
import type { EditEvidence } from '../tools/edit.evidence';
import type { Message } from './llm.provider';

interface Usage { target: string; symbol: string; tag: string; line: number; supplied: Set<string> }
interface Definition { symbol: string; reads: Set<string>; type: string; specifier: string; exportedType: string }
interface Facts { calls: Usage[]; definitions: Definition[] }

// Parse only complete JSX snapshots the model actually saw. No module resolution,
// filesystem lookups or new edit evidence. Retain summaries, never syntax trees.
function summarize({ file, text }: EditEvidence): Facts {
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
  function visit(node: ts.Node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
      const tag = node.tagName.text;
      const binding = imports.get(tag);
      const attributes = node.attributes.properties;
      if (binding && /^[A-Z]/.test(tag) && attributes.every(ts.isJsxAttribute)) {
        const target = path.resolve(path.dirname(file), binding.specifier);
        calls.push({ target, symbol: binding.symbol, tag, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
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
  return { calls, definitions };
}

function optionalProps(file: string, text: string, impl: Definition, omitted: string[]): string[] {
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

export class ComponentNavigation {
  private readonly recent = new Map<string, Facts & { id: string; text: string }>();

  clear() { this.recent.clear(); }

  observe(id: string, excerpts: EditEvidence[], result: string, messages: Message[]): string | undefined {
    const fresh = new Set<string>();
    const types = new Map<string, string>();
    for (const e of excerpts) {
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
      } catch { /* Malformed or deeply nested source must never fail a read. */ }
    }
    if (!fresh.size && !types.size) return undefined;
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
        const location = path.relative(path.dirname(file), caller);
        if (!/^[\w./()[\]-]+$/.test(location)) continue;
        const target = path.resolve(path.dirname(file), impl.specifier);
        const typeFile = target.endsWith('.ts') ? target : target + '.ts';
        const typeText = types.get(typeFile);
        if (typeText) {
          try {
            const confirmed = optionalProps(typeFile, typeText, impl, omitted);
            if (confirmed.length) return 'Source navigation: ' + impl.type + ' declares ' + confirmed.join(', ') +
              '. The component reads it. The <' + call.tag + '> at ' + location + ':' + call.line +
              ' (relative to ' + path.basename(file) + ') omits it. If this fits the request, edit that call site directly. ' +
              'The public interface is already visible. No generated file is needed to configure it.';
          } catch { /* A type hint is optional. */ }
        }
        if (!newPair) continue;
        return 'Source navigation from these reads: ' + location + ':' + call.line + ' renders <' + call.tag +
          '> without ' + omitted.join(', ') + '. The component reads those props. Check ' + impl.type +
          ' in ' + impl.specifier + ' (relative to ' + path.basename(file) +
          ') for an existing option before tracing implementation dependencies.';
      }
    }
    return undefined;
  }
}
