import test from 'node:test';
import assert from 'node:assert/strict';
import { statusLabel, PAYMENT_TTL_MS } from '../../src/web/status.js';

const c = '2026-12-04T10:00:00.000Z';

test('known statuses', () => {
  assert.equal(PAYMENT_TTL_MS, 30 * 60 * 1000);
  assert.equal(statusLabel({ status: 'pending_payment', created_at: c }).text, 'รอชำระเงิน');
  for (const [s, t] of [['paid', 'ชำระแล้ว'], ['packing', 'กำลังแพ็ก'], ['shipped', 'จัดส่งแล้ว'], ['delivered', 'ได้รับแล้ว'], ['refunded', 'คืนเงินแล้ว']])
    assert.equal(statusLabel({ status: s, created_at: c }).text, t);
});

test('cancelled vs expired', () => {
  assert.equal(statusLabel({ status: 'cancelled', created_at: c, cancelled_at: '2026-12-04T10:29:59.999Z' }).text, 'ยกเลิกแล้ว');
  assert.equal(statusLabel({ status: 'cancelled', created_at: c, cancelled_at: '2026-12-04T10:30:00.000Z' }).text, 'หมดเวลาชำระ');
  assert.equal(statusLabel({ status: 'cancelled', created_at: c, cancelled_at: null }).text, 'ยกเลิกแล้ว');
});

test('unknown status falls back to raw text', () => {
  const l = statusLabel({ status: 'weird', created_at: c });
  assert.equal(l.text, 'weird');
  assert.equal(l.tone, 'off');
});

test('tones', () => {
  assert.equal(statusLabel({ status: 'pending_payment', created_at: c }).tone, 'wait');
  assert.equal(statusLabel({ status: 'paid', created_at: c }).tone, 'ok');
  assert.equal(statusLabel({ status: 'shipped', created_at: c }).tone, 'ship');
  assert.equal(statusLabel({ status: 'delivered', created_at: c }).tone, 'done');
});
