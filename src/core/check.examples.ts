import path from 'node:path';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';

// Summarize contrasts the visible test data can actually distinguish.
// These are observations about examples, never a verdict or an edit recipe.
type Fields = Map<string, ts.Expression>;
function fields(node: ts.Expression): Fields | undefined {
  const ts = loadCompiler();
  if (!ts.isObjectLiteralExpression(node) || node.properties.length > 48) return undefined;
  const result: Fields = new Map();
  for (const p of node.properties) {
    if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return undefined;
    result.set(p.name.text, p.initializer);
  }
  return result;
}

function scalar(node?: ts.Expression) {
  const ts = loadCompiler();
  if (!node) return undefined;
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand))
    return -Number(node.operand.text);
  return undefined;
}

// If two different single-column sorts yield the same expected array,
// this example alone cannot distinguish those orderings. No assumed key.
function compatibleOrders(node: ts.Expression) {
  const ts = loadCompiler();
  if (!ts.isArrayLiteralExpression(node) || node.elements.length < 2 || node.elements.length > 64) return undefined;
  const rows = node.elements.map(fields);
  if (!rows[0] || rows.some(row => !row)) return undefined;
  const orders: string[] = [];
  for (const key of rows[0].keys()) {
    const values = rows.map(row => scalar(row?.get(key)));
    const first = values[0];
    if (first == null || values.some(v => typeof v !== typeof first) || new Set(values).size < 2) continue;
    if (values.every((v, i) => !i || v! >= values[i - 1]!)) orders.push(key + ' ascending');
    if (values.every((v, i) => !i || v! <= values[i - 1]!)) orders.push(key + ' descending');
  }
  return orders.length > 1 ? orders : undefined;
}

interface Samples {
  symbol: string;
  calls: number;
  exceptions: number;
  inputs: Set<string>;
  expected: Set<string>;
  lengths: Map<string, Set<number>>;
  numeric: Map<string, [number, number]>;
  signs: Map<string, Set<number>>;
  decimalPlaces: Map<string, Set<number>>;
  common: Map<string, Set<string>>;
  orders: string[][];
}

