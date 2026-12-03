import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi } from './harness.js';

test('products lists 3 seeded roasts in sort order with price_satang 39000 and no stock_qty field', async () => {
  await withApi(async ({ app, pool }) => {
    const res = await app.inject({ method: 'GET', url: '/products' });
    assert.equal(res.statusCode, 200);
    const list = res.json();
    assert.deepEqual(list.map((p) => p.sku), ['KAN-LR-250', 'KAN-MR-250', 'KAN-DR-250']);
    const { rows } = await pool.query('select sku from products order by sort_order, id');
    assert.deepEqual(list.map((p) => p.sku), rows.map((r) => r.sku));
    for (const p of list) {
      assert.equal(p.price_satang, 39000);
      assert.ok(!('stock_qty' in p));
      assert.deepEqual(
        Object.keys(p).sort(),
        ['description', 'id', 'in_stock', 'name', 'price_satang', 'roast_level', 'sku', 'slug', 'tasting_notes', 'weight_g'],
      );
    }
  });
});

test('inactive product hidden', async () => {
  await withApi(async ({ app, pool }) => {
    await pool.query("update products set is_active = false where sku = 'KAN-MR-250'");
    const res = await app.inject({ method: 'GET', url: '/products' });
    assert.deepEqual(res.json().map((p) => p.sku), ['KAN-LR-250', 'KAN-DR-250']);
  });
});

test('in_stock false when stock_qty 0', async () => {
  await withApi(async ({ app, pool }) => {
    let list = (await app.inject({ method: 'GET', url: '/products' })).json();
    assert.ok(list.every((p) => p.in_stock === false));
    await pool.query("update products set stock_qty = 5 where sku = 'KAN-LR-250'");
    list = (await app.inject({ method: 'GET', url: '/products' })).json();
    assert.equal(list.find((p) => p.sku === 'KAN-LR-250').in_stock, true);
    assert.equal(list.find((p) => p.sku === 'KAN-DR-250').in_stock, false);
  });
});

test('bundles/3-pack returns pick_count 3, allow_duplicates true, price_satang 105000, 3 options', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/bundles/3-pack' });
    assert.equal(res.statusCode, 200);
    const b = res.json();
    assert.equal(b.slug, '3-pack');
    assert.equal(b.pick_count, 3);
    assert.equal(b.allow_duplicates, true);
    assert.equal(b.price_satang, 105000);
    assert.equal(b.options.length, 3);
    assert.deepEqual(b.options.map((o) => o.sku), ['KAN-LR-250', 'KAN-MR-250', 'KAN-DR-250']);
    for (const o of b.options) assert.ok(!('stock_qty' in o));
  });
});

test('unknown bundle → 404 not_found', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/bundles/nope' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'not_found');
  });
});

test('inactive bundle → 404', async () => {
  await withApi(async ({ app, pool }) => {
    await pool.query("update bundles set is_active = false where slug = '3-pack'");
    const res = await app.inject({ method: 'GET', url: '/bundles/3-pack' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'not_found');
  });
});
