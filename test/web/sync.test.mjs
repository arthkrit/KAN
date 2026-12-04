import test from 'node:test';
import assert from 'node:assert/strict';
import { syncCart, warningsByLine } from '../../src/web/sync.js';
import { ApiError } from '../../src/web/api.js';
import { createCart } from '../../src/web/cart.js';
import { loadCatalog, catalogFromApi } from '../../src/web/catalog.js';

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const catalog = catalogFromApi(
  [
    { slug: 'light-roast', id: 1, name: 'Light Roast', price_satang: 39000, in_stock: true },
    { slug: 'medium-roast', id: 2, name: 'Medium Roast', price_satang: 39000, in_stock: true },
    { slug: 'dark-roast', id: 3, name: 'Dark Roast', price_satang: 39000, in_stock: true },
  ],
  { slug: '3-pack', price_satang: 105000, pick_count: 3 },
);

function fakeApi(handler = () => undefined) {
  const calls = [];
  const api = async (path, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push(opts.body !== undefined ? [method, path, opts.body] : [method, path]);
    const r = handler(method, path, opts.body);
    if (r instanceof Error) throw r;
    return r === undefined ? { items: [], warnings: [] } : r;
  };
  api.calls = calls;
  return api;
}

test('replaces server cart then adds lines in order', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('light-roast', 2);
  cart.addBundle('3-pack', ['light-roast', 'medium-roast', 'dark-roast']);
  const api = fakeApi();
  const { priced, dropped } = await syncCart({ api, cart, catalog });
  assert.deepEqual(api.calls, [
    ['DELETE', '/cart'],
    ['POST', '/cart/items', { product_id: 1, qty: 2 }],
    ['POST', '/cart/items', { bundle_slug: '3-pack', picks: [1, 2, 3], qty: 1 }],
    ['GET', '/cart'],
  ]);
  assert.deepEqual(dropped, []);
  assert.deepEqual(priced, { items: [], warnings: [] });
});

test('unknown slug is dropped locally and reported', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('ghost', 1);
  cart.addProduct('light-roast', 1);
  const api = fakeApi();
  const { dropped } = await syncCart({ api, cart, catalog });
  assert.deepEqual(dropped, [{ kind: 'product', slug: 'ghost', qty: 1 }]);
  assert.deepEqual(cart.lines(), [{ kind: 'product', slug: 'light-roast', qty: 1 }]);
  assert.equal(api.calls.filter((c) => c[0] === 'POST').length, 1);
});

test('unknown pick in a bundle drops the bundle', async () => {
  const cart = createCart(fakeStorage());
  cart.addBundle('3-pack', ['light-roast', 'ghost', 'dark-roast']);
  const api = fakeApi();
  const { dropped } = await syncCart({ api, cart, catalog });
  assert.equal(dropped.length, 1);
  assert.deepEqual(cart.lines(), []);
  assert.equal(api.calls.filter((c) => c[0] === 'POST').length, 0);
});

test('422 line is dropped, others continue', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('light-roast', 1);
  cart.addProduct('medium-roast', 1);
  cart.addProduct('dark-roast', 1);
  const api = fakeApi((m, p, b) => (b && b.product_id === 1 ? new ApiError(422, 'product_inactive') : undefined));
  const { dropped } = await syncCart({ api, cart, catalog });
  assert.deepEqual(dropped.map((l) => l.slug), ['light-roast']);
  assert.deepEqual(cart.lines().map((l) => l.slug), ['medium-roast', 'dark-roast']);
  assert.equal(api.calls.filter((c) => c[0] === 'POST').length, 3);
});

test('several dropped lines are removed by identity, not stale index', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('ghost', 1);
  cart.addProduct('light-roast', 1);
  cart.addProduct('ghost2', 1);
  await syncCart({ api: fakeApi(), cart, catalog });
  assert.deepEqual(cart.lines().map((l) => l.slug), ['light-roast']);
});

test('500 rethrows', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('light-roast', 1);
  const err = new ApiError(500, 'http_500');
  const api = fakeApi((m, p, b) => (b ? err : undefined));
  await assert.rejects(syncCart({ api, cart, catalog }), (e) => e === err);
  assert.equal(cart.lines().length, 1);
});

