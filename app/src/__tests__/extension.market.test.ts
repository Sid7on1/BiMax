import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ExtensionMarket, parseSkillRepository } from '../main/extension.market';
import { fetchExtensionIcon } from '../main/extension.icons';
import { DesktopSkills } from '../main/skills.settings';
import { vaultFile, readExtensionSecret, writeExtensionSecret } from '../../../src/mcp/secret.store';
import { importedMcpSpecs } from '../../../src/mcp/settings.contract';

const version = '1.3.4';
const remote = { server: { name: 'io.example/inventory', title: 'Inventory', description: 'Read inventory.',
  version, remotes: [{ type: 'streamable-http', url: 'https://inventory.example.com/mcp' }] } };
const json = (value: unknown) => Promise.resolve(new Response(JSON.stringify(value)));
const pngIcon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';

let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), 'bimax-market-tests-')); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

test('the Registry uses the upstream cursor and revalidates the pinned installation', async () => {
  let selected = remote;
  const http = jest.fn((url: string) => {
    if (url.includes('/versions/')) return json(selected);
    return json({ servers: [remote], metadata: { nextCursor: 'upstream:next' } });
  });
  const market = new ExtensionMarket(directory, http as unknown as typeof fetch);
  const listed = await market.page({ kind: 'mcp', search: 'inventory' });
  expect(listed.entries[0]).toMatchObject({ available: true, transport: 'remote', version });
  expect(JSON.stringify(listed)).not.toContain('inventory.example.com');
  expect((await market.server(listed.entries[0].id)).endpoint).toBe(remote.server.remotes[0].url);
  await market.page({ kind: 'mcp', search: 'inventory', cursor: listed.cursor });
  expect(new URL(http.mock.calls.at(-1)![0]).searchParams.get('cursor')).toBe('upstream:next');
  selected = { server: { ...remote.server, remotes: [{ type: 'streamable-http', url: 'https://other.example.com/mcp' }] } };
  await expect(market.server(listed.entries[0].id)).rejects.toThrow('listing changed');
});

test('only compatible public endpoint and pinned npm listings offer installation', async () => {
  const remoteWithKey = { server: { ...remote.server, remotes: [{ ...remote.server.remotes[0], headers: [{ name: 'Authorization', isRequired: true }] }] } };
  const pinned = { server: { ...remote.server, name: 'io.example/local', remotes: [], packages: [{
    registryType: 'npm', identifier: '@example/inventory', version, transport: { type: 'stdio' },
  }] } };
  const market = new ExtensionMarket(directory, (() => json({ servers: [remoteWithKey, pinned] })) as typeof fetch);
  const { entries } = await market.page({ kind: 'mcp', search: '' });
  expect(entries).toEqual([expect.objectContaining({ available: false, permissions: ['Authorization'] }),
    expect.objectContaining({ available: true, transport: 'local' })]);
});

test('catalog icons are fetched only for known entries and never disclose publisher URLs to the renderer', async () => {
  const icon = jest.fn(async () => pngIcon);
  const sources = [
    { src: 'https://unrelated.example.com/logo.png', mimeType: 'image/png' },
    { src: 'https://inventory.example.com/logo.svg', mimeType: 'image/svg+xml' },
    { src: 'https://inventory.example.com/logo.png', mimeType: 'image/png' },
  ];
  const market = new ExtensionMarket(directory, (() => json({
    servers: [{ server: { ...remote.server, icons: sources } }],
  })) as typeof fetch, icon);
  const { entries } = await market.page({ kind: 'mcp', search: '' });
  expect(entries[0].hasIcon).toBe(true);
  expect(JSON.stringify(entries)).not.toContain('logo.png');
  expect(icon).not.toHaveBeenCalled();
  expect(await market.icon('https://unrelated.example.com')).toBeUndefined();
  expect(await Promise.all([market.icon(entries[0].id), market.icon(entries[0].id)])).toEqual([pngIcon, pngIcon]);
  expect(icon).toHaveBeenCalledTimes(1);
  expect(icon).toHaveBeenCalledWith(sources[2].src);
});

test('catalog icons reject active content, oversized rasters and mislabeled responses', async () => {
  const bytes = Buffer.from(pngIcon.split(',')[1], 'base64');
  const response = (body: Buffer, type: string) => jest.fn(async () => new Response(new Uint8Array(body), {
    headers: { 'content-type': type },
  }));
  const url = 'https://inventory.example.com/logo.png';
  expect(await fetchExtensionIcon(pngIcon)).toBe(pngIcon);
  expect(await fetchExtensionIcon(url, response(bytes, 'image/png'))).toBe(pngIcon);
  expect(await fetchExtensionIcon(url, response(Buffer.from('<svg/>'), 'image/png'))).toBeUndefined();
  expect(await fetchExtensionIcon(url, response(bytes, 'image/svg+xml'))).toBeUndefined();
  expect(await fetchExtensionIcon(url, response(Buffer.alloc(200 * 1024), 'image/png'))).toBeUndefined();
  bytes.writeUInt32BE(100_000, 16);
  expect(await fetchExtensionIcon(url, response(bytes, 'image/png'))).toBeUndefined();
});