export function exampleContrasts(onExample?: (example: import('./behavior.probe').Example) => void) {
  const samples = new Map<string, Samples>();
  let budget = 4096;
  function inspect(ast: ts.SourceFile, missed?: (position: number) => boolean) {
    const ts = loadCompiler();
    const unexecuted: number[] = [];
    const counted = new Set<ts.CallExpression>();
    const imports = new Map<string, string>();
    const modules = new Map<string, string>();
    const asserts = new Map<string, string>();
    const constants = new Map<string, ts.Expression>();
    for (const stmt of ast.statements) {
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const d of stmt.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.initializer) constants.set(d.name.text, d.initializer);
      }
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const spec = stmt.moduleSpecifier.text;
      const map = spec.startsWith('.') ? imports : /^(?:node:)?assert(?:\/strict)?$/.test(spec) ? asserts : undefined;
      if (!map) continue;
      const clause = stmt.importClause;
      const bind = (local: string, symbol: string) => {
        map.set(local, symbol);
        if (map === imports) modules.set(local, path.resolve(path.dirname(ast.fileName), spec));
      };
      if (clause?.name) bind(clause.name.text, clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) bind(bindings.name.text, bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const b of bindings.elements) bind(b.name.text, (b.propertyName ?? b.name).text);
    }

    function resolve(node: ts.Expression): ts.Expression {
      for (let i = 0; i < 8; i++) {
        if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) node = node.expression;
        else if (ts.isIdentifier(node) && constants.has(node.text)) node = constants.get(node.text)!;
        else if (ts.isCallExpression(node) && node.arguments.length &&
            ['structuredClone', 'Object.freeze'].includes(node.expression.getText(ast))) node = node.arguments[0];
        else break;
      }
      return node;
    }

    // Do not evaluate arbitrary test setup. Only copy bounded object
    // and array literals, resolving a top-level constant at the call site.
    function literal(node: ts.Expression, depth = 0): unknown {
      if (--budget < 0 || depth > 5) return undefined;
      if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
        return node.kind === ts.SyntaxKind.TrueKeyword;
      if (node.kind === ts.SyntaxKind.NullKeyword) return null;
      if (ts.isArrayLiteralExpression(node)) {
        if (node.elements.length > 8) return undefined;
        const array = node.elements.map(e => literal(e, depth + 1));
        return array.includes(undefined) ? undefined : array;
      }
      const props = fields(node);
      if (!props) return scalar(node);
      const record = Object.create(null);
      for (const [name, expr] of props) {
        if (!/^[a-zA-Z_$][\w$]*$/.test(name) || name === '__proto__') return undefined;
        const v = literal(expr, depth + 1);
        if (v === undefined) return undefined;
        record[name] = v;
      }
      return record;
    }

    function shape(node: ts.Expression, set: Set<string>, sample?: Samples, prefix = '', depth = 0) {
      if (--budget < 0 || depth > 5) return;
      const value = resolve(node);
      if (ts.isArrayLiteralExpression(value)) {
        if (sample && !value.elements.some(ts.isSpreadElement)) {
          const sizes = sample.lengths.get(prefix) ?? new Set<number>();
          sizes.add(value.elements.length);
          sample.lengths.set(prefix, sizes);
        }
        for (const element of value.elements.slice(0, 32)) shape(element, set, sample, prefix + '[]', depth + 1);
        return;
      }
      const literal = scalar(value);
      if (sample && literal != null && (typeof literal === 'number' || literal.trim())) {
        const n = Number(literal);
        if (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) {
          // Min/max alone conflates crossing a boundary with sampling it.
          const key = JSON.stringify([prefix || 'argument', typeof literal]);
          const signs = sample.signs.get(key) ?? new Set<number>();
          signs.add(Math.sign(n));
          sample.signs.set(key, signs);
          // Equal numeric values can exercise different parsing paths. Keep
          // the observed precision, never the original string or its value.
          if (typeof literal === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(literal)) {
            const places = sample.decimalPlaces.get(prefix) ?? new Set<number>();
            places.add(literal.split('.')[1]?.length ?? 0);
            sample.decimalPlaces.set(prefix, places);
          }
          const [min, max] = sample.numeric.get(prefix) ?? [n, n];
          sample.numeric.set(prefix, [Math.min(n, min), Math.max(n, max)]);
        }
      }
      const properties = fields(value);
      if (!properties) return;
      if (sample) {
        const common = sample.common.get(prefix) ?? new Set(properties.keys());
        for (const key of common) if (!properties.has(key)) common.delete(key);
        sample.common.set(prefix, common);
      }
      for (const [key, child] of properties) {
        const name = prefix ? prefix + '.' + key : key;
        set.add(name);
        shape(child, set, sample, name, depth + 1);
      }
    }

    function target(call: ts.CallExpression, map: Map<string, string>) {
      const expr = call.expression;
      if (ts.isIdentifier(expr)) return map.get(expr.text);
      if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && map.has(expr.expression.text))
        return expr.name.text;
      return undefined;
    }
    function visit(node: ts.Node) {
      if (--budget < 0) return;
      if (ts.isCallExpression(node) && node.arguments.length) {
        const method = target(node, asserts);
        if (method && missed?.(node.getStart(ast))) {
          const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
          if (unexecuted.length < 12 && !unexecuted.includes(line)) unexecuted.push(line);
          return;
        }
        if (method) {
          let actual = resolve(node.arguments[0]);
          const rejection = method === 'throws' || method === 'rejects';
          if (rejection && ts.isArrowFunction(actual) && !ts.isBlock(actual.body)) actual = resolve(actual.body);
          let projection = '';
          while (ts.isPropertyAccessExpression(actual) && projection.length < 160 && --budget > 0) {
            projection = actual.name.text + (projection ? '.' + projection : '');
            actual = resolve(actual.expression);
          }
          const name = ts.isCallExpression(actual) && target(actual, imports);
          if (name && ts.isCallExpression(actual) && name.length <= 80) {
            const expr = actual.expression;
            const local = ts.isPropertyAccessExpression(expr) ? expr.expression : expr;
            const key = JSON.stringify([modules.get(local.getText(ast)), name]);
            const group: Samples = samples.get(key) ?? { symbol: name, calls: 0, exceptions: 0, inputs: new Set(),
              expected: new Set(), lengths: new Map(), numeric: new Map(), signs: new Map(), decimalPlaces: new Map(), common: new Map(), orders: [] };
            samples.set(key, group);
            if (!counted.has(actual)) {
              counted.add(actual);
              group.calls++;
              if (actual.arguments.length) shape(actual.arguments[0], group.inputs, group);
            }
            if (rejection) group.exceptions++;
            else if (node.arguments[1] && /^(?:deepStrictEqual|deepEqual|strictEqual|equal)$/.test(method)) {
              const file = modules.get(local.getText(ast));
              if (onExample && file && ts.isIdentifier(expr) && actual.arguments.length === 1) {
                const arg = resolve(actual.arguments[0]);
                if (ts.isObjectLiteralExpression(arg)) {
                  const input = literal(arg) as Record<string, unknown> | undefined;
                  if (input && JSON.stringify(input).length <= 1024) onExample({file, symbol: name, input});
                }
              }
              const expected = resolve(node.arguments[1]);
              if (projection) group.expected.add(projection);
              shape(expected, group.expected, undefined, projection);
              const orders = compatibleOrders(expected);
              if (orders) group.orders.push(orders);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    if (asserts.size && (imports.size || missed)) visit(ast);
    return unexecuted;
  }

  function summary() {
    const rows = [];
    let remaining = 2048;
    for (const group of samples.values()) {
      const outputOnly = [...group.expected].filter(field => !group.inputs.has(field));
      const lengths = [...group.lengths].map(([field, sizes]) => ({ field: field || 'argument', lengths: [...sizes] }));
      const numeric = [...group.numeric].map(([field, [min, max]]) => ({ field: field || 'argument', min, max }));
      const present = [...group.common].flatMap(([prefix, keys]) =>
        [...keys].map(key => prefix ? prefix + '.' + key : key));
      const signs = [...group.signs].slice(0, 5).map(([key, values]) => {
        const [field, type] = JSON.parse(key);
        return { field, type, signs: [...values].sort() };
      });
      const precision = [...group.decimalPlaces].flatMap(([field, values]) => {
        const max = Math.max(...values);
        if (!max || max > 16) return [];
        const missing = Array.from({length: max}, (_, i) => i).filter(i => !values.has(i));
        return missing.length ? [{ field: field || 'argument', max, missing }] : [];
      }).slice(0, 5);
      const row = { symbol: group.symbol, directCallSites: group.calls, exceptionAssertions: group.exceptions,
        ...(precision.length && { decimalStringPlaces: precision }),
        ...(group.inputs.size && outputOnly.length && { expectedFieldsAbsentFromLiteralInputs: outputOnly.slice(0, 10) }),
        ...(present.length && { alwaysPresentInLiteralObjects: present.slice(0, 10) }),
        ...(signs.length && { observedNumericSigns: signs }),
        ...(numeric.length && { literalNumericRanges: numeric.slice(0, 5) }),
        ...(lengths.length && { literalArrays: lengths.slice(0, 5) }),
        ...(group.orders.length && { indistinguishableOrdersPerExample: group.orders.slice(0, 3) }) };
      const size = JSON.stringify(row).length;
      if (size > remaining) continue;
      rows.push(row);
      remaining -= size;
    }
    return rows;
  }
  return { inspect, summary };
}
