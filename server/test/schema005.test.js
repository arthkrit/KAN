import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTestDb } from './helpers/testDb.js';

const mkOrder = async (c) => {
  const u = (await c.query(`insert into users (line_user_id, display_name) values ('U1', 'T') returning id`)).rows[0].id;
  return (
    await c.query(
      `insert into orders (order_no, user_id, subtotal_satang, shipping_satang, total_satang,
         ship_name, ship_phone, ship_line1, ship_subdistrict, ship_district, ship_province, ship_postal_code)
       values ('KAN-20261203-0001', $1, 105000, 5000, 110000, 'a', '0812345678', 'b', 'c', 'd', 'e', '10110')
       returning id, stock_deducted`,
      [u],
    )
  ).rows[0];
};
const mkPayment = (c, order, method) =>
  c.query(
    `insert into payments (order_id, provider, provider_ref, amount_satang, method) values ($1, 'x', $2, 100, $3)`,
    [order, `ref_${method}`, method],
  );

test("payments.method rejects 'cash'", () =>
  withTestDb(async (c) => {
    const o = await mkOrder(c);
    await assert.rejects(mkPayment(c, o.id, 'cash'), { code: '23514' });
  }));

test("payments.method accepts null and 'card'", () =>
  withTestDb(async (c) => {
    const o = await mkOrder(c);
    await mkPayment(c, o.id, null);
    await mkPayment(c, o.id, 'card');
  }));

test('orders.stock_deducted defaults to false', () =>
  withTestDb(async (c) => {
    const o = await mkOrder(c);
    assert.equal(o.stock_deducted, false);
  }));

test('order_counters upsert increments', () =>
  withTestDb(async (c) => {
    const q = `insert into order_counters (day, n) values ('2026-12-03', 1)
               on conflict (day) do update set n = order_counters.n + 1 returning n`;
    assert.equal((await c.query(q)).rows[0].n, 1);
    assert.equal((await c.query(q)).rows[0].n, 2);
  }));

test('withTestDb passes a url that connects to the same database', () =>
  withTestDb(async (c, { url }) => {
    await c.query(`insert into users (line_user_id, display_name) values ('UURL', 'T')`);
    const other = new pg.Client({ connectionString: url });
    await other.connect();
    try {
      const r = await other.query(`select 1 from users where line_user_id = 'UURL'`);
      assert.equal(r.rowCount, 1);
    } finally {
      await other.end();
    }
  }));
