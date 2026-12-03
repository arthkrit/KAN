import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, placeOrder, ORIGIN } from './harness.js';
import { expireOrders } from '../../src/jobs/expireOrders.js';

const pay = (app, cookie, orderNo, payload) =>
  app.inject({ method: 'POST', url: `/orders/${orderNo}/pay`, headers: { cookie, origin: ORIGIN }, payload });
const orderRow = async (pool, id) => (await pool.query('select status, cancelled_at from orders where id = $1', [id])).rows[0];
const history = async (pool, id) => (await pool.query(
  'select from_status, to_status, note, changed_by from order_status_history where order_id = $1 order by id', [id])).rows;
const minutesLater = (m) => () => new Date(Date.now() + m * 60000);

async function promptpayOrder(app, pool, opts) {
  const o = await placeOrder(app, pool, opts);
  const res = await pay(app, o.cookie, o.orderNo, { method: 'promptpay' });
  assert.equal(res.statusCode, 200, res.body);
  return { ...o, chargeId: (await pool.query('select provider_ref from payments where order_id = $1', [o.orderId])).rows[0].provider_ref };
}

test('old pending order is cancelled with note and its pending payments expired', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderId } = await promptpayOrder(app, pool);
    const out = await expireOrders({ db: pool, omise, config, now: minutesLater(config.orderPaymentTtlMin + 1) });
    assert.deepEqual(out, { cancelled: 1 });
    const o = await orderRow(pool, orderId);
    assert.equal(o.status, 'cancelled');
    assert.ok(o.cancelled_at);
    assert.deepEqual((await history(pool, orderId)).at(-1),
      { from_status: 'pending_payment', to_status: 'cancelled', note: 'payment window expired', changed_by: null });
    assert.equal((await pool.query('select status from payments where order_id = $1', [orderId])).rows[0].status, 'expired');
  });
});

test('young pending order untouched', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderId } = await promptpayOrder(app, pool);
    const out = await expireOrders({ db: pool, omise, config, now: minutesLater(config.orderPaymentTtlMin - 5) });
    assert.deepEqual(out, { cancelled: 0 });
    assert.equal((await orderRow(pool, orderId)).status, 'pending_payment');
    assert.equal((await pool.query('select status from payments where order_id = $1', [orderId])).rows[0].status, 'pending');
  });
});

test('old order whose Omise charge is now successful becomes paid instead', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful');
    const out = await expireOrders({ db: pool, omise, config, now: minutesLater(config.orderPaymentTtlMin + 1) });
    assert.deepEqual(out, { cancelled: 0 });
    assert.equal((await orderRow(pool, orderId)).status, 'paid');
    assert.equal((await pool.query('select status from payments where order_id = $1', [orderId])).rows[0].status, 'succeeded');
  });
});

test('paid order untouched', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const { orderId, chargeId } = await promptpayOrder(app, pool);
    omise.setStatus(chargeId, 'successful');
    await pool.query("update orders set status = 'paid', paid_at = now() where id = $1", [orderId]);
    const out = await expireOrders({ db: pool, omise, config, now: minutesLater(config.orderPaymentTtlMin + 1) });
    assert.deepEqual(out, { cancelled: 0 });
    assert.equal((await orderRow(pool, orderId)).status, 'paid');
  });
});

test('returns count of cancelled orders', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    await promptpayOrder(app, pool, { lineUserId: 'U-a' });
    await promptpayOrder(app, pool, { lineUserId: 'U-b' });
    const out = await expireOrders({ db: pool, omise, config, now: minutesLater(config.orderPaymentTtlMin + 1) });
    assert.deepEqual(out, { cancelled: 2 });
  });
});

test('Omise lookup failure skips that order and the run continues', async () => {
  await withApi(async ({ app, pool, omise, config }) => {
    const a = await promptpayOrder(app, pool, { lineUserId: 'U-a' });
    const b = await promptpayOrder(app, pool, { lineUserId: 'U-b' });
    omise.charges.delete(a.chargeId); // fake getCharge now throws 404 for order a
    const logs = [];
    const out = await expireOrders({ db: pool, omise, config, now: minutesLater(config.orderPaymentTtlMin + 1), log: (...x) => logs.push(x) });
    assert.deepEqual(out, { cancelled: 1 });
    assert.equal((await orderRow(pool, a.orderId)).status, 'pending_payment');
    assert.equal((await orderRow(pool, b.orderId)).status, 'cancelled');
    assert.equal(logs.length, 1);
  });
});
