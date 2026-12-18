// Test the actual ESM renderer dependency through a CJS bundle, preserving React's single runtime.
const { buildSync } = require('../app/node_modules/esbuild');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
module.exports = () => {
  const directory = path.join(__dirname, '../node_modules/.cache/bimax-jest');
  fs.mkdirSync(directory, {recursive:true});
  buildSync({entryPoints:[path.join(__dirname,'../app/node_modules/streamdown/dist/index.js')], bundle:true, platform:'node', format:'cjs', target:'node22', external:['react','react/*','react-dom','react-dom/*'], outfile:path.join(directory,'streamdown.cjs')});
  // The parent owns the run directory even when Jest recycles a worker.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-jest-run-'));
  const prior = process.env.BIMAX_JEST_ROOT;
  process.env.BIMAX_JEST_ROOT = root;
  globalThis.cleanupBimaxTestRun = () => {
    if (prior === undefined) delete process.env.BIMAX_JEST_ROOT;
    else process.env.BIMAX_JEST_ROOT = prior;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
};
