import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBaht } from '../../src/web/money.js';

test('formatBaht', () => {
  assert.equal(formatBaht(105000), '฿1,050');
  assert.equal(formatBaht(0), '฿0');
  assert.equal(formatBaht(105050), '฿1,050.50');
  assert.equal(formatBaht(123456700), '฿1,234,567');
});
