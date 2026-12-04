import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../src/config.js';

const REQUIRED = {
  DATABASE_URL: 'postgres://x',
  LINE_CHANNEL_ID: 'cid',
  LINE_CHANNEL_SECRET: 'csecret',
  OMISE_PUBLIC_KEY: 'pkey_test_1',
  OMISE_SECRET_KEY: 'skey_test_1',
};

test('loadConfig lists every missing var', () => {
  assert.throws(
    () => loadConfig({}),
    { message: 'missing env: DATABASE_URL, LINE_CHANNEL_ID, LINE_CHANNEL_SECRET, OMISE_PUBLIC_KEY, OMISE_SECRET_KEY' },
  );
  assert.throws(() => loadConfig({ ...REQUIRED, OMISE_SECRET_KEY: '' }), { message: 'missing env: OMISE_SECRET_KEY' });
});

test('defaults applied', () => {
  const c = loadConfig(REQUIRED);
  assert.equal(c.databaseUrl, 'postgres://x');
  assert.equal(c.port, 3000);
  assert.equal(c.appOrigin, 'http://localhost:5179');
  assert.equal(c.apiBaseUrl, 'http://localhost:3000');
  assert.equal(c.cookieSecure, false);
  assert.equal(c.sessionTtlDays, 30);
  assert.equal(c.shippingFeeSatang, 5000);
  assert.equal(c.freeShippingMinSatang, 100000);
  assert.equal(c.orderPaymentTtlMin, 30);
  assert.deepEqual(c.adminLineUserIds, []);
  assert.ok(Object.isFrozen(c));
});

test('overrides parsed', () => {
  const c = loadConfig({ ...REQUIRED, PORT: '8080', COOKIE_SECURE: 'true', SHIPPING_FEE_SATANG: '0' });
  assert.equal(c.port, 8080);
  assert.equal(c.cookieSecure, true);
  assert.equal(c.shippingFeeSatang, 0);
});

test('ADMIN_LINE_USER_IDS splits on commas and trims', () => {
  const c = loadConfig({ ...REQUIRED, ADMIN_LINE_USER_IDS: ' Uaaa , Ubbb,,Uccc ' });
  assert.deepEqual(c.adminLineUserIds, ['Uaaa', 'Ubbb', 'Uccc']);
});

test('LINE_CALLBACK_URL defaults from API_BASE_URL', () => {
  assert.equal(
    loadConfig({ ...REQUIRED, API_BASE_URL: 'https://api.example.com' }).lineCallbackUrl,
    'https://api.example.com/auth/line/callback',
  );
  assert.equal(loadConfig({ ...REQUIRED, LINE_CALLBACK_URL: 'https://x/cb' }).lineCallbackUrl, 'https://x/cb');
});

test('APP_ORIGIN trailing slashes are stripped', () => {
  assert.equal(loadConfig({ ...REQUIRED, APP_ORIGIN: 'https://kan.example/' }).appOrigin, 'https://kan.example');
  assert.equal(loadConfig({ ...REQUIRED, APP_ORIGIN: 'https://kan.example//' }).appOrigin, 'https://kan.example');
});

test('TRUST_PROXY defaults to false and parses true', () => {
  assert.equal(loadConfig(REQUIRED).trustProxy, false);
  assert.equal(loadConfig({ ...REQUIRED, TRUST_PROXY: 'true' }).trustProxy, true);
  assert.equal(loadConfig({ ...REQUIRED, TRUST_PROXY: 'false' }).trustProxy, false);
});
