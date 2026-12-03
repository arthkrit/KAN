import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTestDb } from './helpers/testDb.js';

const mkUser = async (c, line) =>
  (await c.query(`insert into users (line_user_id, display_name) values ($1, 'T') returning id`, [line])).rows[0].id;
const mkCart = async (c, userId) =>
  (await c.query(`insert into carts (user_id) values ($1) returning id`, [userId])).rows[0].id;
const pid = async (c, sku) => (await c.query(`select id from products where sku = $1`, [sku])).rows[0].id;
const bid = async (c) => (await c.query(`select id from bundles where slug = '3-pack'`)).rows[0].id;
const item = (c, { cart, parent = null, product = null, bundle = null, qty = 1 }) =>
  c.query(
    `insert into cart_items (cart_id, parent_item_id, product_id, bundle_id, qty)
     values ($1, $2, $3, $4, $5) returning id`,
    [cart, parent, product, bundle, qty],
  );

test('one cart per user', () =>
  withTestDb(async (c) => {
    const u = await mkUser(c, 'U1');
    await mkCart(c, u);
    await assert.rejects(mkCart(c, u), { code: '23505' });
  }));

test('top-level line needs exactly one of product/bundle', () =>
  withTestDb(async (c) => {
    const cart = await mkCart(c, await mkUser(c, 'U1'));
    const p = await pid(c, 'KAN-LR-250');
    const b = await bid(c);
    await assert.rejects(item(c, { cart }), { code: '23514' });
    await assert.rejects(item(c, { cart, product: p, bundle: b }), { code: '23514' });
  }, { seed: true }));

test('3-pack stored as bundle line with child picks', () =>
  withTestDb(async (c) => {
    const cart = await mkCart(c, await mkUser(c, 'U1'));
    const parent = (await item(c, { cart, bundle: await bid(c) })).rows[0].id;
    await item(c, { cart, parent, product: await pid(c, 'KAN-LR-250'), qty: 2 });
    await item(c, { cart, parent, product: await pid(c, 'KAN-DR-250'), qty: 1 });
    const { rows } = await c.query(`select count(*)::int as n from cart_items where parent_item_id = $1`, [parent]);
    assert.equal(rows[0].n, 2);
  }, { seed: true }));

test('child line cannot carry bundle_id', () =>
  withTestDb(async (c) => {
    const cart = await mkCart(c, await mkUser(c, 'U1'));
    const b = await bid(c);
    const parent = (await item(c, { cart, bundle: b })).rows[0].id;
    await assert.rejects(item(c, { cart, parent, product: await pid(c, 'KAN-LR-250'), bundle: b }), { code: '23514' });
  }, { seed: true }));

test('child cannot point to a parent in another cart', () =>
  withTestDb(async (c) => {
    const cartA = await mkCart(c, await mkUser(c, 'U1'));
    const cartB = await mkCart(c, await mkUser(c, 'U2'));
    const parent = (await item(c, { cart: cartA, bundle: await bid(c) })).rows[0].id;
    await assert.rejects(
      item(c, { cart: cartB, parent, product: await pid(c, 'KAN-LR-250') }),
      { code: '23503' },
    );
  }, { seed: true }));

test('deleting bundle line deletes its children', () =>
  withTestDb(async (c) => {
    const cart = await mkCart(c, await mkUser(c, 'U1'));
    const parent = (await item(c, { cart, bundle: await bid(c) })).rows[0].id;
    await item(c, { cart, parent, product: await pid(c, 'KAN-LR-250'), qty: 3 });
    await c.query(`delete from cart_items where id = $1`, [parent]);
    const { rows } = await c.query(`select count(*)::int as n from cart_items`);
    assert.equal(rows[0].n, 0);
  }, { seed: true }));

test('qty 0 rejected', () =>
  withTestDb(async (c) => {
    const cart = await mkCart(c, await mkUser(c, 'U1'));
    await assert.rejects(item(c, { cart, product: await pid(c, 'KAN-LR-250'), qty: 0 }), { code: '23514' });
  }, { seed: true }));
