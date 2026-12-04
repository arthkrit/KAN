import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAddress, afterOrderCreated, createSubmitGuard, countdown, pollUntilPaid,
  bundlePicksText, readOrderParam, createWakeableSleep, withTimeout, checkOrderAtExpiry, createSettle,
} from '../../src/web/checkout_logic.js';
import { ApiError } from '../../src/web/api.js';

const VALID = {
  recipient_name: 'สมชาย ใจดี',
  phone: '0812345678',
  line1: '99/1 ถนนสุขุมวิท',
  line2: 'ชั้น 3',
  subdistrict: 'คลองเตย',
  district: 'คลองเตย',
  province: 'กรุงเทพมหานคร',
  postal_code: '10110',
};

test('validateAddress: full valid address is ok', () => {
  const r = validateAddress(VALID);
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, {});
  assert.equal(r.value.line2, 'ชั้น 3');
});

test('validateAddress: bad phone', () => {
  const r = validateAddress({ ...VALID, phone: '12345' });
  assert.equal(r.ok, false);
  assert.equal(r.errors.phone, 'เบอร์โทรไม่ถูกต้อง');
});

test('validateAddress: phone with 9 digits (landline) is ok, dashes/spaces stripped', () => {
  assert.equal(validateAddress({ ...VALID, phone: '021234567' }).ok, true);
  const r = validateAddress({ ...VALID, phone: '081-234 5678' });
  assert.equal(r.ok, true);
  assert.equal(r.value.phone, '0812345678');
});

test('validateAddress: bad postal code', () => {
  const r = validateAddress({ ...VALID, postal_code: '1011' });
  assert.equal(r.ok, false);
  assert.equal(r.errors.postal_code, 'รหัสไปรษณีย์ 5 หลัก');
});

test('validateAddress: missing district → กรุณากรอก', () => {
  const { district, ...rest } = VALID;
  const r = validateAddress(rest);
  assert.equal(r.ok, false);
  assert.equal(r.errors.district, 'กรุณากรอก');
  assert.deepEqual(Object.keys(r.errors), ['district']);
});

test('validateAddress: whitespace-only required field → กรุณากรอก; empty phone/postal → กรุณากรอก', () => {
  const r = validateAddress({ ...VALID, line1: '   ', phone: '', postal_code: '' });
  assert.equal(r.errors.line1, 'กรุณากรอก');
  assert.equal(r.errors.phone, 'กรุณากรอก');
  assert.equal(r.errors.postal_code, 'กรุณากรอก');
});

test('validateAddress: line2 empty → ok and null', () => {
  const r = validateAddress({ ...VALID, line2: '' });
  assert.equal(r.ok, true);
  assert.equal(r.value.line2, null);
  assert.equal(validateAddress({ ...VALID, line2: '  ' }).value.line2, null);
});

test('validateAddress: value is trimmed and has only API fields', () => {
  const r = validateAddress({ ...VALID, recipient_name: '  สมชาย  ', extra: 'x' });
  assert.equal(r.value.recipient_name, 'สมชาย');
  assert.deepEqual(Object.keys(r.value).sort(), Object.keys(VALID).sort());
});

test('afterOrderCreated: clears cart, then replaces URL with the order', () => {
  const calls = [];
  const cart = { clear: () => calls.push('clear') };
  const history = { replaceState: (...a) => calls.push(['replaceState', ...a]) };
  afterOrderCreated('KAN-20261204-0001', { cart, history });
  assert.deepEqual(calls, ['clear', ['replaceState', null, '', '/checkout?order=KAN-20261204-0001']]);
});

test('createSubmitGuard: concurrent calls share one run', async () => {
  const guard = createSubmitGuard();
  let n = 0;
  let resolve;
  const fn = () => { n++; return new Promise((r) => { resolve = r; }); };
  const a = guard(fn);
  const b = guard(fn);
  assert.equal(a, b);
  assert.equal(n, 1);
  resolve('done');
  assert.equal(await a, 'done');
  assert.equal(await b, 'done');
  const c = guard(async () => { n++; return 'again'; });
  assert.equal(await c, 'again');
  assert.equal(n, 2);
});

