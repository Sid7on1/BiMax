import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GeneratedSourceNavigator } from '../core/generated.source';

test('generated artifact inspection follows tracked imports to the Expo source and handles alternate tools', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-generated-source-')));
  const artifact = 'mobile/generated/transcript.json';
  const prompt = 'Make empty mobile chats feel welcoming';
  try {
    for (const [file, contents] of Object.entries({
      [artifact]: JSON.stringify({ html: 'x'.repeat(70_000) }),
      'mobile/lib/bridge.ts': 'import renderer from "../generated/transcript.json"; export { renderer };',
      'mobile/components/Transcript.tsx': 'import { renderer } from "../lib/bridge";',
      'mobile/components/Transcript.web.tsx': 'import { renderer } from "../lib/bridge";',
      'mobile/app/chat/[id].tsx': 'import { Transcript } from "../../components/Transcript";',
      'mobile/docs/unrelated.ts': '// Transcript appears in this comment but does not import it.',
      'mobile/generated/another.js': 'import { renderer } from "../lib/bridge";',
    })) {
      mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(root, file), contents);
    }
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    writeFileSync(path.join(root, 'untracked.ts'), 'import Transcript from "./mobile/components/Transcript";');

    const navigator = new GeneratedSourceNavigator();
    const guide = await navigator.inspect('ReadFileTool', { path: artifact }, root, root, prompt);
    expect(guide).toContain('mobile/lib/bridge.ts → mobile/components/Transcript.tsx, mobile/components/Transcript.web.tsx → mobile/app/chat/[id].tsx');
    expect(guide).not.toContain('unrelated.ts');
    expect(guide).not.toContain('another.js');
    expect(guide).not.toContain('untracked.ts');
    expect(guide).not.toContain('xxxxx');
    await expect(navigator.inspect('BashTool', { command: `cat ${artifact} | head -5` }, root, root, prompt)).resolves.toEqual(guide);
    await expect(navigator.inspect('GrepTool', { path: artifact }, root, root, prompt)).resolves.toEqual(guide);
    expect(navigator.inspect('ReadFileTool', { path: artifact }, root, root, `Inspect ${artifact}`)).toBeUndefined();
    expect(navigator.inspect('ReadFileTool', { path: 'mobile/app/chat/[id].tsx' }, root, root, prompt)).toBeUndefined();
    expect(navigator.inspect('BashTool', { command: 'npm run build' }, root, root, prompt)).toBeUndefined();
    expect(navigator.inspect('BashTool', { command: `cat ${artifact} && touch side-effect` }, root, root, prompt)).toBeUndefined();
    expect(execFileSync('git', ['diff', '--exit-code'], { cwd: root, encoding: 'utf8' })).toBe('');
    unlinkSync(path.join(root, artifact));
    const fresh = new GeneratedSourceNavigator();
    const missingGuide = await fresh.inspect('GlobTool', { pattern: artifact }, root, root, prompt);
    expect(missingGuide).toContain('absent from the checkout');
    expect(missingGuide).toContain('mobile/app/chat/[id].tsx');
    const navigation = new GeneratedSourceNavigator();
    const read = [{ file: path.join(root, 'mobile/lib/bridge.ts'), hash: 'fixture',
      text: 'import renderer from "../generated/transcript.json";' }];
    expect(await navigation.fromExcerpts(read, root, `Inspect ${artifact}`)).toBeUndefined();
    expect(await navigation.fromExcerpts(read, root, prompt)).toEqual(missingGuide);
    expect(await navigation.fromExcerpts(read, root, prompt)).toBeUndefined();
    expect(await navigation.inspect('ReadFileTool', { path: artifact }, root, root, prompt)).toEqual(missingGuide);
    expect(fresh.inspect('ReadFileTool', { path: artifact }, root, root, `Inspect ${artifact}`)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
