import { StaticAnalyzer } from '../graph/static.analyzer';
import { GraphStore } from '../graph/graph.store';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// G1: the analyzer must record 1-based, inclusive line ranges + a signature on each
// symbol node, so the agent can read just that symbol instead of the whole file.
describe('StaticAnalyzer — symbol line ranges (G1)', () => {
  let proj: string;
  let store: GraphStore;

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-graph-'));
    fs.writeFileSync(path.join(proj, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'ES2020', module: 'CommonJS', strict: false },
      include: ['*.ts'],
    }));
    // Line 1 is blank so the function does not start at line 1 — proves 1-based offset.
    const src = [
      '',                                            // 1
      'export function greet(name: string): string {', // 2
      '  return `hi ${name}`;',                       // 3
      '}',                                            // 4
      '',                                             // 5
      'export class Widget {',                        // 6
      '  render(): void {',                           // 7
      '    /* draw */',                               // 8
      '  }',                                          // 9
      '}',                                            // 10
    ].join('\n');
    fs.writeFileSync(path.join(proj, 'sample.ts'), src);

    store = new GraphStore(':memory:');
    new StaticAnalyzer(proj, store).analyzeProject();
  });

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true });
  });

  it('records the line range and signature of a top-level function', () => {
    const fn = store.getNode('func:sample.ts:greet');
    expect(fn).toBeDefined();
    expect(fn!.startLine).toBe(2);
    expect(fn!.endLine).toBe(4);
    expect(fn!.signature).toBe('export function greet(name: string): string {');
  });

  it('records the line range of a class and its method', () => {
    const cls = store.getNode('class:sample.ts:Widget');
    expect(cls).toBeDefined();
    expect(cls!.startLine).toBe(6);
    expect(cls!.endLine).toBe(10);

    const method = store.getNode('func:sample.ts:Widget.render');
    expect(method).toBeDefined();
    expect(method!.startLine).toBe(7);
    expect(method!.endLine).toBe(9);
  });
});

test('JSX navigation links the same export across callers without exposing sibling copy or authorizing edits', async () => {
  const { ComponentNavigation } = await import('../core/component.navigation');
  const { hashFileText } = await import('../memory/file-state-cache');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-jsx-'));
  try {
    const save = (name: string, source: string) => fs.writeFileSync(path.join(dir, name), source);
    save('tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'preserve', noLib: true }, include: ['*.tsx'] }));
    save('View.tsx', 'interface Props { title: string; caption?: string } export function Card(p: Props) { return null } export default function Other() { return null }');
    const page = 'import { Card as Tile } from "./View"; export const page = <Tile title="hello" />;';
    save('Page.tsx', page);
    save('Detail.tsx', 'import Other, { Card } from "./View"; export const detail = <><Other unrelated="no"/>' +
      '<Card title="Hello" caption={busy ? "private copy" : "ready"} ref={fn} status={ok ? "on" : 0}/></>');
    const store = new GraphStore(':memory:');
    const analyzer = new StaticAnalyzer(dir, store);
    analyzer.analyzeProject();
    const peers = store.getEdgesTo('file:View.tsx').filter(edge => edge.type === 'IMPORTS');
    expect(peers).toHaveLength(2);
    expect(JSON.stringify(peers)).not.toContain('private copy');
    const entry = { file: path.join(dir, 'Page.tsx'), hash: hashFileText(page), text: page };
    function navigate(text = page) {
      const nav = new ComponentNavigation();
      const hint = nav.observe('a', [{ ...entry, hash: hashFileText(text), text }], text, [], dir, store);
      expect(nav.carried).toBeUndefined();
      return hint;
    }
    expect(navigate()).toContain('<Tile> line 1 omits caption?: string');
    expect(navigate()).not.toMatch(/unrelated|title|ref|status|private copy/);
    expect(navigate(page.replace('title=', '{...rest} title='))).toBeUndefined();
    save('Detail.tsx', 'export const detail = null;');
    analyzer.analyzeSingleFile(path.join(dir, 'Detail.tsx'));
    expect(navigate()).toBeUndefined();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('compiler-resolved JSON re-exports identify property access without reading values into navigation', async () => {
  const { ComponentNavigation } = await import('../core/component.navigation');
  const { hashFileText } = await import('../memory/file-state-cache');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-data-'));
  try {
    const file = path.join(dir, 'View.tsx');
    const text = 'import { copy as labels } from "./data"; export const View = () => <span>{labels.title}</span>';
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
      module: 'ESNext', moduleResolution: 'bundler', jsx: 'preserve', resolveJsonModule: true, noLib: true,
    } }));
    fs.writeFileSync(path.join(dir, 'en.json'), '{"title":"private copy"}');
    fs.writeFileSync(path.join(dir, 'data.ts'), 'import copy from "./en.json"; export { copy };');
    fs.writeFileSync(file, text);
    const store = new GraphStore(':memory:');
    new StaticAnalyzer(dir, store).analyzeProject();
    const navigate = (source: string) => new ComponentNavigation().observe('id',
      [{ file, hash: hashFileText(source), text: source }], source, [], dir, store);
    expect(navigate(text)).toContain('labels.title → en.json');
    expect(navigate(text)).not.toContain('private copy');
    expect(navigate(text.replace('labels.title', 'other.title'))).toBeUndefined();
    expect(JSON.stringify(store.getEdgesFrom('file:View.tsx'))).not.toContain('private copy');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
