import { AppError } from '../http/errors.js';
import { inTx } from '../db/tx.js';
import { syncCharge } from './orders.js';

// Advisory-lock class for "creating a payment for order N" (the second key is the order id).
const PAY_LOCK = 8001;
// Refuse to start a payment when less than this remains before the order's deadline.
const MIN_PAYMENT_WINDOW_MS = 2 * 60000;

// Insert the payments row for an Omise charge unless it already exists (the webhook's orphan
// recovery may have inserted it first). Returns the payment id.
export async function insertPayment(db, { orderId, charge, method, amount }) {
  const { rows } = await db.query(
    `insert into payments (order_id, provider, provider_ref, method, amount_satang, status, raw_payload)
     values ($1, 'omise', $2, $3, $4, 'pending', $5)
     on conflict (provider, provider_ref) do nothing returning id::int as id`,
    [orderId, charge.id, method, amount, charge],
  );
  if (rows.length) return rows[0].id;
  const { rows: [p] } = await db.query(
    "select id::int as id from payments where provider = 'omise' and provider_ref = $1",
    [charge.id],
  );
  return p.id;
}

// POST /orders/:order_no/pay. A per-order advisory lock is held while the charge is created, so a
// double-click cannot create two PromptPay charges for one order. No row locks are held across the
// Omise call (lock order: payments → orders → products, see services/orders.js).
export async function startPayment(deps, userId, orderNo, { method, token }) {
  const { db, omise, config, now } = deps;
  const { paymentId, charge, deadline } = await inTx(db, async (c) => {
    const { rows: [ref] } = await c.query(
      'select id::int as id from orders where order_no = $1 and user_id = $2', [orderNo, userId]);
    if (!ref) throw new AppError(404, 'not_found', 'Order not found');
    await c.query('select pg_advisory_xact_lock($1, $2)', [PAY_LOCK, ref.id]);

    const { rows: [order] } = await c.query(
      'select id::int as id, status, total_satang, created_at from orders where id = $1', [ref.id]);
    const deadline = order.created_at.getTime() + config.orderPaymentTtlMin * 60000;
    if (order.status !== 'pending_payment' || now().getTime() >= deadline) {
      throw new AppError(409, 'order_not_payable', 'This order can no longer be paid');
    }
    if (deadline - now().getTime() < MIN_PAYMENT_WINDOW_MS) {
      throw new AppError(409, 'payment_window_closing', 'Too close to the payment deadline to start a payment; please place a new order');
    }

    if (method === 'promptpay') {
      const { rows: [existing] } = await c.query(
        `select id::int as id, raw_payload from payments
          where order_id = $1 and provider = 'omise' and method = 'promptpay' and status = 'pending'
          order by id desc limit 1`,
        [order.id],
      );
      if (existing) return { paymentId: existing.id, charge: existing.raw_payload, deadline };
    }

    const created = method === 'promptpay'
      ? await omise.createPromptPayCharge({
        amount: order.total_satang, orderNo, expiresAt: new Date(deadline).toISOString(),
      })
      : await omise.createCardCharge({
        amount: order.total_satang,
        token,
        orderNo,
        returnUri: `${config.apiBaseUrl}/payments/omise/return?order_no=${encodeURIComponent(orderNo)}`,
      });
    const id = await insertPayment(c, { orderId: order.id, charge: created, method, amount: order.total_satang });
    return { paymentId: id, charge: created, deadline };
  });

  // Card: a charge without 3-D Secure is already final; record it (and mark paid) now.
  if (method === 'card' && (charge.status === 'successful' || charge.status === 'failed')) {
    await syncCharge(deps, charge);
  }
  // Report what our records say, so the client can tell "money taken" from "order paid".
  const { rows: [state] } = await db.query(
    `select p.status, o.status as order_status
       from payments p join orders o on o.id = p.order_id where p.id = $1`,
    [paymentId],
  );
  const base = { payment_id: paymentId, method, status: state.status, order_status: state.order_status };

  if (method === 'promptpay') {
    return {
      ...base,
      qr_image_url: charge.source?.scannable_code?.image?.download_uri ?? null,
      // The QR is only worth paying until the order is cancelled, so report the earlier deadline.
      expires_at: new Date(Math.min(deadline, charge.expires_at ? Date.parse(charge.expires_at) : Infinity)).toISOString(),
    };
  }
  if (state.status === 'failed') return { ...base, failure_message: charge.failure_message ?? null };
  if (state.status === 'pending') return { ...base, authorize_uri: charge.authorize_uri ?? null };
  return base;
}
