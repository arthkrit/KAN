import { inTx } from '../db/tx.js';
import { syncCharge } from '../services/orders.js';

// Cancel pending_payment orders older than the payment window. Lock order (payments → orders)
// matches syncCharge/markPaid. A late successful charge wins: it is synced first, and the
// conditional update below then finds the order no longer pending and changes nothing.
export async function expireOrders({ db, omise, config, now = () => new Date(), log = console.error }) {
  const cutoff = new Date(now().getTime() - config.orderPaymentTtlMin * 60000);
  const { rows: orders } = await db.query(
    `select id::int as id from orders where status = 'pending_payment' and created_at < $1 order by id`,
    [cutoff],
  );
  let cancelled = 0;
  for (const { id } of orders) {
    try {
      const { rows: pending } = await db.query(
        `select provider_ref from payments where order_id = $1 and provider = 'omise' and status = 'pending' order by id`,
        [id],
      );
      let lookupFailed = false;
      for (const { provider_ref: ref } of pending) {
        try {
          await syncCharge({ db }, await omise.getCharge(ref));
        } catch (err) {
          lookupFailed = true;
          log(`expireOrders: order ${id} charge ${ref} lookup failed, skipping:`, err.message);
        }
      }
      if (lookupFailed) continue;

      const done = await inTx(db, async (c) => {
        await c.query(`select id from payments where order_id = $1 and status = 'pending' order by id for update`, [id]);
        const { rowCount } = await c.query(
          `update orders set status = 'cancelled', cancelled_at = now() where id = $1 and status = 'pending_payment'`,
          [id],
        );
        if (!rowCount) return false;
        await c.query(
          `insert into order_status_history (order_id, from_status, to_status, changed_by, note)
           values ($1, 'pending_payment', 'cancelled', null, 'payment window expired')`,
          [id],
        );
        await c.query(`update payments set status = 'expired' where order_id = $1 and status = 'pending'`, [id]);
        return true;
      });
      if (done) cancelled += 1;
    } catch (err) {
      log(`expireOrders: order ${id} failed:`, err.message);
    }
  }
  return { cancelled };
}
