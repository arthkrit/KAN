import { syncCharge } from '../services/orders.js';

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
    const { rowCount } = await db.query("select 1 from payments where provider = 'omise' and provider_ref = $1", [id]);
    if (!rowCount) {
      req.log.info({ key, id }, 'omise webhook for unknown charge ignored');
      return { received: true };
    }
    const charge = await app.deps.omise.getCharge(id);
    if (charge?.id !== id) throw new Error(`Omise returned charge ${charge?.id} for ${id}`);
    await syncCharge(app.deps, charge);
    return { received: true };
  });
}
