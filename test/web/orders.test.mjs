import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, formatThaiDate, orderActions, awaitingCardResult } from '../../src/web/orders_logic.js';

test('parseRoute: list', () => {
  assert.deepEqual(parseRoute('/orders'), { view: 'list' });
  assert.deepEqual(parseRoute('/orders/'), { view: 'list' });
});

test('parseRoute: detail, decoded', () => {
  assert.deepEqual(parseRoute('/orders/KAN-20261204-0001'), { view: 'detail', orderNo: 'KAN-20261204-0001' });
  assert.deepEqual(parseRoute('/orders/a%20b'), { view: 'detail', orderNo: 'a b' });
  assert.deepEqual(parseRoute('/orders/%E0%A4%A'), { view: 'detail', orderNo: '%E0%A4%A' });
});

test('formatThaiDate: Asia/Bangkok day boundary', () => {
  // 2026-12-04T18:00Z is already 5 Dec in Bangkok
  const s = formatThaiDate('2026-12-04T18:00:00Z');
  assert.match(s, /5/);
  assert.match(s, /2569/);
  assert.equal(formatThaiDate('nope'), '');
  assert.equal(formatThaiDate(null), '');
});

test('orderActions', () => {
  assert.deepEqual(orderActions({ status: 'pending_payment' }), { pay: true, cancel: true, tracking: null });
  assert.deepEqual(orderActions({ status: 'shipped', carrier: 'Kerry', tracking_no: 'KEX1' }), { pay: false, cancel: false, tracking: 'Kerry · KEX1' });
  assert.deepEqual(orderActions({ status: 'shipped', carrier: 'Kerry', tracking_no: null }), { pay: false, cancel: false, tracking: null });
  assert.deepEqual(orderActions({ status: 'cancelled' }), { pay: false, cancel: false, tracking: null });
});

const NOW = Date.parse('2026-12-04T10:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const ord = (payments, status = 'pending_payment') => ({ status, payments });

test('awaitingCardResult', () => {
  assert.equal(awaitingCardResult(ord([{ method: 'card', status: 'pending', created_at: ago(14) }]), NOW), true);
  assert.equal(awaitingCardResult(ord([{ method: 'card', status: 'pending', created_at: ago(16) }]), NOW), false);
  assert.equal(awaitingCardResult(ord([
    { method: 'card', status: 'pending', created_at: ago(5) },
    { method: 'promptpay', status: 'pending', created_at: ago(1) },
  ]), NOW), false);
  assert.equal(awaitingCardResult(ord([
    { method: 'promptpay', status: 'pending', created_at: ago(5) },
    { method: 'card', status: 'pending', created_at: ago(1) },
  ]), NOW), true);
  assert.equal(awaitingCardResult(ord([{ method: 'card', status: 'failed', created_at: ago(1) }]), NOW), false);
  assert.equal(awaitingCardResult(ord([{ method: 'card', status: 'pending', created_at: ago(1) }], 'paid'), NOW), false);
  assert.equal(awaitingCardResult(ord([]), NOW), false);
  assert.equal(awaitingCardResult({ status: 'pending_payment' }, NOW), false);
});

test('awaitingCardResult: 15-minute boundary is inclusive', () => {
  assert.equal(awaitingCardResult(ord([{ method: 'card', status: 'pending', created_at: ago(15) }]), NOW), true);
  assert.equal(awaitingCardResult(ord([{ method: 'card', status: 'pending', created_at: new Date(NOW - 15 * 60000 - 1).toISOString() }]), NOW), false);
});

test('parseRoute: extra path segments fall back to the list view', () => {
  assert.deepEqual(parseRoute('/orders/a/b'), { view: 'list' });
});
