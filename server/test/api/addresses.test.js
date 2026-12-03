import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, ORIGIN } from './harness.js';

const addr = (over = {}) => ({
  recipient_name: 'Somchai', phone: '0812345678', line1: '1 Main Rd',
  subdistrict: 'Sub', district: 'Dist', province: 'Prov', postal_code: '10110', ...over,
});

async function create(app, cookie, over) {
  const res = await app.inject({ method: 'POST', url: '/me/addresses', headers: { cookie, origin: ORIGIN }, payload: addr(over) });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
}
const list = async (app, cookie) =>
  (await app.inject({ method: 'GET', url: '/me/addresses', headers: { cookie } })).json();

test('first address becomes default', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const a = await create(app, cookie);
    assert.equal(a.is_default, true);
    assert.equal(typeof a.id, 'number');
    assert.equal('user_id' in a, false);
  });
});

test('setting is_default on second moves default', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const a = await create(app, cookie);
    const b = await create(app, cookie, { is_default: true });
    assert.equal(b.is_default, true);
    const rows = await list(app, cookie);
    assert.equal(rows.filter((r) => r.is_default).length, 1);
    assert.equal(rows[0].id, b.id);
    assert.equal(rows[1].id, a.id);
    const c = await create(app, cookie);
    assert.equal(c.is_default, false);
  });
});

test('PATCH is_default true on non-default swaps in one request', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const a = await create(app, cookie);
    const b = await create(app, cookie);
    const res = await app.inject({ method: 'PATCH', url: `/me/addresses/${b.id}`, headers: { cookie, origin: ORIGIN }, payload: { is_default: true, line1: '2 New Rd' } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().is_default, true);
    assert.equal(res.json().line1, '2 New Rd');
    const rows = await list(app, cookie);
    assert.deepEqual(rows.map((r) => [r.id, r.is_default]), [[b.id, true], [a.id, false]]);
  });
});

test('deleting default promotes newest remaining', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const a = await create(app, cookie);
    const b = await create(app, cookie);
    const c = await create(app, cookie);
    const del = await app.inject({ method: 'DELETE', url: `/me/addresses/${a.id}`, headers: { cookie, origin: ORIGIN } });
    assert.equal(del.statusCode, 204);
    const rows = await list(app, cookie);
    assert.deepEqual(rows.map((r) => [r.id, r.is_default]), [[c.id, true], [b.id, false]]);
    // deleting a non-default leaves default alone
    await app.inject({ method: 'DELETE', url: `/me/addresses/${b.id}`, headers: { cookie, origin: ORIGIN } });
    assert.deepEqual((await list(app, cookie)).map((r) => [r.id, r.is_default]), [[c.id, true]]);
  });
});

test('bad postal_code and unknown props -> 400', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const headers = { cookie, origin: ORIGIN };
    for (const payload of [addr({ postal_code: '1011' }), addr({ postal_code: 'abcde' }), addr({ extra: 1 }), { line1: 'x' }]) {
      const res = await app.inject({ method: 'POST', url: '/me/addresses', headers, payload });
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error.code, 'invalid_request');
    }
    const a = await create(app, cookie);
    const res = await app.inject({ method: 'PATCH', url: `/me/addresses/${a.id}`, headers, payload: { postal_code: '12' } });
    assert.equal(res.statusCode, 400);
  });
});

test("another user's address: list excludes it, PATCH/DELETE -> 404", async () => {
  await withApi(async ({ app, pool }) => {
    const u1 = await loginAs(pool, { lineUserId: 'U1' });
    const u2 = await loginAs(pool, { lineUserId: 'U2' });
    const a = await create(app, u1.cookie);
    assert.deepEqual(await list(app, u2.cookie), []);
    const headers = { cookie: u2.cookie, origin: ORIGIN };
    const patch = await app.inject({ method: 'PATCH', url: `/me/addresses/${a.id}`, headers, payload: { line1: 'hack' } });
    assert.equal(patch.statusCode, 404);
    assert.equal(patch.json().error.code, 'not_found');
    const del = await app.inject({ method: 'DELETE', url: `/me/addresses/${a.id}`, headers });
    assert.equal(del.statusCode, 404);
    assert.equal((await list(app, u1.cookie)).length, 1);
  });
});

test('requires auth', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/me/addresses' });
    assert.equal(res.statusCode, 401);
  });
});

test('Thai fields round-trip', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const body = addr({
      recipient_name: 'สมชาย ใจดี', line1: '99/1 ถนนสุขุมวิท', line2: 'อาคาร ก ชั้น 3',
      subdistrict: 'คลองเตย', district: 'คลองเตย', province: 'กรุงเทพมหานคร', postal_code: '10110',
    });
    const created = await create(app, cookie, body);
    const [got] = await list(app, cookie);
    for (const k of Object.keys(body)) assert.equal(got[k], body[k], k);
    assert.equal(got.id, created.id);
  });
});

test('huge address id → 400, not 500', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const big = '99999999999999';
    const h = { cookie, origin: ORIGIN };
    assert.equal((await app.inject({ method: 'PATCH', url: `/me/addresses/${big}`, headers: h, payload: { line1: 'x' } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'DELETE', url: `/me/addresses/${big}`, headers: h })).statusCode, 400);
  });
});
