import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MarketEntry, MarketPage, MarketQuery } from '../shared/extension.market';
import { redactSecrets } from '../../../src/security/secret.scan';
import { parseSkillFile } from '../../../src/skills/skill.service';
import { archiveSkillFiles, publicSkillRevision, skillArchive } from './extension.archive';
import { fetchExtensionIcon } from './extension.icons';

const registry = 'https://registry.modelcontextprotocol.io/v0.1/servers';
const github = 'https://api.github.com';
const source = 'vercel-labs/agent-skills';
const hour = 60 * 60_000;
const repository = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const sha = /^[a-f0-9]{40}$/;
const safePath = (file: string) => file.length <= 240 && file.split('/').every(part =>
  part.length > 0 && !part.startsWith('.') && /^[\w .@()+,-]+$/.test(part));

export interface SkillSource {
  repository: string;
  revision: string;
  file: string;
  archive?: boolean;
}

export interface RegistryInstall {
  name: string;
  revision: string;
  publisher: string;
  endpoint?: string;
  sse?: boolean;
  npm?: string;
  requirements: string[];
  description: string;
}

interface MarketRecord {
  entry: MarketEntry;
  icon?: string;
  install?: RegistryInstall;
  skill?: SkillSource;
}

interface CachedPage {
  records: MarketRecord[];
  cursor?: string;
  at: number;
  partial?: boolean;
}

const identifier = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
const text = (value: unknown, length: number) => typeof value === 'string' ? redactSecrets(value).slice(0, length) : '';

function publicEndpoint(input: unknown): string | undefined {
  if (typeof input !== 'string' || /[{}]/.test(input)) return;
  try {
    const url = new URL(input);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/i.test(url.hostname)
      && !/\.(?:local|localhost|internal|test|invalid)$/i.test(url.hostname)) return url.href;
  } catch { /* invalid endpoint */ }
}

function publisherIcon(icons: unknown, sources: unknown[]): string | undefined {
  if (!Array.isArray(icons)) return;
  const origins = new Set(sources.flatMap(source => {
    const url = publicEndpoint(source);
    return url ? [new URL(url).origin] : [];
  }));
  return icons.slice(0, 12).map(icon => {
    const src: unknown = icon?.src;
    const type: unknown = icon?.mimeType;
    if (typeof src !== 'string' || (type && !['image/png', 'image/jpeg', 'image/jpg'].includes(String(type)))) return;
    if (src.length <= 263_000 && /^data:image\/(?:png|jpeg);base64,/i.test(src)) return src;
    const url = src.length <= 2048 ? publicEndpoint(src) : undefined;
    if (url && origins.has(new URL(url).origin)) return url;
  }).find(Boolean);
}

function githubAvatar(owner: unknown): string | undefined {
  const id = (owner as { id?: unknown } | null)?.id;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
    return 'https://avatars.githubusercontent.com/u/' + id + '?s=96';
  }
}

function registryRecord(record: any): MarketRecord | undefined {
  const server = record?.server;
  if (typeof server?.name !== 'string' || !/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(server.name)
    || typeof server.version !== 'string' || server.version.length > 100) return;
  const status = record._meta?.['io.modelcontextprotocol.registry/official']?.status;
  if (status && status !== 'active') return;
  const publisher = server.name.split('/')[0];
  const remotes = Array.isArray(server.remotes) ? server.remotes : [];
  const remote = remotes.find((item: any) => ['streamable-http', 'sse'].includes(item?.type) && publicEndpoint(item.url)
    && !item.headers?.some((header: any) => header.isRequired));
  const packages = Array.isArray(server.packages) ? server.packages : [];
  const local = packages.find((item: any) => item?.registryType === 'npm' && item.transport?.type === 'stdio'
    && (!item.registryBaseUrl || item.registryBaseUrl === 'https://registry.npmjs.org')
    && typeof item.identifier === 'string' && /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(item.identifier)
    && typeof item.version === 'string' && /^\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i.test(item.version)
    && !item.packageArguments?.length && !item.runtimeArguments?.length && !item.environmentVariables?.some((env: any) => env.isRequired));
  const requirements = [...new Set<string>([...remotes.flatMap((item: any) =>
    Array.isArray(item?.headers) ? item.headers.filter((header: any) => header?.isRequired).map((header: any) => text(header.name, 80)) : []),
  ...packages.flatMap((item: any) => Array.isArray(item?.environmentVariables)
    ? item.environmentVariables.filter((env: any) => env?.isRequired).map((env: any) => text(env.name, 80)) : [])].filter(Boolean))].slice(0, 12);
  const id = identifier('mcp:' + server.name);
  const icon = publisherIcon(server.icons, [server.websiteUrl, ...remotes.map((item: any) => item?.url)]);
  const install = {
    name: server.name, revision: server.version, publisher, endpoint: remote && publicEndpoint(remote.url),
    sse: remote?.type === 'sse', npm: !remote && local ? local.identifier + '@' + local.version : undefined, requirements,
    description: text(server.description, 512),
  };
  return { install, icon, entry: {
    id, kind: 'mcp', name: text(server.title || server.name.split('/').at(-1), 100), publisher, version: text(server.version, 100),
    description: text(server.description, 512), transport: remote ? 'remote' : local ? 'local' : undefined,
    available: Boolean(install.endpoint || install.npm), permissions: remote ? ['External network connection'] : local ? ['Sandboxed local process'] : requirements,
    hasIcon: Boolean(icon),
  } };
}

