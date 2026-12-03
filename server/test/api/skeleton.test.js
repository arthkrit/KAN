import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, ORIGIN } from './harness.js';

test('GET /health → 200 {ok:true}', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
  });
});

test('GET /config returns public settings', async () => {
  await withApi(async ({ app, config }) => {
    const res = await app.inject({ method: 'GET', url: '/config' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      omise_public_key: config.omisePublicKey,
      shipping_fee_satang: 5000,
      free_shipping_min_satang: 100000,
    });
  });
});

test('unknown route → 404 not_found error body', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'not_found');
    assert.equal(typeof res.json().error.message, 'string');
  });
});

test('POST without Origin → 403 forbidden', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'POST', url: '/anything' });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, 'forbidden');
    const wrong = await app.inject({ method: 'POST', url: '/anything', headers: { origin: 'http://evil.example' } });
    assert.equal(wrong.statusCode, 403);
  });
});

test('POST with correct Origin passes the hook', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'POST', url: '/anything', headers: { origin: ORIGIN } });
    assert.equal(res.statusCode, 404);
  });
});

test('POST /webhooks/x without Origin is not blocked by the hook (404, not 403)', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'POST', url: '/webhooks/x' });
    assert.equal(res.statusCode, 404);
  });
});

test('CORS preflight from appOrigin allows credentials', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/health',
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST' },
    });
    assert.equal(res.statusCode, 204);
    assert.equal(res.headers['access-control-allow-origin'], ORIGIN);
    assert.equal(res.headers['access-control-allow-credentials'], 'true');
  });
});

test('buildApp decorates deps', async () => {
  await withApi(async ({ app, pool, line, omise, config }) => {
    assert.equal(app.deps.db, pool);
    assert.equal(app.deps.line, line);
    assert.equal(app.deps.omise, omise);
    assert.equal(app.deps.config, config);
    assert.ok(app.deps.now() instanceof Date);
  });
});
