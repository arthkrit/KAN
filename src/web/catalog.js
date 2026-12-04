const P = (name) => ({ id: null, name, price_satang: 39000, in_stock: true });

export const FALLBACK_CATALOG = {
  live: false,
  products: {
    'light-roast': P('Light Roast'),
    'medium-roast': P('Medium Roast'),
    'dark-roast': P('Dark Roast'),
  },
  bundle: { slug: '3-pack', price_satang: 105000, pick_count: 3 },
};

export function catalogFromApi(products, bundle) {
  const list = Array.isArray(products) ? products : (products && products.products) || [];
  const map = {};
  for (const p of list) {
    map[p.slug] = { id: p.id, name: p.name, price_satang: p.price_satang, in_stock: !!p.in_stock };
  }
  return {
    live: true,
    products: map,
    bundle: bundle ? { slug: bundle.slug, price_satang: bundle.price_satang, pick_count: bundle.pick_count } : null,
  };
}

export async function loadCatalog(api) {
  let products;
  try {
    products = await api('/products');
  } catch {
    return structuredClone(FALLBACK_CATALOG);
  }
  // A missing/deactivated bundle must not take the live catalog down with it.
  let bundle = null;
  try {
    bundle = await api('/bundles/3-pack');
  } catch { /* bundle stays null */ }
  return catalogFromApi(products, bundle);
}

export function pickNames(picks, catalog) {
  return picks
    .map((slug) => {
      const p = catalog.products[slug];
      return p ? p.name.replace(/ Roast$/, '') : slug;
    })
    .join(' · ');
}
