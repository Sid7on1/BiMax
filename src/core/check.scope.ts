import { entryRevision } from './check.comparison';
import { exampleContrasts } from './check.examples';
import path from 'node:path';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';
import { hashFileText } from '../memory/file-state-cache';
import { exportNames } from '../review/module.exports';
import type { EditEvidence } from '../tools/edit.evidence';
import type { VerificationInputs } from './verification.inputs';

// Collect facts once per visible entry across compaction. The collector
// is budgeted and retains no AST, raw test source or edit authorization.
// A different set of test entries or hashes starts a fresh observation.
type Observations = Map<string, {hash: string; examples: import('./behavior.probe').Example[]}>;

export class CheckExamples {
  // Each turn owns its analysis. Only bounded observations survive on the
  // session context, and resolve() rechecks exact paths and hashes on reuse.
  private static readonly sessions = new WeakMap<object, Observations>();

  static forTurn(session: object) {
    let observed = this.sessions.get(session);
    if (!observed) this.sessions.set(session, observed = new Map());
    return new CheckExamples(observed);
  }
  private revision?: string;
  private files = new Set<string>();
  // Retain only the literal inputs of previously visible assertions.
  // Compaction revokes edit evidence; it must not revoke the observations
  // themselves when the check proves the same test entry is still in use.
  constructor(private readonly observed: Observations = new Map()) {}
  remember(evidence: EditEvidence[]) {
    for (const { file, text, hash } of evidence) {
      if (!file.endsWith('.mjs') || text.length > 32768 || this.observed.get(file)?.hash === hash ||
          hashFileText(text) !== hash) continue;
      const ts = loadCompiler();
      const examples: import('./behavior.probe').Example[] = [];
      const source = ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
      exampleContrasts(row => { if (examples.length < 4) examples.push(row); }).inspect(source);
      if (examples.length) this.observed.set(file,{hash,examples});
      if (this.observed.size > 8) this.observed.delete(this.observed.keys().next().value!);
    }
  }
  private readonly controls: import('./behavior.probe').Example[] = [];
  private readonly collect = (row: import('./behavior.probe').Example) => {
    if (this.controls.length < 12) this.controls.push(row);
  };
  private examples = exampleContrasts(this.collect);

  resolve(inputs: VerificationInputs, entries: ts.SourceFile[], controls?: import('./behavior.probe').Example[]) {
    const revision = entryRevision(inputs);
    if (!revision || this.revision !== revision) {
      this.revision = revision;
      this.files.clear();
      this.controls.length = 0;
      this.examples = exampleContrasts(this.collect);
    }
    for (const ast of entries) {
      if (this.files.has(ast.fileName)) continue;
      this.examples.inspect(ast);
      this.files.add(ast.fileName);
    }
    controls?.push(...this.controls);
    if (controls && revision) for (const [file, saved] of this.observed) {
      const now = inputs.get(file);
      if (!now?.entry || now.hash !== saved.hash || this.files.has(file)) continue;
      controls.push(...saved.examples);
    }
    return this.examples.summary();
  }
}

