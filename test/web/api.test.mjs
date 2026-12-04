import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi, ApiError, loginUrl, errorText } from '../../src/web/api.js';

function fakeFetch(respond) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return respond(url, init); };
  fn.calls = calls;
  return fn;
}
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

test('prefixes /api and sends JSON', async () => {
  const f = fakeFetch(() => json(200, { ok: 1 }));
  const res = await createApi(f)('/cart/items', { method: 'POST', body: { a: 1 } });
  assert.deepEqual(res, { ok: 1 });
  const { url, init } = f.calls[0];
  assert.equal(url, '/api/cart/items');
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.headers['content-type'], 'application/json');
  assert.equal(init.body, '{"a":1}');
});

test('GET has no body or content-type', async () => {
  const f = fakeFetch(() => json(200, {}));
  await createApi(f)('/orders');
  const { init } = f.calls[0];
  assert.equal(init.method, 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.headers?.['content-type'], undefined);
});

test('204 resolves null', async () => {
  const f = fakeFetch(() => new Response(null, { status: 204 }));
  assert.equal(await createApi(f)('/x', { method: 'DELETE' }), null);
});

test('error body becomes ApiError', async () => {
  const f = fakeFetch(() => json(409, { error: { code: 'order_not_payable', message: 'x' } }));
  await assert.rejects(createApi(f)('/x'), (e) => e instanceof ApiError && e.status === 409 && e.code === 'order_not_payable' && e.message === 'x');
});

test('non-JSON error', async () => {
  const f = fakeFetch(() => new Response('boom', { status: 500 }));
  await assert.rejects(createApi(f)('/x'), (e) => e instanceof ApiError && e.status === 500 && e.code === 'http_500');
});

test('502 keeps upstream_unavailable', async () => {
  const f = fakeFetch(() => json(502, { error: { code: 'upstream_unavailable' } }));
  await assert.rejects(createApi(f)('/x'), (e) => e.status === 502 && e.code === 'upstream_unavailable');
});

test('fetch throws -> network', async () => {
  const f = fakeFetch(() => { throw new TypeError('failed'); });
  await assert.rejects(createApi(f)('/x'), (e) => e instanceof ApiError && e.status === 0 && e.code === 'network');
});

test('loginUrl encodes', () => {
  assert.equal(loginUrl('/checkout?order=KAN-20261204-0001'), '/api/auth/line/login?redirect=%2Fcheckout%3Forder%3DKAN-20261204-0001');
});

test('errorText maps codes', () => {
  assert.equal(errorText(new ApiError(422, 'out_of_stock')), 'สินค้าบางรายการหมด');
  assert.equal(errorText(new ApiError(400, 'cart_empty')), 'ตะกร้ายังว่าง');
  assert.equal(errorText(new ApiError(400, 'product_inactive')), 'สินค้าบางรายการไม่มีจำหน่ายแล้ว');
  assert.equal(errorText(new ApiError(400, 'bundle_incomplete')), 'เลือกรสให้ครบ 3 ถุงก่อน');
  assert.equal(errorText(new ApiError(400, 'qty_too_large')), 'จำนวนมากเกินไป');
  assert.equal(errorText(new ApiError(409, 'order_not_payable')), 'คำสั่งซื้อนี้ชำระเงินไม่ได้แล้ว');
  assert.equal(errorText(new ApiError(409, 'payment_window_closing')), 'ใกล้หมดเวลาชำระ กรุณาสั่งซื้อใหม่');
  assert.equal(errorText(new ApiError(401, 'unauthenticated')), 'กรุณาเข้าสู่ระบบ');
  assert.equal(errorText(new ApiError(0, 'network')), 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง');
  assert.equal(errorText(new ApiError(502, 'upstream_unavailable')), 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง');
  assert.equal(errorText(new ApiError(500, 'zzz')), 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง');
  assert.equal(errorText(new Error('plain')), 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง');
});
