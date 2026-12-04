export const CART_KEY = 'kan_cart_v1';
export const MAX_QTY = 99;

const clamp = (n) => Math.min(MAX_QTY, Math.max(1, Math.trunc(Number(n)) || 1));

function validLine(l) {
  if (!l || typeof l !== 'object') return null;
  const qty = Number(l.qty);
  if (!Number.isInteger(qty) || qty < 1) return null;
  if (l.kind === 'product' && typeof l.slug === 'string' && l.slug) {
    return { kind: 'product', slug: l.slug, qty: clamp(qty) };
  }
  if (l.kind === 'bundle' && typeof l.bundle === 'string' && l.bundle
      && Array.isArray(l.picks) && l.picks.every((p) => typeof p === 'string' && p)) {
    return { kind: 'bundle', bundle: l.bundle, picks: l.picks.slice(), qty: clamp(qty) };
  }
  return null;
}

function read(storage) {
  try {
    const raw = storage.getItem(CART_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.lines)) return [];
    return data.lines.map(validLine).filter(Boolean);
  } catch {
    return [];
  }
}

export function createCart(storage = globalThis.localStorage) {
  let items = read(storage);
  const subs = new Set();

  function commit() {
    try { storage.setItem(CART_KEY, JSON.stringify({ lines: items })); } catch { /* quota/private mode: keep in memory */ }
    subs.forEach((fn) => fn());
  }

  return {
    lines: () => items.map((l) => (l.kind === 'bundle' ? { ...l, picks: l.picks.slice() } : { ...l })),
    addProduct(slug, qty = 1) {
      const line = items.find((l) => l.kind === 'product' && l.slug === slug);
      if (line) line.qty = clamp(line.qty + qty);
      else items.push({ kind: 'product', slug, qty: clamp(qty) });
      commit();
    },
    addBundle(bundle, picks) {
      const line = items.find((l) => l.kind === 'bundle' && l.bundle === bundle
        && l.picks.length === picks.length && l.picks.every((p, i) => p === picks[i]));
      if (line) line.qty = clamp(line.qty + 1);
      else items.push({ kind: 'bundle', bundle, picks: picks.slice(), qty: 1 });
      commit();
    },
    setQty(index, qty) {
      if (!items[index]) return;
      if (Number(qty) <= 0) items.splice(index, 1);
      else items[index].qty = clamp(qty);
      commit();
    },
    remove(index) {
      if (!items[index]) return;
      items.splice(index, 1);
      commit();
    },
    clear() {
      items = [];
      commit();
    },
    count: () => items.reduce((n, l) => n + l.qty, 0),
    onChange(fn) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
    reload() {
      items = read(storage);
      subs.forEach((fn) => fn());
    },
  };
}
