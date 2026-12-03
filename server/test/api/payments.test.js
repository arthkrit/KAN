import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, placeOrder, ORIGIN } from './harness.js';

const pay = (app, cookie, orderNo, payload) =>
  app.inject({ method: 'POST', url: `/orders/${orderNo}/pay`, headers: { cookie, origin: ORIGIN }, payload });
const stockOf = async (pool, id) => (await pool.query('select stock_qty from products where id = $1', [id])).rows[0].stock_qty;
const orderRow = async (pool, id) => (await pool.query('select status, stock_deducted, paid_at from orders where id = $1', [id])).rows[0];

test('promptpay creates charge and payment(method promptpay, provider omise, status pending), returns qr_image_url', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { cookie, orderNo, orderId, total } = await placeOrder(app, pool);
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.equal(typeof body.payment_id, 'number');
    assert.equal(body.method, 'promptpay');
    assert.equal(body.status, 'pending');
    assert.equal(body.order_status, 'pending_payment');
    assert.equal(body.qr_image_url, 'https://omise.test/qr/chrg_test_1.svg');
    assert.ok(body.expires_at);
    assert.deepEqual(omise.calls.map(({ expiresAt, ...c }) => c), [{ fn: 'createPromptPayCharge', amount: total, orderNo }]);
    const { rows } = await pool.query('select id::int as id, order_id::int as order_id, provider, provider_ref, method, status, amount_satang from payments');
    assert.deepEqual(rows, [{ id: body.payment_id, order_id: orderId, provider: 'omise', provider_ref: 'chrg_test_1', method: 'promptpay', status: 'pending', amount_satang: total }]);
  });
});

test('promptpay twice returns the same payment', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { cookie, orderNo } = await placeOrder(app, pool);
    const a = (await pay(app, cookie, orderNo, { method: 'promptpay' })).json();
    const b = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(b.statusCode, 200, b.body);
    assert.deepEqual(b.json(), a);
    assert.equal(omise.calls.filter((c) => c.fn === 'createPromptPayCharge').length, 1);
    assert.equal((await pool.query('select count(*)::int n from payments')).rows[0].n, 1);
  });
});

test('card tokn_success marks order paid, stock decremented, stock_deducted true', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { cookie, orderNo, orderId, productId, total } = await placeOrder(app, pool, { stock: 10, qty: 2 });
    const res = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_success' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'succeeded');
    assert.equal(res.json().order_status, 'paid');
    assert.equal(res.json().method, 'card');
    assert.deepEqual(omise.calls[0], {
      fn: 'createCardCharge', amount: total, token: 'tokn_success', orderNo,
      returnUri: `${config.apiBaseUrl}/payments/omise/return?order_no=${orderNo}`,
    });
    const o = await orderRow(pool, orderId);
    assert.equal(o.status, 'paid');
    assert.equal(o.stock_deducted, true);
    assert.ok(o.paid_at);
    assert.equal(await stockOf(pool, productId), 8);
    const { rows: [p] } = await pool.query('select method, status, paid_at from payments');
    assert.equal(p.method, 'card');
    assert.equal(p.status, 'succeeded');
    assert.ok(p.paid_at);
    const { rows: h } = await pool.query(
      "select from_status, to_status, changed_by from order_status_history where order_id = $1 and to_status = 'paid'", [orderId]);
    assert.deepEqual(h, [{ from_status: 'pending_payment', to_status: 'paid', changed_by: null }]);
  });
});

test('card 3DS returns authorize_uri', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, orderNo, orderId } = await placeOrder(app, pool);
    const res = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_test_3ds' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'pending');
    assert.equal(res.json().authorize_uri, 'https://omise.test/3ds/chrg_test_1');
    assert.equal(res.json().order_status, 'pending_payment');
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    const { rows: [p] } = await pool.query('select status, raw_payload from payments');
    assert.equal(p.status, 'pending');
    assert.equal(p.raw_payload.authorize_uri, 'https://omise.test/3ds/chrg_test_1');
  });
});

test('card tokn_fail → status failed, order still pending_payment', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, orderNo, orderId } = await placeOrder(app, pool);
    const res = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_fail' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'failed');
    assert.equal(res.json().failure_message, 'insufficient funds');
    assert.equal(res.json().order_status, 'pending_payment');
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    assert.equal((await pool.query('select status from payments')).rows[0].status, 'failed');
    // Order stays payable: a new card charge is created.
    const again = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_success' });
    assert.equal(again.json().status, 'succeeded');
  });
});

