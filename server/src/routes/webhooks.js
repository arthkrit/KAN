import { syncCharge } from '../services/orders.js';
import { insertPayment } from '../services/payments.js';

const CHARGE_EVENTS = new Set(['charge.complete', 'charge.update', 'charge.expire']);

// POST /webhooks/omise — no auth, no Origin check (exempted in originHook). The body only tells us
// which charge to look at; its state is always re-fetched from Omise. Errors → 500 so Omise retries.
export default async function webhookRoutes(app) {
  const { db } = app.deps;

  app.post('/webhooks/omise', {
    schema: {
      body: { type: 'object' }, // Omise event; shape not trusted beyond key and data.id
      response: { 200: { type: 'object', properties: { received: { type: 'boolean' } } } },
    },
  }, async (req) => {
    const key = req.body.key;
    const id = req.body.data?.id;
    if (!CHARGE_EVENTS.has(key) || typeof id !== 'string' || !id.startsWith('chrg_')) {
      req.log.info({ key, id }, 'omise webhook ignored');
      return { received: true };
    }

    let charge;
    try {
      charge = await app.deps.omise.getCharge(id);
    } catch (err) {
      if (err.status !== 404) throw err; // Omise trouble → 500, Omise retries
      req.log.warn({ id }, 'omise webhook: charge not found at Omise');
      return { received: true };
    }
    if (charge?.id !== id) throw new Error(`Omise returned charge ${charge?.id} for ${id}`);

    // Orphan recovery: Omise has the charge but we have no payments row (e.g. the API crashed or
    // timed out after creating it). Adopt it if its metadata names one of our orders.
    const { rowCount } = await db.query("select 1 from payments where provider = 'omise' and provider_ref = $1", [id]);
    if (!rowCount) {
      const orderNo = charge.metadata?.order_no;
      const { rows: [order] } = typeof orderNo === 'string'
        ? await db.query('select id::int as id from orders where order_no = $1', [orderNo])
        : { rows: [] };
      if (!order || !Number.isInteger(charge.amount) || charge.amount <= 0) {
        req.log.warn({ id, orderNo }, 'omise webhook: charge for no known order ignored');
        return { received: true };
      }
      await insertPayment(db, {
        orderId: order.id,
        charge,
        method: charge.source?.type === 'promptpay' ? 'promptpay' : 'card',
        amount: charge.amount,
      });
      req.log.warn({ id, orderNo }, 'omise webhook: recovered orphan charge');
    }

    await syncCharge(app.deps, charge);
    return { received: true };
  });
}
