import test from 'node:test';
import assert from 'node:assert/strict';
import { createCart, CART_KEY, MAX_QTY } from '../../src/web/cart.js';

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

test('constants', () => {
  assert.equal(CART_KEY, 'kan_cart_v1');
  assert.equal(MAX_QTY, 99);
});

test('adds and merges product lines', () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('light-roast');
  cart.addProduct('light-roast', 2);
  assert.deepEqual(cart.lines(), [{ kind: 'product', slug: 'light-roast', qty: 3 }]);
});

test('bundles merge only on identical picks', () => {
  const cart = createCart(fakeStorage());
  cart.addBundle('3-pack', ['light-roast', 'dark-roast', 'light-roast']);
  cart.addBundle('3-pack', ['light-roast', 'dark-roast', 'light-roast']);
  assert.equal(cart.lines().length, 1);
  assert.equal(cart.lines()[0].qty, 2);
  cart.addBundle('3-pack', ['dark-roast', 'light-roast', 'light-roast']);
  assert.equal(cart.lines().length, 2);
  assert.deepEqual(cart.lines()[1], { kind: 'bundle', bundle: '3-pack', picks: ['dark-roast', 'light-roast', 'light-roast'], qty: 1 });
});

test('count sums line qty, bundle counts 1', () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('a', 2);
  cart.addBundle('3-pack', ['a', 'b', 'c']);
  assert.equal(cart.count(), 3);
});

test('qty clamps to 1..99', () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('a');
  cart.setQty(0, 500);
  assert.equal(cart.lines()[0].qty, 99);
  cart.addProduct('a', 5);
  assert.equal(cart.lines()[0].qty, 99);
  cart.setQty(0, 1.9);
  assert.equal(cart.lines()[0].qty, 1);
});

test('setQty 0 and remove delete the line', () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('a');
  cart.addProduct('b');
  cart.setQty(0, 0);
  assert.deepEqual(cart.lines().map((l) => l.slug), ['b']);
  cart.remove(0);
  assert.deepEqual(cart.lines(), []);
});

test('persists under kan_cart_v1', () => {
  const st = fakeStorage();
  const a = createCart(st);
  a.addProduct('a', 2);
  a.addBundle('3-pack', ['a', 'b', 'c']);
  assert.ok(st.getItem('kan_cart_v1'));
  assert.deepEqual(createCart(st).lines(), a.lines());
});

test('corrupt storage is an empty cart', () => {
  for (const bad of ['{oops', '{"lines":[{"kind":"x"}]}']) {
    const st = fakeStorage();
    st.setItem(CART_KEY, bad);
    assert.deepEqual(createCart(st).lines(), []);
  }
});

test('malformed lines are dropped, valid kept', () => {
  const st = fakeStorage();
  st.setItem(CART_KEY, JSON.stringify({ lines: [
    { kind: 'product', slug: 'a', qty: 2 }, { kind: 'product', slug: 'b', qty: 0 }, { kind: 'bundle', bundle: 'x', picks: 'no', qty: 1 },
  ] }));
  assert.deepEqual(createCart(st).lines(), [{ kind: 'product', slug: 'a', qty: 2 }]);
});

test('onChange fires on every mutation and unsubscribe stops it', () => {
  const cart = createCart(fakeStorage());
  let n = 0;
  const off = cart.onChange(() => { n++; });
  cart.addProduct('a');
  cart.addBundle('3-pack', ['a', 'b', 'c']);
  cart.setQty(0, 4);
  cart.remove(1);
  cart.clear();
  assert.equal(n, 5);
  off();
  cart.addProduct('a');
  assert.equal(n, 5);
});

test('reload re-reads storage and fires onChange', () => {
  const st = fakeStorage();
  const a = createCart(st);
  const b = createCart(st);
  let n = 0;
  b.onChange(() => { n++; });
  a.addProduct('a');
  assert.deepEqual(b.lines(), []);
  b.reload();
  assert.equal(n, 1);
  assert.equal(b.count(), 1);
});

test('clear empties', () => {
  const cart = createCart(fakeStorage());
  cart.addProduct('a');
  cart.clear();
  assert.deepEqual(cart.lines(), []);
  assert.equal(cart.count(), 0);
});
