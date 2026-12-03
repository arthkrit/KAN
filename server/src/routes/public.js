import { AppError } from '../http/errors.js';

const productSummary = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    sku: { type: 'string' },
    slug: { type: 'string' },
    name: { type: 'string' },
    roast_level: { type: 'string' },
    tasting_notes: { type: ['string', 'null'] },
    description: { type: ['string', 'null'] },
    weight_g: { type: 'integer' },
    price_satang: { type: 'integer' },
    in_stock: { type: 'boolean' },
  },
};

const PRODUCT_COLUMNS = `p.id::int as id, p.sku, p.slug, p.name, p.roast_level, p.tasting_notes,
  p.description, p.weight_g, p.price_satang, (p.stock_qty > 0) as in_stock`;

export default async function publicRoutes(app) {
  const { config, db } = app.deps;

  app.get('/health', async () => {
    await db.query('select 1');
    return { ok: true };
  });

  app.get('/config', async () => ({
    omise_public_key: config.omisePublicKey,
    shipping_fee_satang: config.shippingFeeSatang,
    free_shipping_min_satang: config.freeShippingMinSatang,
  }));

  app.get('/products', {
    schema: { response: { 200: { type: 'array', items: productSummary } } },
  }, async () => {
    const { rows } = await db.query(
      `select ${PRODUCT_COLUMNS} from products p where p.is_active order by p.sort_order, p.id`,
    );
    return rows;
  });

  app.get('/bundles/:slug', {
    schema: {
      params: { type: 'object', required: ['slug'], properties: { slug: { type: 'string', maxLength: 100 } } },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            slug: { type: 'string' },
            name: { type: 'string' },
            pick_count: { type: 'integer' },
            allow_duplicates: { type: 'boolean' },
            price_satang: { type: 'integer' },
            options: { type: 'array', items: productSummary },
          },
        },
      },
    },
  }, async (req) => {
    const { rows } = await db.query(
      `select id::int as id, slug, name, pick_count, allow_duplicates, price_satang
         from bundles where slug = $1 and is_active`,
      [req.params.slug],
    );
    if (!rows.length) throw new AppError(404, 'not_found', 'Bundle not found');
    const bundle = rows[0];
    const opts = await db.query(
      `select ${PRODUCT_COLUMNS}
         from bundle_options bo join products p on p.id = bo.product_id
        where bo.bundle_id = $1 and p.is_active
        order by p.sort_order, p.id`,
      [bundle.id],
    );
    return { ...bundle, options: opts.rows };
  });
}
