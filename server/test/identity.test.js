import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTestDb } from './helpers/testDb.js';

const addUser = async (c, line = 'U1') =>
  (await c.query(
    `insert into users (line_user_id, display_name) values ($1, 'Test') returning id`,
    [line],
  )).rows[0].id;

const addAddress = (c, userId, { postal = '50000', isDefault = false, sub = 'ตำบล', dist = 'อำเภอ', prov = 'จังหวัด' } = {}) =>
  c.query(
    `insert into addresses (user_id, recipient_name, phone, line1, subdistrict, district, province, postal_code, is_default)
     values ($1, 'R', '0812345678', '1 Main St', $2, $3, $4, $5, $6)`,
    [userId, sub, dist, prov, postal, isDefault],
  );

const addSession = (c, userId, hash = 'aa') =>
  c.query(
    `insert into sessions (user_id, token_hash, expires_at)
     values ($1, decode($2, 'hex'), now() + interval '1 day')`,
    [userId, hash],
  );

test('duplicate line_user_id rejected', () =>
  withTestDb(async (c) => {
    await addUser(c, 'U1');
    await assert.rejects(addUser(c, 'U1'), { code: '23505' });
  }));

test('role must be customer or admin', () =>
  withTestDb(async (c) => {
    await assert.rejects(
      c.query(`insert into users (line_user_id, display_name, role) values ('U1', 'T', 'owner')`),
      { code: '23514' },
    );
  }));

test('second default address for same user rejected', () =>
  withTestDb(async (c) => {
    const u1 = await addUser(c, 'U1');
    const u2 = await addUser(c, 'U2');
    await addAddress(c, u1, { isDefault: true });
    await assert.rejects(addAddress(c, u1, { isDefault: true }), { code: '23505' });
    await addAddress(c, u2, { isDefault: true });
  }));

test('postal_code must be 5 digits', () =>
  withTestDb(async (c) => {
    const u = await addUser(c);
    await assert.rejects(addAddress(c, u, { postal: '1234' }), { code: '23514' });
    await assert.rejects(addAddress(c, u, { postal: '1234a' }), { code: '23514' });
  }));

test('thai text round-trips', () =>
  withTestDb(async (c) => {
    const u = await addUser(c);
    await addAddress(c, u, { sub: 'ช้างคลาน', dist: 'เมืองเชียงใหม่', prov: 'เชียงใหม่' });
    const { rows } = await c.query('select subdistrict, district, province from addresses');
    assert.deepEqual(rows[0], { subdistrict: 'ช้างคลาน', district: 'เมืองเชียงใหม่', province: 'เชียงใหม่' });
  }));

test('updated_at moves on update', () =>
  withTestDb(async (c) => {
    const u = await addUser(c);
    await new Promise((r) => setTimeout(r, 10));
    await c.query(`update users set display_name = 'x' where id = $1`, [u]);
    const { rows } = await c.query('select updated_at > created_at as moved from users where id = $1', [u]);
    assert.equal(rows[0].moved, true);
  }));

test('deleting user cascades sessions and addresses', () =>
  withTestDb(async (c) => {
    const u = await addUser(c);
    await addSession(c, u);
    await addAddress(c, u);
    await c.query('delete from users where id = $1', [u]);
    const s = await c.query('select count(*)::int n from sessions');
    const a = await c.query('select count(*)::int n from addresses');
    assert.equal(s.rows[0].n, 0);
    assert.equal(a.rows[0].n, 0);
  }));

test('session token_hash unique', () =>
  withTestDb(async (c) => {
    const u = await addUser(c);
    await addSession(c, u, 'abcd');
    await assert.rejects(addSession(c, u, 'abcd'), { code: '23505' });
  }));