test('createSubmitGuard: a rejection releases the guard', async () => {
  const guard = createSubmitGuard();
  await assert.rejects(guard(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await guard(async () => 'ok'), 'ok');
});

test('createSubmitGuard: a synchronous throw is a rejection and releases the guard', async () => {
  const guard = createSubmitGuard();
  await assert.rejects(guard(() => { throw new Error('sync'); }), /sync/);
  assert.equal(await guard(() => 'plain'), 'plain');
});

test('countdown: mm:ss and 00:00 when past', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  assert.equal(countdown(new Date(now + 125000).toISOString(), now), '02:05');
  assert.equal(countdown(new Date(now + 30 * 60000).toISOString(), now), '30:00');
  assert.equal(countdown(new Date(now + 500).toISOString(), now), '00:01');
  assert.equal(countdown(new Date(now - 1000).toISOString(), now), '00:00');
  assert.equal(countdown(new Date(now).toISOString(), now), '00:00');
  assert.equal(countdown('garbage', now), '00:00');
  assert.equal(countdown(null, now), '00:00');
});

function fakeOrdersApi(statuses) {
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    const s = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    if (s instanceof Error) throw s;
    return { order_no: 'KAN-20261204-0001', status: s };
  };
  return { api, calls };
}

test('pollUntilPaid: pending, pending, paid → paid after 3 fetches', async () => {
  const { api, calls } = fakeOrdersApi(['pending_payment', 'pending_payment', 'paid']);
  const sleeps = [];
  const r = await pollUntilPaid({ api, orderNo: 'KAN-20261204-0001', sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(r, 'paid');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls, Array(3).fill('/orders/KAN-20261204-0001'));
  assert.ok(sleeps.every((ms) => ms === 4000));
});

test('pollUntilPaid: later statuses (packing) count as paid', async () => {
  const { api } = fakeOrdersApi(['packing']);
  assert.equal(await pollUntilPaid({ api, orderNo: 'X', sleep: async () => {} }), 'paid');
});

test('pollUntilPaid: cancelled → closed', async () => {
  const { api, calls } = fakeOrdersApi(['pending_payment', 'cancelled']);
  assert.equal(await pollUntilPaid({ api, orderNo: 'X', sleep: async () => {} }), 'closed');
  assert.equal(calls.length, 2);
});

test('pollUntilPaid: no fetch while hidden', async () => {
  const { api, calls } = fakeOrdersApi(['paid']);
  const visible = [false, false, true];
  let i = 0;
  const seenAtSleep = [];
  const r = await pollUntilPaid({
    api, orderNo: 'X',
    isVisible: () => visible[Math.min(i++, visible.length - 1)],
    sleep: async () => { seenAtSleep.push(calls.length); },
  });
  assert.equal(r, 'paid');
  assert.equal(calls.length, 1);
  assert.deepEqual(seenAtSleep, [0, 0, 0]);
});

test('pollUntilPaid: transient errors keep polling; 401/404 are rethrown', async () => {
  const { api, calls } = fakeOrdersApi([new ApiError(0, 'network'), new ApiError(502, 'upstream_unavailable'), 'paid']);
  assert.equal(await pollUntilPaid({ api, orderNo: 'X', sleep: async () => {} }), 'paid');
  assert.equal(calls.length, 3);
  const { api: api401 } = fakeOrdersApi([new ApiError(401, 'unauthenticated')]);
  await assert.rejects(pollUntilPaid({ api: api401, orderNo: 'X', sleep: async () => {} }), (e) => e.status === 401);
  const { api: api404 } = fakeOrdersApi([new ApiError(404, 'not_found')]);
  await assert.rejects(pollUntilPaid({ api: api404, orderNo: 'X', sleep: async () => {} }), (e) => e.status === 404);
});

test('pollUntilPaid: stop() → stopped, no further fetches', async () => {
  const { api, calls } = fakeOrdersApi(['pending_payment']);
  const signal = { stopped: false };
  let sleeps = 0;
  const r = await pollUntilPaid({
    api, orderNo: 'X', signal,
    sleep: async () => { if (++sleeps === 3) signal.stopped = true; },
  });
  assert.equal(r, 'stopped');
  assert.equal(calls.length, 2);
});

test('bundlePicksText: server picks as "<Name> ×<qty>" joined by " · ", trailing " Roast" stripped', () => {
  assert.equal(bundlePicksText([{ name: 'Light Roast', qty: 2 }, { name: 'Dark Roast', qty: 1 }]), 'Light ×2 · Dark ×1');
  assert.equal(bundlePicksText([{ name: 'Roast Blend', qty: 1 }]), 'Roast Blend ×1');
  assert.equal(bundlePicksText([]), '');
  assert.equal(bundlePicksText(undefined), '');
});

test('readOrderParam: valid order numbers only', () => {
  assert.equal(readOrderParam('?order=KAN-20261204-0001'), 'KAN-20261204-0001');
  assert.equal(readOrderParam('?order=KAN-20261204-12345&x=1'), 'KAN-20261204-12345');
  assert.equal(readOrderParam(''), null);
  assert.equal(readOrderParam('?order=../../x'), null);
  assert.equal(readOrderParam('?order='), null);
});

test('createWakeableSleep: resolves after ms, or early on wake()', async () => {
  const w = createWakeableSleep();
  const t0 = Date.now();
  await w.sleep(5);
  assert.ok(Date.now() - t0 >= 4);
  const t1 = Date.now();
  const p = w.sleep(60000);
  w.wake();
  await p;
  assert.ok(Date.now() - t1 < 1000);
  w.wake(); // no sleeper: harmless
});

test('pollUntilPaid + wakeable sleep: visibility wake fetches without waiting the interval', async () => {
  const { api, calls } = fakeOrdersApi(['paid']);
  const w = createWakeableSleep();
  const t0 = Date.now();
  const done = pollUntilPaid({ api, orderNo: 'X', intervalMs: 60000, sleep: w.sleep });
  setTimeout(() => w.wake(), 5);
  assert.equal(await done, 'paid');
  assert.equal(calls.length, 1);
  assert.ok(Date.now() - t0 < 1000);
});

test('withTimeout: passes through a fast result, rejects with the given error when slow', async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50, () => new Error('slow')), 7);
  await assert.rejects(withTimeout(Promise.reject(new Error('own')), 50, () => new Error('slow')), /own/);
  await assert.rejects(withTimeout(new Promise(() => {}), 10, () => new Error('slow')), /slow/);
});

