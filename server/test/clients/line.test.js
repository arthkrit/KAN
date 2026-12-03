import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createLineClient } from '../../src/clients/line.js';
import { testConfig } from '../api/harness.js';

async function stub(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const { status = 200, json = {} } = handler(req.url);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { requests, base, close: () => new Promise((r) => server.close(r)) };
}

test('authorizeUrl has the spec params', () => {
  const line = createLineClient(testConfig());
  const u = new URL(line.authorizeUrl('S', 'N'));
  assert.equal(`${u.origin}${u.pathname}`, 'https://access.line.me/oauth2/v2.1/authorize');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('client_id'), 'test-channel');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:3000/auth/line/callback');
  assert.equal(u.searchParams.get('state'), 'S');
  assert.equal(u.searchParams.get('nonce'), 'N');
  assert.equal(u.searchParams.get('scope'), 'openid profile email');
});

test('exchangeCode posts form-encoded grant_type, code, redirect_uri, client_id, client_secret', async () => {
  const s = await stub(() => ({ json: { id_token: 'IDT', access_token: 'x' } }));
  try {
    const line = createLineClient(testConfig(), fetch, { authBase: s.base, apiBase: s.base });
    const out = await line.exchangeCode('CODE1');
    assert.equal(out.id_token, 'IDT');
    const r = s.requests[0];
    assert.equal(r.method, 'POST');
    assert.equal(r.url, '/oauth2/v2.1/token');
    assert.match(r.headers['content-type'], /application\/x-www-form-urlencoded/);
    const p = new URLSearchParams(r.body);
    assert.equal(p.get('grant_type'), 'authorization_code');
    assert.equal(p.get('code'), 'CODE1');
    assert.equal(p.get('redirect_uri'), 'http://localhost:3000/auth/line/callback');
    assert.equal(p.get('client_id'), 'test-channel');
    assert.equal(p.get('client_secret'), 'test-channel-secret');
  } finally {
    await s.close();
  }
});

test('verifyIdToken posts id_token, client_id, nonce', async () => {
  const s = await stub(() => ({ json: { sub: 'U1', name: 'N' } }));
  try {
    const line = createLineClient(testConfig(), fetch, { authBase: s.base, apiBase: s.base });
    const out = await line.verifyIdToken('IDT', 'NONCE');
    assert.deepEqual(out, { sub: 'U1', name: 'N' });
    const r = s.requests[0];
    assert.equal(r.url, '/oauth2/v2.1/verify');
    const p = new URLSearchParams(r.body);
    assert.equal(p.get('id_token'), 'IDT');
    assert.equal(p.get('client_id'), 'test-channel');
    assert.equal(p.get('nonce'), 'NONCE');
  } finally {
    await s.close();
  }
});

test('non-2xx throws', async () => {
  const s = await stub(() => ({ status: 400, json: { error: 'invalid_grant' } }));
  try {
    const line = createLineClient(testConfig(), fetch, { authBase: s.base, apiBase: s.base });
    await assert.rejects(() => line.exchangeCode('x'));
    await assert.rejects(() => line.verifyIdToken('x', 'n'));
  } finally {
    await s.close();
  }
});
