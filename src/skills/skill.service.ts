import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'node:crypto';
import * as yaml from 'js-yaml';
import { Logger } from '../utils/logger';

// Agent Skills — Anthropic-style, model-invoked capability packs with progressive disclosure.
// A skill is a directory containing a `SKILL.md`:
//
//   .bimax/skills/<name>/SKILL.md
//   ---
//   name: pdf-fill
//   description: Fill PDF forms from a JSON spec. Use when asked to populate a PDF.
//   allowed-tools: BashTool, ReadFileTool          # optional, advisory
//   ---
//   <full instructions the model follows once the skill is loaded>
//
// Only the name + description are surfaced to the model up-front (cheap); the full body is loaded
// on demand when the model calls SkillTool(name). Other files in the dir are bundled resources the
// model reads/runs via the normal Read/Bash tools.

export interface Skill {
  name: string;
  description: string;
  allowedTools?: string[];
  dir: string;       // absolute path to the skill directory
  body: string;      // instructions (everything after the frontmatter)
  source: string;    // 'project' | 'home' | 'builtin'
}

export interface CatalogSkill extends Skill {
  folder: string;
  key: string;
  enabled: boolean;
  files: string[];
  revision?: string;
  shared?: boolean;
  provenance?: { repository: string; revision: string; file: string };
  canRollback?: boolean;
}

const SKILL_FILENAME = 'SKILL.md';
const DISABLED_FILENAME = '.disabled.json';
const MAX_SKILL_BYTES = 256 * 1024;

function readSkillDocument(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_SKILL_BYTES) throw new Error('Skill documents must be regular files up to 256 KB.');
    const buffer = Buffer.alloc(stat.size);
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.toString('utf8', 0, size);
  } finally { fs.closeSync(fd); }
}

