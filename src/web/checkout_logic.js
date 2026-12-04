// Pure checkout helpers (no DOM). Imported by src/checkout.js and by the node tests.

const REQUIRED = ['recipient_name', 'phone', 'line1', 'subdistrict', 'district', 'province', 'postal_code'];
const ADDRESS_FIELDS = ['recipient_name', 'phone', 'line1', 'line2', 'subdistrict', 'district', 'province', 'postal_code'];
const PHONE_RE = /^0[0-9]{8,9}$/;
const POSTAL_RE = /^[0-9]{5}$/;

const str = (v) => (v == null ? '' : String(v)).trim();

// Returns { ok, errors: { field: message }, value } where value is the POST /me/addresses body.
export function validateAddress(fields) {
  const f = fields || {};
  const value = {};
  for (const k of ADDRESS_FIELDS) value[k] = str(f[k]);
  value.phone = value.phone.replace(/[\s-]/g, '');
  value.line2 = value.line2 || null;

  const errors = {};
  for (const k of REQUIRED) if (!value[k]) errors[k] = 'กรุณากรอก';
  if (value.phone && !PHONE_RE.test(value.phone)) errors.phone = 'เบอร์โทรไม่ถูกต้อง';
  if (value.postal_code && !POSTAL_RE.test(value.postal_code)) errors.postal_code = 'รหัสไปรษณีย์ 5 หลัก';
  return { ok: Object.keys(errors).length === 0, errors, value };
}

// Runs right after POST /checkout succeeds and BEFORE the pay call: from here on a reload,
// a failed pay call or a card decline lands in resume mode for this order.
export function afterOrderCreated(orderNo, { cart, history }) {
  cart.clear();
  history.replaceState(null, '', '/checkout?order=' + encodeURIComponent(orderNo));
}

// guard(fn): while a call is pending, further calls return the same promise without running fn.
export function createSubmitGuard() {
  let pending = null;
  return function guard(fn) {
    if (pending) return pending;
    const run = (async () => fn())();
    pending = run.finally(() => { pending = null; });
    return pending;
  };
}

// 'mm:ss' until expiresAtIso; '00:00' once past (or unparseable).
export function countdown(expiresAtIso, nowMs) {
  const end = typeof expiresAtIso === 'string' ? Date.parse(expiresAtIso) : NaN;
  if (Number.isNaN(end)) return '00:00';
  const secs = Math.max(0, Math.ceil((end - nowMs) / 1000));
  const mm = String(Math.floor(secs / 60)).padStart(2, '0');
  const ss = String(secs % 60).padStart(2, '0');
  return mm + ':' + ss;
}

const PAID = new Set(['paid', 'packing', 'shipped', 'delivered']);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Polls GET /orders/:no until the order is paid ('paid') or closed ('closed': cancelled/refunded).
// Skips fetches while the tab is hidden. signal.stopped = true ends it with 'stopped'.
// Transient errors (network, 5xx) keep polling; 401/403/404 are rethrown.
export async function pollUntilPaid({
  api, orderNo, intervalMs = 4000, isVisible = () => true, sleep = defaultSleep, signal = { stopped: false },
}) {
  const path = '/orders/' + encodeURIComponent(orderNo);
  for (;;) {
    if (signal.stopped) return 'stopped';
    await sleep(intervalMs);
    if (signal.stopped) return 'stopped';
    if (!isVisible()) continue;
    let order;
    try {
      order = await api(path);
    } catch (e) {
      if (e && (e.status === 401 || e.status === 403 || e.status === 404)) throw e;
      continue;
    }
    const s = order && order.status;
    if (PAID.has(s)) return 'paid';
    if (s && s !== 'pending_payment') return 'closed';
  }
}

// Server-grouped bundle picks: 'Light ×2 · Dark ×1' (trailing ' Roast' stripped, as catalog.js pickNames).
export function bundlePicksText(picks) {
  return (picks || []).map((p) => String(p.name).replace(/ Roast$/, '') + ' ×' + p.qty).join(' · ');
}

// sleep(ms) that wake() can end early (used to poll at once when the tab becomes visible).
export function createWakeableSleep() {
  let pending = null;
  return {
    sleep(ms) {
      return new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done() { clearTimeout(timer); if (pending === done) pending = null; resolve(); }
        pending = done;
      });
    },
    wake() { if (pending) pending(); },
  };
}

// Settles like promise, or rejects with makeError() after ms.
export function withTimeout(promise, ms, makeError) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(makeError()), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// One last GET /orders/:no when the PromptPay countdown hits 0: 'paid' (paid or later) or 'expired'.
// 401 is rethrown (send to login); any other failure counts as expired.
export async function checkOrderAtExpiry({ api, orderNo }) {
  try {
    const order = await api('/orders/' + encodeURIComponent(orderNo));
    return order && PAID.has(order.status) ? 'paid' : 'expired';
  } catch (e) {
    if (e && e.status === 401) throw e;
    return 'expired';
  }
}

// ?order=KAN-YYYYMMDD-NNNN → the order number, else null.
export function readOrderParam(search) {
  const v = new URLSearchParams(search || '').get('order');
  return v && /^KAN-[0-9]{8}-[0-9]{4,}$/.test(v) ? v : null;
}

// One final outcome for the payment view. settle('thanks' | 'closed') returns whether that view may
// render now: the first outcome wins, except a later 'thanks' may replace 'closed' (a payment landed
// after we showed "expired"); nothing replaces 'thanks'.
export function createSettle() {
  let current = null;
  return {
    settle(kind) {
      if (kind !== 'thanks' && kind !== 'closed') throw new Error('unknown outcome: ' + kind);
      if (current === 'thanks') return false;
      if (current === 'closed' && kind === 'closed') return false;
      current = kind;
      return true;
    },
    state: () => current,
  };
}
