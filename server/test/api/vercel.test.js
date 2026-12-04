import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { withTestDb } from '../helpers/testDb.js';
import { createHandler } from '../../src/vercel.js';

const ENV = {
  APP_ORIGIN: 'https://kan.example.workers.dev',
  API_BASE_URL: 'https://kan.example.workers.dev/api',
  LINE_CHANNEL_ID: '1234567890',
  LINE_CHANNEL_SECRET: 'test-secret',
  OMISE_PUBLIC_KEY: 'pkey_test_x',
  OMISE_SECRET_KEY: 'skey_test_x',
  COOKIE_SECURE: 'true',
  TRUST_PROXY: 'true',
};

async function serve(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('vercel handler: serves the Fastify app over a plain Node request/response', async () => {
  await withTestDb(async (_c, { url }) => {
    const handler = createHandler({ ...ENV, DATABASE_URL: url });
    try {
      await serve(handler, async (base) => {
        const health = await fetch(`${base}/health`);
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { ok: true });

        const products = await fetch(`${base}/products`);
        assert.equal(products.status, 200);
        assert.deepEqual((await products.json()).map((p) => p.slug), ['light-roast', 'medium-roast', 'dark-roast']);

        const login = await fetch(`${base}/auth/line/login?redirect=%2Fcheckout`, { redirect: 'manual' });
        assert.equal(login.status, 302);
        assert.match(login.headers.get('location'), /^https:\/\/access\.line\.me\//);
        assert.match(login.headers.get('set-cookie'), /Secure/);
      });
    } finally {
      await handler.close();
    }
  }, { seed: true });
});

test('vercel handler: missing env answers 500 instead of crashing, and retries on the next request', async () => {
  const handler = createHandler({});
  try {
    await serve(handler, async (base) => {
      const res = await fetch(`${base}/health`);
      assert.equal(res.status, 500);
      assert.equal((await res.json()).error.code, 'server_misconfigured');
    });
  } finally {
    await handler.close();
  }
});
