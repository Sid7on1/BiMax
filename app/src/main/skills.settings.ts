import { randomUUID } from 'node:crypto';
import { SkillService } from '../../../src/skills/skill.service';
import { redactSecrets } from '../../../src/security/secret.scan';
import type { SkillCatalogView, SkillDetails, SkillEntry, SkillImportView, SkillProvenance, SkillScope } from '../shared/extensions';

export class DesktopSkills {
  private readonly service = new SkillService(() => {});
  private pending?: { token: string; project: string; document: ReturnType<SkillService['readImport']> };
  private pendingPack?: { project: string; token: string; files: Map<string, Buffer>; source?: SkillProvenance; deadline: number };

  list(project: string): SkillCatalogView {
    const active = new Set<string>();
    return { hasProject: Boolean(project), skills: this.service.catalog(project).map(skill => {
      const selected = skill.enabled && !active.has(skill.name);
      if (selected) active.add(skill.name);
      return {
        name: skill.name, description: redactSecrets(skill.description), folder: skill.key,
        scope: skill.source as SkillEntry['scope'], shared: skill.shared, provenance: skill.provenance, canRollback: skill.canRollback,
        enabled: skill.enabled, active: selected,
      };
    }) };
  }

  details(project: string, scope: SkillScope, folder: string): SkillDetails {
    const skill = this.service.catalog(project).find(item => item.source === scope && item.key === folder);
    if (!skill) throw new Error('This skill is unavailable.');
    return {
      name: skill.name, description: redactSecrets(skill.description), body: redactSecrets(skill.body),
      tools: (skill.allowedTools ?? []).map(redactSecrets), files: skill.files,
    };
  }

  preview(project: string, file: string): SkillImportView {
    this.pending = undefined;
    const document = this.service.readImport(file);
    const token = randomUUID();
    this.pending = { token, project, document };
    return {
      token, name: document.name, description: redactSecrets(document.description), body: redactSecrets(document.body),
      tools: document.tools.map(redactSecrets), files: ['SKILL.md'],
    };
  }

  import(project: string, scope: 'project' | 'home', token: unknown): SkillCatalogView {
    const pending = this.pending;
    if (!pending || pending.token !== token || pending.project !== project) throw new Error('Choose the skill again in this project.');
    this.service.importDocument(project, scope, pending.document);
    this.pending = undefined;
    return this.list(project);
  }

  setEnabled(project: string, scope: 'project' | 'home', folder: string, enabled: boolean): SkillCatalogView {
    this.service.setEnabled(project, scope, folder, enabled);
    return this.list(project);
  }

  previewPack(project: string, files: Map<string, Buffer>, source?: SkillProvenance): SkillImportView {
    this.pendingPack = undefined;
    const document = this.service.inspectImport(files.get('SKILL.md')?.toString('utf8') ?? '');
    const token = randomUUID();
    this.pendingPack = { project, token, source, files, deadline: Date.now() + 15 * 60_000 };
    return { token, name: document.name, description: redactSecrets(document.description),
      body: redactSecrets(document.body), tools: document.tools.map(redactSecrets), files: [...files.keys()] };
  }

  installPack(project: string, scope: 'project' | 'home', token: unknown, replace: boolean): SkillCatalogView {
    const pack = this.pendingPack;
    if (!pack || pack.project !== project || pack.token !== token || Date.now() > pack.deadline) throw new Error('Preview the skill again.');
    this.service.importPack(project, scope, pack.files, pack.source, replace);
    this.pendingPack = undefined;
    return this.list(project);
  }

  remove(project: string, scope: 'project' | 'home', key: string): SkillCatalogView {
    this.service.uninstall(project, scope, key);
    return this.list(project);
  }

  rollback(project: string, scope: 'project' | 'home', key: string): SkillCatalogView {
    this.service.rollback(project, scope, key);
    return this.list(project);
  }

  create(project: string, scope: 'project' | 'home', raw: unknown): SkillCatalogView {
    const value = raw as { name?: unknown; description?: unknown; body?: unknown } | null;
    if (typeof value?.name !== 'string' || typeof value.description !== 'string' || typeof value.body !== 'string'
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name) || value.name.length > 64
      || !value.description.trim() || value.description.length > 1024 || !value.body.trim()) throw new Error('Enter a skill name, description and instructions.');
    const document = '---\nname: ' + value.name + '\ndescription: ' + JSON.stringify(value.description.trim()) + '\n---\n\n' + value.body + '\n';
    this.service.importPack(project, scope, new Map([['SKILL.md', Buffer.from(document)]]));
    return this.list(project);
  }
}
