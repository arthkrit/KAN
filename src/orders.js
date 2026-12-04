// Orders page (/orders, /orders/<no>). Pure helpers live in ./web/orders_logic.js (unit-tested in node);
// this file is DOM glue and only touches the DOM from init(), behind a typeof-document guard.
import { createApi, loginUrl, errorText } from './web/api.js';
import { formatBaht } from './web/money.js';
import { statusLabel } from './web/status.js';
import { bundlePicksText } from './web/checkout_logic.js';
import { parseRoute, formatThaiDate, orderActions, awaitingCardResult } from './web/orders_logic.js';

export { parseRoute, formatThaiDate, orderActions, awaitingCardResult } from './web/orders_logic.js';

const RECHECK_MS = 3000;
const RECHECK_MAX = 10; // ~30 s

// text only: never innerHTML with API data
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

function init() {
  const api = createApi();
  const view = document.getElementById('view');
  const logout = document.getElementById('logout');
  const route = parseRoute(location.pathname);
  let leaving = false;
  let timer = null;

  const show = (...kids) => view.replaceChildren(...kids.flat().filter(Boolean));
  const href = (no) => '/orders/' + encodeURIComponent(no);

  function toLogin() {
    leaving = true;
    location.assign(loginUrl(location.pathname));
  }

  function showError(e, retry) {
    if (e && e.status === 401) return toLogin();
    const btn = retry ? el('button', { class: 'co-link-btn', type: 'button', text: 'ลองใหม่', onclick: retry }) : null;
    show(el('p', { class: 'co-notice' }, el('span', { text: errorText(e) + ' ' }), btn));
  }

  const badge = (o) => { const s = statusLabel(o); return el('span', { class: 'or-badge tone-' + s.tone, text: s.text }); };

  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {
      await api('/auth/logout', { method: 'POST' });
      leaving = true;
      location.assign('/');
    } catch (e) {
      logout.disabled = false;
      if (e && e.status === 401) return toLogin();
      alert(errorText(e));
    }
  });

  // ---------- actions ----------
  async function cancel(no, btn, after) {
    if (!confirm('ยกเลิกคำสั่งซื้อนี้?')) return;
    btn.disabled = true;
    try {
      await api('/orders/' + encodeURIComponent(no) + '/cancel', { method: 'POST' });
      await after();
    } catch (e) {
      if (e && e.status === 401) return toLogin();
      alert(errorText(e));
      // Order already paid/cancelled/expired: refresh so stale จ่ายต่อ/ยกเลิก buttons go away.
      if (e && e.code === 'order_not_payable') return after();
      btn.disabled = false;
    }
  }

  function actionBar(o, after) {
    const a = orderActions(o);
    if (!a.pay && !a.cancel) return null;
    const cancelBtn = a.cancel ? el('button', { class: 'co-link-btn', type: 'button', text: 'ยกเลิก' }) : null;
    if (cancelBtn) cancelBtn.addEventListener('click', () => cancel(o.order_no, cancelBtn, after));
    return el('div', { class: 'or-actions' },
      a.pay ? el('a', { class: 'co-btn', href: '/checkout?order=' + encodeURIComponent(o.order_no), text: 'จ่ายต่อ' }) : null,
      cancelBtn);
  }

  // ---------- list ----------
  async function loadList() {
    show(el('p', { class: 'co-muted', text: 'กำลังโหลด…' }));
    let rows;
    try {
      rows = await api('/orders');
    } catch (e) { return showError(e, loadList); }
    if (!Array.isArray(rows) || !rows.length) {
      return show(el('p', { class: 'co-empty' }, el('span', { text: 'ยังไม่มีคำสั่งซื้อ ' }), el('a', { href: '/', text: 'เลือกกาแฟ' })));
    }
    show(el('ul', { class: 'or-list' }, rows.map((o) => {
      const t = orderActions(o).tracking;
      return el('li', { class: 'or-row' },
        el('div', { class: 'or-top' },
          el('a', { class: 'or-no co-mono', href: href(o.order_no), text: o.order_no }),
          el('span', { class: 'co-sub', text: formatThaiDate(o.created_at) })),
        el('div', { class: 'or-meta' }, badge(o), el('strong', { class: 'co-price', text: formatBaht(o.total_satang) })),
        (o.status === 'shipped' || o.status === 'delivered') && t ? el('div', { class: 'co-sub', text: t }) : null,
        actionBar(o, loadList));
    })));
  }

  // ---------- detail ----------
  function renderDetail(o) {
    const a = orderActions(o);
    const items = (o.items || []).map((it) => el('li', { class: 'co-line' },
      el('div', { class: 'co-line-top' },
        el('span', { class: 'co-line-name', text: it.name }),
        el('span', { class: 'co-price', text: formatBaht(it.line_total_satang) })),
      it.kind === 'bundle' && (it.picks || []).length ? el('div', { class: 'co-sub', text: bundlePicksText(it.picks) }) : null,
      el('div', { class: 'co-sub', text: '×' + it.qty })));
    const addr = [o.ship_line1, o.ship_line2, o.ship_subdistrict, o.ship_district, o.ship_province, o.ship_postal_code].filter(Boolean).join(' ');
    const totals = el('dl', { class: 'co-totals' },
      el('dt', { text: 'ราคาสินค้า' }), el('dd', { class: 'co-price', text: formatBaht(o.subtotal_satang) }),
      o.discount_satang ? [el('dt', { text: 'ส่วนลด' }), el('dd', { class: 'co-price', text: formatBaht(-o.discount_satang) })] : null,
      el('dt', { text: 'ค่าส่ง' }), el('dd', { class: 'co-price', text: o.shipping_satang === 0 ? 'ส่งฟรี' : formatBaht(o.shipping_satang) }),
      el('dt', { class: 'co-grand', text: 'รวม' }), el('dd', { class: 'co-price co-grand', text: formatBaht(o.total_satang) }));
    const hist = (o.history || []).map((h) => el('li', {},
      el('strong', { text: statusLabel({ status: h.to_status, created_at: o.created_at, cancelled_at: h.created_at }).text }),
      ' ', el('span', { class: 'co-sub', text: formatThaiDate(h.created_at) })));
    show(
      el('a', { class: 'or-back', href: '/orders', text: '← คำสั่งซื้อทั้งหมด' }),
      el('section', { class: 'co-sec' },
        el('div', { class: 'or-top' }, el('strong', { class: 'co-mono', text: o.order_no }), badge(o)),
        el('p', { class: 'co-sub', text: formatThaiDate(o.created_at) })),
      el('section', { class: 'co-sec' }, el('h2', { text: 'รายการสินค้า' }), el('ul', { class: 'co-lines' }, items), totals),
      el('section', { class: 'co-sec' }, el('h2', { text: 'ที่อยู่จัดส่ง' }), el('div', { class: 'co-body' },
        el('p', {}, el('strong', { text: o.ship_name + ' · ' + o.ship_phone }), el('br'), el('span', { class: 'co-sub', text: addr })),
        o.customer_note ? el('p', { class: 'co-sub', text: 'หมายเหตุ: ' + o.customer_note }) : null)),
      a.tracking ? el('section', { class: 'co-sec' }, el('h2', { text: 'การจัดส่ง' }), el('p', { class: 'co-mono', text: a.tracking })) : null,
      hist.length ? el('section', { class: 'co-sec' }, el('h2', { text: 'ความคืบหน้า' }), el('ul', { class: 'or-timeline' }, hist)) : null,
      actionBar(o, () => loadDetail(false)));
  }

  async function loadDetail(first) {
    if (first) show(el('p', { class: 'co-muted', text: 'กำลังโหลด…' }));
    const fetchOne = () => api('/orders/' + encodeURIComponent(route.orderNo));
    let o;
    try {
      o = await fetchOne();
    } catch (e) {
      if (e && e.status === 404) return show(el('p', { class: 'co-notice' }, el('span', { text: 'ไม่พบคำสั่งซื้อนี้ ' }), el('a', { href: '/orders', text: 'ดูคำสั่งซื้อทั้งหมด' })));
      return showError(e, () => loadDetail(true));
    }
    // Card 3-D Secure return: the webhook may not have landed yet, so re-check for up to ~30 s.
    for (let i = 0; i < RECHECK_MAX && awaitingCardResult(o, Date.now()); i++) {
      show(el('p', { class: 'co-notice', role: 'status', text: 'กำลังตรวจสอบการชำระเงิน…' }));
      await new Promise((r) => { timer = setTimeout(r, RECHECK_MS); });
      if (leaving) return;
      try { o = await fetchOne(); } catch (e) {
        if (e && e.status === 401) return toLogin();
        // transient: keep the last good order and stop checking
        break;
      }
    }
    renderDetail(o);
  }

  async function start() {
    try {
      await api('/me');
    } catch (e) {
      if (e && e.status === 401) return toLogin();
      return showError(e, () => location.reload());
    }
    logout.hidden = false;
    return route.view === 'detail' ? loadDetail(true) : loadList();
  }

  window.addEventListener('pagehide', () => { leaving = true; if (timer) clearTimeout(timer); });
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) location.reload(); });
  start();
}

if (typeof document !== 'undefined') init();
