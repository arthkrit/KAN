import pg from 'pg';
import { withTestDb } from '../helpers/testDb.js';
import { loadConfig } from '../../src/config.js';
import { buildApp } from '../../src/app.js';
import { createSession } from '../../src/http/auth.js';

export const ORIGIN = 'http://localhost:5179';

export function testConfig(overrides = {}) {
  const base = loadConfig({
    DATABASE_URL: 'postgres://unused',
    APP_ORIGIN: ORIGIN,
    API_BASE_URL: 'http://localhost:3000',
    LINE_CHANNEL_ID: 'test-channel',
    LINE_CHANNEL_SECRET: 'test-channel-secret',
    OMISE_PUBLIC_KEY: 'pkey_test_harness',
    OMISE_SECRET_KEY: 'skey_test_harness',
  });
  return Object.freeze({ ...base, ...overrides });
}

// Same interface as src/clients/line.js. verifyIdToken fails unless the nonce matches
// the one given to the latest authorizeUrl call.
export function fakeLine({ profile = { sub: 'U-test', name: 'Test' } } = {}) {
  const fake = {
    calls: [],
    profile,
    lastNonce: null,
    authorizeUrl(state, nonce) {
      fake.calls.push({ fn: 'authorizeUrl', state, nonce });
      fake.lastNonce = nonce;
      const q = new URLSearchParams({ state, nonce, scope: 'openid profile email', client_id: 'test-channel' });
      return `https://access.line.me/oauth2/v2.1/authorize?${q}`;
    },
    async exchangeCode(code) {
      fake.calls.push({ fn: 'exchangeCode', code });
      return { id_token: `fake-id-token:${code}` };
    },
    async verifyIdToken(idToken, nonce) {
      fake.calls.push({ fn: 'verifyIdToken', idToken, nonce });
      if (nonce !== fake.lastNonce) throw new Error('nonce mismatch');
      return { ...fake.profile };
    },
  };
  return fake;
}

export async function loginAs(pool, { lineUserId = 'U-test', role = 'customer', displayName = 'Test' } = {}) {
  const { rows } = await pool.query(
    `insert into users (line_user_id, display_name, role, last_login_at) values ($1, $2, $3, now())
     on conflict (line_user_id) do update set display_name = excluded.display_name, role = excluded.role
     returning id::int as id`,
    [lineUserId, displayName, role],
  );
  const userId = rows[0].id;
  const token = await createSession(pool, userId, { ttlDays: 30 });
  return { userId, cookie: `kan_session=${token}` };
}

// Same interface as src/clients/omise.js. Charges live in memory, keyed by id (chrg_test_N);
// every method returns a copy, like a JSON response would.
export function fakeOmise() {
  let seq = 0;
  const charges = new Map();
  const copy = (c) => JSON.parse(JSON.stringify(c));
  function create(fields) {
    const id = `chrg_test_${++seq}`;
    const charge = {
      object: 'charge', id, currency: 'thb', status: 'pending', paid: false,
      failure_code: null, failure_message: null, authorize_uri: null, ...fields(id),
    };
    charges.set(id, charge);
    return copy(charge);
  }
  const fake = {
    calls: [],
    charges,
    async createPromptPayCharge({ amount, orderNo, expiresAt }) {
      fake.calls.push({ fn: 'createPromptPayCharge', amount, orderNo, expiresAt });
      return create((id) => ({
        amount,
        metadata: { order_no: orderNo },
        expires_at: expiresAt ?? new Date(Date.now() + 86400000).toISOString(),
        source: { type: 'promptpay', scannable_code: { image: { download_uri: `https://omise.test/qr/${id}.svg` } } },
      }));
    },
    async createCardCharge({ amount, token, orderNo, returnUri }) {
      fake.calls.push({ fn: 'createCardCharge', amount, token, orderNo, returnUri });
      return create((id) => ({
        amount,
        metadata: { order_no: orderNo },
        return_uri: returnUri,
        ...(token === 'tokn_success' ? { status: 'successful', paid: true }
          : token === 'tokn_fail' ? { status: 'failed', failure_code: 'insufficient_fund', failure_message: 'insufficient funds' }
            : { authorize_uri: `https://omise.test/3ds/${id}` }),
      }));
    },
    // Simulate a state change at Omise; `patch` can also alter e.g. amount.
    setStatus(id, status, patch = {}) {
      const charge = charges.get(id);
      if (!charge) throw new Error(`fakeOmise: no charge ${id}`);
      Object.assign(charge, { status, paid: status === 'successful' }, patch);
    },
    async getCharge(id) {
      fake.calls.push({ fn: 'getCharge', id });
      const charge = charges.get(id);
      if (!charge) throw Object.assign(new Error(`Omise request failed: 404 (${id})`), { status: 404 });
      return copy(charge);
    },
  };
  return fake;
}

const addressSql = `insert into addresses (user_id, recipient_name, phone, line1, subdistrict, district, province, postal_code, is_default)
  values ($1,'Somchai','0812345678','1 Main Rd','Sub','Dist','Bangkok','10110', true) returning id::int as id`;

// Logged-in user with a fresh pending_payment order for `qty` bags of KAN-LR-250 (all stock set to `stock`).
export async function placeOrder(app, pool, { stock = 50, qty = 2, lineUserId = 'U-test' } = {}) {
  const { userId, cookie } = await loginAs(pool, { lineUserId });
  await pool.query('update products set stock_qty = $1', [stock]);
  const addressId = (await pool.query(addressSql, [userId])).rows[0].id;
  const productId = (await pool.query("select id::int as id from products where sku = 'KAN-LR-250'")).rows[0].id;
  const headers = { cookie, origin: ORIGIN };
  let res = await app.inject({ method: 'POST', url: '/cart/items', headers, payload: { product_id: productId, qty } });
  if (res.statusCode !== 200 && res.statusCode !== 201) throw new Error(`add to cart: ${res.body}`);
  res = await app.inject({ method: 'POST', url: '/checkout', headers, payload: { address_id: addressId } });
  if (res.statusCode !== 201) throw new Error(`checkout: ${res.body}`);
  const order = res.json();
  const orderId = (await pool.query('select id::int as id from orders where order_no = $1', [order.order_no])).rows[0].id;
  return { userId, cookie, productId, orderId, orderNo: order.order_no, total: order.total_satang };
}

export async function withApi(fn, { seed = true, config: overrides, line, omise, now, plugins } = {}) {
  await withTestDb(
    async (_client, { url }) => {
      const pool = new pg.Pool({ connectionString: url });
      const config = testConfig({ databaseUrl: url, ...overrides });
      const l = line ?? fakeLine();
      const o = omise ?? fakeOmise();
      const app = await buildApp({ config, db: pool, line: l, omise: o, ...(now ? { now } : {}), ...(plugins ? { plugins } : {}) });
      try {
        await fn({ app, pool, line: l, omise: o, config });
      } finally {
        await app.close();
        await pool.end();
      }
    },
    { seed },
  );
}
