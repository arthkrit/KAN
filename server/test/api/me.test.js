import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, loginAs, ORIGIN } from './harness.js';

test('GET /me without cookie -> 401 unauthenticated', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/me' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, 'unauthenticated');
  });
});

test('GET /me with unknown token -> 401', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/me', headers: { cookie: 'kan_session=nope' } });
    assert.equal(res.statusCode, 401);
  });
});

test('expired session -> 401', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    await pool.query("update sessions set expires_at = now() - interval '1 minute'");
    const res = await app.inject({ method: 'GET', url: '/me', headers: { cookie } });
    assert.equal(res.statusCode, 401);
  });
});

test('revoked session -> 401', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    await pool.query('update sessions set revoked_at = now()');
    const res = await app.inject({ method: 'GET', url: '/me', headers: { cookie } });
    assert.equal(res.statusCode, 401);
  });
});

test('GET /me returns profile', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie, userId } = await loginAs(pool, { displayName: 'Somchai' });
    const res = await app.inject({ method: 'GET', url: '/me', headers: { cookie } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      id: userId, display_name: 'Somchai', picture_url: null, email: null, phone: null, role: 'customer',
    });
  });
});

test('PATCH /me phone: valid ok, invalid 400', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const headers = { cookie, origin: ORIGIN };
    const ok = await app.inject({ method: 'PATCH', url: '/me', headers, payload: { phone: '0812345678' } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().phone, '0812345678');
    const bad = await app.inject({ method: 'PATCH', url: '/me', headers, payload: { phone: '12345' } });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'invalid_request');
    const { rows } = await pool.query('select phone from users');
    assert.equal(rows[0].phone, '0812345678');
  });
});

test('PATCH /me requires auth and origin', async () => {
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool);
    const noAuth = await app.inject({ method: 'PATCH', url: '/me', headers: { origin: ORIGIN }, payload: { phone: '0812345678' } });
    assert.equal(noAuth.statusCode, 401);
    const noOrigin = await app.inject({ method: 'PATCH', url: '/me', headers: { cookie }, payload: { phone: '0812345678' } });
    assert.equal(noOrigin.statusCode, 403);
  });
});
