import pg from 'pg';
import { withTestDb } from '../helpers/testDb.js';
import { loadConfig } from '../../src/config.js';
import { buildApp } from '../../src/app.js';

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

// Filled in by later tasks (LINE login, Omise charges).
export function fakeLine() {
  return { calls: [] };
}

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