function readSkillNames(file: string): string[] {
  try {
    const stored: unknown = JSON.parse(readSkillDocument(file));
    if (!Array.isArray(stored) || stored.some(value => typeof value !== 'string')) throw new Error('Invalid skill settings.');
    return stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function writeSkillNames(file: string, names: Set<string>): void {
  const directory = path.dirname(file);
  const staging = fs.mkdtempSync(path.join(directory, '.skill-settings-'));
  try {
    const copy = path.join(staging, 'settings.json');
    fs.writeFileSync(copy, JSON.stringify([...names]) + '\n', { mode: 0o600 });
    fs.renameSync(copy, file);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

function lastSkillBackup(dir: string, name: string): string | undefined {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(item => item.isDirectory() && item.name.startsWith('.skill-rollback-'))
    .flatMap(item => {
      const folder = path.join(dir, item.name, name);
      try {
        const stat = fs.lstatSync(folder);
        return stat.isDirectory() ? [{ folder, date: fs.statSync(path.dirname(folder)).mtimeMs }] : [];
      } catch { return []; }
    }).sort((a, b) => b.date - a.date)[0]?.folder;
}

function requestedTools(value: string): string[] {
  return value?.split(/(?:\s+|,)(?![^()]*\))/).map(tool => tool.trim()).filter(Boolean) ?? [];
}

/** Parse a SKILL.md: optional `---` frontmatter (name/description/allowed-tools) + body. Pure. */
export function parseSkillFile(content: string): { meta: Record<string, string>; body: string } {
  const normalized = content.replace(/\r\n/g, '\n');
  // Locate opening and closing --- delimiters robustly (tolerates trailing spaces and CRLF).
  const open = normalized.match(/^---[ \t]*\n/);
  if (!open) return { meta: {}, body: normalized.trim() };
  const fmStart = open[0].length;
  const closeRe = /\n---[ \t]*(\n|$)/g;
  closeRe.lastIndex = fmStart;
  const close = closeRe.exec(normalized);
  if (!close) return { meta: {}, body: normalized.trim() };

  const fmText = normalized.slice(fmStart, close.index);
  const body = normalized.slice(close.index + close[0].length).trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = (yaml.load(fmText) as Record<string, unknown>) || {};
  } catch {
    // Malformed frontmatter — return no meta so the skill is skipped with a warning.
    parsed = {};
  }

  // Normalise all keys to lowercase strings for consistent lookup.
  const meta: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(parsed)) {
    const key = k.toLowerCase();
    if ((key === 'name' || key === 'description') && typeof v !== 'string') continue;
    meta[key] = String(v ?? '');
  }

  return { meta, body };
}

export class SkillService {
  private skills: Map<string, CatalogSkill> = new Map();
  private lastRevision = '';

  constructor(private readonly warn: (message: string) => void = Logger.warn) {}

  /** Lookup dirs in precedence order: project wins over home wins over built-in. */
  private dirs(cwd: string = process.cwd()): { dir: string; source: string; shared?: boolean }[] {
    const home = os.homedir();
    return [
      ...(cwd && path.resolve(cwd) !== home ? [
        { dir: path.join(cwd, '.bimax', 'skills'), source: 'project' },
        { dir: path.join(cwd, '.agents', 'skills'), source: 'project', shared: true },
      ] : []),
      { dir: path.join(home, '.bimax', 'skills'), source: 'home' },
      { dir: path.join(home, '.agents', 'skills'), source: 'home', shared: true },
      { dir: path.join(__dirname, '../../skills'), source: 'builtin' },
    ];
  }

  private projectConsent(cwd: string): string {
    const project = createHash('sha256').update(fs.realpathSync(cwd)).digest('hex');
    return path.join(os.homedir(), '.bimax', 'shared-skill-consent', project + '.json');
  }

  private scan(cwd: string, withFiles: boolean): CatalogSkill[] {
    const catalog: CatalogSkill[] = [];
    for (const { dir, source, shared } of this.dirs(cwd)) {
      let entries: fs.Dirent[];
      let disabled: string[];
      let consent: string[] = [];
      try {
        if (shared && !fs.lstatSync(path.dirname(dir)).isDirectory()) continue;
        if (!fs.lstatSync(dir).isDirectory()) continue;
        entries = fs.readdirSync(dir, { withFileTypes: true });
        const native = shared ? path.join(dir, '..', '..', '.bimax', 'skills') : dir;
        disabled = readSkillNames(path.join(native, DISABLED_FILENAME));
        if (shared && source === 'project') consent = readSkillNames(this.projectConsent(cwd));
      } catch {
        continue; // dir absent / unreadable
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const folder = path.join(dir, entry.name);
        const skillFile = path.join(folder, SKILL_FILENAME);
        let content: string;
        try {
          content = readSkillDocument(skillFile);
        } catch {
          continue; // no SKILL.md in this dir
        }
        const { meta, body } = parseSkillFile(content);
        // Normalise the key the SAME way install() names the folder (lowercase, non-alnum → '-'), so a
        // frontmatter `name:` with spaces/caps still matches SkillTool("the-installed-name").
        const name = (meta.name || entry.name).toLowerCase().replace(/[^a-z0-9-]/g, '-');
        if (!meta.description) {
          this.warn(`[SkillService] ${skillFile} has no description — skipping.`);
          continue;
        }
        let files: string[] = [];
        let provenance: CatalogSkill['provenance'];
        if (withFiles) {
          try { files = fs.readdirSync(folder).slice(0, 80); } catch { continue; }
          if (!shared && files.includes('.bimax-source.json')) {
            try {
              const item = JSON.parse(readSkillDocument(path.join(folder, '.bimax-source.json')));
              if (typeof item.repository === 'string' && /^[\w.-]+\/[\w.-]+$/.test(item.repository)
                && typeof item.revision === 'string' && /^[a-f0-9]{40}$/.test(item.revision)
                && typeof item.file === 'string' && item.file.length < 241) provenance = { repository: item.repository, revision: item.revision, file: item.file };
            } catch { /* a malformed local manifest cannot define an update source */ }
          }
        }
        const projectShared = shared && source === 'project';
        const key = shared ? 'shared/' + entry.name : entry.name;
        const revision = projectShared ? key + ':' + createHash('sha256').update(content).digest('hex') : undefined;
        catalog.push({
          name,
          description: meta.description,
          allowedTools: requestedTools(meta['allowed-tools']),
          dir: folder,
          folder: entry.name,
          key,
          shared,
          provenance,
          canRollback: Boolean(provenance && lastSkillBackup(dir, entry.name)),
          enabled: revision ? consent.includes(revision) : !disabled.includes(key),
          revision,
          files,
          body,
          source,
        });
      }
    }
    return catalog;
  }

  public catalog(cwd: string): CatalogSkill[] { return this.scan(cwd, true); }

  private revision(cwd: string, fromCatalog = false): string {
    const indexes = this.dirs(cwd).flatMap(({ dir }) => [dir, path.join(dir, DISABLED_FILENAME)]);
    if (cwd) {
      try { indexes.push(this.projectConsent(cwd)); } catch { /* project is unavailable */ }
    }
    const metadata = (file: string): string => {
      try {
        const stat = fs.lstatSync(file, { bigint: true });
        return `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
      } catch { return ''; }
    };
    const loaded = Array.from(this.skills.values(), skill => {
      const file = path.join(skill.dir, SKILL_FILENAME);
      if (!skill.revision) return metadata(file);
      if (fromCatalog) return skill.revision;
      // Project consent is bound to the instructions, including rewrites with unchanged timestamps.
      try { return skill.key + ':' + createHash('sha256').update(readSkillDocument(file)).digest('hex'); }
      catch { return ''; }
    });
    return [...indexes.map(metadata), ...loaded].join('/');
  }

  public refresh(cwd: string): void {
    if (this.lastRevision !== this.revision(cwd)) this.load(cwd);
  }

  /** (Re)scan every lookup dir for enabled skills. First enabled dir wins on name collisions. */
  public load(cwd: string = process.cwd()): Map<string, Skill> {
    this.skills = new Map();
    for (const skill of this.scan(cwd, false)) {
      if (skill.enabled && !this.skills.has(skill.name)) this.skills.set(skill.name, skill);
    }
    this.lastRevision = this.revision(cwd, true);
    return this.skills;
  }

  private writableDir(cwd: string, scope: 'project' | 'home'): string {
    const resolved = this.dirs(cwd).find(item => item.source === scope)?.dir;
    if (!resolved) throw new Error('Open a project to manage project skills.');
    const root = fs.realpathSync(scope === 'home' ? os.homedir() : cwd);
    const dir = path.join(root, '.bimax', 'skills');
    for (const folder of [path.dirname(dir), dir]) {
      try { fs.mkdirSync(folder, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if (!fs.lstatSync(folder).isDirectory()) throw new Error('The Bimax skill directory must be a regular folder.');
    }
    return dir;
  }

  public setEnabled(cwd: string, scope: 'project' | 'home', key: string, enabled: boolean): void {
    const skill = this.catalog(cwd).find(item => item.source === scope && item.key === key);
    if (!skill) throw new Error('This skill is no longer available.');
    if (skill.revision) {
      const file = this.projectConsent(cwd);
      const directory = path.dirname(file);
      this.writableDir(cwd, 'home');
      try { fs.mkdirSync(directory, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if (!fs.lstatSync(directory).isDirectory()) throw new Error('The local consent folder must be a regular directory.');
      const consent = new Set(readSkillNames(file).filter(revision => !revision.startsWith(key + ':')));
      if (enabled) consent.add(skill.revision);
      writeSkillNames(file, consent);
      return;
    }
    const file = path.join(this.writableDir(cwd, scope), DISABLED_FILENAME);
    const disabled = new Set(readSkillNames(file));
    if (enabled) disabled.delete(key);
    else disabled.add(key);
    writeSkillNames(file, disabled);
  }

  public readImport(file: string): { name: string; description: string; body: string; tools: string[]; content: string } {
    if (path.basename(file) !== SKILL_FILENAME) throw new Error('Choose a file named SKILL.md.');
    return this.inspectImport(readSkillDocument(file));
  }

  public inspectImport(content: string): { name: string; description: string; body: string; tools: string[]; content: string } {
    if (Buffer.byteLength(content) > MAX_SKILL_BYTES) throw new Error('Skill documents must be at most 256 KB.');
    const { meta, body } = parseSkillFile(content);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(meta.name ?? '') || meta.name.length > 64
      || !meta.description?.trim() || meta.description.length > 1024 || !body) {
      throw new Error('Add a valid name, description and instructions to SKILL.md.');
    }
    return { name: meta.name, description: meta.description, body, tools: requestedTools(meta['allowed-tools']), content };
  }

  public importPack(cwd: string, scope: 'project' | 'home', files: Map<string, Buffer>, provenance?: CatalogSkill['provenance'], replace = false): void {
    const entry = files.get(SKILL_FILENAME);
    if (!entry || files.size > 80 || [...files.values()].reduce((total, file) => total + file.length, 0) > 3 * 1024 * 1024) {
      throw new Error('Choose a skill folder with a SKILL.md and up to 3 MB of files.');
    }
    const { name } = this.inspectImport(entry.toString('utf8'));
    const dir = this.writableDir(cwd, scope);
    const destination = path.join(dir, name);
    let backup: string | undefined;
    if (fs.existsSync(destination)) {
      const existing = this.catalog(cwd).find(skill => skill.source === scope && skill.key === name);
      if (!replace || !existing?.provenance || existing.provenance.repository !== provenance?.repository
        || existing.provenance.file !== provenance?.file) throw new Error('A skill with that name already exists.');
      backup = path.join(fs.mkdtempSync(path.join(dir, '.skill-rollback-')), name);
    }
    const stage = fs.mkdtempSync(path.join(dir, '.skill-import-'));
    try {
      const targets = new Set<string>();
      for (const [relative, bytes] of files) {
        const folded = relative.toLowerCase();
        if (relative.length > 240 || targets.has(folded) || relative.split('/').some(part =>
          part.startsWith('.') || !/^[\w .@()+,-]+$/.test(part))) throw new Error('The skill file paths are unsupported.');
        targets.add(folded);
        const file = path.join(stage, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
      }
      if (provenance) fs.writeFileSync(path.join(stage, '.bimax-source.json'), JSON.stringify(provenance), { flag: 'wx', mode: 0o600 });
      const disabledFile = path.join(dir, DISABLED_FILENAME);
      const previous = new Set(readSkillNames(disabledFile));
      writeSkillNames(disabledFile, new Set([...previous, name]));
      try {
        if (backup) fs.renameSync(destination, backup);
        fs.renameSync(stage, destination);
      } catch (error) {
        if (backup && fs.existsSync(backup)) fs.renameSync(backup, destination);
        writeSkillNames(disabledFile, previous);
        throw error;
      }
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  public uninstall(cwd: string, scope: 'project' | 'home', key: string): void {
    const skill = this.catalog(cwd).find(item => item.source === scope && item.key === key && !item.shared);
    if (!skill) throw new Error('Only Bimax-installed skills can be uninstalled here.');
    const dir = this.writableDir(cwd, scope);
    const retired = fs.mkdtempSync(path.join(dir, '.skill-removed-'));
    fs.renameSync(path.join(dir, skill.folder), path.join(retired, skill.folder));
  }

  public rollback(cwd: string, scope: 'project' | 'home', key: string): void {
    const skill = this.catalog(cwd).find(item => item.source === scope && item.key === key && item.provenance && !item.shared);
    if (!skill) throw new Error('No managed skill version is available.');
    const dir = this.writableDir(cwd, scope);
    const previous = lastSkillBackup(dir, skill.folder);
    if (!previous) throw new Error('No previous version is available.');
    const manifest = JSON.parse(readSkillDocument(path.join(previous, '.bimax-source.json')));
    const entry = this.readImport(path.join(previous, SKILL_FILENAME));
    if (manifest.repository !== skill.provenance?.repository || manifest.file !== skill.provenance?.file || entry.name !== skill.folder) {
      throw new Error('The saved version does not match this skill.');
    }
    const disabled = path.join(dir, DISABLED_FILENAME);
    const before = new Set(readSkillNames(disabled));
    const retired = path.join(fs.mkdtempSync(path.join(dir, '.skill-removed-')), skill.folder);
    const destination = path.join(dir, skill.folder);
    writeSkillNames(disabled, new Set([...before, skill.folder]));
    try {
      fs.renameSync(destination, retired);
      fs.renameSync(previous, destination);
    } catch (error) {
      if (fs.existsSync(retired)) fs.renameSync(retired, destination);
      writeSkillNames(disabled, before);
      throw error;
    }
  }

  public importDocument(cwd: string, scope: 'project' | 'home', document: ReturnType<SkillService['readImport']>): void {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(document.name) || document.name.length > 64) throw new Error('Invalid skill name.');
    const dir = this.writableDir(cwd, scope);
    const staging = fs.mkdtempSync(path.join(dir, '.skill-import-'));
    try {
      fs.writeFileSync(path.join(staging, SKILL_FILENAME), document.content, { flag: 'wx', mode: 0o600 });
      const destination = path.join(dir, document.name);
      if (fs.existsSync(destination)) throw new Error('A skill with that folder name already exists in this scope.');
      fs.renameSync(staging, destination);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }

  /** Dirs (bounded walk) that directly contain a SKILL.md. For installing from a repo. */
  private findSkillDirs(root: string, depth = 4): string[] {
    const out: string[] = [];
    const walk = (dir: string, d: number) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      if (entries.some(e => e.isFile() && e.name.toLowerCase() === 'skill.md')) out.push(dir);
      if (d <= 0) return;
      for (const e of entries) {
        if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') walk(path.join(dir, e.name), d - 1);
      }
    };
    walk(root, depth);
    return out;
  }

  /**
   * Install a skill from a local repo/folder/SKILL.md into `~/.bimax/skills/<name>/` (global —
   * available to every project). `source` may be a SKILL.md, a skill dir, or a repo containing one.
   * If the repo has several skills, pass `requestedName` to pick one. Copies the whole skill dir
   * (bundled files included), then reloads.
   */
  public install(source: string, requestedName?: string): { ok: boolean; message: string; name?: string } {
    const src = path.resolve(source.replace(/^~(?=\/|$)/, os.homedir()));
    let skillDir: string | undefined;
    let stat: fs.Stats;
    try { stat = fs.statSync(src); } catch { return { ok: false, message: `Path does not exist: ${src}` }; }

    if (stat.isFile()) {
      if (path.basename(src).toLowerCase() === 'skill.md') skillDir = path.dirname(src);
    } else if (fs.existsSync(path.join(src, 'SKILL.md'))) {
      skillDir = src;
    } else {
      const found = this.findSkillDirs(src);
      if (found.length === 0) return { ok: false, message: `No SKILL.md found anywhere under ${src}. Is this a skill repo?` };
      if (requestedName) skillDir = found.find(d => path.basename(d).toLowerCase() === requestedName.toLowerCase());
      if (!skillDir) skillDir = found.length === 1 ? found[0] : undefined;
      if (!skillDir) {
        return { ok: false, message: `Multiple skills found — re-run with the name you want:\n${found.map(d => '  - ' + path.basename(d)).join('\n')}` };
      }
    }
    if (!skillDir) return { ok: false, message: `No SKILL.md at ${src}.` };

    const { meta } = parseSkillFile(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'));
    if (!meta.description) return { ok: false, message: `${skillDir}/SKILL.md is missing a 'description' in its frontmatter — can't install it.` };

    const name = (requestedName || meta.name || path.basename(skillDir)).toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const dest = path.join(os.homedir(), '.bimax', 'skills', name);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(skillDir, dest, { recursive: true });
    this.load();
    return { ok: true, name, message: `Installed skill '${name}' globally → ${dest}. It's now available in every project; call SkillTool("${name}") to use it.` };
  }

  /**
   * AUTHOR a brand-new skill from scratch — the agent writes its own capability pack. Synthesises a
   * `~/.bimax/skills/<name>/SKILL.md` from a name + description + body (and optional bundled files),
   * then reloads so it's immediately loadable via SkillTool. This is how the agent crystallises a
   * repeated workflow ("how I set up a new migration", "our PR checklist") into reusable, persistent
   * knowledge — no marketplace, no local repo needed.
   */
  public author(opts: {
    name: string;
    description: string;
    body: string;
    allowedTools?: string[];
    files?: { path: string; content: string }[];
    overwrite?: boolean;
  }): { ok: boolean; message: string; name?: string } {
    const name = (opts.name || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
    if (!name) return { ok: false, message: 'A skill needs a name (letters/numbers/hyphens).' };
    if (!opts.description?.trim()) return { ok: false, message: 'A skill needs a one-line description (this is what tells the model when to use it).' };
    if (!opts.body?.trim()) return { ok: false, message: 'A skill needs a body (the instructions the model follows once loaded).' };

    const dest = path.join(os.homedir(), '.bimax', 'skills', name);
    if (fs.existsSync(path.join(dest, 'SKILL.md')) && !opts.overwrite) {
      return { ok: false, message: `Skill '${name}' already exists. Pass overwrite=true to replace it, or pick a different name.` };
    }

    // Frontmatter via js-yaml so descriptions with colons/quotes are escaped correctly.
    const fm: Record<string, string> = { name, description: opts.description.trim() };
    if (opts.allowedTools?.length) fm['allowed-tools'] = opts.allowedTools.join(', ');
    const front = yaml.dump(fm).trimEnd();
    const md = `---\n${front}\n---\n\n${opts.body.trim()}\n`;

    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'SKILL.md'), md, 'utf8');
    for (const f of opts.files || []) {
      // Keep bundled files inside the skill dir — reject path escapes.
      const rel = f.path.replace(/^[/\\]+/, '');
      const target = path.join(dest, rel);
      if (!target.startsWith(dest + path.sep)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content, 'utf8');
    }
    this.load();
    const extra = opts.files?.length ? ` (+${opts.files.length} bundled file(s))` : '';
    return { ok: true, name, message: `Authored skill '${name}'${extra} → ${dest}. It's live now; load it with SkillTool("${name}").` };
  }

  public list(): Skill[] {
    return Array.from(this.skills.values());
  }

  public get(name: string): Skill | undefined {
    const q = (name || '').toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const direct = this.skills.get(q);
    if (direct) return direct;
    // Fallback: match by the installed FOLDER name. install() names the dir from the requested name,
    // which can differ from the SKILL.md `name:` that load() keys on — so a freshly-installed skill
    // referenced by its folder name still resolves (the post-install "not installed" false positive).
    for (const s of this.skills.values()) {
      if (path.basename(s.dir).toLowerCase().replace(/[^a-z0-9-]/g, '-') === q) return s;
    }
    return undefined;
  }

  /** Compact `name — description` lines for progressive disclosure in the system prompt. */
  public listForPrompt(): string {
    return this.list().map(s => `- ${s.name}: ${s.description}`).join('\n');
  }

  /** Full instructions for a skill plus a pointer to its bundled files. For SkillTool. */
  public renderBody(name: string): string {
    const skill = this.get(name);
    if (!skill) {
      const names = this.list().map(s => s.name).join(', ') || '(none installed)';
      return `No skill named "${name}". Available skills: ${names}.`;
    }
    let bundled: string[] = [];
    try {
      bundled = fs.readdirSync(skill.dir).filter(f => f !== 'SKILL.md');
    } catch { /* dir vanished — ignore */ }
    const filesNote = bundled.length
      ? `\n\nBundled files in this skill (read or run them with the normal tools, dir: ${skill.dir}):\n${bundled.map(f => `- ${f}`).join('\n')}`
      : '';
    return `# Skill: ${skill.name}\n${skill.description}\n\n${skill.body}${filesNote}`;
  }
}

export const globalSkillService = new SkillService();