async function responseJson(url: string, fetcher: typeof fetch, limit = 2 * 1024 * 1024): Promise<any> {
  const response = await fetcher(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Bimax-Extensions' },
    signal: AbortSignal.timeout(12_000), redirect: 'error',
  });
  if (!response.ok || !response.body) throw new Error('The extension source is temporarily unavailable.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('The extension source reply exceeded the size limit.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(() => {}); }
}

export class ExtensionMarket {
  private pages = new Map<string, CachedPage>();
  private records = new Map<string, MarketRecord>();
  private pending = new Map<string, Promise<CachedPage>>();
  private icons = new Map<string, Promise<string | undefined>>();
  private iconQueue = new Set<Promise<string | undefined>>();
  private activeIcons = new Set<Promise<string | undefined>>();
  private timer?: ReturnType<typeof setInterval>;
  private archive?: { key: string; bytes: Buffer };

  constructor(private directory: string, private fetcher: typeof fetch = fetch, private loadIcon = fetchExtensionIcon) {}

  async icon(id: string): Promise<string | undefined> {
    const source = this.records.get(id)?.icon;
    if (!source) return;
    const existing = this.icons.get(source);
    if (existing) return existing;
    if (this.iconQueue.size >= 48) return;
    const request = (async () => {
      while (this.activeIcons.size >= 4) await Promise.race(this.activeIcons);
      const loading = Promise.resolve().then(() => this.loadIcon(source)).catch(() => undefined);
      this.activeIcons.add(loading);
      try { return await loading; }
      finally { this.activeIcons.delete(loading); }
    })();
    this.iconQueue.add(request);
    void request.then(() => this.iconQueue.delete(request));
    if (this.icons.size >= 96) this.icons.delete(this.icons.keys().next().value!);
    this.icons.set(source, request);
    return request;
  }

  start(refreshInstalled: () => void): void {
    if (this.timer) return;
    const sync = () => {
      for (const kind of ['mcp', 'skill'] as const) void this.page({ kind, search: '', refresh: true }).catch(() => {});
      refreshInstalled();
    };
    this.timer = setInterval(sync, hour);
    this.timer.unref();
  }

