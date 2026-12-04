import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../worker/index.mjs';

function envWith(calls) {
  return {
    API_ORIGIN: 'https://api.example.com',
    ASSETS: { fetch: async (req) => { calls.push(new URL(req.url).pathname); return new Response('asset'); } },
  };
}

test('worker: /api/* is proxied to API_ORIGIN with the prefix stripped', async () => {
  const seen = [];
  const res = await handle(new Request('https://kan.example.workers.dev/api/me?x=1'), envWith([]),
    async (url) => { seen.push(String(url)); return new Response('api'); });
  assert.equal(await res.text(), 'api');
  assert.equal(seen[0], 'https://api.example.com/me?x=1');
});

test('worker: /orders/<no> is served the orders page', async () => {
  const calls = [];
  await handle(new Request('https://kan.example.workers.dev/orders/KAN-20261204-0001'), envWith(calls));
  assert.deepEqual(calls, ['/orders']);
});

test('worker: other paths go to static assets unchanged', async () => {
  const calls = [];
  await handle(new Request('https://kan.example.workers.dev/checkout?order=KAN-1'), envWith(calls));
  await handle(new Request('https://kan.example.workers.dev/apiary'), envWith(calls));
  assert.deepEqual(calls, ['/checkout', '/apiary']);
});
