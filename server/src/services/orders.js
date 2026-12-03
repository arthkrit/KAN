import { AppError } from '../http/errors.js';
import { inTx } from '../db/tx.js';
import { priceCart, bagCounts } from './pricing.js';

const bangkokDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' });

// KAN-YYYYMMDD-NNNN, date in Asia/Bangkok. Must run inside the checkout transaction.
export async function nextOrderNo(client, date) {
  const day = bangkokDate.format(date); // YYYY-MM-DD
  const { rows: [{ n }] } = await client.query(
    `insert into order_counters (day, n) values ($1, 1)
     on conflict (day) do update set n = order_counters.n + 1 returning n`,
    [day],
  );
  return `KAN-${day.replaceAll('-', '')}-${String(n).padStart(4, '0')}`;
}

const ORDER_COLS = `id::int as id, order_no, status, subtotal_satang, discount_satang, shipping_satang, total_satang,
  ship_name, ship_phone, ship_line1, ship_line2, ship_subdistrict, ship_district, ship_province, ship_postal_code,
  customer_note, carrier, tracking_no, paid_at, shipped_at, delivered_at, cancelled_at, created_at, updated_at`;

// Customer view by default: history is status changes only. `internal: true` (admin) adds notes and changed_by.
export async function orderView(db, orderId, { internal = false } = {}) {
  const { rows: [order] } = await db.query(`select ${ORDER_COLS} from orders where id = $1`, [orderId]);
  if (!order) return null;
  const { rows: lines } = await db.query(
    `select id::int as id, parent_item_id::int as parent_item_id, product_id::int as product_id,
            bundle_id::int as bundle_id, name_snapshot, sku_snapshot, unit_price_satang, qty, line_total_satang
       from order_items where order_id = $1 order by id`,
    [orderId],
  );
  const picks = new Map();
  for (const l of lines) {
    if (l.parent_item_id == null) continue;
    if (!picks.has(l.parent_item_id)) picks.set(l.parent_item_id, []);
    picks.get(l.parent_item_id).push({ product_id: l.product_id, name: l.name_snapshot, qty: l.qty });
  }
  const items = lines.filter((l) => l.parent_item_id == null).map((l) => ({
    id: l.id,
    kind: l.bundle_id != null ? 'bundle' : 'product',
    product_id: l.product_id,
    bundle_id: l.bundle_id,
    name: l.name_snapshot,
    sku: l.sku_snapshot,
    qty: l.qty,
    unit_price_satang: l.unit_price_satang,
    line_total_satang: l.line_total_satang,
    ...(l.bundle_id != null ? { picks: picks.get(l.id) ?? [] } : {}),
  }));
  const { rows: payments } = await db.query(
    `select id::int as id, method, status, amount_satang, created_at from payments where order_id = $1 order by id`,
    [orderId],
  );
  const { rows: history } = await db.query(
    internal
      ? `select id::int as id, from_status, to_status, note, changed_by::int as changed_by, created_at
           from order_status_history where order_id = $1 order by created_at, id`
      : `select from_status, to_status, created_at
           from order_status_history where order_id = $1 order by created_at, id`,
    [orderId],
  );
  return { ...order, items, payments, history };
}

