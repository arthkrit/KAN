import { MAX_QTY } from './cart.js';
import { formatBaht } from './money.js';
import { pickNames } from './catalog.js';

export function drawerRows(lines, catalog) {
  return lines.map((l, index) => {
    let title, sub = null, unit = null;
    if (l.kind === 'bundle') {
      title = 'ชุด 3 ถุง';
      sub = pickNames(l.picks, catalog);
      unit = catalog.bundle && l.bundle === catalog.bundle.slug ? catalog.bundle.price_satang : null;
    } else {
      const p = catalog.products[l.slug];
      title = p ? p.name : l.slug;
      unit = p ? p.price_satang : null;
    }
    return {
      index, title, sub, qty: l.qty,
      price: unit == null ? '—' : formatBaht(unit * l.qty),
      canDec: l.qty > 1,
      canInc: l.qty < MAX_QTY,
    };
  });
}

const DRAWER_FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function mountDrawer({ root, cart, getCatalog }) {
  const panel = root.querySelector('.dr-panel');
  const list = root.querySelector('.dr-list');
  const pay = root.querySelector('.dr-pay');
  const closeBtn = root.querySelector('.dr-x');
  const opener = document.getElementById('basket');
  let isOpen = false;

  const mk = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const ctrl = (r) => {
    const box = mk('div', 'dr-ctl');
    const dec = mk('button', 'dr-dec', '−'); dec.type = 'button'; dec.dataset.act = 'dec'; dec.disabled = !r.canDec;
    dec.setAttribute('aria-label', 'ลดจำนวน ' + r.title);
    const q = mk('span', 'dr-q', String(r.qty));
    const inc = mk('button', 'dr-inc', '+'); inc.type = 'button'; inc.dataset.act = 'inc'; inc.disabled = !r.canInc;
    inc.setAttribute('aria-label', 'เพิ่มจำนวน ' + r.title);
    const del = mk('button', 'dr-del', 'ลบ'); del.type = 'button'; del.dataset.act = 'del';
    del.setAttribute('aria-label', 'ลบ ' + r.title);
    box.append(dec, q, inc, del);
    return box;
  };

  function render() {
    const rows = drawerRows(cart.lines(), getCatalog());
    const prev = document.activeElement;
    const keep = prev && list.contains(prev) && prev.dataset.act
      ? { i: prev.closest('.dr-row').dataset.i, act: prev.dataset.act } : null;
    list.textContent = '';
    if (!rows.length) {
      list.append(mk('p', 'dr-empty', 'ตะกร้ายังว่าง'));
    }
    for (const r of rows) {
      const row = mk('div', 'dr-row'); row.dataset.i = String(r.index);
      if (r.sub == null) {
        const top = mk('div', 'dr-top');
        top.append(mk('span', 'dr-name', r.title), ctrl(r));
        row.append(top);
      } else {
        row.append(mk('div', 'dr-name', r.title));
        const top = mk('div', 'dr-top');
        top.append(mk('span', 'dr-sub', r.sub), ctrl(r));
        row.append(top);
      }
      row.append(mk('div', 'dr-price', r.price));
      list.append(row);
    }
    pay.disabled = rows.length === 0;
    if (keep) {
      const again = list.querySelector(`.dr-row[data-i="${keep.i}"] [data-act="${keep.act}"]:not([disabled])`)
        || list.querySelector('[data-act]:not([disabled])');
      (again || closeBtn).focus();
    }
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    render();
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('dr-lock');
    panel.focus();
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    root.classList.remove('open');
    root.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('dr-lock');
    if (opener) opener.focus();
  }

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const i = Number(b.closest('.dr-row').dataset.i);
    const line = cart.lines()[i];
    if (!line) return;
    if (b.dataset.act === 'del') cart.remove(i);
    else if (b.dataset.act === 'dec') cart.setQty(i, line.qty - 1);
    else if (b.dataset.act === 'inc') cart.setQty(i, line.qty + 1);
  });
  closeBtn.addEventListener('click', close);
  root.querySelector('.dr-bd').addEventListener('click', close);
  pay.addEventListener('click', () => { if (!pay.disabled) location.href = '/checkout'; });
  root.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const els = [...panel.querySelectorAll(DRAWER_FOCUSABLE)];
    if (!els.length) { e.preventDefault(); panel.focus(); return; }
    const first = els[0], last = els[els.length - 1], cur = document.activeElement;
    if (e.shiftKey && (cur === first || cur === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
    else if (!panel.contains(cur)) { e.preventDefault(); first.focus(); }
  });
  cart.onChange(() => { if (isOpen) render(); });

  return { open, close, render };
}
