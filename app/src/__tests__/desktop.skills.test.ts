import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { SkillService } from '../../../src/skills/skill.service';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DesktopSkills } from '../main/skills.settings';

test('Skills fetches only the requested instructions and redacts recognized secrets', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bimax-skill-preview-'));
  try {
    const folder = path.join(root, '.bimax/skills/example');
    mkdirSync(folder, { recursive: true });
    const fixtureSecret = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: example\ndescription: Example workflow\n---\nPrivate instructions. ${fixtureSecret}\n`);
    const skills = new DesktopSkills();
    const index = skills.list(root);
    expect(index).toMatchObject({ hasProject: true, skills: expect.arrayContaining([expect.objectContaining({ name: 'example' })]) });
    expect(JSON.stringify(index)).not.toMatch(/Private instructions|ghp_/);
    expect(JSON.stringify(index)).not.toContain(root);
    expect(skills.details(root, 'project', 'example').body).toBe('Private instructions. [redacted:github-pat]');
    expect(() => skills.details(root, 'home', 'example')).toThrow('unavailable');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shared project skills are visible but require local consent for the current instructions', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bimax-shared-trial-'));
  try {
    const folder = path.join(root, '.agents/skills/shared-example');
    mkdirSync(path.join(folder, 'references'), { recursive: true });
    writeFileSync(path.join(folder, 'references/example.md'), 'Read-only fixture reference.');
    const file = path.join(folder, 'SKILL.md');
    const original = '---\nname: shared-example\ndescription: Read sample inventory\nallowed-tools: Bash(git:*)\n---\nRead references/example.md.';
    writeFileSync(file, original);
    const settings = new DesktopSkills();
    const worker = new SkillService();
    const key = 'shared/shared-example';
    expect(settings.list(root).skills).toContainEqual(expect.objectContaining({ folder: key, enabled: false }));
    expect(worker.refresh(root)).toBeUndefined();
    expect(worker.listForPrompt()).not.toContain('shared-example');
    expect(settings.details(root, 'project', key)).toMatchObject({ tools: ['Bash(git:*)'], files: expect.arrayContaining(['references']) });
    settings.setEnabled(root, 'project', key, true);
    worker.refresh(root);
    expect(worker.listForPrompt()).toContain('shared-example: Read sample inventory');
    expect(worker.listForPrompt()).not.toContain('references/example.md');
    expect(worker.renderBody('shared-example')).toContain('Read references/example.md.');
    expect(readFileSync(file, 'utf8')).toBe(original);
    const native = path.join(root, '.bimax/skills/shared-example');
    mkdirSync(native, { recursive: true });
    writeFileSync(path.join(native, 'SKILL.md'), original.replace('Read sample inventory', 'Native takes precedence'));
    worker.load(root);
    expect(worker.listForPrompt()).toContain('Native takes precedence');
    settings.setEnabled(root, 'project', 'shared-example', false);
    worker.refresh(root);
    expect(worker.get('shared-example')?.dir).toBe(folder);
    const { atime, mtime } = statSync(file);
    writeFileSync(file, original.replace('Read references', 'Skip references'));
    utimesSync(file, atime, mtime);
    worker.refresh(root);
    expect(worker.get('shared-example')).toBeUndefined();
    expect(settings.list(root).skills.find(skill => skill.folder === key)?.enabled).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
