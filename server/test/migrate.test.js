import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { migrate } from '../db/migrate.js';
import { withTestDb } from './helpers/testDb.js';

const exists = async (c, t) =>
  (await c.query('select to_regclass($1) as r', [`public.${t}`])).rows[0].r !== null;

// Runs fn with an empty migrations dir (containing 001_a, 002_b) and a bare database.
async function withEnv(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kan-mig-'));
  try {
    await writeFile(path.join(dir, '001_a.sql'), 'create table a(id int)');
    await writeFile(path.join(dir, '002_b.sql'), 'create table b(id int)');
    await withTestDb((c) => fn(c, dir), { migrations: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('applies files in order and records them', () =>
  withEnv(async (c, dir) => {
    assert.deepEqual(await migrate(c, dir), ['001_a.sql', '002_b.sql']);
    assert.ok(await exists(c, 'a'));
    assert.ok(await exists(c, 'b'));
    const rows = (await c.query('select filename from schema_migrations order by filename')).rows;
    assert.deepEqual(rows.map((r) => r.filename), ['001_a.sql', '002_b.sql']);
  }));

test('second run applies nothing', () =>
  withEnv(async (c, dir) => {
    await migrate(c, dir);
    assert.deepEqual(await migrate(c, dir), []);
  }));

test('only new file applied', () =>
  withEnv(async (c, dir) => {
    await migrate(c, dir);
    await writeFile(path.join(dir, '003_c.sql'), 'create table c(id int)');
    assert.deepEqual(await migrate(c, dir), ['003_c.sql']);
    assert.ok(await exists(c, 'c'));
  }));

test('failed file rolls back and is not recorded', () =>
  withEnv(async (c, dir) => {
    await migrate(c, dir);
    await writeFile(path.join(dir, '004_bad.sql'), 'create table d(id int); select 1/0;');
    await assert.rejects(migrate(c, dir));
    assert.equal(await exists(c, 'd'), false);
    const rec = await c.query("select 1 from schema_migrations where filename = '004_bad.sql'");
    assert.equal(rec.rowCount, 0);
  }));

test('failing migration error names the file', () =>
  withEnv(async (c, dir) => {
    await migrate(c, dir);
    await writeFile(path.join(dir, '005_bad.sql'), 'select 1/0;');
    await assert.rejects(migrate(c, dir), (err) => {
      assert.ok(err.message.includes('005_bad.sql'), err.message);
      assert.equal(err.code, '22012');
      return true;
    });
  }));
