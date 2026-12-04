import { AppError } from '../http/errors.js';

// bundle: { id, pick_count, allow_duplicates, is_active }; picks: product ids.
// Returns Map<productId, qty> (picks grouped).
export async function validateBundlePicks(db, bundle, picks) {
  if (picks.length !== bundle.pick_count) {
    throw new AppError(422, 'bundle_incomplete', `Pick exactly ${bundle.pick_count} items`);
  }
  const ids = [...new Set(picks)];
  const { rows } = await db.query(
    `select p.id::int as id, p.is_active, (bo.product_id is not null) as is_option
       from products p
       left join bundle_options bo on bo.product_id = p.id and bo.bundle_id = $1
      where p.id = any($2::bigint[])`,
    [bundle.id, ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    if (!byId.get(id)?.is_option) {
      throw new AppError(422, 'bundle_option_not_allowed', `Product ${id} is not an option for this bundle`);
    }
  }
  const grouped = new Map();
  for (const id of picks) grouped.set(id, (grouped.get(id) ?? 0) + 1);
  if (!bundle.allow_duplicates && grouped.size !== picks.length) {
    throw new AppError(422, 'bundle_option_not_allowed', 'This bundle does not allow repeated picks');
  }
  for (const id of ids) {
    if (!byId.get(id).is_active) throw new AppError(422, 'product_inactive', `Product ${id} is not available`);
  }
  return grouped;
}

// lines: rows { id, parent_item_id, product_id, bundle_id, qty } (ids may be numbers or strings,
// compared as strings). Returns Map<productId, bags> keyed by the product_id as given.
export function bagCounts(lines) {
  const parentQty = new Map();
  for (const l of lines) if (l.parent_item_id == null) parentQty.set(String(l.id), l.qty);
  const out = new Map();
  for (const l of lines) {
    if (l.product_id == null) continue;
    const mult = l.parent_item_id == null ? 1 : (parentQty.get(String(l.parent_item_id)) ?? 0);
    out.set(l.product_id, (out.get(l.product_id) ?? 0) + l.qty * mult);
  }
  return out;
}

const EMPTY = (shipping = 0) => ({
  items: [], subtotal_satang: 0, discount_satang: 0, shipping_satang: shipping, total_satang: 0, warnings: [],
});

export async function priceCart(db, userId, config) {
  const { rows } = await db.query(
    `select ci.id::int as id, ci.parent_item_id::int as parent_item_id,
            ci.product_id::int as product_id, ci.bundle_id::int as bundle_id, ci.qty,
            p.name as p_name, p.price_satang as p_price, p.is_active as p_active, p.stock_qty,
            b.name as b_name, b.price_satang as b_price, b.is_active as b_active
       from carts c
       join cart_items ci on ci.cart_id = c.id
       left join products p on p.id = ci.product_id
       left join bundles b on b.id = ci.bundle_id
      where c.user_id = $1
      order by ci.id`,
    [userId],
  );
  if (!rows.length) return EMPTY();

  const warnings = [];
  const children = new Map();
  for (const r of rows) {
    if (r.parent_item_id != null) {
      if (!children.has(r.parent_item_id)) children.set(r.parent_item_id, []);
      children.get(r.parent_item_id).push(r);
    }
  }
  const warnInactive = (item, name, productId) =>
    warnings.push({ code: 'product_inactive', item_id: item, product_id: productId ?? null, message: `${name} is no longer available` });

  const items = [];
  for (const r of rows.filter((x) => x.parent_item_id == null)) {
    if (r.bundle_id != null) {
      if (!r.b_active) warnInactive(r.id, r.b_name, null);
      const picks = (children.get(r.id) ?? []).map((c) => {
        if (!c.p_active) warnInactive(r.id, c.p_name, c.product_id);
        return { product_id: c.product_id, name: c.p_name, qty: c.qty };
      });
      items.push({
        id: r.id, kind: 'bundle', name: r.b_name, qty: r.qty,
        unit_price_satang: r.b_price, line_total_satang: r.b_price * r.qty, picks,
      });
    } else {
      if (!r.p_active) warnInactive(r.id, r.p_name, r.product_id);
      items.push({
        id: r.id, kind: 'product', product_id: r.product_id, name: r.p_name, qty: r.qty,
        unit_price_satang: r.p_price, line_total_satang: r.p_price * r.qty,
      });
    }
  }

  const stock = new Map(rows.filter((r) => r.product_id != null).map((r) => [r.product_id, { stock: r.stock_qty, name: r.p_name }]));
  for (const [productId, n] of bagCounts(rows)) {
    const s = stock.get(productId);
    if (n > s.stock) {
      warnings.push({ code: 'insufficient_stock', item_id: null, product_id: productId, message: `${s.name}: only ${s.stock} in stock, ${n} in cart` });
    }
  }

  const subtotal = items.reduce((a, i) => a + i.line_total_satang, 0);
  const discount = 0;
  const shipping = subtotal - discount >= config.freeShippingMinSatang ? 0 : config.shippingFeeSatang;
  return {
    items, subtotal_satang: subtotal, discount_satang: discount, shipping_satang: shipping,
    total_satang: subtotal - discount + shipping, warnings,
  };
}
