import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, ORIGIN } from '../api/harness.js';
import { priceCart, bagCounts } from '../../src/services/pricing.js';

const add = (app, cookie, payload) =>
  app.inject({ method: 'POST', url: '/cart/items', headers: { cookie, origin: ORIGIN }, payload });

test('shipping boundary', async () => {
  await withApi(async ({ app, pool, config }) => {
    const { userId, cookie } = await loginAs(pool);
    const { rows: [{ id }] } = await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`);
    await add(app, cookie, { product_id: id, qty: 1 });
    await pool.query('update products set price_satang = 99999 where id = $1', [id]);
    let c = await priceCart(pool, userId, config);
    assert.equal(c.subtotal_satang, 99999);
    assert.equal(c.shipping_satang, 5000);
    assert.equal(c.total_satang, 104999);
    await pool.query('update products set price_satang = 100000 where id = $1', [id]);
    c = await priceCart(pool, userId, config);
    assert.equal(c.shipping_satang, 0);
    assert.equal(c.total_satang, 100000);
  }, { config: { shippingFeeSatang: 5000, freeShippingMinSatang: 100000 } });
});

test('bagCounts with bundle qty 2 doubles picks', () => {
  const lines = [
    { id: 1, parent_item_id: null, product_id: 10, bundle_id: null, qty: 1 },
    { id: 2, parent_item_id: null, product_id: null, bundle_id: 7, qty: 2 },
    { id: 3, parent_item_id: 2, product_id: 10, bundle_id: null, qty: 2 },
    { id: 4, parent_item_id: 2, product_id: 11, bundle_id: null, qty: 1 },
  ];
  assert.deepEqual([...bagCounts(lines)].sort(), [[10, 5], [11, 2]]);
});

test('inactive product appears with a warning', async () => {
  await withApi(async ({ app, pool, config }) => {
    const { userId, cookie } = await loginAs(pool);
    const { rows: [{ id }] } = await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`);
    await add(app, cookie, { product_id: id, qty: 1 });
    await pool.query('update products set is_active = false where id = $1', [id]);
    const c = await priceCart(pool, userId, config);
    assert.equal(c.items.length, 1);
    assert.ok(c.warnings.some((w) => w.code === 'product_inactive' && w.product_id === id));
    // GET does not fail either
    const res = await app.inject({ method: 'GET', url: '/cart', headers: { cookie } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().warnings.length >= 1, true);
  });
});

test('stock shortfall appears as insufficient_stock warning', async () => {
  await withApi(async ({ app, pool, config }) => {
    const { userId, cookie } = await loginAs(pool);
    const { rows: [{ id }] } = await pool.query(`select id::int as id from products where sku = 'KAN-LR-250'`);
    await pool.query('update products set stock_qty = 2 where id = $1', [id]);
    await add(app, cookie, { product_id: id, qty: 2 });
    assert.equal((await priceCart(pool, userId, config)).warnings.length, 0);
    await add(app, cookie, { product_id: id, qty: 1 });
    const w = (await priceCart(pool, userId, config)).warnings;
    assert.equal(w.length, 1);
    assert.equal(w[0].code, 'insufficient_stock');
  });
});
