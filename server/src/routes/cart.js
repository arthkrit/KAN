import { requireUser } from '../http/auth.js';
import { AppError } from '../http/errors.js';
import { inTx } from '../db/tx.js';
import { priceCart, validateBundlePicks } from '../services/pricing.js';

const MAX_QTY = 99;
const id = { type: 'integer', minimum: 1, maximum: 2147483647 };
const qty = { type: 'integer', minimum: 1, maximum: MAX_QTY };

const cartSchema = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          kind: { type: 'string' },
          product_id: { type: 'integer' },
          name: { type: 'string' },
          qty: { type: 'integer' },
          unit_price_satang: { type: 'integer' },
          line_total_satang: { type: 'integer' },
          picks: {
            type: 'array',
            items: {
              type: 'object',
              properties: { product_id: { type: 'integer' }, name: { type: 'string' }, qty: { type: 'integer' } },
            },
          },
        },
      },
    },
    subtotal_satang: { type: 'integer' },
    discount_satang: { type: 'integer' },
    shipping_satang: { type: 'integer' },
    total_satang: { type: 'integer' },
    warnings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          code: { type: 'string' },
          item_id: { type: ['integer', 'null'] },
          product_id: { type: ['integer', 'null'] },
          message: { type: 'string' },
        },
      },
    },
  },
};

const idParams = { type: 'object', required: ['id'], properties: { id } };

// Lazily create the user's cart and lock it so cart writes for one user are serialized.
async function lockCart(c, userId) {
  await c.query('insert into carts (user_id) values ($1) on conflict (user_id) do nothing', [userId]);
  const { rows } = await c.query('select id from carts where user_id = $1 for update', [userId]);
  return rows[0].id;
}

export default async function cartRoutes(app) {
  const { db, config } = app.deps;
  const auth = { preHandler: requireUser };

  app.get('/cart', { ...auth, schema: { response: { 200: cartSchema } } }, async (req) => {
    return priceCart(db, req.user.id, config);
  });

  app.post('/cart/items', {
    ...auth,
    schema: {
      body: {
        type: 'object',
        required: ['qty'],
        additionalProperties: false,
        properties: {
          product_id: id,
          bundle_slug: { type: 'string', minLength: 1, maxLength: 100 },
          picks: { type: 'array', minItems: 1, maxItems: 50, items: id },
          qty,
        },
      },
      response: { 201: cartSchema },
    },
  }, async (req, reply) => {
    const b = req.body;
    const isProduct = b.product_id !== undefined;
    const isBundle = b.bundle_slug !== undefined;
    if (isProduct === isBundle || (isProduct && b.picks !== undefined) || (isBundle && b.picks === undefined)) {
      throw new AppError(400, 'invalid_request', 'Provide either product_id, or bundle_slug with picks');
    }

    await inTx(db, async (c) => {
      const cartId = await lockCart(c, req.user.id);
      if (isProduct) {
        const { rows } = await c.query('select is_active from products where id = $1', [b.product_id]);
        if (!rows.length) throw new AppError(404, 'not_found', 'Product not found');
        if (!rows[0].is_active) throw new AppError(422, 'product_inactive', 'Product is not available');
        const { rows: ex } = await c.query(
          'select id, qty from cart_items where cart_id = $1 and parent_item_id is null and product_id = $2 for update',
          [cartId, b.product_id],
        );
        if (ex.length) {
          if (ex[0].qty + b.qty > MAX_QTY) throw new AppError(422, 'qty_too_large', `At most ${MAX_QTY} per line`);
          await c.query('update cart_items set qty = qty + $1 where id = $2', [b.qty, ex[0].id]);
        } else {
          await c.query('insert into cart_items (cart_id, product_id, qty) values ($1, $2, $3)', [cartId, b.product_id, b.qty]);
        }
        return;
      }
      const { rows: [bundle] } = await c.query(
        'select id, pick_count, allow_duplicates, is_active from bundles where slug = $1',
        [b.bundle_slug],
      );
      if (!bundle) throw new AppError(404, 'not_found', 'Bundle not found');
      if (!bundle.is_active) throw new AppError(422, 'product_inactive', 'Bundle is not available');
      const grouped = await validateBundlePicks(c, bundle, b.picks);
      const { rows: [parent] } = await c.query(
        'insert into cart_items (cart_id, bundle_id, qty) values ($1, $2, $3) returning id',
        [cartId, bundle.id, b.qty],
      );
      for (const [productId, n] of grouped) {
        await c.query(
          'insert into cart_items (cart_id, parent_item_id, product_id, qty) values ($1, $2, $3, $4)',
          [cartId, parent.id, productId, n],
        );
      }
    });
    return reply.code(201).send(await priceCart(db, req.user.id, config));
  });

  app.patch('/cart/items/:id', {
    ...auth,
    schema: {
      params: idParams,
      body: { type: 'object', required: ['qty'], additionalProperties: false, properties: { qty } },
      response: { 200: cartSchema },
    },
  }, async (req) => {
    await inTx(db, async (c) => {
      const cartId = await lockCart(c, req.user.id);
      const { rowCount } = await c.query(
        'update cart_items set qty = $1 where id = $2 and cart_id = $3 and parent_item_id is null',
        [req.body.qty, req.params.id, cartId],
      );
      if (!rowCount) throw new AppError(404, 'not_found', 'Cart item not found');
    });
    return priceCart(db, req.user.id, config);
  });

  app.delete('/cart/items/:id', { ...auth, schema: { params: idParams, response: { 200: cartSchema } } }, async (req) => {
    await inTx(db, async (c) => {
      const cartId = await lockCart(c, req.user.id);
      const { rowCount } = await c.query(
        'delete from cart_items where id = $1 and cart_id = $2 and parent_item_id is null',
        [req.params.id, cartId],
      );
      if (!rowCount) throw new AppError(404, 'not_found', 'Cart item not found');
    });
    return priceCart(db, req.user.id, config);
  });

  app.delete('/cart', { ...auth, schema: { response: { 200: cartSchema } } }, async (req) => {
    await inTx(db, async (c) => {
      const cartId = await lockCart(c, req.user.id);
      await c.query('delete from cart_items where cart_id = $1', [cartId]);
    });
    return priceCart(db, req.user.id, config);
  });
}
