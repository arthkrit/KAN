// Checkout page (/checkout). Pure helpers live in ./web/checkout_logic.js (unit-tested in node);
// this file is DOM glue and only touches the DOM from init(), behind a typeof-document guard.
import { createApi, loginUrl, errorText } from './web/api.js';
import { createCart } from './web/cart.js';
import { formatBaht } from './web/money.js';
import { loadCatalog } from './web/catalog.js';
import { syncCart, warningsByLine } from './web/sync.js';
import { statusLabel } from './web/status.js';
import {
  validateAddress, afterOrderCreated, createSubmitGuard, countdown, pollUntilPaid,
  bundlePicksText, readOrderParam, createWakeableSleep, withTimeout, checkOrderAtExpiry, createSettle,
} from './web/checkout_logic.js';

export {
  validateAddress, afterOrderCreated, createSubmitGuard, countdown, pollUntilPaid,
  bundlePicksText, readOrderParam, createWakeableSleep, withTimeout, checkOrderAtExpiry, createSettle,
} from './web/checkout_logic.js';

const OMISE_JS = 'https://cdn.omise.co/omise.js';
const OMISE_TIMEOUT_MS = 15000;
const OMISE_LOAD_ERROR = 'โหลดระบบชำระเงินด้วยบัตรไม่ได้ ลองใหม่อีกครั้ง';
const PAID = new Set(['paid', 'packing', 'shipped', 'delivered']);
const ADDRESS_LABELS = [
  ['recipient_name', 'ชื่อผู้รับ', 'name'],
  ['phone', 'เบอร์โทร', 'tel'],
  ['line1', 'ที่อยู่', 'address-line1'],
  ['line2', 'ที่อยู่เพิ่มเติม (ไม่บังคับ)', 'address-line2'],
  ['subdistrict', 'ตำบล/แขวง', 'off'],
  ['district', 'อำเภอ/เขต', 'address-level2'],
  ['province', 'จังหวัด', 'address-level1'],
  ['postal_code', 'รหัสไปรษณีย์', 'postal-code'],
];

// ---------- tiny DOM helpers (text only: never innerHTML with API data) ----------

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

const $ = (sel) => document.querySelector(sel);
const body = (id) => $('#' + id + ' .co-body');
// Both tolerate a missing section (e.g. after the thank-you view replaced #app).
const fill = (id, ...kids) => { const b = body(id); if (b) b.replaceChildren(...kids.flat().filter(Boolean)); };
const lock = (id, on) => { const s = $('#' + id); if (s) s.classList.toggle('is-locked', on); };
const ordersLink = (no) => el('a', { href: no ? '/orders/' + encodeURIComponent(no) : '/orders', text: no ? 'ดูคำสั่งซื้อ' : 'ดูคำสั่งซื้อของฉัน' });
const userError = (text) => Object.assign(new Error(text), { userText: text });

