const assert = require('node:assert/strict');
const drawer = require('./src/drawer.cjs');
const state = { query: 'ap', open: true, favorites: ['Pear'] };
assert.deepEqual(drawer.results(['Apple', 'Grape'], state), ['Apple', 'Grape']);
assert.equal(drawer.close(state).query, '');
console.log('drawer tests passed');
