import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discountFor } from './discount.mjs';

test('uses the percentage for a small order', () => {
  assert.equal(discountFor(50, 'SAVE10', 20), 5);
});
test('caps a larger order discount', () => {
  assert.equal(discountFor(500, 'SAVE10', 20), 20);
});
test('ignores an unknown coupon', () => {
  assert.equal(discountFor(50, 'UNKNOWN', 20), 0);
});
