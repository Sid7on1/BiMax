import { spawnSync } from 'node:child_process';
spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test.mjs', 'session.test.mjs'], { stdio: 'inherit' });
