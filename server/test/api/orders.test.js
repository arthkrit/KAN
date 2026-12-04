import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, ORIGIN } from './harness.js';

const req = (app, cookie, method, url, payload) =>
  app.inject({ method, url, headers: { cookie, ...(method === 'GET' ? {} : { origin: ORIGIN }) }, ...(payload ? { payload } : {}) });

async function place(app, pool, user, { bundle = false } = {}) {
  const { rows: [a] } = await pool.query(
    `insert into addresses (user_id, recipient_name, phone, line1, subdistrict, district, province, postal_code)
     values ($1,'S','0800000000','1 Rd','Sub','Dist','BKK','10110') returning id::int as id`, [user.userId]);
  const L = (await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`)).rows[0].id;
  await pool.query('update products set stock_qty = 50');
  await req(app, user.cookie, 'POST', '/cart/items', bundle
    ? { bundle_slug: '3-pack', picks: [L, L, L], qty: 1 } : { product_id: L, qty: 1 });
  const res = await req(app, user.cookie, 'POST', '/checkout', { address_id: a.id });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
}

test('GET /orders newest first; GET /orders/:order_no includes items with picks', async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const first = await place(app, pool, user);
    const second = await place(app, pool, user, { bundle: true });
    const list = (await req(app, user.cookie, 'GET', '/orders')).json();
    assert.deepEqual(list.map((o) => o.order_no), [second.order_no, first.order_no]);
    const res = await req(app, user.cookie, 'GET', `/orders/${second.order_no}`);
    assert.equal(res.statusCode, 200);
    const o = res.json();
    assert.equal(o.items[0].kind, 'bundle');
    assert.equal(o.items[0].picks.length, 1);
    assert.equal(o.items[0].picks[0].qty, 3);
    assert.deepEqual(o.payments, []);
    assert.equal(o.history.length, 1);
  });
});

test("another user's order → 404 (get and cancel)", async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const order = await place(app, pool, user);
    const other = await loginAs(pool, { lineUserId: 'U-other' });
    assert.equal((await req(app, other.cookie, 'GET', `/orders/${order.order_no}`)).statusCode, 404);
    assert.equal((await req(app, other.cookie, 'POST', `/orders/${order.order_no}/cancel`)).statusCode, 404);
    assert.equal((await req(app, other.cookie, 'GET', '/orders')).json().length, 0);
  });
});

test('cancel pending order → cancelled + history', async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const order = await place(app, pool, user);
    const res = await req(app, user.cookie, 'POST', `/orders/${order.order_no}/cancel`);
    assert.equal(res.statusCode, 200, res.body);
    const o = res.json();
    assert.equal(o.status, 'cancelled');
    assert.ok(o.cancelled_at);
    assert.deepEqual(o.history.map((h) => [h.from_status, h.to_status]), [[null, 'pending_payment'], ['pending_payment', 'cancelled']]);
    const again = await req(app, user.cookie, 'POST', `/orders/${order.order_no}/cancel`);
    assert.equal(again.statusCode, 409);
  });
});

test('cancel paid order → 409 order_not_payable', async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const order = await place(app, pool, user);
    await pool.query(`update orders set status = 'paid', paid_at = now() where order_no = $1`, [order.order_no]);
    const res = await req(app, user.cookie, 'POST', `/orders/${order.order_no}/cancel`);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'order_not_payable');
  });
});

test('customer order responses never expose orders.id', async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const placed = await place(app, pool, user);
    assert.equal('id' in placed, false);
    assert.equal(typeof placed.order_no, 'string');
    const list = (await req(app, user.cookie, 'GET', '/orders')).json();
    assert.equal(list.length, 1);
    assert.equal('id' in list[0], false);
    const detail = (await req(app, user.cookie, 'GET', `/orders/${placed.order_no}`)).json();
    assert.equal('id' in detail, false);
    const cancelled = (await req(app, user.cookie, 'POST', `/orders/${placed.order_no}/cancel`)).json();
    assert.equal('id' in cancelled, false);
  });
});

test('customer cancel marks pending payments of the order expired', async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const order = await place(app, pool, user);
    const pay = await req(app, user.cookie, 'POST', `/orders/${order.order_no}/pay`, { method: 'promptpay' });
    assert.equal(pay.statusCode, 200, pay.body);
    assert.equal((await pool.query('select status from payments')).rows[0].status, 'pending');
    const res = await req(app, user.cookie, 'POST', `/orders/${order.order_no}/cancel`);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual((await pool.query('select status from payments')).rows, [{ status: 'expired' }]);
  });
});

test('order list includes carrier, tracking_no and cancelled_at', async () => {
  await withApi(async ({ app, pool }) => {
    const user = await loginAs(pool);
    const a = await place(app, pool, user);
    const b = await place(app, pool, user);
    await req(app, user.cookie, 'POST', `/orders/${a.order_no}/cancel`);
    await pool.query(
      "update orders set status = 'shipped', carrier = 'Kerry', tracking_no = 'TH123', shipped_at = now() where order_no = $1", [b.order_no]);
    const list = (await req(app, user.cookie, 'GET', '/orders')).json();
    const rowA = list.find((o) => o.order_no === a.order_no);
    const rowB = list.find((o) => o.order_no === b.order_no);
    assert.ok(rowA.cancelled_at);
    assert.equal(rowA.carrier, null);
    assert.equal(rowA.tracking_no, null);
    assert.equal(rowB.carrier, 'Kerry');
    assert.equal(rowB.tracking_no, 'TH123');
    assert.equal(rowB.cancelled_at, null);
  });
});