function init() {
  const api = createApi();
  const cart = createCart();
  const guard = createSubmitGuard();
  const outcome = createSettle();
  const S = {
    me: null,
    orderNo: readOrderParam(location.search),
    order: null,
    priced: null,
    addresses: [],
    addressId: null,
    method: 'promptpay',
    syncing: false,
    busy: false,
    leaving: false,
    payLocked: false,
    checkoutAttempts: 0,
    hasWarnings: false,
    poll: null,
    timer: null,
  };

  // ---------- section 4 controls (built once, re-attached as needed) ----------
  const msg = el('div', { class: 'co-msg', role: 'alert' });
  const orderBtn = el('button', { class: 'co-btn', type: 'button', text: 'สั่งซื้อและชำระเงิน' });
  const methodPP = el('input', { type: 'radio', name: 'co-method', value: 'promptpay', checked: true });
  const methodCard = el('input', { type: 'radio', name: 'co-method', value: 'card' });
  const cardIn = {
    name: el('input', { type: 'text', autocomplete: 'cc-name', 'aria-label': 'ชื่อบนบัตร' }),
    number: el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'cc-number', 'aria-label': 'หมายเลขบัตร', placeholder: '0000 0000 0000 0000', maxlength: 23 }),
    month: el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'cc-exp-month', 'aria-label': 'เดือนหมดอายุ', placeholder: 'MM', maxlength: 2 }),
    year: el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'cc-exp-year', 'aria-label': 'ปีหมดอายุ', placeholder: 'YY', maxlength: 4 }),
    cvv: el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'cc-csc', 'aria-label': 'CVV', placeholder: 'CVV', maxlength: 4 }),
  };
  const cardBox = el('div', { class: 'co-card', hidden: true },
    el('label', { class: 'co-field' }, el('span', { text: 'ชื่อบนบัตร' }), cardIn.name),
    el('label', { class: 'co-field' }, el('span', { text: 'หมายเลขบัตร' }), cardIn.number),
    el('div', { class: 'co-row3' },
      el('label', { class: 'co-field' }, el('span', { text: 'เดือน' }), cardIn.month),
      el('label', { class: 'co-field' }, el('span', { text: 'ปี' }), cardIn.year),
      el('label', { class: 'co-field' }, el('span', { text: 'CVV' }), cardIn.cvv)),
    el('p', { class: 'co-muted co-small', text: 'ข้อมูลบัตรส่งตรงไปยัง Omise ร้านไม่เก็บเลขบัตร' }));
  const payBox = el('div', { class: 'co-paybox' },
    el('div', { class: 'co-methods', role: 'radiogroup', 'aria-label': 'วิธีชำระ' },
      el('label', { class: 'co-choice' }, methodPP, el('span', { text: 'PromptPay QR' })),
      el('label', { class: 'co-choice' }, methodCard, el('span', { text: 'บัตรเครดิต/เดบิต' }))),
    cardBox, msg, orderBtn);

  function refreshButton() {
    const noCart = !S.orderNo && (!S.priced || !(S.priced.items || []).length);
    orderBtn.disabled = S.syncing || S.busy || S.leaving || S.payLocked || noCart || (!S.orderNo && S.hasWarnings);
    for (const r of [methodPP, methodCard]) r.disabled = S.busy || S.leaving || S.payLocked;
    orderBtn.textContent = S.orderNo ? 'ชำระเงิน' : 'สั่งซื้อและชำระเงิน';
  }

  function showMsg(...parts) {
    msg.replaceChildren(...parts.flat().filter(Boolean).map((p, i) => (typeof p === 'string' ? el('span', { text: (i ? ' ' : '') + p }) : p)));
  }

  function toLogin() {
    S.leaving = true;
    location.assign(loginUrl(location.pathname + location.search));
  }

  // Show an error from any request; returns nothing. Never shows raw messages from the API.
  function handleError(e) {
    if (outcome.state() === 'thanks') return;
    if (e && (e.status === 401 || e.code === 'unauthenticated')) return toLogin();
    if (e && e.userText) return showMsg(e.userText);
    if (e && e.code === 'cart_empty' && S.checkoutAttempts > 1) {
      // An earlier attempt on this page failed or its response was lost: the order may exist.
      return showMsg(errorText(e), ordersLink(null));
    }
    if (e && (e.code === 'order_not_payable' || e.code === 'payment_window_closing')) {
      return showMsg(errorText(e), ordersLink(null));
    }
    showMsg(errorText(e));
  }

  // ---------- summary (always from the API: cart priced view or the order) ----------
  function renderSummary(view, warnMap, dropped, hasWarn) {
    const rows = (view.items || []).map((it) => {
      const warns = (warnMap && warnMap.get(it.id)) || [];
      return el('li', { class: 'co-line' },
        el('div', { class: 'co-line-top' },
          el('span', { class: 'co-line-name', text: it.name }),
          el('span', { class: 'co-price', text: formatBaht(it.line_total_satang) })),
        it.kind === 'bundle' && (it.picks || []).length ? el('div', { class: 'co-sub', text: bundlePicksText(it.picks) }) : null,
        el('div', { class: 'co-sub', text: '×' + it.qty }),
        warns.map((w) => el('div', { class: 'co-warn', text: w })));
    });
    const totals = el('dl', { class: 'co-totals' },
      el('dt', { text: 'ราคาสินค้า' }), el('dd', { class: 'co-price', text: formatBaht(view.subtotal_satang) }),
      view.discount_satang ? [el('dt', { text: 'ส่วนลด' }), el('dd', { class: 'co-price', text: formatBaht(-view.discount_satang) })] : null,
      el('dt', { text: 'ค่าส่ง' }), el('dd', { class: 'co-price', text: view.shipping_satang === 0 ? 'ส่งฟรี' : formatBaht(view.shipping_satang) }),
      el('dt', { class: 'co-grand', text: 'รวม' }), el('dd', { class: 'co-price co-grand', text: formatBaht(view.total_satang) }));
    fill('sec-summary',
      dropped && dropped.length ? el('p', { class: 'co-notice', text: 'บางรายการไม่มีจำหน่ายแล้ว และถูกนำออกจากตะกร้า' }) : null,
      el('ul', { class: 'co-lines' }, rows),
      totals,
      hasWarn ? el('p', { class: 'co-notice' }, el('span', { text: 'บางรายการมีปัญหาเรื่องสต็อก ' }), el('a', { href: '/?cart=open', text: 'แก้ไขตะกร้า' })) : null);
  }

  function renderEmpty() {
    lock('sec-address', true);
    lock('sec-pay', true);
    fill('sec-address');
    fill('sec-pay');
    fill('sec-summary', el('p', { class: 'co-empty' }, el('span', { text: 'ตะกร้ายังว่าง ' }), el('a', { href: '/', text: 'กลับไปเลือกกาแฟ' })));
  }

  // ---------- section 1 ----------
  function renderSignedOut() {
    fill('sec-account', el('a', { class: 'co-btn co-line-btn', href: loginUrl(location.pathname + location.search), text: 'เข้าสู่ระบบด้วย LINE' }));
    for (const id of ['sec-address', 'sec-summary', 'sec-pay']) { lock(id, true); fill(id); }
    if (!S.orderNo && cart.count() === 0) {
      // Outside the greyed (locked) sections, so it reads as active.
      $('#sec-address').before(el('p', { class: 'co-empty co-notice' }, el('span', { text: 'ตะกร้ายังว่าง ' }), el('a', { href: '/', text: 'กลับไปเลือกกาแฟ' })));
    }
  }

  function renderMe(me) {
    const pic = typeof me.picture_url === 'string' && /^https:\/\//.test(me.picture_url)
      ? el('img', { class: 'co-avatar', src: me.picture_url, alt: '', width: 36, height: 36, referrerpolicy: 'no-referrer' }) : null;
    fill('sec-account', el('div', { class: 'co-me' }, pic, el('span', { class: 'co-me-name', text: me.display_name || '' })));
  }

  // ---------- section 2 ----------
  const noteIn = el('textarea', { id: 'co-note', maxlength: 500, rows: 2 });

  function addressText(a) {
    return [a.line1, a.line2, a.subdistrict, a.district, a.province, a.postal_code].filter(Boolean).join(' ');
  }

  function renderAddresses(openForm) {
    const list = el('div', { class: 'co-addrs', role: 'radiogroup', 'aria-label': 'ที่อยู่จัดส่ง' },
      S.addresses.map((a) => {
        const r = el('input', { type: 'radio', name: 'co-addr', value: a.id, checked: a.id === S.addressId });
        r.addEventListener('change', () => { S.addressId = a.id; });
        return el('label', { class: 'co-choice co-addr' }, r,
          el('span', {}, el('strong', { text: a.recipient_name + ' · ' + a.phone }), el('br'), el('span', { class: 'co-sub', text: addressText(a) })));
      }));
    const form = addressForm(S.addresses.length > 0);
    form.hidden = !openForm;
    const addBtn = el('button', { class: 'co-link-btn', type: 'button', text: '+ เพิ่มที่อยู่ใหม่', hidden: openForm });
    addBtn.addEventListener('click', () => { form.hidden = false; addBtn.hidden = true; form.querySelector('input').focus(); });
    form.addEventListener('co-cancel', () => { form.hidden = true; addBtn.hidden = false; });
    fill('sec-address', S.addresses.length ? list : null, addBtn, form,
      el('label', { class: 'co-field co-note' }, el('span', { text: 'หมายเหตุถึงร้าน' }), noteIn));
  }

  function addressForm(cancellable) {
    const inputs = {};
    const errs = {};
    const fields = ADDRESS_LABELS.map(([k, label, ac]) => {
      inputs[k] = el('input', { type: k === 'phone' ? 'tel' : 'text', autocomplete: ac, inputmode: k === 'phone' || k === 'postal_code' ? 'numeric' : null, maxlength: k === 'postal_code' ? 5 : 200 });
      errs[k] = el('span', { class: 'co-err', 'aria-live': 'polite' });
      return el('label', { class: 'co-field' }, el('span', { text: label }), inputs[k], errs[k]);
    });
    const formMsg = el('div', { class: 'co-msg', role: 'alert' });
    const save = el('button', { class: 'co-btn co-btn-sm', type: 'submit', text: 'บันทึกที่อยู่' });
    const cancel = cancellable ? el('button', { class: 'co-link-btn', type: 'button', text: 'ยกเลิก' }) : null;
    const form = el('form', { class: 'co-form', novalidate: true }, fields, formMsg, el('div', { class: 'co-actions' }, save, cancel));
    if (cancel) cancel.addEventListener('click', () => form.dispatchEvent(new Event('co-cancel')));
    const saveGuard = createSubmitGuard();
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      saveGuard(async () => {
        const raw = {};
        for (const k of Object.keys(inputs)) raw[k] = inputs[k].value;
        const v = validateAddress(raw);
        for (const k of Object.keys(errs)) errs[k].textContent = v.errors[k] || '';
        formMsg.textContent = '';
        if (!v.ok) {
          const first = Object.keys(inputs).find((k) => v.errors[k]);
          if (first) inputs[first].focus();
          return;
        }
        save.disabled = true;
        try {
          const created = await api('/me/addresses', { method: 'POST', body: v.value });
          S.addresses = [created, ...S.addresses.filter((a) => a.id !== created.id)];
          S.addressId = created.id;
          renderAddresses(false);
        } catch (e) {
          if (e && e.status === 401) return toLogin();
          formMsg.textContent = errorText(e);
        } finally {
          save.disabled = false;
        }
      }).catch(() => {});
    });
    return form;
  }

  function renderOrderAddress(o) {
    fill('sec-address',
      el('p', { class: 'co-sub', text: 'คำสั่งซื้อ ' + o.order_no }),
      el('p', {}, el('strong', { text: o.ship_name + ' · ' + o.ship_phone }), el('br'),
        el('span', { class: 'co-sub', text: [o.ship_line1, o.ship_line2, o.ship_subdistrict, o.ship_district, o.ship_province, o.ship_postal_code].filter(Boolean).join(' ') })));
  }

  // ---------- section 4: payment ----------
  function selectMethod(m) {
    S.method = m;
    cardBox.hidden = m !== 'card';
    showMsg();
    if (m === 'card') ensureOmise().catch((e) => { if (S.method === 'card') handleError(e); });
  }
  methodPP.addEventListener('change', () => selectMethod('promptpay'));
  methodCard.addEventListener('change', () => selectMethod('card'));

  let omiseReady = null;
  let omiseScript = null;
  function loadOmiseScript() {
    if (window.Omise) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (omiseScript) omiseScript.remove();
      omiseScript = el('script', { src: OMISE_JS, async: true });
      omiseScript.addEventListener('load', () => resolve());
      omiseScript.addEventListener('error', () => reject(new Error('omise.js failed')));
      document.head.append(omiseScript);
    });
  }
  function ensureOmise() {
    if (!omiseReady) {
      omiseReady = withTimeout((async () => {
        const [config] = await Promise.all([
          api('/config'),
          loadOmiseScript().catch(() => { throw userError(OMISE_LOAD_ERROR); }),
        ]);
        if (!config || !config.omise_public_key || !window.Omise) throw userError('ชำระด้วยบัตรไม่ได้ในขณะนี้ กรุณาเลือก PromptPay');
        window.Omise.setPublicKey(config.omise_public_key);
      })(), OMISE_TIMEOUT_MS, () => userError(OMISE_LOAD_ERROR));
      omiseReady.catch(() => { omiseReady = null; });
    }
    return omiseReady;
  }

  function readCard() {
    const number = cardIn.number.value.replace(/[\s-]/g, '');
    const month = cardIn.month.value.trim();
    let year = cardIn.year.value.trim();
    const cvv = cardIn.cvv.value.trim();
    const name = cardIn.name.value.trim();
    if (/^[0-9]{2}$/.test(year)) year = '20' + year;
    const ok = name && /^[0-9]{12,19}$/.test(number) && /^(0?[1-9]|1[0-2])$/.test(month)
      && /^[0-9]{4}$/.test(year) && /^[0-9]{3,4}$/.test(cvv);
    if (!ok) throw userError('กรุณากรอกข้อมูลบัตรให้ครบและถูกต้อง');
    return { name, number, expiration_month: Number(month), expiration_year: Number(year), security_code: cvv };
  }

  // Card data goes to Omise only; our API only ever sees the token id.
  function createToken(card) {
    return new Promise((resolve, reject) => {
      window.Omise.createToken('card', card, (statusCode, response) => {
        if (statusCode === 200 && response && typeof response.id === 'string') resolve(response.id);
        else reject(userError('ข้อมูลบัตรไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง'));
      });
    });
  }

  function stopPolling() {
    if (S.poll) { S.poll.stopped = true; S.poll.cleanup(); }
    S.poll = null;
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
  }

  // Errors from background checks: login only for a real 401, else a message with a link to /orders.
  function backgroundError(e) {
    if (e && (e.status === 401 || e.code === 'unauthenticated')) return toLogin();
    renderClosed(errorText(e));
  }

  function renderClosed(text) {
    stopPolling();
    if (!outcome.settle('closed')) return;
    lock('sec-pay', false);
    fill('sec-pay', el('p', { class: 'co-notice' }, el('span', { text: text + ' ' }), ordersLink(null)));
  }

  function showThanks() {
    stopPolling();
    if (!outcome.settle('thanks')) return;
    const o = S.order;
    const no = S.orderNo;
    const main = $('#app');
    if (!main) return;
    main.replaceChildren(el('section', { class: 'co-thanks' },
      el('h1', { text: 'ขอบคุณครับ ได้รับคำสั่งซื้อแล้ว' }),
      el('p', {}, el('span', { text: 'หมายเลขคำสั่งซื้อ ' }), el('strong', { class: 'co-mono', text: no })),
      o ? el('p', {}, el('span', { text: 'ยอดรวม ' }), el('strong', { class: 'co-price', text: formatBaht(o.total_satang) })) : null,
      el('a', { class: 'co-btn', href: '/orders/' + encodeURIComponent(no), text: 'ดูคำสั่งซื้อของฉัน' })));
    main.querySelector('h1').setAttribute('tabindex', '-1');
    main.querySelector('h1').focus();
  }

  function showQr(res) {
    stopPolling();
    const left = el('strong', { class: 'co-mono co-count', text: countdown(res.expires_at, Date.now()) });
    const img = res.qr_image_url && /^https:\/\//.test(res.qr_image_url)
      ? el('img', { class: 'co-qr', src: res.qr_image_url, alt: 'PromptPay QR สำหรับคำสั่งซื้อ ' + S.orderNo, width: 280, height: 280 })
      : el('p', { class: 'co-notice', text: 'แสดง QR ไม่ได้ ลองโหลดหน้านี้ใหม่' });
    fill('sec-pay', el('div', { class: 'co-qrbox' },
      img,
      S.order ? el('p', { class: 'co-price co-amount', text: formatBaht(S.order.total_satang) }) : null,
      el('p', { text: 'สแกนด้วยแอปธนาคาร' }),
      el('p', { class: 'co-sub' }, el('span', { text: 'ชำระภายใน ' }), left),
      el('p', { class: 'co-sub' }, el('span', { text: 'หมายเลขคำสั่งซื้อ ' }), el('span', { class: 'co-mono', text: S.orderNo }))));

    // Poll at once when the tab becomes visible again instead of waiting out the interval.
    const waker = createWakeableSleep();
    const onVisible = () => { if (document.visibilityState === 'visible') waker.wake(); };
    document.addEventListener('visibilitychange', onVisible);
    const signal = { stopped: false, cleanup: () => document.removeEventListener('visibilitychange', onVisible) };
    S.poll = signal;
    const expires = Date.parse(res.expires_at);
    if (!Number.isNaN(expires)) {
      S.timer = setInterval(() => {
        left.textContent = countdown(res.expires_at, Date.now());
        if (Date.now() < expires) return;
        // Countdown hit 0: stop, then ask the server once (a payment may have landed in the last seconds).
        stopPolling();
        checkOrderAtExpiry({ api, orderNo: S.orderNo })
          .then((r) => (r === 'paid' ? showThanks() : renderClosed('หมดเวลาชำระเงิน')))
          .catch(backgroundError);
      }, 1000);
    }
    pollUntilPaid({ api, orderNo: S.orderNo, isVisible: () => document.visibilityState === 'visible', sleep: waker.sleep, signal })
      .then((r) => {
        if (r === 'paid') showThanks();
        else if (r === 'closed') renderClosed('คำสั่งซื้อนี้ถูกยกเลิกหรือหมดเวลาชำระแล้ว');
      })
      .catch(backgroundError);
  }

  async function pay(token) {
    const path = '/orders/' + encodeURIComponent(S.orderNo) + '/pay';
    const res = await api(path, { method: 'POST', body: token ? { method: 'card', token } : { method: 'promptpay' } });
    if (PAID.has(res.order_status)) return showThanks();
    if (res.method === 'promptpay') return showQr(res);
    if (res.status === 'succeeded') {
      // Money taken but the order is not marked paid (e.g. it was cancelled meanwhile).
      return showMsg('ได้รับการชำระเงินแล้ว กำลังตรวจสอบคำสั่งซื้อ', ordersLink(S.orderNo));
    }
    if (res.status === 'pending' && typeof res.authorize_uri === 'string' && /^https:\/\//.test(res.authorize_uri)) {
      S.leaving = true;
      location.assign(res.authorize_uri);
      return;
    }
    if (res.status === 'failed') {
      cardIn.cvv.value = '';
      return showMsg('ชำระเงินไม่สำเร็จ กรุณาตรวจสอบข้อมูลบัตรหรือใช้บัตรอื่น');
    }
    // Card pending without a usable 3-D Secure link: do not invite another charge attempt.
    S.payLocked = true;
    showMsg('กำลังตรวจสอบการชำระเงิน…', ordersLink(S.orderNo));
  }

  function enterResume(order) {
    S.order = order;
    S.orderNo = order.order_no;
    S.priced = null;
    S.hasWarnings = false;
    lock('sec-address', false);
    lock('sec-summary', false);
    lock('sec-pay', false);
    renderOrderAddress(order);
    renderSummary(order, null, null, false);
    refreshButton();
  }

  async function submit() {
    showMsg();
    S.busy = true;
    refreshButton();
    try {
      let token = null;
      if (S.method === 'card') {
        const card = readCard();
        await ensureOmise();
        token = await createToken(card);
      }
      if (!S.orderNo) {
        if (!S.addressId) throw userError('กรุณาเลือกหรือบันทึกที่อยู่จัดส่งก่อน');
        const note = noteIn.value.trim();
        S.checkoutAttempts += 1;
        const order = await api('/checkout', { method: 'POST', body: { address_id: S.addressId, customer_note: note || null } });
        afterOrderCreated(order.order_no, { cart, history });
        enterResume(order);
      }
      await pay(token);
    } catch (e) {
      handleError(e);
    } finally {
      S.busy = false;
      refreshButton();
    }
  }
  orderBtn.addEventListener('click', () => { if (!orderBtn.disabled) guard(submit).catch(() => {}); });

  // ---------- load ----------
  async function loadResume() {
    lock('sec-address', false);
    fill('sec-address', el('p', { class: 'co-muted', text: 'กำลังโหลด…' }));
    let order;
    try {
      order = await api('/orders/' + encodeURIComponent(S.orderNo));
    } catch (e) {
      if (e && e.status === 401) return toLogin();
      for (const id of ['sec-address', 'sec-pay']) { lock(id, true); fill(id); }
      fill('sec-summary', el('p', { class: 'co-notice' },
        el('span', { text: (e && e.status === 404 ? 'ไม่พบคำสั่งซื้อนี้' : errorText(e)) + ' ' }), ordersLink(null)));
      return;
    }
    enterResume(order);
    if (PAID.has(order.status)) return showThanks();
    if (order.status !== 'pending_payment') return renderClosed('คำสั่งซื้อนี้' + statusLabel(order).text);
    fill('sec-pay', payBox);
  }

  function loadAddresses() {
    return api('/me/addresses').then((list) => {
      if (S.orderNo) return;
      S.addresses = Array.isArray(list) ? list : [];
      const def = S.addresses.find((a) => a.is_default) || S.addresses[0];
      S.addressId = def ? def.id : null;
      renderAddresses(S.addresses.length === 0);
    }, (e) => {
      if (e && e.status === 401) return toLogin();
      if (S.orderNo) return;
      const retry = el('button', { class: 'co-link-btn', type: 'button', text: 'ลองอีกครั้ง' });
      retry.addEventListener('click', () => {
        retry.disabled = true;
        fill('sec-address', el('p', { class: 'co-muted', text: 'กำลังโหลด…' }));
        loadAddresses();
      });
      fill('sec-address', el('p', { class: 'co-notice' }, el('span', { text: errorText(e) + ' ' }), retry));
    });
  }

  async function loadCart() {
    if (cart.count() === 0) return renderEmpty();
    S.syncing = true;
    refreshButton();
    fill('sec-summary', el('p', { class: 'co-muted', text: 'กำลังตรวจสอบตะกร้า…' }));
    fill('sec-address', el('p', { class: 'co-muted', text: 'กำลังโหลด…' }));
    fill('sec-pay', payBox);

    const addrP = loadAddresses();

    try {
      const catalog = await loadCatalog(api);
      if (!catalog.live) throw userError(errorText({ code: 'network' }));
      const { priced, dropped } = await syncCart({ api, cart, catalog });
      S.priced = priced;
      if (!(priced.items || []).length) {
        await addrP;
        renderEmpty();
        if (dropped.length) body('sec-summary').prepend(el('p', { class: 'co-notice', text: 'บางรายการไม่มีจำหน่ายแล้ว และถูกนำออกจากตะกร้า' }));
        return;
      }
      const warnMap = warningsByLine(priced);
      S.hasWarnings = warnMap.size > 0 || (priced.warnings || []).length > 0;
      renderSummary(priced, warnMap, dropped, S.hasWarnings);
    } catch (e) {
      if (e && e.status === 401) return toLogin();
      const retry = el('button', { class: 'co-link-btn', type: 'button', text: 'ลองใหม่' });
      retry.addEventListener('click', () => location.reload());
      fill('sec-summary',
        e && Array.isArray(e.dropped) && e.dropped.length ? el('p', { class: 'co-notice', text: 'บางรายการไม่มีจำหน่ายแล้ว และถูกนำออกจากตะกร้า' }) : null,
        el('p', { class: 'co-notice' }, el('span', { text: (e && e.userText) || errorText(e) }), ' ', retry));
    } finally {
      S.syncing = false;
      refreshButton();
    }
    await addrP;
  }

  async function start() {
    refreshButton();
    try {
      S.me = await api('/me');
    } catch (e) {
      if (e && e.status === 401) return renderSignedOut();
      const retry = el('button', { class: 'co-link-btn', type: 'button', text: 'ลองใหม่' });
      retry.addEventListener('click', () => location.reload());
      fill('sec-account', el('p', { class: 'co-notice' }, el('span', { text: errorText(e) + ' ' }), retry));
      for (const id of ['sec-address', 'sec-summary', 'sec-pay']) { lock(id, true); fill(id); }
      return;
    }
    renderMe(S.me);
    if (S.orderNo) return loadResume();
    return loadCart();
  }

  window.addEventListener('pagehide', stopPolling);
  // Back/forward cache (e.g. back from 3-D Secure): start over so state matches the server.
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) location.reload(); });
  start();
}

if (typeof document !== 'undefined') init();
