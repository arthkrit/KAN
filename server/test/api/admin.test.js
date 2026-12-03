import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, placeOrder, ORIGIN } from './harness.js';
import { markPaid } from '../../src/services/orders.js';

const ADMIN = 'U-admin';
const opts = { config: { adminLineUserIds: [ADMIN] } };
const req = (app, cookie, method, url, payload) =>
  app.inject({ method, url, headers: { cookie, ...(method === 'GET' ? {} : { origin: ORIGIN }) }, ...(payload ? { payload } : {}) });
const admin = (pool) => loginAs(pool, { lineUserId: ADMIN, role: 'admin', displayName: 'Boss' });
const stockOf = async (pool, id) => (await pool.query('select stock_qty from products where id = $1', [id])).rows[0].stock_qty;

async function paidOrder(app, pool, o = {}) {
  const placed = await placeOrder(app, pool, o);
  await markPaid({ db: pool }, placed.orderId, 'chrg_x');
  return placed;
}
const patch = (app, a, orderNo, payload) => req(app, a.cookie, 'PATCH', `/admin/orders/${orderNo}`, payload);

test('customer → 403 on /admin/*', async () => {
  await withApi(async ({ app, pool }) => {
    const c = await loginAs(pool, { lineUserId: 'U-cust' });
    for (const [m, u, p] of [['GET', '/admin/orders'], ['GET', '/admin/orders/KAN-X'], ['PATCH', '/admin/orders/KAN-X', { note: 'x' }],
      ['GET', '/admin/products'], ['PATCH', '/admin/products/1', { stock_qty: 1 }]]) {
      assert.equal((await req(app, c.cookie, m, u, p)).statusCode, 403, `${m} ${u}`);
    }
    assert.equal((await app.inject({ method: 'GET', url: '/admin/orders' })).statusCode, 401);
  }, opts);
});

test('list filters by status and paginates with before', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o1 = await placeOrder(app, pool, { lineUserId: 'U-1' });
    const o2 = await placeOrder(app, pool, { lineUserId: 'U-2' });
    const o3 = await placeOrder(app, pool, { lineUserId: 'U-3' });
    await markPaid({ db: pool }, o2.orderId, 'chrg_2');
    const paid = (await req(app, a.cookie, 'GET', '/admin/orders?status=paid')).json();
    assert.deepEqual(paid.orders.map((o) => o.order_no), [o2.orderNo]);
    assert.equal(paid.next_before, null);
    const p1 = (await req(app, a.cookie, 'GET', '/admin/orders?limit=2')).json();
    assert.deepEqual(p1.orders.map((o) => o.order_no), [o3.orderNo, o2.orderNo]);
    assert.ok(p1.next_before);
    const p2 = (await req(app, a.cookie, 'GET', `/admin/orders?limit=2&before=${encodeURIComponent(p1.next_before)}`)).json();
    assert.deepEqual(p2.orders.map((o) => o.order_no), [o1.orderNo]);
    assert.equal(p2.next_before, null);
    assert.equal((await req(app, a.cookie, 'GET', '/admin/orders?status=bogus')).statusCode, 400);
  }, opts);
});

test('detail includes user info and internal history; unknown order_no → 404', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool);
    const res = await req(app, a.cookie, 'GET', `/admin/orders/${o.orderNo}`);
    assert.equal(res.statusCode, 200);
    const d = res.json();
    assert.deepEqual(d.user, { id: o.userId, display_name: 'Test', line_user_id: 'U-test' });
    assert.ok('note' in d.history[1] && 'changed_by' in d.history[1]);
    assert.equal((await req(app, a.cookie, 'GET', '/admin/orders/KAN-NOPE')).statusCode, 404);
    assert.equal((await patch(app, a, 'KAN-NOPE', { note: 'x' })).statusCode, 404);
  }, opts);
});

test('paid→packing→shipped needs carrier and tracking_no (422 without), sets shipped_at', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool);
    let res = await patch(app, a, o.orderNo, { status: 'packing', note: 'picking' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'packing');
    res = await patch(app, a, o.orderNo, { status: 'shipped' });
    assert.equal(res.statusCode, 422);
    res = await patch(app, a, o.orderNo, { status: 'shipped', carrier: 'Kerry' });
    assert.equal(res.statusCode, 422);
    assert.equal((await patch(app, a, o.orderNo, { status: 'packing' })).statusCode, 409);
    res = await patch(app, a, o.orderNo, { status: 'shipped', carrier: 'Kerry', tracking_no: 'KR123' });
    assert.equal(res.statusCode, 200, res.body);
    const v = res.json();
    assert.equal(v.status, 'shipped');
    assert.ok(v.shipped_at);
    assert.equal(v.carrier, 'Kerry');
    assert.equal(v.tracking_no, 'KR123');
    const h = v.history.at(-1);
    assert.deepEqual([h.from_status, h.to_status, h.changed_by], ['packing', 'shipped', a.userId]);
    assert.equal(v.history.find((x) => x.to_status === 'packing').note, 'picking');
  }, opts);
});

