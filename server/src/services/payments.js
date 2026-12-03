import { AppError } from '../http/errors.js';
import { inTx } from '../db/tx.js';
import { syncCharge } from './orders.js';

// POST /orders/:order_no/pay. The order row is locked while the charge is created, so a
// double-click cannot create two PromptPay charges for one order.
export async function startPayment(deps, userId, orderNo, { method, token }) {
  const { db, omise, config, now } = deps;
  const { paymentId, charge } = await inTx(db, async (c) => {
    const { rows: [order] } = await c.query(
      `select id::int as id, status, total_satang, created_at
         from orders where order_no = $1 and user_id = $2 for update`,
      [orderNo, userId],
    );
    if (!order) throw new AppError(404, 'not_found', 'Order not found');
    const deadline = order.created_at.getTime() + config.orderPaymentTtlMin * 60000;
    if (order.status !== 'pending_payment' || now().getTime() >= deadline) {
      throw new AppError(409, 'order_not_payable', 'This order can no longer be paid');
    }

    if (method === 'promptpay') {
      const { rows: [existing] } = await c.query(
        `select id::int as id, raw_payload from payments
          where order_id = $1 and provider = 'omise' and method = 'promptpay' and status = 'pending'
          order by id desc limit 1`,
        [order.id],
      );
      if (existing) return { paymentId: existing.id, charge: existing.raw_payload };
    }

    const created = method === 'promptpay'
      ? await omise.createPromptPayCharge({ amount: order.total_satang, orderNo })
      : await omise.createCardCharge({
        amount: order.total_satang,
        token,
        orderNo,
        returnUri: `${config.apiBaseUrl}/payments/omise/return?order_no=${encodeURIComponent(orderNo)}`,
      });
    const { rows: [p] } = await c.query(
      `insert into payments (order_id, provider, provider_ref, method, amount_satang, status, raw_payload)
       values ($1, 'omise', $2, $3, $4, 'pending', $5) returning id::int as id`,
      [order.id, created.id, method, order.total_satang, created],
    );
    return { paymentId: p.id, charge: created };
  });

  if (method === 'promptpay') {
    return {
      payment_id: paymentId,
      method,
      status: 'pending',
      qr_image_url: charge.source?.scannable_code?.image?.download_uri ?? null,
      expires_at: charge.expires_at ?? null,
    };
  }

  // Card: a charge without 3-D Secure is already final; record it (and mark paid) now.
  if (charge.status === 'successful' || charge.status === 'failed') await syncCharge(deps, charge);
  if (charge.status === 'successful') return { payment_id: paymentId, method, status: 'succeeded' };
  if (charge.status === 'failed') {
    return { payment_id: paymentId, method, status: 'failed', failure_message: charge.failure_message ?? null };
  }
  return { payment_id: paymentId, method, status: 'pending', authorize_uri: charge.authorize_uri ?? null };
}
