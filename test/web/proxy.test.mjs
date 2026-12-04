import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proxy } from '../../src/web/proxy.js';

function fakeFetch(respond) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return respond ? respond(url, init) : new Response('ok');
  };
  fn.calls = calls;
  return fn;
}

test('strips /api and keeps query', async () => {
  const f = fakeFetch();
  await proxy(new Request('http://kan.pages.dev/api/orders?x=1'), 'https://api.test', f);
  assert.equal(String(f.calls[0].url), 'https://api.test/orders?x=1');
});

test('forwards method, body, cookie, origin', async () => {
  const f = fakeFetch();
  await proxy(new Request('https://kan.pages.dev/api/orders', {
    method: 'POST',
    body: '{"a":1}',
    headers: { cookie: 'kan_session=t', origin: 'https://kan.pages.dev', 'content-type': 'application/json' },
  }), 'https://api.test', f);
  const { init } = f.calls[0];
  assert.equal(init.method, 'POST');
  assert.equal(Buffer.from(init.body).toString(), '{"a":1}');
  const h = new Headers(init.headers);
  assert.equal(h.get('cookie'), 'kan_session=t');
  assert.equal(h.get('origin'), 'https://kan.pages.dev');
  assert.equal(h.get('host'), null);
});

test('sets x-forwarded-*', async () => {
  const f = fakeFetch();
  await proxy(new Request('https://kan.pages.dev/api/me', { headers: { 'cf-connecting-ip': '203.0.113.9' } }), 'https://api.test', f);
  const h = new Headers(f.calls[0].init.headers);
  assert.equal(h.get('x-forwarded-for'), '203.0.113.9');
  assert.equal(h.get('x-forwarded-host'), 'kan.pages.dev');
  assert.equal(h.get('x-forwarded-proto'), 'https');
});

test('does not follow redirects', async () => {
  const loc = 'https://access.line.me/oauth2/v2.1/authorize?x=1';
  const f = fakeFetch(() => new Response(null, { status: 302, headers: { location: loc } }));
  const res = await proxy(new Request('https://kan.pages.dev/api/auth/line'), 'https://api.test', f);
  assert.equal(f.calls[0].init.redirect, 'manual');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), loc);
});

test('keeps two set-cookie headers', async () => {
  const f = fakeFetch(() => {
    const h = new Headers();
    h.append('set-cookie', 'a=1');
    h.append('set-cookie', 'b=2');
    return new Response('x', { headers: h });
  });
  const res = await proxy(new Request('https://kan.pages.dev/api/me'), 'https://api.test', f);
  if (typeof res.headers.getSetCookie === 'function') {
    assert.deepEqual(res.headers.getSetCookie(), ['a=1', 'b=2']);
  }
});

test('502 when upstream throws', async () => {
  const f = async () => { throw new Error('down'); };
  const res = await proxy(new Request('https://kan.pages.dev/api/me'), 'https://api.test', f);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, 'upstream_unavailable');
});

test('drops hop-by-hop request headers', async () => {
  const f = fakeFetch();
  const req = new Request('https://kan.pages.dev/api/me', { headers: { connection: 'keep-alive', 'keep-alive': 'timeout=5', te: 'trailers', upgrade: 'x', 'proxy-connection': 'keep-alive', 'x-keep': '1' } });
  await proxy(req, 'https://api.test', f);
  const h = new Headers(f.calls[0].init.headers);
  for (const n of ['connection', 'keep-alive', 'te', 'upgrade', 'proxy-connection', 'transfer-encoding', 'expect', 'trailer']) assert.equal(h.get(n), null, n);
  assert.equal(h.get('x-keep'), '1');
});

test('only strips the /api path segment', async () => {
  const f = fakeFetch();
  await proxy(new Request('https://kan.pages.dev/apixyz'), 'https://api.test', f);
  assert.equal(String(f.calls[0].url), 'https://api.test/apixyz');
});

test('502 when apiOrigin is missing', async () => {
  const f = fakeFetch();
  const res = await proxy(new Request('https://kan.pages.dev/api/me'), undefined, f);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, 'upstream_unavailable');
  assert.equal(f.calls.length, 0);
});
