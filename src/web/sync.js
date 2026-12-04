const syncSameLine = (a, b) => a.kind === b.kind && a.qty === b.qty
  && (a.kind === 'product'
    ? a.slug === b.slug
    : a.bundle === b.bundle && a.picks.length === b.picks.length && a.picks.every((p, i) => p === b.picks[i]));

function syncDropLocal(cart, line) {
  const index = cart.lines().findIndex((l) => syncSameLine(l, line));
  if (index >= 0) cart.remove(index);
}

export async function syncCart({ api, cart, catalog }) {
  if (!catalog || !catalog.live) throw new Error('catalog unavailable');
  await api('/cart', { method: 'DELETE' });
  const dropped = [];
  for (const line of cart.lines()) {
    let body = null;
    if (line.kind === 'product') {
      const p = catalog.products[line.slug];
      if (p) body = { product_id: p.id, qty: line.qty };
    } else {
      const picks = line.picks.map((s) => catalog.products[s]);
      if (catalog.bundle && catalog.bundle.slug === line.bundle && picks.every(Boolean)) body = { bundle_slug: line.bundle, picks: picks.map((p) => p.id), qty: line.qty };
    }
    if (body) {
      try {
        await api('/cart/items', { method: 'POST', body });
        continue;
      } catch (e) {
        if (!e || e.status !== 422) {
          if (e && typeof e === 'object') e.dropped = dropped;
          throw e;
        }
      }
    }
    dropped.push(line);
    syncDropLocal(cart, line);
  }
  const priced = await api('/cart');
  return { priced, dropped };
}

export function warningsByLine(priced) {
  const out = new Map();
  const push = (id, text) => {
    const list = out.get(id) || [];
    if (!list.includes(text)) list.push(text);
    out.set(id, list);
  };
  const items = (priced && priced.items) || [];
  for (const w of (priced && priced.warnings) || []) {
    const tail = w.code === 'product_inactive' ? ' ไม่มีจำหน่ายแล้ว' : w.code === 'insufficient_stock' ? ' เหลือไม่พอ' : null;
    if (tail === null) continue;
    if (w.item_id != null) {
      const item = items.find((i) => i.id === w.item_id);
      if (!item) continue;
      const pick = w.product_id != null && item.picks ? item.picks.find((p) => p.product_id === w.product_id) : null;
      push(item.id, (pick ? pick.name : item.name) + tail);
    } else if (w.product_id != null) {
      for (const item of items) {
        if (item.kind === 'product' && item.product_id === w.product_id) push(item.id, item.name + tail);
        else if (item.kind === 'bundle') {
          const pick = (item.picks || []).find((p) => p.product_id === w.product_id);
          if (pick) push(item.id, pick.name + tail);
        }
      }
    }
  }
  return out;
}