test('not live catalog throws', async () => {
  const cart = createCart(fakeStorage());
  const fallback = await loadCatalog(async () => { throw new ApiError(0, 'network'); });
  const api = fakeApi();
  await assert.rejects(syncCart({ api, cart, catalog: fallback }), (e) => e.message === 'catalog unavailable');
  assert.equal(api.calls.length, 0);
});

test('warningsByLine maps stock and inactive warnings to lines', () => {
  const priced = {
    items: [
      { id: 10, kind: 'product', product_id: 2, name: 'Medium Roast', qty: 1 },
      { id: 11, kind: 'bundle', name: '3-pack', qty: 1, picks: [
        { product_id: 1, name: 'Light Roast', qty: 1 },
        { product_id: 2, name: 'Medium Roast', qty: 2 },
      ] },
      { id: 12, kind: 'product', product_id: 3, name: 'Dark Roast', qty: 1 },
    ],
    warnings: [
      { code: 'insufficient_stock', item_id: null, product_id: 2, message: 'x' },
      { code: 'product_inactive', item_id: 12, product_id: 3, message: 'y' },
    ],
  };
  const m = warningsByLine(priced);
  assert.deepEqual(m.get(10), ['Medium Roast เหลือไม่พอ']);
  assert.deepEqual(m.get(11), ['Medium Roast เหลือไม่พอ']);
  assert.deepEqual(m.get(12), ['Dark Roast ไม่มีจำหน่ายแล้ว']);
  assert.equal(m.has(99), false);
});

test('warningsByLine: inactive bundle with null product_id uses the bundle name', () => {
  const priced = {
    items: [{ id: 5, kind: 'bundle', name: '3-pack', qty: 1, picks: [] }],
    warnings: [{ code: 'product_inactive', item_id: 5, product_id: null, message: 'z' }],
  };
  assert.deepEqual(warningsByLine(priced).get(5), ['3-pack ไม่มีจำหน่ายแล้ว']);
});

test('non-422 error mid-sync carries the lines dropped so far', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('ghost', 1);
  cart.addProduct('light-roast', 1);
  const err = new ApiError(500, 'http_500');
  const api = fakeApi((m, p, b) => (b ? err : undefined));
  await assert.rejects(syncCart({ api, cart, catalog }), (e) => e === err
    && Array.isArray(e.dropped) && e.dropped.length === 1 && e.dropped[0].slug === 'ghost');
});

test('DELETE /cart failure rejects before any POST and leaves the local cart', async () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('light-roast', 1);
  const err = new ApiError(500, 'http_500');
  const api = fakeApi((m) => (m === 'DELETE' ? err : undefined));
  await assert.rejects(syncCart({ api, cart, catalog }), (e) => e === err);
  assert.equal(api.calls.filter((c) => c[0] === 'POST').length, 0);
  assert.deepEqual(cart.lines(), [{ kind: 'product', slug: 'light-roast', qty: 1 }]);
});

test('bundle with duplicate picks posts repeated ids; stock warning hits the bundle line', async () => {
  const cart = createCart(fakeStorage());
  cart.addBundle('3-pack', ['light-roast', 'light-roast', 'dark-roast']);
  const api = fakeApi();
  await syncCart({ api, cart, catalog });
  assert.deepEqual(api.calls[1], ['POST', '/cart/items', { bundle_slug: '3-pack', picks: [1, 1, 3], qty: 1 }]);
  const priced = {
    items: [{ id: 7, kind: 'bundle', name: '3-pack', qty: 1, picks: [
      { product_id: 1, name: 'Light Roast', qty: 2 },
      { product_id: 3, name: 'Dark Roast', qty: 1 },
    ] }],
    warnings: [{ code: 'insufficient_stock', item_id: null, product_id: 1, message: 'x' }],
  };
  assert.deepEqual(warningsByLine(priced).get(7), ['Light Roast เหลือไม่พอ']);
});

test('bundle line is dropped and reported when catalog.bundle is null', async () => {
  const cart = createCart(fakeStorage());
  cart.addBundle('3-pack', ['light-roast', 'medium-roast', 'dark-roast'], 1);
  cart.addProduct('light-roast', 1);
  const api = fakeApi();
  const { dropped } = await syncCart({ api, cart, catalog: { ...catalog, bundle: null } });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].kind, 'bundle');
  assert.deepEqual(cart.lines().map((l) => l.kind), ['product']);
  assert.equal(api.calls.filter((c) => c[0] === 'POST').length, 1);
});
