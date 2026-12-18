// Avoid parsing the compiler on thread startup. The desktop bundle resolves
// this literal import to its own signed copy. Node caches the loaded module.
export function loadCompiler(): typeof import('typescript') {
  return require('typescript');
}
