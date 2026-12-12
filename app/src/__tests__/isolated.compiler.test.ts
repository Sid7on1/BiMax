import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';

test('offline setup emits only ignored library outputs, without running project code or following links', async () => {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-offline-')));
  const root = path.join(temp, 'project');
  const worker = path.join(temp, 'compiler.js');
  function put(name: string, value: string) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, value);
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  try {
    buildSync({ entryPoints: [path.join(__dirname, '../main/isolated.compiler.worker.ts')],
      platform: 'node', bundle: true, outfile: worker });
    const packages = ['library', 'tracked', 'redirect', 'existing', 'unsafe'];
    put('.gitignore', 'dist/\nnode_modules/\n');
    put('node_modules/typescript/lib/tsc.js', 'throw new Error("must not run project compiler")');
    put('base.json', '{"compilerOptions":{"target":"ES2022"}}');
    for (const dir of packages) {
      put(dir + '/package.json', JSON.stringify({ main: 'dist/index.js', scripts: { build: 'touch executed' } }));
      put(dir + '/src/index.ts', 'export const amount: number = 1;');
      put(dir + '/tsconfig.json', JSON.stringify({ extends: '../base.json', include: ['src'],
        compilerOptions: { rootDir: 'src', outDir: dir === 'unsafe' ? '../../outside' : 'dist',
          module: 'commonjs', declaration: true } }));
    }
    put('tracked/dist/index.js', 'tracked');
    put('existing/dist/index.js', 'already here');
    git('init', '-q');
    git('add', '.');
    git('add', '-f', 'tracked/dist/index.js');
    symlinkSync(temp, path.join(root, 'redirect/dist'));
    const before = git('status', '--short');
    const built = await new Promise<number>((resolve, reject) => {
      const job = new Worker(worker, { workerData: { root, packages } });
      job.on('error', reject);
      job.once('message', resolve);
      job.once('exit', () => reject(new Error('Compiler exited without a result')));
    });
    expect(built).toBe(1);
    expect(readFileSync(path.join(root, 'library/dist/index.js'), 'utf8')).toContain('exports.amount');
    expect(readFileSync(path.join(root, 'library/dist/index.d.ts'), 'utf8')).toContain('amount: number');
    expect(readFileSync(path.join(root, 'existing/dist/index.js'), 'utf8')).toBe('already here');
    expect(readFileSync(path.join(root, 'tracked/dist/index.js'), 'utf8')).toBe('tracked');
    expect(existsSync(path.join(temp, 'index.js'))).toBe(false);
    expect(existsSync(path.join(temp, 'outside'))).toBe(false);
    expect(existsSync(path.join(root, 'library/executed'))).toBe(false);
    expect(git('status', '--short')).toBe(before);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}, 30000);