export async function checkout(db, userId, { addressId, customerNote }, config, now = () => new Date()) {
  return inTx(db, async (c) => {
    // Same lock as cart writes: concurrent checkouts serialize, the second sees an empty cart.
    await c.query('insert into carts (user_id) values ($1) on conflict (user_id) do nothing', [userId]);
    const { rows: [cart] } = await c.query('select id from carts where user_id = $1 for update', [userId]);

    const { rows: [addr] } = await c.query(
      `select recipient_name, phone, line1, line2, subdistrict, district, province, postal_code
         from addresses where id = $1 and user_id = $2`,
      [addressId, userId],
    );
    if (!addr) throw new AppError(404, 'not_found', 'Address not found');

    const priced = await priceCart(c, userId, config);
    if (!priced.items.length) throw new AppError(422, 'cart_empty', 'Your cart is empty');
    if (priced.warnings.some((w) => w.code === 'product_inactive')) {
      throw new AppError(422, 'product_inactive', 'An item in your cart is no longer available');
    }
    const short = priced.warnings.find((w) => w.code === 'insufficient_stock');
    if (short) throw new AppError(422, 'out_of_stock', short.message);

    const { rows: refs } = await c.query(
      `select ci.id::int as id, ci.product_id::int as product_id, ci.bundle_id::int as bundle_id, p.sku
         from cart_items ci left join products p on p.id = ci.product_id where ci.cart_id = $1`,
      [cart.id],
    );
    const ref = new Map(refs.map((r) => [r.id, r]));
    const skuOf = new Map(refs.filter((r) => r.product_id != null).map((r) => [r.product_id, r.sku]));

    const orderNo = await nextOrderNo(c, now());
    const { rows: [order] } = await c.query(
      `insert into orders (order_no, user_id, subtotal_satang, discount_satang, shipping_satang, total_satang,
         ship_name, ship_phone, ship_line1, ship_line2, ship_subdistrict, ship_district, ship_province, ship_postal_code, customer_note)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
      [orderNo, userId, priced.subtotal_satang, priced.discount_satang, priced.shipping_satang, priced.total_satang,
        addr.recipient_name, addr.phone, addr.line1, addr.line2, addr.subdistrict, addr.district, addr.province, addr.postal_code,
        customerNote ?? null],
    );
    for (const it of priced.items) {
      const r = ref.get(it.id);
      const { rows: [parent] } = await c.query(
        `insert into order_items (order_id, product_id, bundle_id, name_snapshot, sku_snapshot, unit_price_satang, qty, line_total_satang)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [order.id, r.product_id, r.bundle_id, it.name, r.sku ?? null, it.unit_price_satang, it.qty, it.line_total_satang],
      );
      for (const p of it.picks ?? []) {
        await c.query(
          `insert into order_items (order_id, parent_item_id, product_id, name_snapshot, sku_snapshot, unit_price_satang, qty, line_total_satang)
           values ($1,$2,$3,$4,$5,0,$6,0)`,
          [order.id, parent.id, p.product_id, p.name, skuOf.get(p.product_id) ?? null, p.qty],
        );
      }
    }
    await c.query(
      `insert into order_status_history (order_id, from_status, to_status, changed_by) values ($1, null, 'pending_payment', $2)`,
      [order.id, userId],
    );
    await c.query('delete from cart_items where cart_id = $1', [cart.id]);
    return orderView(c, order.id);
  });
}

export async function cancelOrder(db, userId, orderNo) {
  return inTx(db, async (c) => {
    const { rows: [ref] } = await c.query('select id from orders where order_no = $1 and user_id = $2', [orderNo, userId]);
    if (!ref) throw new AppError(404, 'not_found', 'Order not found');
    // Lock order: payments (by id) before the order row.
    const { rows: pending } = await c.query(
      "select id from payments where order_id = $1 and status = 'pending' order by id for update", [ref.id]);
    const { rows } = await c.query(
      `update orders set status = 'cancelled', cancelled_at = now()
        where id = $1 and status = 'pending_payment' returning id`,
      [ref.id],
    );
    if (!rows.length) throw new AppError(409, 'order_not_payable', 'Only unpaid orders can be cancelled');
    if (pending.length) {
      await c.query("update payments set status = 'expired' where id = any($1::bigint[])", [pending.map((p) => p.id)]);
    }
    await c.query(
      `insert into order_status_history (order_id, from_status, to_status, changed_by, note)
       values ($1, 'pending_payment', 'cancelled', $2, 'cancelled by customer')`,
      [rows[0].id, userId],
    );
    return orderView(c, rows[0].id);
  });
}

// ───────── payments → order ─────────
//
// LOCK ORDER (everywhere, to avoid deadlocks): payments row → orders row → products rows (by id).
// syncCharge locks the payments row, then markPaid updates the orders row, then products.
// startPayment takes only a per-order advisory lock (no row locks) before inserting a payment.

const OMISE_STATUS = { successful: 'succeeded', failed: 'failed', expired: 'expired', pending: 'pending' };
// Forward-only payment transitions. expired → succeeded is a late payment (handled by markPaid's
// after-cancellation rule); nothing ever moves back to pending, and succeeded/failed/refunded are final.
const NEXT_STATUS = {
  pending: new Set(['succeeded', 'failed', 'expired']),
  expired: new Set(['succeeded']),
};

