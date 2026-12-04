import { requireUser } from '../http/auth.js';
import { AppError } from '../http/errors.js';
import { checkout, cancelOrder, orderView } from '../services/orders.js';

const nullableStr = { type: ['string', 'null'] };
const orderSchema = {
  type: 'object',
  properties: {
    order_no: { type: 'string' },
    status: { type: 'string' },
    subtotal_satang: { type: 'integer' },
    discount_satang: { type: 'integer' },
    shipping_satang: { type: 'integer' },
    total_satang: { type: 'integer' },
    ship_name: { type: 'string' },
    ship_phone: { type: 'string' },
    ship_line1: { type: 'string' },
    ship_line2: nullableStr,
    ship_subdistrict: { type: 'string' },
    ship_district: { type: 'string' },
    ship_province: { type: 'string' },
    ship_postal_code: { type: 'string' },
    customer_note: nullableStr,
    carrier: nullableStr,
    tracking_no: nullableStr,
    paid_at: nullableStr,
    shipped_at: nullableStr,
    delivered_at: nullableStr,
    cancelled_at: nullableStr,
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          kind: { type: 'string' },
          product_id: { type: ['integer', 'null'] },
          bundle_id: { type: ['integer', 'null'] },
          name: { type: 'string' },
          sku: nullableStr,
          qty: { type: 'integer' },
          unit_price_satang: { type: 'integer' },
          line_total_satang: { type: 'integer' },
          picks: {
            type: 'array',
            items: {
              type: 'object',
              properties: { product_id: { type: 'integer' }, name: { type: 'string' }, qty: { type: 'integer' } },
            },
          },
        },
      },
    },
    payments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          method: nullableStr,
          status: { type: 'string' },
          amount_satang: { type: 'integer' },
          created_at: { type: 'string' },
        },
      },
    },
    history: {
      type: 'array',
      items: {
        type: 'object',
        // Customer view: status changes only (notes and changed_by are internal).
        properties: {
          from_status: nullableStr,
          to_status: { type: 'string' },
          created_at: { type: 'string' },
        },
      },
    },
  },
};

const summarySchema = {
  type: 'object',
  properties: Object.fromEntries(
    ['order_no', 'status', 'subtotal_satang', 'discount_satang', 'shipping_satang', 'total_satang', 'paid_at', 'carrier', 'tracking_no', 'cancelled_at', 'created_at']
      .map((k) => [k, orderSchema.properties[k]]),
  ),
};

const orderNoParams = {
  type: 'object',
  required: ['order_no'],
  properties: { order_no: { type: 'string', minLength: 1, maxLength: 40 } },
};

export default async function orderRoutes(app) {
  const { db, config, now } = app.deps;
  const auth = { preHandler: requireUser };

  app.post('/checkout', {
    ...auth,
    schema: {
      body: {
        type: 'object',
        required: ['address_id'],
        additionalProperties: false,
        properties: {
          address_id: { type: 'integer', minimum: 1, maximum: 2147483647 },
          customer_note: { type: ['string', 'null'], maxLength: 500 },
        },
      },
      response: { 201: orderSchema },
    },
  }, async (req, reply) => {
    const order = await checkout(db, req.user.id,
      { addressId: req.body.address_id, customerNote: req.body.customer_note }, config, now);
    return reply.code(201).send(order);
  });

  app.get('/orders', { ...auth, schema: { response: { 200: { type: 'array', items: summarySchema } } } }, async (req) => {
    const { rows } = await db.query(
      `select order_no, status, subtotal_satang, discount_satang, shipping_satang, total_satang, paid_at, carrier, tracking_no, cancelled_at, created_at
         from orders where user_id = $1 order by created_at desc, id desc`,
      [req.user.id],
    );
    return rows;
  });

  app.get('/orders/:order_no', { ...auth, schema: { params: orderNoParams, response: { 200: orderSchema } } }, async (req) => {
    const { rows } = await db.query('select id from orders where order_no = $1 and user_id = $2', [req.params.order_no, req.user.id]);
    if (!rows.length) throw new AppError(404, 'not_found', 'Order not found');
    return orderView(db, rows[0].id);
  });

  app.post('/orders/:order_no/cancel', { ...auth, schema: { params: orderNoParams, response: { 200: orderSchema } } }, async (req) => {
    return cancelOrder(db, req.user.id, req.params.order_no);
  });
}
