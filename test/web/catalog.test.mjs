import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog, FALLBACK_CATALOG, pickNames, catalogFromApi } from '../../src/web/catalog.js';
import { ApiError } from '../../src/web/api.js';

const bundle = { slug: '3-pack', price_satang: 105000, pick_count: 3 };

test('maps API products by slug', async () => {
  const api = async (path) => (path === '/products'
    ? [
      { id: 7, slug: 'light-roast', name: 'Light Roast', price_satang: 39000, in_stock: false },
      { id: 8, slug: 'dark-roast', name: 'Dark Roast', price_satang: 40000, in_stock: true },
    ]
    : bundle);
  const c = await loadCatalog(api);
  assert.equal(c.live, true);
  assert.deepEqual(c.products['light-roast'], { id: 7, name: 'Light Roast', price_satang: 39000, in_stock: false });
  assert.equal(c.products['dark-roast'].price_satang, 40000);
  assert.deepEqual(c.bundle, bundle);
});

test('accepts a wrapped products response', () => {
  const c = catalogFromApi({ products: [{ id: 1, slug: 'a', name: 'A', price_satang: 1, in_stock: true }] }, bundle);
  assert.equal(c.products.a.id, 1);
});

test('falls back when API fails', async () => {
  const api = async () => { throw new ApiError(0, 'network'); };
  assert.deepEqual(await loadCatalog(api), FALLBACK_CATALOG);
  assert.equal(FALLBACK_CATALOG.live, false);
});

test('pickNames', () => {
  assert.equal(pickNames(['light-roast', 'medium-roast', 'dark-roast'], FALLBACK_CATALOG), 'Light · Medium · Dark');
});

test('fallback result is a fresh copy', async () => {
  const api = async () => { throw new ApiError(0, 'network'); };
  const a = await loadCatalog(api);
  a.products['light-roast'].price_satang = 1;
  const b = await loadCatalog(api);
  assert.equal(b.products['light-roast'].price_satang, 39000);
  assert.equal(FALLBACK_CATALOG.products['light-roast'].price_satang, 39000);
});

test('bundle 404 keeps the live catalog with bundle null', async () => {
  const api = async (path) => {
    if (path === '/products') return [{ id: 7, slug: 'light-roast', name: 'Light Roast', price_satang: 39000, in_stock: true }];
    throw new ApiError(404, 'not_found');
  };
  const c = await loadCatalog(api);
  assert.equal(c.live, true);
  assert.equal(c.bundle, null);
  assert.equal(c.products['light-roast'].id, 7);
});
