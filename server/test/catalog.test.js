import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTestDb } from './helpers/testDb.js';
import { seed } from '../db/seed.js';

const insProduct = (c, { sku = 'X1', slug = 'x1', roast = 'light', price = 100, stock = 0 } = {}) =>
  c.query(
    `insert into products (sku, slug, name, roast_level, weight_g, price_satang, stock_qty)
     values ($1, $2, 'X', $3, 250, $4, $5)`,
    [sku, slug, roast, price, stock],
  );

test('seed creates 3 products at 39000 satang, 250 g', () =>
  withTestDb(async (c) => {
    const { rows } = await c.query('select * from products order by sort_order');
    assert.deepEqual(rows.map((r) => r.name), ['Light Roast', 'Medium Roast', 'Dark Roast']);
    assert.deepEqual(rows.map((r) => r.roast_level), ['light', 'medium', 'dark']);
    assert.deepEqual(rows.map((r) => r.sku), ['KAN-LR-250', 'KAN-MR-250', 'KAN-DR-250']);
    for (const r of rows) {
      assert.equal(r.price_satang, 39000);
      assert.equal(r.weight_g, 250);
    }
  }, { seed: true }));

test('seed creates 3-pack at 105000 with 3 options', () =>
  withTestDb(async (c) => {
    const { rows } = await c.query(
      `select b.price_satang, b.pick_count, count(o.product_id)::int as n
       from bundles b join bundle_options o on o.bundle_id = b.id
       where b.slug = '3-pack' group by b.id`,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].price_satang, 105000);
    assert.equal(rows[0].pick_count, 3);
    assert.equal(rows[0].n, 3);
  }, { seed: true }));

test('seed is idempotent', () =>
  withTestDb(async (c) => {
    await seed(c);
    const n = async (t) => (await c.query(`select count(*)::int as n from ${t}`)).rows[0].n;
    assert.equal(await n('products'), 3);
    assert.equal(await n('bundles'), 1);
    assert.equal(await n('bundle_options'), 3);
  }, { seed: true }));

test('negative price rejected', () =>
  withTestDb(async (c) => {
    await assert.rejects(insProduct(c, { price: -1 }), { code: '23514' });
  }));

test("roast_level 'extra' rejected", () =>
  withTestDb(async (c) => {
    await assert.rejects(insProduct(c, { roast: 'extra' }), { code: '23514' });
  }));

test('stock_qty -1 rejected', () =>
  withTestDb(async (c) => {
    await assert.rejects(insProduct(c, { stock: -1 }), { code: '23514' });
  }));

test('pick_count 1 rejected', () =>
  withTestDb(async (c) => {
    await assert.rejects(
      c.query(`insert into bundles (slug, name, pick_count, price_satang) values ('s', 'S', 1, 100)`),
      { code: '23514' },
    );
  }));

test('product used as bundle option cannot be deleted', () =>
  withTestDb(async (c) => {
    await assert.rejects(c.query(`delete from products where sku = 'KAN-LR-250'`), { code: '23503' });
  }, { seed: true }));

test('seed re-run does not add non-seed products to the 3-pack', () =>
  withTestDb(async (c) => {
    await insProduct(c, { sku: 'EXTRA-1', slug: 'extra-1' });
    await seed(c);
    const { rows } = await c.query(
      `select count(*)::int as n from bundle_options o join bundles b on b.id = o.bundle_id
       where b.slug = '3-pack'`,
    );
    assert.equal(rows[0].n, 3);
  }, { seed: true }));
