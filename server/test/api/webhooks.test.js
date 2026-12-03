import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, placeOrder, ORIGIN } from './harness.js';
import { syncCharge } from '../../src/services/orders.js';

const pay = (app, cookie, orderNo, payload) =>
  app.inject({ method: 'POST', url: `/orders/${orderNo}/pay`, headers: { cookie, origin: ORIGIN }, payload });
// Webhooks carry no Origin and no cookie. The body says "successful" on purpose: it must never be trusted.
const hook = (app, id, key = 'charge.complete') => app.inject({
  method: 'POST', url: '/webhooks/omise',
  payload: { object: 'event', key, data: { object: 'charge', id, status: 'successful', paid: true } },
});
const stockOf = async (pool, id) => (await pool.query('select stock_qty from products where id = $1', [id])).rows[0].stock_qty;
const orderRow = async (pool, id) => (await pool.query('select status, stock_deducted from orders where id = $1', [id])).rows[0];
const history = async (pool, id) => (await pool.query(
  'select from_status, to_status, note from order_status_history where order_id = $1 order by id', [id])).rows;
const paidRows = async (pool, id) => (await history(pool, id)).filter((h) => h.from_status === 'pending_payment' && h.to_status === 'paid');

async function promptpayOrder(app, pool, opts) {
  const o = await placeOrder(app, pool, opts);
  const res = await pay(app, o.cookie, o.orderNo, { method: 'promptpay' });
  assert.equal(res.statusCode, 200, res.body);
  return { ...o, chargeId: 'chrg_test_1' };
}

test('webhook charge.complete with forged body but Omise says pending → order stays pending', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId, productId } = await promptpayOrder(app, pool);
    const res = await hook(app, chargeId);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(omise.calls.at(-1), { fn: 'getCharge', id: chargeId });
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    assert.equal((await pool.query('select status from payments')).rows[0].status, 'pending');
    assert.equal(await stockOf(pool, productId), 50);
  });
});

test('webhook after Omise says successful → paid, history pending_payment→paid', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId, productId } = await promptpayOrder(app, pool, { qty: 3 });
    omise.setStatus(chargeId, 'successful');
    const res = await hook(app, chargeId);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(await orderRow(pool, orderId), { status: 'paid', stock_deducted: true });
    assert.equal(await stockOf(pool, productId), 47);
    assert.equal((await paidRows(pool, orderId)).length, 1);
    const { rows: [p] } = await pool.query('select status, paid_at, raw_payload from payments');
    assert.equal(p.status, 'succeeded');
    assert.ok(p.paid_at);
    assert.equal(p.raw_payload.status, 'successful');
  });
});

test('same webhook twice → stock decremented once', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId, productId } = await promptpayOrder(app, pool, { qty: 2 });
    omise.setStatus(chargeId, 'successful');
    assert.equal((await hook(app, chargeId)).statusCode, 200);
    assert.equal((await hook(app, chargeId, 'charge.update')).statusCode, 200);
    assert.equal(await stockOf(pool, productId), 48);
    assert.equal((await paidRows(pool, orderId)).length, 1);
    assert.equal((await history(pool, orderId)).length, 2); // null→pending_payment, pending_payment→paid
  });
});

test('two concurrent syncCharge calls decrement stock once', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId, productId } = await promptpayOrder(app, pool, { qty: 2 });
    omise.setStatus(chargeId, 'successful');
    const charge = await omise.getCharge(chargeId);
    await Promise.all([syncCharge(app.deps, charge), syncCharge(app.deps, charge), syncCharge(app.deps, charge)]);
    assert.equal(await stockOf(pool, productId), 48);
    assert.equal((await paidRows(pool, orderId)).length, 1);
    assert.equal((await history(pool, orderId)).length, 2);
  });
});

