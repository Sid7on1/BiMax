// Run on the staged engine before packaging, or pass the installed engine
// directory. Exercise the split modules with no provider or extension server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname, '../engine'));
const entry = readFileSync(path.join(root, 'index.js'), 'utf8');
assert.equal(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).type, 'module');
const prose = { title: 'Probe', blocks: [{ kind: 'paragraph', text: 'A sample paragraph.' }] };
for (const [format, spec, member] of [
  ['pdf', prose],
  ['docx', prose, 'word/document.xml'],
  ['pptx', { title: 'Probe', slides: [{ title: 'Example', bullets: ['Item'] }] }, 'ppt/presentation.xml'],
  ['xlsx', { title: 'Probe', sheets: [{ name: 'Sheet', columns: ['Count'], rows: [[1]] }] }, 'xl/workbook.xml'],
]) {
  const asset = format + '.writer.js';
  assert(entry.includes('import("./' + asset + '")'), 'Missing lazy import of ' + asset);
  const writer = await import(pathToFileURL(path.join(root, asset)).href);
  const build = writer['build' + format[0].toUpperCase() + format.slice(1)];
  const bytes = Buffer.from(await build(spec, root));
  assert(bytes.length > 500 && bytes.includes(member ?? '%PDF-'), 'Invalid ' + format + ' output');
}
assert(entry.includes('require("./transport.sdk.cjs")'));
const sdk = createRequire(import.meta.url)(path.join(root, 'transport.sdk.cjs'));
for (const name of ['Client', 'StdioClientTransport', 'StreamableHTTPClientTransport', 'SSEClientTransport', 'UnauthorizedError']) {
  assert.equal(typeof sdk[name], 'function', name);
}
console.log('Verified packaged PDF, Word, PowerPoint, Excel and MCP modules.');
