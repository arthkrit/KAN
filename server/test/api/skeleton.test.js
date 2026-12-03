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

import { AppError } from '../../src/http/errors.js';

async function throwaway(app) {
  app.get('/t/app-error', async () => { throw new AppError(422, 'bundle_incomplete', 'x'); });
  app.post('/t/schema', {
    schema: { body: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } } },
  }, async () => ({ ok: true }));
  app.get('/t/boom', async () => { throw new Error('secret detail'); });
  app.get('/t/upstream', async () => {
    const e = new Error('upstream detail');
    e.statusCode = 400;
    throw e;
  });
}

test('error handler: AppError → its status/code/message', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/t/app-error' });
    assert.equal(res.statusCode, 422);
    assert.deepEqual(res.json(), { error: { code: 'bundle_incomplete', message: 'x' } });
  }, { plugins: [throwaway] });
});

test('error handler: schema validation failure → 400 invalid_request', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'POST', url: '/t/schema', headers: { origin: ORIGIN }, payload: { n: 'abc' } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'invalid_request');
  }, { plugins: [throwaway] });
});

test('error handler: unexpected Error → 500 without leaking detail', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/t/boom' });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error.code, 'internal_error');
    assert.ok(!res.body.includes('secret detail'));
    assert.ok(!/\bat\s.+\(.+\)/.test(res.body));
  }, { plugins: [throwaway] });
});

test('error handler: non-Fastify error with statusCode 400 → 500 without echo', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({ method: 'GET', url: '/t/upstream' });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error.code, 'internal_error');
    assert.ok(!res.body.includes('upstream detail'));
  }, { plugins: [throwaway] });
});

test('error handler: malformed JSON body (Fastify error) → 400 invalid_request', async () => {
  await withApi(async ({ app }) => {
    const res = await app.inject({
      method: 'POST', url: '/t/schema',
      headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: '{bad',
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'invalid_request');
  }, { plugins: [throwaway] });
});
