import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createOmiseClient } from '../../src/clients/omise.js';
import { testConfig } from '../api/harness.js';

async function stub(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const { status = 200, json = {} } = handler(req);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { requests, base, close: () => new Promise((r) => server.close(r)) };
}

const charge = { object: 'charge', id: 'chrg_test_x', status: 'pending', amount: 12345 };

test('basic auth header', async () => {
  const s = await stub(() => ({ json: charge }));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: s.base });
    assert.deepEqual(await omise.getCharge('chrg_test_x'), charge);
    const r = s.requests[0];
    assert.equal(r.method, 'GET');
    assert.equal(r.url, '/charges/chrg_test_x');
    assert.equal(r.headers.authorization, `Basic ${Buffer.from('skey_test_harness:').toString('base64')}`);
  } finally {
    await s.close();
  }
});

test('form fields for promptpay and card', async () => {
  const s = await stub(() => ({ json: charge }));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: s.base });
    assert.deepEqual(await omise.createPromptPayCharge({ amount: 12345, orderNo: 'KAN-20261203-0001' }), charge);
    await omise.createCardCharge({
      amount: 500, token: 'tokn_test_1', orderNo: 'KAN-20261203-0002', returnUri: 'http://localhost:3000/payments/omise/return?order_no=KAN-20261203-0002',
    });
    const [pp, card] = s.requests;
    for (const r of [pp, card]) {
      assert.equal(r.method, 'POST');
      assert.equal(r.url, '/charges');
      assert.match(r.headers['content-type'], /application\/x-www-form-urlencoded/);
      assert.match(r.headers.authorization, /^Basic /);
    }
    assert.deepEqual(Object.fromEntries(new URLSearchParams(pp.body)), {
      amount: '12345', currency: 'thb', 'source[type]': 'promptpay', 'metadata[order_no]': 'KAN-20261203-0001',
    });
    assert.deepEqual(Object.fromEntries(new URLSearchParams(card.body)), {
      amount: '500', currency: 'thb', card: 'tokn_test_1',
      return_uri: 'http://localhost:3000/payments/omise/return?order_no=KAN-20261203-0002',
      'metadata[order_no]': 'KAN-20261203-0002',
    });
  } finally {
    await s.close();
  }
});

test('charge ids are path-encoded', async () => {
  const s = await stub(() => ({ json: charge }));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: s.base });
    await omise.getCharge('chrg/../x');
    assert.equal(s.requests[0].url, '/charges/chrg%2F..%2Fx');
  } finally {
    await s.close();
  }
});

test('non-2xx throws', async () => {
  const s = await stub(() => ({ status: 404, json: { object: 'error', code: 'not_found' } }));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: s.base });
    await assert.rejects(() => omise.getCharge('chrg_missing'), /404/);
    await assert.rejects(() => omise.createPromptPayCharge({ amount: 1, orderNo: 'x' }), /404/);
    await assert.rejects(() => omise.createCardCharge({ amount: 1, token: 't', orderNo: 'x', returnUri: 'u' }), /404/);
  } finally {
    await s.close();
  }
});

test('timeout throws', async () => {
  const server = http.createServer(() => {}); // never answers
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: `http://127.0.0.1:${server.address().port}`, timeoutMs: 100 });
    await assert.rejects(() => omise.getCharge('chrg_slow'), (err) => err.name === 'TimeoutError' || err.name === 'AbortError');
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('non-2xx error carries the HTTP status', async () => {
  const s = await stub(() => ({ status: 404, json: { object: 'error' } }));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: s.base });
    await assert.rejects(() => omise.getCharge('chrg_x'), (err) => err.status === 404);
  } finally {
    await s.close();
  }
});

test('promptpay expiresAt is sent as expires_at', async () => {
  const s = await stub(() => ({ json: charge }));
  try {
    const omise = createOmiseClient(testConfig(), fetch, { apiBase: s.base });
    await omise.createPromptPayCharge({ amount: 100, orderNo: 'KAN-20261203-0003', expiresAt: '2026-12-03T10:30:00.000Z' });
    assert.equal(new URLSearchParams(s.requests[0].body).get('expires_at'), '2026-12-03T10:30:00.000Z');
  } finally {
    await s.close();
  }
});
