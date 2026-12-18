import path from 'node:path';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';

export interface ModuleExportChange {
  file: string;
  added: string[];
  removed: string[];
}

const sourceExtensions = new Set(['.js', '.jsx', '.ts', '.tsx', '.cjs', '.cts', '.mjs', '.mts']);

function propertyName(node: ts.Node): string | undefined {
  const ts = loadCompiler();
  return ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node) ? node.text : undefined;
}

function member(node: ts.Expression): { object: string; name: string } | undefined {
  const ts = loadCompiler();
  if (ts.isPropertyAccessExpression(node)) return { object: node.expression.getText(), name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return { object: node.expression.getText(), name: node.argumentExpression.text };
  }
  return undefined;
}

export function exportNames(file: string, text: string): Set<string> {
  const ts = loadCompiler();
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const named = new Set<string>();
  let common = new Set<string>();
  let sharesExports = true;

  function addBinding(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) named.add(name.text);
    else for (const element of name.elements) if (ts.isBindingElement(element)) addBinding(element.name);
  }

  for (const statement of ast.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) for (const entry of clause.elements) named.add(entry.name.text);
      if (clause && ts.isNamespaceExport(clause)) named.add(clause.name.text);
    } else if (ts.isExportAssignment(statement)) {
      named.add(statement.isExportEquals ? 'module.exports' : 'default');
    } else if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) named.add('default');
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) addBinding(declaration.name);
      } else if ('name' in statement && statement.name && ts.isIdentifier(statement.name as ts.Node)) {
        named.add((statement.name as ts.Identifier).text);
      }
    } else if (ts.isExpressionStatement(statement) && !/\.m[jt]s$/i.test(file)) {
      const expr = statement.expression;
      if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      if (ts.isIdentifier(expr.left) && expr.left.text === 'exports') sharesExports = false;
      const target = member(expr.left);
      if (target?.object === 'module' && target.name === 'exports') {
        sharesExports = false;
        common = new Set(['module.exports']);
        if (ts.isObjectLiteralExpression(expr.right)) {
          for (const property of expr.right.properties) {
            const name = property.name && propertyName(property.name);
            if (name !== undefined) common.add(name);
          }
        }
      } else if (target && (target.object === 'module.exports' || (target.object === 'exports' && sharesExports))) {
        common.add(target.name);
      }
    }
  }
  return new Set([...named, ...common]);
}

/** Compare explicit names in the tool's real pre-write and proposed bytes. Never evaluate project code. */
export function compareModuleExports(file: string, before: string, after: string): ModuleExportChange | undefined {
  if (!sourceExtensions.has(path.extname(file).toLowerCase()) || before === after) return undefined;
  if (Math.max(before.length, after.length) > 512 * 1024) return undefined;
  const previous = exportNames(file, before);
  const next = exportNames(file, after);
  const added = [...next].filter(name => !previous.has(name)).sort();
  const removed = [...previous].filter(name => !next.has(name)).sort();
  if (added.length || removed.length) return { file, added, removed };
  return undefined;
}

export function withExportSummary(summary: string, changes: ModuleExportChange[]): string {
  if (!changes.length) return summary;
  const labels = changes.flatMap(change => [
    ...change.added.map(name => '+' + name),
    ...change.removed.map(name => '−' + name),
  ]);
  const shown = labels.slice(0, 6).map(label => label.replace(/[\r\n\t]/g, ' ').slice(0, 48));
  return summary + ' · Module exports ' + shown.join(', ') + (labels.length > shown.length ? ' …' : '');
}