test('shipped→delivered sets delivered_at', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool);
    await patch(app, a, o.orderNo, { status: 'packing' });
    await patch(app, a, o.orderNo, { status: 'shipped', carrier: 'Kerry', tracking_no: 'T1' });
    const res = await patch(app, a, o.orderNo, { status: 'delivered' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'delivered');
    assert.ok(res.json().delivered_at);
  }, opts);
});

test('paid→delivered → 409 invalid_transition; unknown body field → 400', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool);
    const res = await patch(app, a, o.orderNo, { status: 'delivered' });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'invalid_transition');
    assert.equal((await patch(app, a, o.orderNo, { status: 'cancelled' })).statusCode, 409);
    assert.equal((await patch(app, a, o.orderNo, { bogus: 1 })).statusCode, 400);
    assert.equal((await patch(app, a, o.orderNo, {})).statusCode, 400);
  }, opts);
});

test('refund from paid with stock_deducted restores stock, sets payments refunded, stock_deducted false', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool, { stock: 50, qty: 2 });
    await pool.query(`insert into payments (order_id, provider, provider_ref, amount_satang, status, method)
      values ($1,'omise','chrg_x',$2,'succeeded','card'), ($1,'omise','chrg_f',$2,'failed','card')`, [o.orderId, o.total]);
    assert.equal(await stockOf(pool, o.productId), 48);
    const res = await patch(app, a, o.orderNo, { status: 'refunded', note: 'customer request' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'refunded');
    assert.equal(await stockOf(pool, o.productId), 50);
    assert.equal((await pool.query('select stock_deducted from orders where id = $1', [o.orderId])).rows[0].stock_deducted, false);
    const pays = (await pool.query('select status from payments where order_id = $1 order by id', [o.orderId])).rows.map((r) => r.status);
    assert.deepEqual(pays, ['refunded', 'failed']);
    const h = res.json().history.at(-1);
    assert.deepEqual([h.from_status, h.to_status, h.note, h.changed_by], ['paid', 'refunded', 'customer request', a.userId]);
  }, opts);
});

test('refund of a bundle order restores child product stock', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const u = await loginAs(pool, { lineUserId: 'U-b' });
    await pool.query('update products set stock_qty = 50');
    const { rows: [ad] } = await pool.query(
      `insert into addresses (user_id, recipient_name, phone, line1, subdistrict, district, province, postal_code)
       values ($1,'S','0800000000','1 Rd','Sub','Dist','BKK','10110') returning id::int as id`, [u.userId]);
    const L = (await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`)).rows[0].id;
    await req(app, u.cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, L], qty: 2 });
    const order = (await req(app, u.cookie, 'POST', '/checkout', { address_id: ad.id })).json();
    const orderId = (await pool.query('select id::int as id from orders where order_no = $1', [order.order_no])).rows[0].id;
    await markPaid({ db: pool }, orderId, 'chrg_b');
    assert.equal(await stockOf(pool, L), 44);
    const res = await patch(app, a, order.order_no, { status: 'refunded' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(await stockOf(pool, L), 50);
  }, opts);
});

test('refund from paid with stock_deducted false leaves stock', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool, { stock: 50, qty: 2 });
    await pool.query('update orders set stock_deducted = false where id = $1', [o.orderId]);
    const res = await patch(app, a, o.orderNo, { status: 'refunded' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(await stockOf(pool, o.productId), 48);
  }, opts);
});

test('refund from shipped leaves stock', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool, { stock: 50, qty: 2 });
    await patch(app, a, o.orderNo, { status: 'packing' });
    await patch(app, a, o.orderNo, { status: 'shipped', carrier: 'K', tracking_no: 'T' });
    const res = await patch(app, a, o.orderNo, { status: 'refunded' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(await stockOf(pool, o.productId), 48);
    assert.equal((await patch(app, a, o.orderNo, { status: 'refunded' })).statusCode, 409);
  }, opts);
});

test('tracking_no edit without status writes history status→status', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool);
    await patch(app, a, o.orderNo, { status: 'packing' });
    await patch(app, a, o.orderNo, { status: 'shipped', carrier: 'Kerry', tracking_no: 'OLD' });
    const res = await patch(app, a, o.orderNo, { tracking_no: 'NEW', note: 'typo fixed' });
    assert.equal(res.statusCode, 200, res.body);
    const v = res.json();
    assert.equal(v.status, 'shipped');
    assert.equal(v.tracking_no, 'NEW');
    assert.equal(v.carrier, 'Kerry');
    const h = v.history.at(-1);
    assert.deepEqual([h.from_status, h.to_status, h.note, h.changed_by], ['shipped', 'shipped', 'typo fixed', a.userId]);
  }, opts);
});

test('PATCH /admin/products/:id price and stock', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const id = (await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`)).rows[0].id;
    const res = await req(app, a.cookie, 'PATCH', `/admin/products/${id}`, { price_satang: 31000, stock_qty: 7 });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().price_satang, 31000);
    assert.equal(res.json().stock_qty, 7);
    const row = (await pool.query('select price_satang, stock_qty, is_active from products where id = $1', [id])).rows[0];
    assert.deepEqual(row, { price_satang: 31000, stock_qty: 7, is_active: true });
    assert.equal((await req(app, a.cookie, 'PATCH', `/admin/products/${id}`, { stock_qty: -1 })).statusCode, 400);
    assert.equal((await req(app, a.cookie, 'PATCH', `/admin/products/${id}`, { name: 'x' })).statusCode, 400);
    assert.equal((await req(app, a.cookie, 'PATCH', '/admin/products/99999', { stock_qty: 1 })).statusCode, 404);
  }, opts);
});

