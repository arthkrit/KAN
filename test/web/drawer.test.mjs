import test from 'node:test';
import assert from 'node:assert/strict';
import { drawerRows } from '../../src/web/drawer.js';
import { FALLBACK_CATALOG } from '../../src/web/catalog.js';

const cat = structuredClone(FALLBACK_CATALOG);
cat.products['medium-roast'].price_satang = 39000;

test('product row', () => {
  assert.deepEqual(drawerRows([{ kind: 'product', slug: 'medium-roast', qty: 2 }], cat), [
    { index: 0, title: 'Medium Roast', sub: null, qty: 2, price: '฿780', canDec: true, canInc: true },
  ]);
});

test('bundle row', () => {
  const [r] = drawerRows([{ kind: 'bundle', bundle: '3-pack', picks: ['light-roast', 'medium-roast', 'dark-roast'], qty: 1 }], cat);
  assert.equal(r.title, 'ชุด 3 ถุง');
  assert.equal(r.sub, 'Light · Medium · Dark');
  assert.equal(r.price, '฿1,050');
  assert.equal(r.canDec, false);
  assert.equal(r.canInc, true);
});

test('max qty', () => {
  const [r] = drawerRows([{ kind: 'product', slug: 'light-roast', qty: 99 }], cat);
  assert.equal(r.canInc, false);
  assert.equal(r.canDec, true);
});

test('unknown slug', () => {
  const [r] = drawerRows([{ kind: 'product', slug: 'old-roast', qty: 1 }], cat);
  assert.equal(r.title, 'old-roast');
  assert.equal(r.price, '—');
});

test('bundle price is a dash when the bundle is unavailable', () => {
  const [r] = drawerRows([{ kind: 'bundle', bundle: '3-pack', picks: ['light-roast', 'medium-roast', 'dark-roast'], qty: 1 }], { ...cat, bundle: null });
  assert.equal(r.price, '—');
});