async function addNote(c, orderId, status, note) {
  await c.query(
    `insert into order_status_history (order_id, from_status, to_status, changed_by, note) values ($1, $2, $2, null, $3)`,
    [orderId, status, note],
  );
}

const paidNote = (chargeId) => `charge ${chargeId}`;

// markPaid inside an existing transaction. Outcomes:
//   'paid'         order moved pending_payment → paid (stock taken all-or-nothing)
//   'after_cancel' order was cancelled: refund note
//   'duplicate'    order already paid by another charge: refund note
//   'already'      this charge already paid the order: nothing
async function markPaidTx(c, orderId, chargeId) {
  const { rows: won } = await c.query(
    `update orders set status = 'paid', paid_at = now() where id = $1 and status = 'pending_payment' returning id`,
    [orderId],
  );
  if (!won.length) {
    const { rows: [o] } = await c.query('select status from orders where id = $1', [orderId]);
    if (!o) throw new Error(`markPaid: order ${orderId} not found`);
    if (o.status === 'cancelled') {
      await addNote(c, orderId, 'cancelled', `paid after cancellation — refund ${chargeId} in Omise dashboard`);
      return 'after_cancel';
    }
    const { rowCount } = await c.query(
      `select 1 from order_status_history
        where order_id = $1 and from_status = 'pending_payment' and to_status = 'paid' and note = $2`,
      [orderId, paidNote(chargeId)],
    );
    if (rowCount) return 'already';
    await addNote(c, orderId, o.status, `duplicate payment — refund ${chargeId} in Omise dashboard`);
    return 'duplicate';
  }

  // Stock: all-or-nothing (DB spec rules 2 and 4). Products in id order so concurrent payments lock alike.
  const { rows: lines } = await c.query(
    `select id::int as id, parent_item_id::int as parent_item_id, product_id::int as product_id,
            bundle_id::int as bundle_id, qty
       from order_items where order_id = $1`,
    [orderId],
  );
  const counts = [...bagCounts(lines)].sort((a, b) => a[0] - b[0]);
  let short = null;
  await c.query('savepoint take_stock');
  for (const [productId, n] of counts) {
    const { rowCount } = await c.query(
      'update products set stock_qty = stock_qty - $2 where id = $1 and stock_qty >= $2',
      [productId, n],
    );
    if (!rowCount) {
      short = { productId, n };
      break;
    }
  }
  if (short) {
    await c.query('rollback to savepoint take_stock');
  } else {
    await c.query('release savepoint take_stock');
    await c.query('update orders set stock_deducted = true where id = $1', [orderId]);
  }

  await c.query(
    `insert into order_status_history (order_id, from_status, to_status, changed_by, note)
     values ($1, 'pending_payment', 'paid', null, $2)`,
    [orderId, paidNote(chargeId)],
  );
  if (short) {
    const { rows: [p] } = await c.query('select sku from products where id = $1', [short.productId]);
    await addNote(c, orderId, 'paid', `stock short: ${p.sku} needs ${short.n}`);
  }
  return 'paid';
}

export function markPaid(deps, orderId, chargeId) {
  return inTx(deps.db, (c) => markPaidTx(c, orderId, chargeId));
}

// Apply an Omise charge (always one fetched from Omise, never a webhook body) to our records.
// The payments row is locked for the whole transaction, so concurrent calls for the same
// charge serialize: only the first sees the change to 'succeeded' and runs markPaid.
export async function syncCharge(deps, charge) {
  const status = OMISE_STATUS[charge?.status];
  if (typeof charge?.id !== 'string' || !status) return;
  await inTx(deps.db, async (c) => {
    const { rows: [p] } = await c.query(
      `select id, order_id::int as order_id, status, amount_satang
         from payments where provider = 'omise' and provider_ref = $1 for update`,
      [charge.id],
    );
    if (!p || !NEXT_STATUS[p.status]?.has(status)) return;
    await c.query(
      `update payments set status = $2, raw_payload = $3,
              paid_at = case when $2 = 'succeeded' then now() else paid_at end
        where id = $1`,
      [p.id, status, charge],
    );
    if (status !== 'succeeded') return;

    const { rows: [o] } = await c.query('select status, total_satang from orders where id = $1', [p.order_id]);
    const amountOk = charge.amount === p.amount_satang && p.amount_satang === o.total_satang
      && String(charge.currency).toLowerCase() === 'thb';
    if (!amountOk) {
      await addNote(c, p.order_id, o.status,
        `amount mismatch: charge ${charge.id} is ${charge.amount} ${charge.currency}, order total ${o.total_satang} satang — not marked paid`);
      return;
    }
    await markPaidTx(c, p.order_id, charge.id);
  });
}

