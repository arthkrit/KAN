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

// Filled in by a later task (Omise charges).

export function fakeOmise() {
  return { calls: [] };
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
