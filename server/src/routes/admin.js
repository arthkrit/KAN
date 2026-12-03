import { requireAdmin } from '../http/auth.js';
import { AppError } from '../http/errors.js';
import { adminTransition, orderView } from '../services/orders.js';

const ORDER_STATUSES = ['pending_payment', 'paid', 'packing', 'shipped', 'delivered', 'cancelled', 'refunded'];
const orderNoParams = {
  type: 'object',
  required: ['order_no'],
  properties: { order_no: { type: 'string', minLength: 1, maxLength: 40 } },
};
const int32 = { type: 'integer', minimum: 0, maximum: 2147483647 };

const PRODUCT_COLS = `id::int as id, sku, slug, name, roast_level, weight_g, price_satang, stock_qty, is_active, sort_order, updated_at`;

export default async function adminRoutes(app) {
  const { db } = app.deps;
  const auth = { preHandler: requireAdmin };

  // Keyset pagination on (created_at, id). next_before is a microsecond-precision ISO string and
  // next_before_id the matching order id (both null on the last page); pass both back as before/before_id.
  app.get('/admin/orders', {
    ...auth,
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ORDER_STATUSES },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          before: { type: 'string', format: 'date-time' },
          before_id: { type: 'integer', minimum: 1, maximum: 2147483647 },
        },
      },
    },
  }, async (req) => {
    const { status, limit, before, before_id: beforeId } = req.query;
    const { rows } = await db.query(
      `select o.id::int as id, o.order_no, o.status, o.total_satang, o.paid_at, o.created_at,
              to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor,
              u.id::int as user_id, u.display_name, u.line_user_id
         from orders o join users u on u.id = o.user_id
        where ($1::text is null or o.status = $1)
          and ($2::timestamptz is null
               or ($4::int is null and o.created_at < $2::timestamptz)
               or (o.created_at, o.id) < ($2::timestamptz, $4::int))
        order by o.created_at desc, o.id desc
        limit $3`,
      [status ?? null, before ?? null, limit + 1, beforeId ?? null],
    );
    const page = rows.slice(0, limit);
    return {
      orders: page.map(({ cursor, ...o }) => o),
      next_before: rows.length > limit ? page[page.length - 1].cursor : null,
      next_before_id: rows.length > limit ? page[page.length - 1].id : null,
    };
  });

  app.get('/admin/orders/:order_no', { ...auth, schema: { params: orderNoParams } }, async (req) => {
    const { rows: [ref] } = await db.query(
      `select o.id, u.id::int as user_id, u.display_name, u.line_user_id
         from orders o join users u on u.id = o.user_id where o.order_no = $1`,
      [req.params.order_no],
    );
    if (!ref) throw new AppError(404, 'not_found', 'Order not found');
    const view = await orderView(db, ref.id, { internal: true });
    return { ...view, user: { id: ref.user_id, display_name: ref.display_name, line_user_id: ref.line_user_id } };
  });

  app.patch('/admin/orders/:order_no', {
    ...auth,
    schema: {
      params: orderNoParams,
      body: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          status: { type: 'string', enum: ORDER_STATUSES },
          carrier: { type: 'string', minLength: 1, maxLength: 100 },
          tracking_no: { type: 'string', minLength: 1, maxLength: 100 },
          note: { type: 'string', maxLength: 500 },
        },
      },
    },
  }, async (req) => {
    const { status, carrier, tracking_no: trackingNo, note } = req.body;
    return adminTransition(db, req.user.id, req.params.order_no, { status, carrier, trackingNo, note });
  });

  app.get('/admin/products', auth, async () => {
    const { rows } = await db.query(`select ${PRODUCT_COLS} from products order by sort_order, id`);
    return rows;
  });

  app.patch('/admin/products/:id', {
    ...auth,
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1, maximum: 2147483647 } } },
      body: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: { price_satang: int32, stock_qty: int32, is_active: { type: 'boolean' } },
      },
    },
  }, async (req) => {
    const { price_satang: price, stock_qty: stock, is_active: active } = req.body;
    const { rows } = await db.query(
      `update products set price_satang = coalesce($2, price_satang), stock_qty = coalesce($3, stock_qty),
              is_active = coalesce($4, is_active)
        where id = $1 returning ${PRODUCT_COLS}`,
      [req.params.id, price ?? null, stock ?? null, active ?? null],
    );
    if (!rows.length) throw new AppError(404, 'not_found', 'Product not found');
    return rows[0];
  });
}