test('webhook and return URL at the same time → stock decremented once', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, orderNo, chargeId, productId } = await promptpayOrder(app, pool, { qty: 2 });
    omise.setStatus(chargeId, 'successful');
    const rs = await Promise.all([
      hook(app, chargeId),
      app.inject({ method: 'GET', url: `/payments/omise/return?order_no=${orderNo}` }),
      hook(app, chargeId),
    ]);
    assert.deepEqual(rs.map((r) => r.statusCode), [200, 302, 200]);
    assert.equal(await stockOf(pool, productId), 48);
    assert.equal((await paidRows(pool, orderId)).length, 1);
  });
});

test("amount mismatch → not paid, history note 'amount mismatch'", async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId, productId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful', { amount: 100 });
    assert.equal((await hook(app, chargeId)).statusCode, 200);
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    assert.equal(await stockOf(pool, productId), 50);
    const notes = (await history(pool, orderId)).map((h) => h.note).filter(Boolean);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^amount mismatch/);
    assert.match(notes[0], /chrg_test_1/);
  });
});

test('currency mismatch → not paid', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful', { currency: 'usd' });
    assert.equal((await hook(app, chargeId)).statusCode, 200);
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    assert.match((await history(pool, orderId)).at(-1).note, /^amount mismatch/);
  });
});

test("stock short → paid, stock unchanged, stock_deducted false, note 'stock short: KAN-…'", async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId, productId } = await promptpayOrder(app, pool, { qty: 1 });
    // Second line: a different product with enough stock, which must also be left untouched (all-or-nothing).
    // Added directly to the order (the soft check at checkout already passed).
    const other = (await pool.query("select id::int as id from products where sku <> 'KAN-LR-250' order by id limit 1")).rows[0].id;
    await pool.query(
      `insert into order_items (order_id, product_id, name_snapshot, sku_snapshot, unit_price_satang, qty, line_total_satang)
       select $1, id, name, sku, 0, 1, 0 from products where id = $2`, [orderId, other]);
    await pool.query('update products set stock_qty = 0 where id = $1', [productId]);
    omise.setStatus(chargeId, 'successful');
    assert.equal((await hook(app, chargeId)).statusCode, 200);
    assert.deepEqual(await orderRow(pool, orderId), { status: 'paid', stock_deducted: false });
    assert.equal(await stockOf(pool, productId), 0);
    assert.equal(await stockOf(pool, other), 50);
    const notes = (await history(pool, orderId)).map((h) => h.note).filter(Boolean);
    assert.ok(notes.some((n) => n === 'stock short: KAN-LR-250 needs 1'), JSON.stringify(notes));
    assert.equal((await paidRows(pool, orderId)).length, 1);
  });
});

test("second successful charge on a paid order → note 'duplicate payment'", async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, orderNo, cookie, chargeId, productId } = await promptpayOrder(app, pool, { qty: 1 });
    const card = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_test_3ds' });
    assert.equal(card.json().status, 'pending');
    omise.setStatus(chargeId, 'successful');
    omise.setStatus('chrg_test_2', 'successful');
    assert.equal((await hook(app, chargeId)).statusCode, 200);
    assert.equal((await hook(app, 'chrg_test_2')).statusCode, 200);
    assert.equal((await orderRow(pool, orderId)).status, 'paid');
    assert.equal(await stockOf(pool, productId), 49);
    const last = (await history(pool, orderId)).at(-1);
    assert.deepEqual(last, { from_status: 'paid', to_status: 'paid', note: 'duplicate payment — refund chrg_test_2 in Omise dashboard' });
    assert.deepEqual((await pool.query('select status from payments order by id')).rows.map((r) => r.status), ['succeeded', 'succeeded']);
  });
});

test("payment after cancel → order stays cancelled, note 'paid after cancellation'", async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, orderNo, cookie, chargeId, productId } = await promptpayOrder(app, pool);
    await app.inject({ method: 'POST', url: `/orders/${orderNo}/cancel`, headers: { cookie, origin: ORIGIN } });
    omise.setStatus(chargeId, 'successful');
    assert.equal((await hook(app, chargeId)).statusCode, 200);
    assert.equal((await orderRow(pool, orderId)).status, 'cancelled');
    assert.equal(await stockOf(pool, productId), 50);
    assert.deepEqual((await history(pool, orderId)).at(-1), {
      from_status: 'cancelled', to_status: 'cancelled', note: 'paid after cancellation — refund chrg_test_1 in Omise dashboard',
    });
  });
});