test('checkOrderAtExpiry: one final fetch → paid or expired', async () => {
  const paid = fakeOrdersApi(['paid']);
  assert.equal(await checkOrderAtExpiry({ api: paid.api, orderNo: 'X' }), 'paid');
  assert.deepEqual(paid.calls, ['/orders/X']);
  assert.equal(await checkOrderAtExpiry({ api: fakeOrdersApi(['shipped']).api, orderNo: 'X' }), 'paid');
  assert.equal(await checkOrderAtExpiry({ api: fakeOrdersApi(['pending_payment']).api, orderNo: 'X' }), 'expired');
  assert.equal(await checkOrderAtExpiry({ api: fakeOrdersApi(['cancelled']).api, orderNo: 'X' }), 'expired');
  assert.equal(await checkOrderAtExpiry({ api: fakeOrdersApi([new ApiError(0, 'network')]).api, orderNo: 'X' }), 'expired');
  await assert.rejects(checkOrderAtExpiry({ api: fakeOrdersApi([new ApiError(401, 'unauthenticated')]).api, orderNo: 'X' }), (e) => e.status === 401);
});

test('createSettle: first outcome wins; thanks after closed is allowed, nothing after thanks', () => {
  const a = createSettle();
  assert.equal(a.state(), null);
  assert.equal(a.settle('thanks'), true);
  assert.equal(a.settle('closed'), false);
  assert.equal(a.settle('thanks'), false);
  assert.equal(a.state(), 'thanks');

  const b = createSettle();
  assert.equal(b.settle('closed'), true);
  assert.equal(b.settle('closed'), false);
  assert.equal(b.settle('thanks'), true);
  assert.equal(b.settle('closed'), false);
  assert.equal(b.state(), 'thanks');

  assert.throws(() => createSettle().settle('other'), /unknown/);
});