test('GET /admin/products shows inactive and stock_qty', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const id = (await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`)).rows[0].id;
    await req(app, a.cookie, 'PATCH', `/admin/products/${id}`, { is_active: false, stock_qty: 3 });
    const pub = (await app.inject({ method: 'GET', url: '/products' })).json();
    assert.ok(!pub.some((p) => p.id === id));
    const list = (await req(app, a.cookie, 'GET', '/admin/products')).json();
    const p = list.find((x) => x.id === id);
    assert.equal(p.is_active, false);
    assert.equal(p.stock_qty, 3);
    assert.equal(list.length, (await pool.query('select count(*)::int n from products')).rows[0].n);
  }, opts);
});

test('pagination with before + before_id does not skip orders sharing created_at', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o1 = await placeOrder(app, pool, { lineUserId: 'U-1' });
    const o2 = await placeOrder(app, pool, { lineUserId: 'U-2' });
    const o3 = await placeOrder(app, pool, { lineUserId: 'U-3' });
    await pool.query("update orders set created_at = '2026-12-01T10:00:00Z' where id = any($1)", [[o1.orderId, o2.orderId, o3.orderId]]);
    const seen = [];
    let url = '/admin/orders?limit=1';
    for (let i = 0; i < 5; i++) {
      const page = (await req(app, a.cookie, 'GET', url)).json();
      seen.push(...page.orders.map((o) => o.order_no));
      if (!page.next_before) break;
      url = `/admin/orders?limit=1&before=${encodeURIComponent(page.next_before)}&before_id=${page.next_before_id}`;
    }
    assert.deepEqual(seen, [o3.orderNo, o2.orderNo, o1.orderNo]);
  }, opts);
});

test('refund from delivered leaves stock', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool, { stock: 50, qty: 2 });
    await patch(app, a, o.orderNo, { status: 'packing' });
    await patch(app, a, o.orderNo, { status: 'shipped', carrier: 'K', tracking_no: 'T' });
    await patch(app, a, o.orderNo, { status: 'delivered' });
    const res = await patch(app, a, o.orderNo, { status: 'refunded', note: 'damaged' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'refunded');
    assert.equal(await stockOf(pool, o.productId), 48);
  }, opts);
});

test('customer order view hides admin notes and changed_by', async () => {
  await withApi(async ({ app, pool }) => {
    const a = await admin(pool);
    const o = await paidOrder(app, pool);
    await patch(app, a, o.orderNo, { status: 'packing', note: 'secret internal note' });
    const res = await app.inject({ method: 'GET', url: `/orders/${o.orderNo}`, headers: { cookie: o.cookie } });
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(!res.body.includes('secret internal note'));
    for (const h of res.json().history) assert.deepEqual(Object.keys(h).sort(), ['created_at', 'from_status', 'to_status']);
  }, opts);
});