test('failed and expired charges update the payment only', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'expired');
    assert.equal((await hook(app, chargeId, 'charge.expire')).statusCode, 200);
    assert.equal((await pool.query('select status from payments')).rows[0].status, 'expired');
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
  });
});

test('unknown event key → 200', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful');
    const before = omise.calls.length;
    const res = await hook(app, chargeId, 'customer.create');
    assert.equal(res.statusCode, 200);
    assert.equal(omise.calls.length, before);
    assert.equal((await pool.query('select status from payments')).rows[0].status, 'pending');
  });
});

test('unknown charge id → 200', async () => {
  await withApi(async ({ app, pool, omise }) => {
    await placeOrder(app, pool);
    // Exists at Omise but names no order of ours.
    const stray = await omise.createPromptPayCharge({ amount: 100, orderNo: 'KAN-20000101-0001' });
    omise.setStatus(stray.id, 'successful');
    assert.equal((await hook(app, stray.id)).statusCode, 200);
    // Unknown at Omise too (404).
    assert.equal((await hook(app, 'chrg_nope')).statusCode, 200);
    assert.equal((await pool.query("select count(*)::int n from orders where status <> 'pending_payment'")).rows[0].n, 0);
    assert.equal((await pool.query('select count(*)::int n from payments')).rows[0].n, 0);
    // Malformed bodies are ignored too.
    const bad = await app.inject({ method: 'POST', url: '/webhooks/omise', payload: { key: 'charge.complete' } });
    assert.equal(bad.statusCode, 200);
  });
});

test('Omise getCharge throws → 500', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    omise.getCharge = async () => { throw new Error('Omise request failed: 503'); };
    const res = await hook(app, chargeId);
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error.code, 'internal_error');
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
  });
});

test('GET /payments/omise/return syncs and 302s to APP_ORIGIN/orders/:order_no', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderId, orderNo, cookie, productId } = await placeOrder(app, pool, { qty: 1 });
    const card = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_test_3ds' });
    assert.equal(card.json().status, 'pending');
    omise.setStatus('chrg_test_1', 'successful');
    const res = await app.inject({ method: 'GET', url: `/payments/omise/return?order_no=${orderNo}` });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${config.appOrigin}/orders/${orderNo}`);
    assert.deepEqual(omise.calls.at(-1), { fn: 'getCharge', id: 'chrg_test_1' });
    assert.deepEqual(await orderRow(pool, orderId), { status: 'paid', stock_deducted: true });
    assert.equal(await stockOf(pool, productId), 49);
  });
});

test('return URL for an order without payments (or unknown order) still redirects', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderNo } = await placeOrder(app, pool);
    let res = await app.inject({ method: 'GET', url: `/payments/omise/return?order_no=${orderNo}` });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${config.appOrigin}/orders/${orderNo}`);
    res = await app.inject({ method: 'GET', url: '/payments/omise/return?order_no=KAN-20991231-0001' });
    assert.equal(res.statusCode, 302);
    assert.equal(omise.calls.length, 0);
    res = await app.inject({ method: 'GET', url: '/payments/omise/return?order_no=../evil' });
    assert.equal(res.statusCode, 400);
  });
});

test('webhook needs no Origin', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful');
    const res = await app.inject({
      method: 'POST', url: '/webhooks/omise', headers: { origin: 'https://evil.example' },
      payload: { key: 'charge.complete', data: { id: chargeId } },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await orderRow(pool, orderId)).status, 'paid');
  });
});

