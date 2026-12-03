import { requireUser } from '../http/auth.js';
import { AppError } from '../http/errors.js';

const COLS = 'id::int as id, recipient_name, phone, line1, line2, subdistrict, district, province, postal_code, is_default, created_at, updated_at';
const FIELDS = ['recipient_name', 'phone', 'line1', 'line2', 'subdistrict', 'district', 'province', 'postal_code'];

const text = { type: 'string', minLength: 1 };
const fieldProps = {
  recipient_name: text,
  phone: text,
  line1: text,
  line2: { type: ['string', 'null'] },
  subdistrict: text,
  district: text,
  province: text,
  postal_code: { type: 'string', pattern: '^[0-9]{5}$' },
  is_default: { type: 'boolean' },
};

const addressSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    recipient_name: { type: 'string' },
    phone: { type: 'string' },
    line1: { type: 'string' },
    line2: { type: ['string', 'null'] },
    subdistrict: { type: 'string' },
    district: { type: 'string' },
    province: { type: 'string' },
    postal_code: { type: 'string' },
    is_default: { type: 'boolean' },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
  },
};

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
};

async function inTx(db, fn) {
  const client = await db.connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export default async function addressRoutes(app) {
  const { db } = app.deps;

  app.get('/me/addresses', {
    preHandler: requireUser,
    schema: { response: { 200: { type: 'array', items: addressSchema } } },
  }, async (req) => {
    const { rows } = await db.query(
      `select ${COLS} from addresses where user_id = $1 order by is_default desc, id desc`,
      [req.user.id],
    );
    return rows;
  });

  app.post('/me/addresses', {
    preHandler: requireUser,
    schema: {
      body: {
        type: 'object',
        required: ['recipient_name', 'phone', 'line1', 'subdistrict', 'district', 'province', 'postal_code'],
        additionalProperties: false,
        properties: fieldProps,
      },
      response: { 201: addressSchema },
    },
  }, async (req, reply) => {
    const b = req.body;
    const row = await inTx(db, async (c) => {
      // Serialize concurrent writers for this user.
      await c.query('select id from users where id = $1 for update', [req.user.id]);
      const { rows: [{ n }] } = await c.query('select count(*)::int as n from addresses where user_id = $1', [req.user.id]);
      const makeDefault = n === 0 || b.is_default === true;
      if (makeDefault) await c.query('update addresses set is_default = false where user_id = $1 and is_default', [req.user.id]);
      const { rows } = await c.query(
        `insert into addresses (user_id, recipient_name, phone, line1, line2, subdistrict, district, province, postal_code, is_default)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning ${COLS}`,
        [req.user.id, b.recipient_name, b.phone, b.line1, b.line2 ?? null, b.subdistrict, b.district, b.province, b.postal_code, makeDefault],
      );
      return rows[0];
    });
    return reply.code(201).send(row);
  });

  app.patch('/me/addresses/:id', {
    preHandler: requireUser,
    schema: {
      params: idParams,
      body: { type: 'object', additionalProperties: false, properties: fieldProps },
      response: { 200: addressSchema },
    },
  }, async (req) => {
    const b = req.body;
    return inTx(db, async (c) => {
      await c.query('select id from users where id = $1 for update', [req.user.id]);
      const { rows: cur } = await c.query(
        'select is_default from addresses where id = $1 and user_id = $2 for update',
        [req.params.id, req.user.id],
      );
      if (!cur.length) throw new AppError(404, 'not_found', 'Address not found');

      const sets = [];
      const vals = [];
      for (const f of FIELDS) {
        if (f in b) { vals.push(b[f]); sets.push(`${f} = $${vals.length}`); }
      }
      // Only is_default: true is acted on; a user always keeps a default,
      // so false on the current default is a no-op.
      if (b.is_default === true && !cur[0].is_default) {
        await c.query('update addresses set is_default = false where user_id = $1 and is_default', [req.user.id]);
        sets.push('is_default = true');
      }
      if (sets.length) {
        vals.push(req.params.id);
        await c.query(`update addresses set ${sets.join(', ')} where id = $${vals.length}`, vals);
      }
      const { rows } = await c.query(`select ${COLS} from addresses where id = $1`, [req.params.id]);
      return rows[0];
    });
  });

  app.delete('/me/addresses/:id', {
    preHandler: requireUser,
    schema: { params: idParams },
  }, async (req, reply) => {
    await inTx(db, async (c) => {
      await c.query('select id from users where id = $1 for update', [req.user.id]);
      const { rows } = await c.query(
        'delete from addresses where id = $1 and user_id = $2 returning is_default',
        [req.params.id, req.user.id],
      );
      if (!rows.length) throw new AppError(404, 'not_found', 'Address not found');
      if (rows[0].is_default) {
        await c.query(
          `update addresses set is_default = true
           where id = (select id from addresses where user_id = $1 order by id desc limit 1)`,
          [req.user.id],
        );
      }
    });
    return reply.code(204).send();
  });
}
