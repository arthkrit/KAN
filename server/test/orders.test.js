import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTestDb } from './helpers/testDb.js';

const mkUser = async (c, line) =>
  (await c.query(`insert into users (line_user_id, display_name) values ($1, 'T') returning id`, [line])).rows[0].id;
const pid = async (c, sku) => (await c.query(`select id from products where sku = $1`, [sku])).rows[0].id;
const bid = async (c) => (await c.query(`select id from bundles where slug = '3-pack'`)).rows[0].id;

let seq = 0;
const insertOrder = async (c, o = {}) => {
  const v = {
    order_no: `KAN-20261203-${String(++seq).padStart(4, '0')}`,
    user_id: null,
    status: 'pending_payment',
    subtotal_satang: 105000,
    shipping_satang: 5000,
    total_satang: 110000,
    ...o,
  };
  return (
    await c.query(
      `insert into orders (order_no, user_id, status, subtotal_satang, shipping_satang, total_satang,
         ship_name, ship_phone, ship_line1, ship_subdistrict, ship_district, ship_province, ship_postal_code)
       values ($1, $2, $3, $4, $5, $6, 'สมชาย ใจดี', '0812345678', '99/1 ถนนสุขุมวิท', 'คลองเตย', 'คลองเตย', 'กรุงเทพมหานคร', '10110')
       returning id`,
      [v.order_no, v.user_id, v.status, v.subtotal_satang, v.shipping_satang, v.total_satang],
    )
  ).rows[0].id;
};
const oitem = (c, { order, parent = null, product = null, bundle = null, unit = 0, qty = 1, total = unit * qty }) =>
  c.query(
    `insert into order_items (order_id, parent_item_id, product_id, bundle_id, name_snapshot, unit_price_satang, qty, line_total_satang)
     values ($1, $2, $3, $4, 'x', $5, $6, $7) returning id`,
    [order, parent, product, bundle, unit, qty, total],
  );
const pay = (c, { order, provider = 'promptpay', ref = 'ch_1', amount = 110000 }) =>
  c.query(`insert into payments (order_id, provider, provider_ref, amount_satang) values ($1, $2, $3, $4)`, [
    order, provider, ref, amount,
  ]);

test('total must equal subtotal - discount + shipping', () =>
  withTestDb(async (c) => {
    const u = await mkUser(c, 'U1');
    await insertOrder(c, { user_id: u });
    await assert.rejects(insertOrder(c, { user_id: u, total_satang: 100000 }), { code: '23514' });
  }));

test('unknown status rejected', () =>
  withTestDb(async (c) => {
    const u = await mkUser(c, 'U1');
    await assert.rejects(insertOrder(c, { user_id: u, status: 'lost' }), { code: '23514' });
  }));

test('order_no unique', () =>
  withTestDb(async (c) => {
    const u = await mkUser(c, 'U1');
    await insertOrder(c, { user_id: u, order_no: 'KAN-X' });
    await assert.rejects(insertOrder(c, { user_id: u, order_no: 'KAN-X' }), { code: '23505' });
  }));

test('line_total must equal unit_price * qty; 3-pack with free children ok', () =>
  withTestDb(async (c) => {
    const o = await insertOrder(c, { user_id: await mkUser(c, 'U1') });
    const p = await pid(c, 'KAN-LR-250');
    await assert.rejects(oitem(c, { order: o, product: p, unit: 39000, qty: 2, total: 39000 }), { code: '23514' });
    const parent = (await oitem(c, { order: o, bundle: await bid(c), unit: 105000, qty: 1 })).rows[0].id;
    await oitem(c, { order: o, parent, product: p, unit: 0, qty: 1 });
    await oitem(c, { order: o, parent, product: await pid(c, 'KAN-MR-250'), unit: 0, qty: 1 });
    await oitem(c, { order: o, parent, product: await pid(c, 'KAN-DR-250'), unit: 0, qty: 1 });
    const { rows } = await c.query(`select count(*)::int as n from order_items where order_id = $1`, [o]);
    assert.equal(rows[0].n, 4);
  }, { seed: true }));

test('child cannot point to a parent in another order', () =>
  withTestDb(async (c) => {
    const u = await mkUser(c, 'U1');
    const a = await insertOrder(c, { user_id: u });
    const b = await insertOrder(c, { user_id: u });
    const parent = (await oitem(c, { order: a, bundle: await bid(c), unit: 105000 })).rows[0].id;
    await assert.rejects(oitem(c, { order: b, parent, product: await pid(c, 'KAN-LR-250') }), { code: '23503' });
  }, { seed: true }));

test('payment (provider, provider_ref) unique', () =>
  withTestDb(async (c) => {
    const o = await insertOrder(c, { user_id: await mkUser(c, 'U1') });
    await pay(c, { order: o });
    await assert.rejects(pay(c, { order: o }), { code: '23505' });
    await pay(c, { order: o, provider: 'card' });
  }));

test('payment amount must be > 0', () =>
  withTestDb(async (c) => {
    const o = await insertOrder(c, { user_id: await mkUser(c, 'U1') });
    await assert.rejects(pay(c, { order: o, amount: 0 }), { code: '23514' });
  }));

test('user with orders cannot be deleted; user with address/session/cart can', () =>
  withTestDb(async (c) => {
    const u1 = await mkUser(c, 'U1');
    await insertOrder(c, { user_id: u1 });
    await assert.rejects(c.query(`delete from users where id = $1`, [u1]), { code: '23503' });

    const u2 = await mkUser(c, 'U2');
    await c.query(
      `insert into addresses (user_id, recipient_name, phone, line1, subdistrict, district, province, postal_code)
       values ($1, 'A', '0812345678', '1', 's', 'd', 'p', '10110')`, [u2]);
    await c.query(
      `insert into sessions (user_id, token_hash, expires_at) values ($1, '\\x01', now() + interval '1 day')`, [u2]);
    const cart = (await c.query(`insert into carts (user_id) values ($1) returning id`, [u2])).rows[0].id;
    await c.query(`insert into cart_items (cart_id, product_id, qty) values ($1, $2, 1)`, [cart, await pid(c, 'KAN-LR-250')]);
    await c.query(`delete from users where id = $1`, [u2]);
    const { rows } = await c.query(`select count(*)::int as n from users where id = $1`, [u2]);
    assert.equal(rows[0].n, 0);
  }, { seed: true }));

test('product referenced by an order item cannot be deleted', () =>
  withTestDb(async (c) => {
    const o = await insertOrder(c, { user_id: await mkUser(c, 'U1') });
    const p = await pid(c, 'KAN-LR-250');
    await oitem(c, { order: o, product: p, unit: 39000 });
    await assert.rejects(c.query(`delete from products where id = $1`, [p]), { code: '23503' });
  }, { seed: true }));

test('updated_at moves on order status update', () =>
  withTestDb(async (c) => {
    const o = await insertOrder(c, { user_id: await mkUser(c, 'U1') });
    await new Promise((r) => setTimeout(r, 10));
    await c.query(`update orders set status = 'paid' where id = $1`, [o]);
    const { rows } = await c.query(`select updated_at > created_at as moved from orders where id = $1`, [o]);
    assert.equal(rows[0].moved, true);
  }));