// Compare output-only keys with explicit access syntax in the visible
// revision. This cannot see dynamic lookups or establish a requirement.
function explicitAccesses(file: string, text: string) {
  const ts = loadCompiler();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const keys = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node)) keys.add(node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      keys.add(node.argumentExpression.text);
    if (ts.isObjectBindingPattern(node)) for (const element of node.elements) {
      const key = element.propertyName ?? element.name;
      if (!element.dotDotDotToken && (ts.isIdentifier(key) || ts.isStringLiteralLike(key))) keys.add(key.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return keys;
}

// A passing suite can miss an entire requirement. Match only a paragraph
// anchored to this file or export. Absence of a quoted name is a textual
// observation, never proof of a defect (it may be provided by a dependency).
function absentNames(paragraphs: string[], file: string, symbols: string[], text: string) {
  const candidates = new Set<string>();
  for (const paragraph of paragraphs) {
    if (!paragraph.includes(file) && !symbols.some(name => paragraph.includes(name))) continue;
    for (const match of paragraph.matchAll(/`([\p{ID_Start}_$][\p{ID_Continue}$]{1,63})`/gu)) {
      if (!text.includes(match[1])) candidates.add(match[1]);
      if (candidates.size === 8) return [...candidates];
    }
  }
  return [...candidates];
}

// A successful process says nothing about which examples its checks contain.
// Relate the actual input graph to source already visible in this turn. Static
// examples are context only, never coverage, edit authority or a check result.
export function checkScope(root: string, inputs: VerificationInputs, edits: ReadonlyMap<string, string>,
  visible: EditEvidence[], request: string, cache?: CheckExamples, controls?: import('./behavior.probe').Example[]) {
  const ts = loadCompiler();
  const entries: ts.SourceFile[] = [];
  const paragraphs = request.slice(0, 16384).split(/\n(?=\s*(?:\n|[-*+]\s|\d+\.\s))/);
  const names = new Set(request.match(/[\p{ID_Start}_$][\p{ID_Continue}$]*/gu));
  const namedSources = [];
  const implementations = new Map<string, { file: string; text: string; keys?: Set<string> }>();
  const callSites: Array<{ file: string; line: number; example: string }> = [];
  const assertionSites: Array<{ file: string; line: number; expression: string }> = [];
  const visited = new Set<string>();
  let remaining = 2048;
  for (const { file, hash, text } of visible) {
    const input = inputs.get(file);
    if (!input || visited.has(file) || input.hash !== hash || hashFileText(text) !== hash ||
        !file.startsWith(root + path.sep) || !/\.[cm]?js$/.test(file)) continue;
    visited.add(file);
    const relative = path.relative(root, file);
    if (input.entry) {
      const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      entries.push(ast);
      const locals = new Set<string>();
      const assertions = new Set<string>();
      for (const stmt of ast.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const spec = stmt.moduleSpecifier.text;
        const target = spec.startsWith('.') ? locals : /^(?:node:)?assert(?:\/strict)?$/.test(spec) ? assertions : undefined;
        if (!target) continue;
        const clause = stmt.importClause;
        if (clause?.name) target.add(clause.name.text);
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) target.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) target.add(binding.name.text);
      }
      const visit = (node: ts.Node): void => {
        if (remaining <= 0) return;
        if (ts.isCallExpression(node) && assertionSites.length < 10) {
          let receiver = node.expression;
          while (ts.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
          if (ts.isIdentifier(receiver) && assertions.has(receiver.text)) {
            // Keep expected values alongside inputs. These are visible
            // source expressions, never evidence that an assertion ran.
            const expression = node.getText(ast).slice(0, Math.min(remaining, 240));
            assertionSites.push({ file: relative, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, expression });
            remaining -= expression.length;
            return;
          }
        }
        if (callSites.length < 10 && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && locals.has(node.expression.text)) {
          const example = node.getText(ast).slice(0, Math.min(remaining, 160));
          callSites.push({ file: relative, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, example });
          remaining -= example.length;
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    } else if (namedSources.length < 12) {
      const symbols = [...exportNames(file, text)].filter(name => names.has(name)).slice(0, 8);
      if (!symbols.length && !request.includes(relative)) continue;
      const edited = edits.get(file) === hash;
      if (edited) {
        const source = { file, text };
        for (const symbol of symbols) implementations.set(symbol, source);
      }
      const excerpt = !edited && remaining > 0 ? text.slice(0, Math.min(remaining, 240)) : '';
      remaining -= excerpt.length;
      const missing = absentNames(paragraphs, relative, symbols, text);
      namedSources.push({ file: relative, symbols, edited, ...(excerpt && { excerpt }),
        ...(missing.length && { quotedNamesAbsentFromFile: missing }) });
    }
  }
  const contrasts = (cache ?? new CheckExamples()).resolve(inputs, entries, controls);
  const observations = contrasts.map(row => {
    const source = implementations.get(row.symbol);
    if (!source || !row.expectedFieldsAbsentFromLiteralInputs?.length) return row;
    const keys = source.keys ??= explicitAccesses(source.file, source.text);
    const absent = row.expectedFieldsAbsentFromLiteralInputs.filter(field => {
      const key = field.split('.').at(-1)!.replace(/(\[\])+$/, '');
      return key && names.has(key) && !keys.has(key);
    });
    return absent.length ? { ...row, file: path.relative(root, source.file),
      expectedFieldsWithoutExplicitPropertyAccess: absent } : row;
  });
  if (callSites.length || namedSources.length || assertionSites.length || observations.length)
    return { ...(observations.length && { assertionExamples: observations }), namedSources, callSites, ...(assertionSites.length && { assertionSites }) };
  return undefined;
}

// A compact complement of the observed examples for the existing correction
// pass. These are candidate input variations, never required behavior or
// evidence that a test ran. Keep the raw observations in the original result.
export function contrastCases(scope: ReturnType<typeof checkScope>) {
  return scope?.assertionExamples?.map(row => {
    const { symbol, directCallSites, exceptionAssertions, observedNumericSigns, decimalStringPlaces, literalArrays,
      alwaysPresentInLiteralObjects, expectedFieldsAbsentFromLiteralInputs, indistinguishableOrdersPerExample } = row;
    const numeric = observedNumericSigns?.flatMap(({field, type, signs}) => {
      const missing = [-1, 0, 1].filter(sign => !signs.includes(sign));
      return missing.length ? [{field, type, signs: missing}] : [];
    });
    return {
      symbol, directCallSites, exceptionAssertions, decimalStringPlaces,
      ...('expectedFieldsWithoutExplicitPropertyAccess' in row && {
        expectedFieldsWithoutExplicitPropertyAccess: row.expectedFieldsWithoutExplicitPropertyAccess,
      }),
      ...(numeric?.length && { signsAbsentFromLiteralInputs: numeric }),
      fieldsNeverOmittedFromLiteralObjects: alwaysPresentInLiteralObjects,
      expectedFieldsAbsentFromLiteralInputs, literalArrays, indistinguishableOrdersPerExample,
    };
  });
}

// Execution coverage cannot distinguish two implementations that agree on
// every example. Keep these contrasts next to the *first* passing receipt,
// even when every statement ran. They are not failures or a request to run
// another command. Only report differences grounded in the visible examples.
export function passingCheckScope(scope: ReturnType<typeof checkScope>) {
  if (!scope?.assertionExamples?.length) return scope;
  const examples = contrastCases(scope)!;
  return {
    ...scope,
    assertionExamples: examples.map((row, index) => {
      const source = scope.assertionExamples![index];
      const singleton = row.literalArrays?.filter(item => item.lengths.length === 1 && item.lengths[0] === 1);
      return {
        ...row,
        ...(singleton?.length && { onlySingletonArrays: singleton.map(item => item.field) }),
        literalNumericRanges: source.literalNumericRanges,
      };
    }),
  };
}
