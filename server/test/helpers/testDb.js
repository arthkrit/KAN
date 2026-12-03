import crypto from 'node:crypto';
import pg from 'pg';
import { migrate } from '../../db/migrate.js';

const ADMIN_URL = process.env.TEST_DATAADMIN_URL || 'postgres://kan:kan@localhost:5434/postgres';

function urlFor(dbName) {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  return u.toString();
}

export async function withTestDb(fn, { migrations = true, seed = false } = {}) {
  const name = `kan_test_${crypto.randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  let client;
  try {
    await admin.query(`create database ${name}`);
    client = new pg.Client({ connectionString: urlFor(name) });
    await client.connect();
    if (migrations) await migrate(client);
    if (seed) {
      const { seed: runSeed } = await import('../../db/seed.js');
      await runSeed(client);
    }
    await fn(client);
  } finally {
    if (client) await client.end().catch(() => {});
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  }
}