  async page(query: MarketQuery): Promise<MarketPage> {
    if (!['mcp', 'skill'].includes(query.kind) || typeof query.search !== 'string' || query.search.length > 120
      || (query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length > 240))) {
      throw new Error('Choose a valid extension search.');
    }
    const key = identifier(JSON.stringify([query.kind, query.search, query.cursor]));
    let cached = this.pages.get(key);
    if (!cached && !query.cursor && !query.search) {
      try { cached = JSON.parse(await readFile(path.join(this.directory, query.kind + '.json'), 'utf8')); }
      catch { /* first launch or unusable cache */ }
    }
    const expose = (page: CachedPage, stale: boolean) => {
      for (const record of page.records) this.records.set(record.entry.id, record);
      if (this.records.size > 2000) this.records.delete(this.records.keys().next().value!);
      return { entries: page.records.map(item => item.entry), cursor: page.cursor, stale: stale || Boolean(page.partial) };
    };
    if (!query.refresh && cached && Date.now() - cached.at < hour) return expose(cached, false);
    let request = this.pending.get(key);
    if (!request) {
      request = this.load(query).finally(() => this.pending.delete(key));
      this.pending.set(key, request);
    }
    try {
      const page = await request;
      if (this.pages.size >= 80) this.pages.delete(this.pages.keys().next().value!);
      this.pages.set(key, page);
      if (!query.cursor && !query.search) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const file = path.join(this.directory, query.kind + '.json');
        await writeFile(file + '.tmp', JSON.stringify(page), { mode: 0o600 });
        await rename(file + '.tmp', file);
      }
      return expose(page, false);
    } catch (error) {
      if (cached) return expose(cached, true);
      throw error;
    }
  }

  async server(id: string): Promise<RegistryInstall> {
    const selected = this.records.get(id)?.install;
    if (!selected || (!selected.endpoint && !selected.npm)) throw new Error('Configure this server manually.');
    const url = registry + '/' + encodeURIComponent(selected.name) + '/versions/' + encodeURIComponent(selected.revision);
    const fresh = registryRecord(await responseJson(url, this.fetcher));
    if (!fresh?.install || JSON.stringify(fresh.install) !== JSON.stringify(selected)) throw new Error('This listing changed. Refresh and review it again.');
    return selected;
  }

  skill(id: string): SkillSource {
    const selected = this.records.get(id)?.skill;
    if (!selected) throw new Error('Refresh the skill list before opening this skill.');
    return selected;
  }

  async latestServer(name: string): Promise<MarketEntry | undefined> {
    if (!/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(name) || name.length > 160) return;
    const record = registryRecord(await responseJson(registry + '/' + encodeURIComponent(name) + '/versions/latest', this.fetcher));
    if (record) this.records.set(record.entry.id, record);
    return record?.entry;
  }

  async githubSkills(input: string): Promise<MarketEntry[]> {
    const repo = parseSkillRepository(input);
    const records = await this.repositorySkills(repo);
    for (const item of records) this.records.set(item.entry.id, item);
    return records.map(item => item.entry);
  }

  async download(source: SkillSource): Promise<Map<string, Buffer>> {
    if (!repository.test(source.repository) || !sha.test(source.revision) || !safePath(source.file)) throw new Error('Invalid skill source.');
    if (source.archive) return archiveSkillFiles(await this.readArchive(source.repository, source.revision), source.file);
    const tree = await this.tree(source.repository, source.revision);
    const folder = path.posix.dirname(source.file);
    const prefix = folder === '.' ? '' : folder + '/';
    const selected = tree.filter(item => item.type !== 'tree' && item.path.startsWith(prefix));
    if (!selected.length || selected.length > 80 || selected.some(item => !['100644', '100755'].includes(item.mode)
      || !safePath(item.path.slice(prefix.length)) || !sha.test(item.sha) || !Number.isSafeInteger(item.size) || item.size > 512 * 1024)
      || selected.reduce((total, item) => total + item.size, 0) > 3 * 1024 * 1024) {
      throw new Error('The skill contains unsupported links, paths or file sizes.');
    }
    const result = new Map<string, Buffer>();
    for (let offset = 0; offset < selected.length; offset += 5) {
      await Promise.all(selected.slice(offset, offset + 5).map(async item => {
        const blob = await responseJson(github + '/repos/' + source.repository + '/git/blobs/' + item.sha, this.fetcher);
        if (blob.encoding !== 'base64' || typeof blob.content !== 'string') throw new Error('Could not verify a skill file.');
        const bytes = Buffer.from(blob.content, 'base64');
        const digest = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
        if (digest !== item.sha || bytes.length !== item.size) throw new Error('A skill file did not match its source.');
        result.set(item.path.slice(prefix.length), bytes);
      }));
    }
    return result;
  }

  private async load(query: MarketQuery): Promise<CachedPage> {
    if (query.kind === 'mcp') {
      const url = new URL(registry);
      url.searchParams.set('version', 'latest');
      url.searchParams.set('limit', '30');
      if (query.search.trim()) url.searchParams.set('search', query.search.trim());
      if (query.cursor) url.searchParams.set('cursor', query.cursor);
      const value = await responseJson(url.href, this.fetcher);
      if (!Array.isArray(value.servers)) throw new Error('The MCP Registry returned an unexpected reply.');
      return { records: value.servers.flatMap((entry: any) => registryRecord(entry) ?? []),
        cursor: typeof value.metadata?.nextCursor === 'string' ? value.metadata.nextCursor : undefined, at: Date.now() };
    }
    const search = query.search.trim();
    const page = query.cursor ? Number(query.cursor) : 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 20) throw new Error('Invalid skills page.');
    const url = new URL(github + '/search/repositories');
    url.searchParams.set('q', (search ? search + ' ' : '') + 'topic:agent-skills fork:false');
    url.searchParams.set('sort', 'updated');
    url.searchParams.set('per_page', '5');
    url.searchParams.set('page', String(page));
    const value = await responseJson(url.href, this.fetcher).catch(() => ({ items: [], unavailable: true }));
    if (!Array.isArray(value.items)) throw new Error('GitHub returned an unexpected reply.');
    const repos = new Map<string, { description: string; icon?: string }>();
    if (page === 1 && (!search || value.unavailable)) repos.set(source, { description: 'Vercel’s Agent Skills repository' });
    for (const item of value.items.slice(0, 5)) {
      if (typeof item.full_name === 'string' && repository.test(item.full_name)) {
        repos.set(item.full_name, { description: text(item.description, 180), icon: githubAvatar(item.owner) });
      }
    }
    const results = await Promise.allSettled([...repos].map(([repo, details]) => this.repositorySkills(repo, details.description, details.icon)));
    if (results.length && results.every(result => result.status === 'rejected')) throw new Error('GitHub skill sources are unavailable.');
    return { records: results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
      .filter(record => !value.unavailable || !search || [record.entry.name, record.entry.description].some(value => value.toLowerCase().includes(search.toLowerCase()))),
      cursor: value.items.length === 5 && page < 20 ? String(page + 1) : undefined, at: Date.now(),
      partial: value.unavailable || results.some(result => result.status === 'rejected') };
  }

  private async repositorySkills(repo: string, description = '', icon?: string): Promise<MarketRecord[]> {
    const build = (file: string, revision: string, name: string, detail: string, archive: boolean, artwork = icon): MarketRecord => ({
      icon: artwork,
      skill: { repository: repo, revision, file, ...(archive ? { archive: true } : {}) },
      entry: { id: identifier('skill:' + repo + ':' + file), kind: 'skill', name: text(name, 100), publisher: repo.split('/')[0],
        version: revision.slice(0, 8), description: text(detail, 512), source: repo, permissions: ['Skill instructions and bundled files'],
        available: true, hasIcon: Boolean(artwork) },
    });
    try {
      const commit = await responseJson(github + '/repos/' + repo + '/commits/HEAD', this.fetcher);
      if (!sha.test(commit.sha)) throw new Error('Could not verify the GitHub revision.');
      const tree = await this.tree(repo, commit.sha);
      const files = new Map(tree.map(item => [item.path, item]));
      return tree.filter(item => item.type === 'blob' && item.mode === '100644' && safePath(item.path)
        && path.posix.basename(item.path) === 'SKILL.md').slice(0, 40).map(item => {
        const folder = path.posix.dirname(item.path);
        const artwork = ['assets/icon.png', 'icon.png', 'assets/icon.jpg', 'icon.jpg'].map(file => path.posix.join(folder, file))
          .find(file => {
            const entry = files.get(file);
            return entry?.type === 'blob' && entry.mode === '100644' && entry.size > 0 && entry.size <= 192 * 1024;
          });
        const url = artwork && 'https://raw.githubusercontent.com/' + repo + '/' + commit.sha + '/'
          + artwork.split('/').map(encodeURIComponent).join('/');
        return build(item.path, commit.sha, folder === '.' ? repo.split('/')[1] : path.posix.basename(folder), description, false, url || icon);
      });
    } catch {
      const revision = await publicSkillRevision(repo);
      const files = archiveSkillFiles(await this.readArchive(repo, revision));
      return [...files].slice(0, 40).flatMap(([file, body]) => {
        const { meta } = parseSkillFile(body.toString('utf8'));
        return meta.name && meta.description ? [build(file, revision, meta.name, meta.description, true)] : [];
      });
    }
  }

  private async readArchive(repo: string, revision: string): Promise<Buffer> {
    const key = repo + '@' + revision;
    if (this.archive?.key === key) return this.archive.bytes;
    const bytes = await skillArchive(repo, revision, this.fetcher);
    this.archive = { key, bytes };
    return bytes;
  }

  private async tree(repo: string, revision: string): Promise<Array<{ path: string; type: string; mode: string; size: number; sha: string }>> {
    const value = await responseJson(github + '/repos/' + repo + '/git/trees/' + revision + '?recursive=1', this.fetcher);
    if (!Array.isArray(value.tree) || value.truncated) throw new Error('This skill repository is too large to review.');
    return value.tree;
  }
}

export function parseSkillRepository(input: string): string {
  let name = input.trim();
  if (name.startsWith('https://')) {
    const url = new URL(name);
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) throw new Error('Enter a public GitHub repository URL.');
    name = url.pathname.slice(1).replace(/\/$/, '').replace(/\.git$/, '');
  }
  if (!repository.test(name) || name.endsWith('/.') || name.endsWith('/..')) throw new Error('Enter an owner and repository or a public GitHub URL.');
  return name;
}
