import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, placeOrder, ORIGIN } from './harness.js';
import { lazyExpirePlugin } from '../../src/jobs/lazyExpire.js';

function clock(start = 0) {
  const c = { t: start, now: () => c.t };
  return c;
}

test('lazyExpire: first request runs the job, then at most once per interval', async () => {
  const c = clock(1_000_000);
  let runs = 0;
  const plugin = lazyExpirePlugin({ run: async () => { runs += 1; }, intervalMs: 60_000, nowMs: c.now });
  await withApi(async ({ app }) => {
    await app.inject({ method: 'GET', url: '/health' });
    await app.inject({ method: 'GET', url: '/health' });
    assert.equal(runs, 1);
    c.t += 59_999;
    await app.inject({ method: 'GET', url: '/products' });
    assert.equal(runs, 1);
    c.t += 1;
    await app.inject({ method: 'GET', url: '/products' });
    assert.equal(runs, 2);
  }, { plugins: [plugin] });
});

test('lazyExpire: a failing job is logged and the request still succeeds', async () => {
  const logged = [];
  const plugin = lazyExpirePlugin({ run: async () => { throw new Error('db down'); }, log: (e) => logged.push(e.message) });
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(logged, ['db down']);
  }, { plugins: [plugin] });
});

test('lazyExpire: requests during a run do not start a second run or wait for it', async () => {
  let release;
  let runs = 0;
  const c = clock(0);
  const plugin = lazyExpirePlugin({
    run: () => { runs += 1; return new Promise((r) => { release = r; }); },
    intervalMs: 0,
    nowMs: c.now,
  });
  await withApi(async ({ app }) => {
    const first = app.inject({ method: 'GET', url: '/health' });
    await new Promise((r) => setTimeout(r, 20));
    const second = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(second.statusCode, 200);
    assert.equal(runs, 1);
    release();
    assert.equal((await first).statusCode, 200);
  }, { plugins: [plugin] });
});

test('lazyExpire: default job cancels an order past the payment window on the next request', async () => {
  let shift = 0;
  const now = () => new Date(Date.now() + shift);
  const c = clock(0);
  await withApi(async ({ app, pool, config }) => {
    const o = await placeOrder(app, pool);
    const pay = await app.inject({ method: 'POST', url: `/orders/${o.orderNo}/pay`,
      headers: { cookie: o.cookie, origin: ORIGIN }, payload: { method: 'promptpay' } });
    assert.equal(pay.statusCode, 200, pay.body);
    // placeOrder's requests already ran the job once; move past the interval and the payment window.
    c.t += 60_000;
    shift = (config.orderPaymentTtlMin + 1) * 60000;
    const res = await app.inject({ method: 'GET', url: `/orders/${o.orderNo}`, headers: { cookie: o.cookie } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, 'cancelled');
  }, { now, plugins: [lazyExpirePlugin({ nowMs: c.now })] });
});
