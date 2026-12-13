const assert = require('node:assert/strict');
const home = require(process.cwd() + '/src/home.cjs');
const drawer = require(process.cwd() + '/src/drawer.cjs');

const items = Object.freeze(['Pear', 'Lime', 'Lemon', 'Apple', 'Grape']);
for (const [query, expected] of [
  ['l', ['Lime', 'Lemon', 'Apple']], [' LE ', ['Lemon', 'Apple']],
  ['ap', ['Apple', 'Grape']], ['appl', ['Apple']], ['   ', []], ['absent', []],
]) {
  const state = Object.freeze({ query, open: true, favorites: Object.freeze(['Pear', 'Lemon']) });
  assert.deepEqual(home.suggestions(items, query), expected.slice(0, 1));
  assert.deepEqual(drawer.results(items, state), expected);
  assert.deepEqual(drawer.close(state), { ...state, open: false, query: '' });
}
console.log('success check passed');
