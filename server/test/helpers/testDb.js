import crypto from 'node:crypto';
import pg from 'pg';
import { migrate } from '../../db/migrate.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://kan:kan@localhost:5434/postgres';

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
  let failed = false;
  let failure;
  try {
    await admin.query(`create database ${name}`);
    const url = urlFor(name);
    client = new pg.Client({ connectionString: url });
    await client.connect();
    if (migrations) await migrate(client);
    if (seed) {
      const { seed: runSeed } = await import('../../db/seed.js');
      await runSeed(client);
    }
    await fn(client, { url });
  } catch (err) {
    failed = true;
    failure = err;
  } finally {
    try {
      if (client) await client.end().catch(() => {});
      await admin.query(`drop database if exists ${name} with (force)`);
    } catch (dropErr) {
      if (!failed) {
        failed = true;
        failure = dropErr;
      }
    } finally {
      await admin.end();
    }
  }
  if (failed) throw failure;
}
