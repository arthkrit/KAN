import { requireUser } from '../http/auth.js';
import { AppError } from '../http/errors.js';
import { startPayment } from '../services/payments.js';
import { syncCharge } from '../services/orders.js';

const ORDER_NO = '^KAN-[0-9]{8}-[0-9]{4,}$';
const nullableStr = { type: ['string', 'null'] };

const payResponse = {
  type: 'object',
  properties: {
    payment_id: { type: 'integer' },
    method: { type: 'string' },
    status: { type: 'string' },
    order_status: { type: 'string' },
    qr_image_url: nullableStr,
    expires_at: nullableStr,
    authorize_uri: nullableStr,
    failure_message: nullableStr,
  },
};

export default async function paymentRoutes(app) {
  const { db, config } = app.deps;

  app.post('/orders/:order_no/pay', {
    preHandler: requireUser,
    schema: {
      params: {
        type: 'object',
        required: ['order_no'],
        properties: { order_no: { type: 'string', minLength: 1, maxLength: 40 } },
      },
      body: {
        type: 'object',
        required: ['method'],
        additionalProperties: false,
        properties: {
          method: { type: 'string', enum: ['promptpay', 'card'] },
          token: { type: 'string', pattern: '^tokn_[A-Za-z0-9_]+$', maxLength: 100 },
        },
      },
      response: { 200: payResponse },
    },
  }, async (req) => {
    const { method, token } = req.body;
    if (method === 'card' && !token) throw new AppError(400, 'invalid_request', 'A card token is required');
    if (method === 'promptpay' && token) throw new AppError(400, 'invalid_request', 'PromptPay takes no token');
    return startPayment(app.deps, req.user.id, req.params.order_no, { method, token });
  });

  // Omise sends the shopper back here after 3-D Secure. No auth: it only re-reads Omise and redirects.
  // Always redirects, even if Omise or the sync fails (the webhook will catch up).
  app.get('/payments/omise/return', {
    schema: {
      querystring: {
        type: 'object',
        required: ['order_no'],
        properties: { order_no: { type: 'string', pattern: ORDER_NO, maxLength: 40 } },
      },
    },
  }, async (req, reply) => {
    const orderNo = req.query.order_no;
    const { rows: [p] } = await db.query(
      `select p.provider_ref from payments p join orders o on o.id = p.order_id
        where o.order_no = $1 and p.provider = 'omise' and p.provider_ref is not null
        order by p.id desc limit 1`,
      [orderNo],
    );
    if (p) {
      try {
        const charge = await app.deps.omise.getCharge(p.provider_ref);
        if (charge?.id === p.provider_ref) await syncCharge(app.deps, charge);
        else req.log.warn({ expected: p.provider_ref, got: charge?.id }, 'omise return: charge id mismatch');
      } catch (err) {
        req.log.error({ err, orderNo }, 'omise return: sync failed');
      }
    }
    return reply.redirect(`${config.appOrigin}/orders/${encodeURIComponent(orderNo)}`, 302);
  });
}
