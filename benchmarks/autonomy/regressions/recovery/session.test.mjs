import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateSession } from './src/index.mjs';

const v2 = { version: 2, id: 's', createdAt: '2026-03-01', owner: { id: 'u' }, messages: [] };

test('a valid session without metadata is unchanged on migration', () => {
  assert.deepEqual(migrateSession(structuredClone(v2)), v2);
});
test('incomplete sessions are rejected', () => {
  for (const field of ['owner','id','createdAt','messages']) {
    const record = structuredClone(v2);
    delete record[field];
    assert.throws(() => migrateSession(record), /^Error: Invalid session record:/);
  }
});
