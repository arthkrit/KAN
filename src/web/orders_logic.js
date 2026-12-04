// Pure orders-page helpers (no DOM). Imported by src/orders.js and by the node tests.

// '/orders' | '/orders/' → list; '/orders/<no>' → detail (decoded).
export function parseRoute(pathname) {
  const m = /^\/orders\/([^/]+)\/?$/.exec(String(pathname || ''));
  if (!m) return { view: 'list' };
  let orderNo = m[1];
  try { orderNo = decodeURIComponent(orderNo); } catch { /* keep raw */ }
  return { view: 'detail', orderNo };
}

const THAI_DATE = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric' });

export function formatThaiDate(iso) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? '' : THAI_DATE.format(new Date(t));
}

export function orderActions(order) {
  const pending = order.status === 'pending_payment';
  const tracking = order.carrier && order.tracking_no ? order.carrier + ' · ' + order.tracking_no : null;
  return { pay: pending, cancel: pending, tracking };
}

const CARD_WINDOW_MS = 15 * 60 * 1000;

// Card 3-D Secure return: still unpaid, and the newest payment is a fresh pending card charge.
export function awaitingCardResult(order, nowMs) {
  if (!order || order.status !== 'pending_payment') return false;
  let newest = null;
  let newestAt = -Infinity;
  for (const p of order.payments || []) {
    const t = Date.parse(p.created_at);
    if (!Number.isNaN(t) && t >= newestAt) { newest = p; newestAt = t; }
  }
  return !!newest && newest.method === 'card' && newest.status === 'pending' && nowMs - newestAt <= CARD_WINDOW_MS;
}
