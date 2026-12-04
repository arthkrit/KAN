import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, ORIGIN } from './harness.js';

const pid = async (pool, sku) => (await pool.query('select id::int as id from products where sku = $1', [sku])).rows[0].id;
const req = (app, cookie, method, url, payload) =>
  app.inject({ method, url, headers: { cookie, ...(method === 'GET' ? {} : { origin: ORIGIN }) }, ...(payload ? { payload } : {}) });

test('requires login', async () => {
  await withApi(async ({ app }) => {
    assert.equal((await app.inject({ method: 'GET', url: '/cart' })).statusCode, 401);
  });
});

test('empty cart → items [], totals 0, shipping 0', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const res = await req(app, cookie, 'GET', '/cart');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { items: [], subtotal_satang: 0, discount_satang: 0, shipping_satang: 0, total_satang: 0, warnings: [] });
  });
});

test('add product twice merges qty', async () => {
  await withApi(async ({ app, pool, config }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
    const res = await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 2 });
    assert.equal(res.statusCode, 201, res.body);
    const cart = res.json();
    assert.equal(cart.items.length, 1);
    assert.equal(cart.items[0].qty, 3);
    assert.equal(cart.items[0].kind, 'product');
    assert.equal(cart.items[0].product_id, L);
    assert.equal(cart.items[0].line_total_satang, 117000);
    assert.equal(cart.shipping_satang, 0); // 117000 >= free shipping min
    assert.ok(config.freeShippingMinSatang <= 117000);
  });
});

test('add 3-pack with picks [L,L,D] → one bundle line, grouped picks', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    const D = await pid(pool, 'KAN-DR-250');
    const res = await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, D], qty: 1 });
    assert.equal(res.statusCode, 201, res.body);
    const { items, subtotal_satang } = res.json();
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'bundle');
    assert.equal(items[0].line_total_satang, 105000);
    assert.equal(subtotal_satang, 105000);
    const picks = Object.fromEntries(items[0].picks.map((p) => [p.product_id, p.qty]));
    assert.deepEqual(picks, { [L]: 2, [D]: 1 });
    // a second identical add is a new line
    const again = (await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, D], qty: 1 })).json();
    assert.equal(again.items.length, 2);
  });
});

test('bundle validation errors', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    const M = await pid(pool, 'KAN-MR-250');
    let res = await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, M], qty: 1 });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().error.code, 'bundle_incomplete');

    const { rows: [{ id: other }] } = await pool.query(
      `insert into products (sku, slug, name, roast_level, weight_g, price_satang) values ('X-1','x-1','X','light',250,100) returning id::int as id`);
    res = await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, M, other], qty: 1 });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().error.code, 'bundle_option_not_allowed');

    await pool.query(`update products set is_active = false where id = $1`, [M]);
    res = await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, M, L], qty: 1 });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().error.code, 'product_inactive');
    res = await req(app, cookie, 'POST', '/cart/items', { product_id: M, qty: 1 });
    assert.equal(res.json().error.code, 'product_inactive');

    // no-duplicates bundle
    await pool.query(`update bundles set allow_duplicates = false`);
    res = await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, L], qty: 1 });
    assert.equal(res.json().error.code, 'bundle_option_not_allowed');

    res = await req(app, cookie, 'POST', '/cart/items', { bundle_slug: 'nope', picks: [L, L, L], qty: 1 });
    assert.equal(res.statusCode, 404);
    res = await req(app, cookie, 'POST', '/cart/items', { qty: 1 });
    assert.equal(res.statusCode, 400);
    res = await req(app, cookie, 'POST', '/cart/items', { product_id: L, bundle_slug: '3-pack', picks: [L], qty: 1 });
    assert.equal(res.statusCode, 400);
    res = await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 0 });
    assert.equal(res.statusCode, 400);
  });
});

test('PATCH qty; child line id → 404', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    const D = await pid(pool, 'KAN-DR-250');
    const cart = (await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, D], qty: 1 })).json();
    const lineId = cart.items[0].id;
    let res = await req(app, cookie, 'PATCH', `/cart/items/${lineId}`, { qty: 2 });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().items[0].qty, 2);
    assert.equal(res.json().items[0].line_total_satang, 210000);

    const { rows } = await pool.query('select id::int as id from cart_items where parent_item_id is not null');
    assert.equal(rows.length, 2);
    res = await req(app, cookie, 'PATCH', `/cart/items/${rows[0].id}`, { qty: 5 });
    assert.equal(res.statusCode, 404);
    res = await req(app, cookie, 'DELETE', `/cart/items/${rows[0].id}`);
    assert.equal(res.statusCode, 404);
  });
});

test('DELETE bundle line removes children', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    const cart = (await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, L], qty: 1 })).json();
    const res = await req(app, cookie, 'DELETE', `/cart/items/${cart.items[0].id}`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().items, []);
    assert.equal((await pool.query('select count(*)::int as n from cart_items')).rows[0].n, 0);
  });
});

test("another user's line → 404", async () => {
  await withApi(async ({ app, pool }) => {
    const a = await loginAs(pool, { lineUserId: 'U-a' });
    const b = await loginAs(pool, { lineUserId: 'U-b' });
    const L = await pid(pool, 'KAN-LR-250');
    const cart = (await req(app, a.cookie, 'POST', '/cart/items', { product_id: L, qty: 1 })).json();
    const lineId = cart.items[0].id;
    assert.equal((await req(app, b.cookie, 'PATCH', `/cart/items/${lineId}`, { qty: 2 })).statusCode, 404);
    assert.equal((await req(app, b.cookie, 'DELETE', `/cart/items/${lineId}`)).statusCode, 404);
    assert.equal((await req(app, a.cookie, 'GET', '/cart')).json().items[0].qty, 1);
    assert.deepEqual((await req(app, b.cookie, 'GET', '/cart')).json().items, []);
  });
});

test('DELETE /cart empties', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    await req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 });
    await req(app, cookie, 'POST', '/cart/items', { bundle_slug: '3-pack', picks: [L, L, L], qty: 1 });
    const res = await req(app, cookie, 'DELETE', '/cart');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().items.length, 0);
    assert.equal((await pool.query('select count(*)::int as n from cart_items')).rows[0].n, 0);
  });
});

test('concurrent adds of the same product merge into one line', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const L = await pid(pool, 'KAN-LR-250');
    const rs = await Promise.all([1, 2, 3, 4].map(() => req(app, cookie, 'POST', '/cart/items', { product_id: L, qty: 1 })));
    assert.ok(rs.every((r) => r.statusCode === 201));
    const cart = (await req(app, cookie, 'GET', '/cart')).json();
    assert.equal(cart.items.length, 1);
    assert.equal(cart.items[0].qty, 4);
  });
});