// ───────── admin ─────────

const ADMIN_TRANSITIONS = {
  paid: new Set(['packing', 'refunded']),
  packing: new Set(['shipped', 'refunded']),
  shipped: new Set(['delivered', 'refunded']),
  delivered: new Set(['refunded']),
};

// Admin status change / note edit in one transaction. Lock order: payments → order → products (by id).
export async function adminTransition(db, adminId, orderNo, { status, carrier, trackingNo, note } = {}) {
  return inTx(db, async (c) => {
    const { rows: [ref] } = await c.query('select id::int as id from orders where order_no = $1', [orderNo]);
    if (!ref) throw new AppError(404, 'not_found', 'Order not found');
    const orderId = ref.id;

    // Refunds touch payments, which sit before the order in the lock order.
    if (status === 'refunded') {
      await c.query('select id from payments where order_id = $1 order by id for update', [orderId]);
    }
    const { rows: [o] } = await c.query(
      'select status, stock_deducted, carrier, tracking_no from orders where id = $1 for update', [orderId],
    );
    const from = o.status;

    if (status === undefined) {
      await c.query(
        'update orders set carrier = coalesce($2, carrier), tracking_no = coalesce($3, tracking_no) where id = $1',
        [orderId, carrier ?? null, trackingNo ?? null],
      );
      await c.query(
        `insert into order_status_history (order_id, from_status, to_status, changed_by, note) values ($1, $2, $2, $3, $4)`,
        [orderId, from, adminId, note ?? null],
      );
      return orderView(c, orderId, { internal: true });
    }

    if (!ADMIN_TRANSITIONS[from]?.has(status)) {
      throw new AppError(409, 'invalid_transition', `Cannot change order from ${from} to ${status}`);
    }
    const effCarrier = carrier ?? o.carrier;
    const effTracking = trackingNo ?? o.tracking_no;
    if (status === 'shipped' && (!effCarrier || !effTracking)) {
      throw new AppError(422, 'tracking_required', 'carrier and tracking_no are required to ship');
    }

    const { rowCount } = await c.query(
      `update orders set status = $3,
              carrier = coalesce($4, carrier), tracking_no = coalesce($5, tracking_no),
              shipped_at = case when $3 = 'shipped' then now() else shipped_at end,
              delivered_at = case when $3 = 'delivered' then now() else delivered_at end
        where id = $1 and status = $2`,
      [orderId, from, status, carrier ?? null, trackingNo ?? null],
    );
    if (!rowCount) throw new AppError(409, 'invalid_transition', 'Order was changed concurrently');

    if (status === 'refunded') {
      if ((from === 'paid' || from === 'packing') && o.stock_deducted) {
        const { rows: lines } = await c.query(
          `select id::int as id, parent_item_id::int as parent_item_id, product_id::int as product_id, qty
             from order_items where order_id = $1`,
          [orderId],
        );
        for (const [productId, n] of [...bagCounts(lines)].sort((a, b) => a[0] - b[0])) {
          await c.query('update products set stock_qty = stock_qty + $2 where id = $1', [productId, n]);
        }
        await c.query('update orders set stock_deducted = false where id = $1', [orderId]);
      }
      await c.query(`update payments set status = 'refunded' where order_id = $1 and status = 'succeeded'`, [orderId]);
    }
    await c.query(
      `insert into order_status_history (order_id, from_status, to_status, changed_by, note) values ($1, $2, $3, $4, $5)`,
      [orderId, from, status, adminId, note ?? null],
    );
    return orderView(c, orderId, { internal: true });
  });
}
