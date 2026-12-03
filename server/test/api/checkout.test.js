import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, ORIGIN } from './harness.js';
import { nextOrderNo } from '../../src/services/orders.js';

const pid = async (pool, sku) => (await pool.query('select id::int as id from products where sku = $1', [sku])).rows[0].id;
const req = (app, cookie, method, url, payload) =>
  app.inject({ method, url, headers: { cookie, ...(method === 'GET' ? {} : { origin: ORIGIN }) }, ...(payload ? { payload } : {}) });
const addAddress = async (pool, userId) => (await pool.query(
  `insert into addresses (user_id, recipient_name, phone, line1, subdistrict, district, province, postal_code, is_default)
   values ($1,'Somchai','0812345678','1 Main Rd','Sub','Dist','Bangkok','10110', true) returning id::int as id`, [userId])).rows[0].id;

async function setup(pool, { stock = 50 } = {}) {
  const { userId, cookie } = await loginAs(pool);
  await pool.query('update products set stock_qty = $1', [stock]);
  return { userId, cookie, addressId: await addAddress(pool, userId), L: await pid(pool, 'KAN-LR-250'), D: await pid(pool, 'KAN-DR-250') };
}

test('checkout creates pending_payment order with ship_* copied, bundle line 105000 and children at 0, history, cart emptied', async () => {
  await withApi(async ({ app, pool }) => {
    const { userId, cookie, addressId, L, D } = await setup(pool);
    await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, D], qty: 1 });
    const res = await req(app, cookie, 'POST', '/checkout', { address_id: addressId, customer_note: 'leave at door' });
    assert.equal(res.statusCode, 201, res.body);
    const o = res.json();
    assert.match(o.order_no, /^KAN-\d{8}-0001$/);
    assert.equal(o.status, 'pending_payment');
    assert.equal(o.ship_name, 'Somchai');
    assert.equal(o.ship_postal_code, '10110');
    assert.equal(o.customer_note, 'leave at door');
    assert.equal(o.subtotal_satang, 105000);
    assert.equal(o.total_satang, 105000 + o.shipping_satang);
    assert.equal(o.items.length, 1);
    assert.equal(o.items[0].unit_price_satang, 105000);
    assert.deepEqual(Object.fromEntries(o.items[0].picks.map((p) => [p.product_id, p.qty])), { [L]: 2, [D]: 1 });
    assert.deepEqual(o.payments, []);
    assert.equal(o.history.length, 1);
    assert.equal(o.history[0].from_status, null);
    assert.equal(o.history[0].to_status, 'pending_payment');

    const { rows } = await pool.query('select unit_price_satang, line_total_satang, parent_item_id from order_items order by id');
    assert.deepEqual(rows.map((r) => [r.unit_price_satang, r.line_total_satang, r.parent_item_id == null]),
      [[105000, 105000, true], [0, 0, false], [0, 0, false]]);
    assert.equal((await req(app, cookie, 'GET', '/cart')).json().items.length, 0);
    assert.equal((await pool.query('select count(*)::int n from orders where user_id = $1', [userId])).rows[0].n, 1);
  });
});

test('checkout re-prices', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, addressId, L } = await setup(pool);
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
    await pool.query('update products set price_satang = 42000 where id = $1', [L]);
    const res = await req(app, cookie, 'POST', '/checkout', { address_id: addressId });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().items[0].unit_price_satang, 42000);
    assert.equal(res.json().subtotal_satang, 42000);
  });
});

test('empty cart → 422 cart_empty', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, addressId } = await setup(pool);
    const res = await req(app, cookie, 'POST', '/checkout', { address_id: addressId });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().error.code, 'cart_empty');
  });
});

test('bag count over stock → 422 out_of_stock; inactive → 422 product_inactive', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, addressId, L, D } = await setup(pool, { stock: 2 });
    await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, D], qty: 1 });
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 }); // L bags: 2 + 1 = 3 > 2
    let res = await req(app, cookie, 'POST', '/checkout', { address_id: addressId });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().error.code, 'out_of_stock');
    await pool.query('update products set stock_qty = 50');
    await pool.query('update products set is_active = false where id = $1', [D]);
    res = await req(app, cookie, 'POST', '/checkout', { address_id: addressId });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().error.code, 'product_inactive');
    assert.equal((await pool.query('select count(*)::int n from orders')).rows[0].n, 0);
  });
});

test("another user's address_id → 404", async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, L } = await setup(pool);
    const other = await loginAs(pool, { lineUserId: 'U-other' });
    const otherAddr = await addAddress(pool, other.userId);
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
    const res = await req(app, cookie, 'POST', '/checkout', { address_id: otherAddr });
    assert.equal(res.statusCode, 404);
  });
});

test('concurrent checkout creates one order', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, addressId, L } = await setup(pool);
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
    const rs = await Promise.all([1, 2].map(() => req(app, cookie, 'POST', '/checkout', { address_id: addressId })));
    assert.deepEqual(rs.map((r) => r.statusCode).sort(), [201, 422]);
    assert.equal(rs.find((r) => r.statusCode === 422).json().error.code, 'cart_empty');
    assert.equal((await pool.query('select count(*)::int n from orders')).rows[0].n, 1);
  });
});

test('order_no format and per-day sequence', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, addressId, L } = await setup(pool);
    const nos = [];
    for (let i = 0; i < 2; i++) {
      await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
      nos.push((await req(app, cookie, 'POST', '/checkout', { address_id: addressId })).json().order_no);
    }
    assert.match(nos[0], /^KAN-\d{8}-0001$/);
    assert.equal(nos[1], nos[0].replace('-0001', '-0002'));
    assert.equal(await nextOrderNo(pool, new Date('2031-12-03T17:30:00Z')), 'KAN-20311204-0001');
    assert.equal(await nextOrderNo(pool, new Date('2031-12-04T16:59:00Z')), 'KAN-20311204-0002');
  });
});

test('order_no date comes from app.deps.now', async () => {
  const fixed = new Date('2026-12-03T17:30:00Z');
  await withApi(async ({ app, pool }) => {
    const { cookie, addressId, L } = await setup(pool);
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
    const res = await req(app, cookie, 'POST', '/checkout', { address_id: addressId });
    assert.equal(res.json().order_no, 'KAN-20261204-0001');
  }, { now: () => fixed });
});