test('card charge succeeded but amount mismatch → payment succeeded, order_status pending_payment', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { cookie, orderNo, orderId } = await placeOrder(app, pool);
    const create = omise.createCardCharge;
    omise.createCardCharge = async (args) => {
      const ch = await create(args);
      omise.setStatus(ch.id, 'successful', { amount: 1 });
      return omise.getCharge(ch.id);
    };
    const res = await pay(app, cookie, orderNo, { method: 'card', token: 'tokn_test_x' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'succeeded');
    assert.equal(res.json().order_status, 'pending_payment');
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
  });
});

test('card without token → 400; unknown body field → 400', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, orderNo } = await placeOrder(app, pool);
    assert.equal((await pay(app, cookie, orderNo, { method: 'card' })).statusCode, 400);
    assert.equal((await pay(app, cookie, orderNo, { method: 'promptpay', x: 1 })).statusCode, 400);
    assert.equal((await pay(app, cookie, orderNo, { method: 'cash' })).statusCode, 400);
  });
});

test('pay on cancelled order → 409', async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { cookie, orderNo } = await placeOrder(app, pool);
    await app.inject({ method: 'POST', url: `/orders/${orderNo}/cancel`, headers: { cookie, origin: ORIGIN } });
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'order_not_payable');
    assert.equal(omise.calls.length, 0);
  });
});

test('pay after TTL (now() override) → 409', async () => {
  let offsetMs = 0;
  await withApi(async ({ app, pool, omise, config }) => {
    const { cookie, orderNo } = await placeOrder(app, pool);
    offsetMs = config.orderPaymentTtlMin * 60000 + 1000;
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'order_not_payable');
    assert.equal(omise.calls.length, 0);
  }, { now: () => new Date(Date.now() + offsetMs) });
});

test("another user's order → 404", async () => {
  await withApi(async ({ app, pool, omise }) => {
    const { orderNo } = await placeOrder(app, pool);
    const other = await loginAs(pool, { lineUserId: 'U-other' });
    const res = await pay(app, other.cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'not_found');
    assert.equal(omise.calls.length, 0);
  });
});

test('promptpay expires_at is the earlier of Omise expiry and the order deadline', async () => {
  await withApi(async ({ app, pool, config }) => {
    const { cookie, orderNo, orderId } = await placeOrder(app, pool);
    const { rows: [o] } = await pool.query('select created_at from orders where id = $1', [orderId]);
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().expires_at, new Date(o.created_at.getTime() + config.orderPaymentTtlMin * 60000).toISOString());
  });
});

test('pay with under 2 minutes to the deadline → 409 payment_window_closing, no Omise call, no payment', async () => {
  let offsetMs = 0;
  await withApi(async ({ app, pool, omise, config }) => {
    const { cookie, orderNo } = await placeOrder(app, pool);
    offsetMs = (config.orderPaymentTtlMin - 1) * 60000;
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'payment_window_closing');
    assert.equal(omise.calls.length, 0);
    assert.equal((await pool.query('select count(*)::int n from payments')).rows[0].n, 0);
  }, { now: () => new Date(Date.now() + offsetMs) });
});

test('pay with 3 minutes to the deadline still succeeds', async () => {
  let offsetMs = 0;
  await withApi(async ({ app, pool, config }) => {
    const { cookie, orderNo } = await placeOrder(app, pool);
    offsetMs = (config.orderPaymentTtlMin - 3) * 60000;
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 200, res.body);
  }, { now: () => new Date(Date.now() + offsetMs) });
});

test('promptpay charge asks Omise to expire the QR at the order deadline', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { cookie, orderNo, orderId } = await placeOrder(app, pool);
    const { rows: [o] } = await pool.query('select created_at from orders where id = $1', [orderId]);
    const res = await pay(app, cookie, orderNo, { method: 'promptpay' });
    assert.equal(res.statusCode, 200, res.body);
    const call = omise.calls.find((c) => c.fn === 'createPromptPayCharge');
    assert.equal(call.expiresAt, new Date(o.created_at.getTime() + config.orderPaymentTtlMin * 60000).toISOString());
  });
});