test('a skill-supplied icon uses its pinned source path without fetching a pack', async () => {
  const revision = 'b'.repeat(40);
  const icon = jest.fn(async () => pngIcon);
  const http = (url: string) => url.endsWith('/commits/HEAD') ? json({ sha: revision }) : json({ tree: [
    { path: 'skills/review/SKILL.md', type: 'blob', mode: '100644' },
    { path: 'skills/review/assets/icon.png', type: 'blob', mode: '100644', size: 128 },
  ] });
  const market = new ExtensionMarket(directory, http as typeof fetch, icon);
  const [skill] = await market.githubSkills('https://github.com/example/agent-skills');
  expect(skill.hasIcon).toBe(true);
  expect(await market.icon(skill.id)).toBe(pngIcon);
  expect(icon).toHaveBeenCalledWith('https://raw.githubusercontent.com/example/agent-skills/' + revision + '/skills/review/assets/icon.png');
});

test('GitHub packs verify blob bytes and install disabled with bundled references intact', async () => {
  const revision = 'a'.repeat(40);
  const docs = {
    'SKILL.md': '---\nname: inventory-check\ndescription: Check inventory\n---\nRead references/count.md.',
    'references/count.md': 'Three items.',
  };
  const blob = (s: string) => createHash('sha1').update('blob ' + Buffer.byteLength(s) + '\0').update(s).digest('hex');
  const directoryPath = 'skills/inventory-check/';
  const tree = Object.entries(docs).map(([file, content]) => ({
    path: directoryPath + file, type: 'blob', mode: '100644', size: Buffer.byteLength(content), sha: blob(content),
  }));
  let malformed = false;
  const http = ((url: string) => {
    if (url.endsWith('/commits/HEAD')) return json({ sha: revision });
    if (url.includes('/git/trees/')) return json({ tree });
    const value = Object.values(docs).find(content => url.endsWith(blob(content)));
    return json({ encoding: 'base64', content: Buffer.from(malformed ? 'wrong bytes' : value!).toString('base64') });
  }) as typeof fetch;
  const market = new ExtensionMarket(directory, http);
  const [entry] = await market.githubSkills('https://github.com/example/agent-skills.git');
  const source = market.skill(entry.id);
  const files = await market.download(source);
  const skills = new DesktopSkills();
  const draft = skills.previewPack(directory, files, source);
  const installed = skills.installPack(directory, 'project', draft.token, false);
  expect(installed.skills).toContainEqual(expect.objectContaining({ name: 'inventory-check', enabled: false, provenance: source }));
  const target = path.join(directory, '.bimax/skills/inventory-check/references/count.md');
  expect(readFileSync(target, 'utf8')).toBe(docs['references/count.md']);
  malformed = true;
  await expect(market.download(source)).rejects.toThrow('did not match');
  expect(() => parseSkillRepository('https://github.com.evil.example/team/skills')).toThrow();
});

test('credential files are bound to their encrypted identity and imported configs only accept references', () => {
  const vault = { directory, key: randomBytes(32) };
  const name = vaultFile(vault, 'credentials', 'fixture-server');
  const wrong = vaultFile(vault, 'credentials', 'other-server');
  const credential = { headers: { Authorization: 'Bearer fixture-private-test-value' } };
  writeExtensionSecret(vault, name, credential);
  const bytes = readFileSync(name);
  expect(bytes.toString()).not.toContain('fixture-private-test-value');
  expect(readExtensionSecret(vault, name)).toEqual(credential);
  writeFileSync(wrong, bytes);
  expect(() => readExtensionSecret(vault, wrong)).toThrow('encrypted extension');
  expect(() => importedMcpSpecs({ mcpServers: { sample: { url: 'https://inventory.example.com/mcp', headers: credential.headers } } }))
    .toThrow('environment references');
  expect(importedMcpSpecs({ mcpServers: { sample: { url: 'https://inventory.example.com/mcp',
    headers: { Authorization: 'Bearer ${INVENTORY_TOKEN}' } } } })).toEqual([
    expect.objectContaining({ name: 'sample', disabled: true, approvedTools: [], headers: { Authorization: 'Bearer ${INVENTORY_TOKEN}' } }),
  ]);
});

test('a skill update and restore preserve the pinned pack and require activation again', () => {
  const skills = new DesktopSkills();
  const source = { repository: 'example/skills', file: 'inventory/SKILL.md', revision: '1'.repeat(40) };
  const pack = (body: string) => new Map([['SKILL.md', Buffer.from(
    '---\nname: inventory\ndescription: Check inventory\n---\n' + body,
  )]]);
  const initial = skills.previewPack(directory, pack('Original instructions.'), source);
  skills.installPack(directory, 'project', initial.token, false);
  skills.setEnabled(directory, 'project', 'inventory', true);
  const prepared = skills.previewPack(directory, pack('Updated instructions.'), { ...source, revision: '2'.repeat(40) });
  const updated = skills.installPack(directory, 'project', prepared.token, true);
  expect(updated.skills).toContainEqual(expect.objectContaining({ name: 'inventory', enabled: false, canRollback: true }));
  const restored = skills.rollback(directory, 'project', 'inventory');
  expect(restored.skills).toContainEqual(expect.objectContaining({ name: 'inventory', enabled: false, provenance: source }));
  expect(skills.details(directory, 'project', 'inventory').body).toBe('Original instructions.');
});