test('orphan charge: Omise has a successful charge whose payments row is missing → webhook marks the order paid', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, orderNo, total, productId } = await placeOrder(app, pool, { qty: 2 });
    // The API created the charge, then died before inserting the payments row.
    const charge = await omise.createPromptPayCharge({ amount: total, orderNo });
    omise.setStatus(charge.id, 'successful');
    // Two deliveries at once: the recovery insert must be race-safe.
    const rs = await Promise.all([hook(app, charge.id), hook(app, charge.id)]);
    assert.deepEqual(rs.map((r) => r.statusCode), [200, 200]);
    const { rows } = await pool.query(
      'select order_id::int as order_id, provider, provider_ref, method, amount_satang, status from payments');
    assert.deepEqual(rows, [{ order_id: orderId, provider: 'omise', provider_ref: charge.id, method: 'promptpay', amount_satang: total, status: 'succeeded' }]);
    assert.deepEqual(await orderRow(pool, orderId), { status: 'paid', stock_deducted: true });
    assert.equal(await stockOf(pool, productId), 48);
    assert.equal((await paidRows(pool, orderId)).length, 1);
  });
});

test('a local payment never moves back to pending; expired → succeeded (late payment) still applies', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    const status = async () => (await pool.query('select status from payments')).rows[0].status;
    await pool.query("update payments set status = 'expired'");
    assert.equal((await hook(app, chargeId, 'charge.update')).statusCode, 200); // Omise still says pending
    assert.equal(await status(), 'expired');
    await pool.query("update payments set status = 'failed'");
    omise.setStatus(chargeId, 'pending');
    await hook(app, chargeId, 'charge.update');
    assert.equal(await status(), 'failed');
    omise.setStatus(chargeId, 'successful');
    await hook(app, chargeId); // failed is final
    assert.equal(await status(), 'failed');
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    await pool.query("update payments set status = 'expired'");
    await hook(app, chargeId);
    assert.equal(await status(), 'succeeded');
    assert.equal((await orderRow(pool, orderId)).status, 'paid');
  });
});

test('two different charges of one order succeed and their webhooks fire together → one paid, one duplicate note, stock once', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, orderNo, cookie, chargeId, productId } = await promptpayOrder(app, pool, { qty: 2 });
    await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_test_3ds' });
    omise.setStatus(chargeId, 'successful');
    omise.setStatus('chrg_test_2', 'successful');
    const rs = await Promise.all([hook(app, chargeId), hook(app, 'chrg_test_2')]);
    assert.deepEqual(rs.map((r) => r.statusCode), [200, 200]);
    assert.equal((await paidRows(pool, orderId)).length, 1);
    const notes = (await history(pool, orderId)).map((h) => h.note ?? '');
    assert.equal(notes.filter((n) => n.startsWith('duplicate payment')).length, 1);
    assert.equal(await stockOf(pool, productId), 48);
  });
});

test('return URL still redirects when Omise fails, and ignores a charge with a different id', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderId, orderNo, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful');
    const url = `/payments/omise/return?order_no=${orderNo}`;
    const real = omise.getCharge;
    omise.getCharge = async () => { throw new Error('Omise request failed: 503'); };
    let res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${config.appOrigin}/orders/${orderNo}`);
    omise.getCharge = async (id) => ({ ...(await real(id)), id: 'chrg_other' });
    res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 302);
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    assert.equal((await pool.query('select status from payments')).rows[0].status, 'pending');
  });
});

test('customer GET /orders/:order_no shows history without notes', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderId, orderNo, cookie, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful', { amount: 1 }); // writes an 'amount mismatch' note
    await hook(app, chargeId);
    assert.ok((await history(pool, orderId)).some((h) => h.note));
    const res = await app.inject({ method: 'GET', url: `/orders/${orderNo}`, headers: { cookie } });
    assert.equal(res.statusCode, 200);
    for (const h of res.json().history) {
      assert.deepEqual(Object.keys(h).sort(), ['created_at', 'from_status', 'to_status']);
    }
    assert.equal(res.json().history.length, 2);
  });
});
