import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveStatic, createDevServer } = require('../../src/dev.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-dev-'));
for (const f of ['index.html', 'checkout.html', 'orders.html', 'assets/a.js']) {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), f);
}

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const close = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });

test('resolveStatic', () => {
  const rel = (p) => { const r = resolveStatic(root, p); return r && path.relative(root, r).split(path.sep).join('/'); };
  assert.equal(rel('/'), 'index.html');
  assert.equal(rel('/checkout'), 'checkout.html');
  assert.equal(rel('/orders'), 'orders.html');
  assert.equal(rel('/orders/KAN-20261204-0001'), 'orders.html');
  assert.equal(rel('/assets/a.js'), 'assets/a.js');
  assert.equal(rel('/nope'), null);
  assert.equal(rel('/../package.json'), null);
  assert.equal(rel('/%2e%2e/package.json'), null);
  assert.equal(rel('/..%5Cpackage.json'), null);
});

test('dev server proxies /api', async () => {
  const upstream = http.createServer((req, res) => {
    res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/']);
    res.end(req.url);
  });
  const up = await listen(upstream);
  const dev = createDevServer({ root, apiOrigin: `http://127.0.0.1:${up}` });
  const dp = await listen(dev);
  try {
    const res = await fetch(`http://127.0.0.1:${dp}/api/me`);
    assert.equal(await res.text(), '/me');
    assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
    const page = await fetch(`http://127.0.0.1:${dp}/orders/x`);
    assert.equal(await page.text(), 'orders.html');
    assert.equal((await fetch(`http://127.0.0.1:${dp}/nope`)).status, 404);
  } finally {
    await close(dev);
    await close(upstream);
  }
});

test('dev server decodes gzip upstream', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/plain' });
    res.end(zlib.gzipSync('hello gzip'));
  });
  const up = await listen(upstream);
  const dev = createDevServer({ root, apiOrigin: `http://127.0.0.1:${up}` });
  const dp = await listen(dev);
  try {
    const r = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: dp, path: '/api/z', headers: { 'accept-encoding': 'gzip' } }, (res) => {
        let b = ''; res.setEncoding('utf8');
        res.on('data', (c) => (b += c));
        res.on('end', () => resolve({ headers: res.headers, body: b }));
      }).on('error', reject);
    });
    assert.equal(r.body, 'hello gzip');
    assert.equal(r.headers['content-encoding'], undefined);
  } finally {
    await close(dev);
    await close(upstream);
  }
});
