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
}
