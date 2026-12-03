import { requireUser } from '../http/auth.js';

const meSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    display_name: { type: 'string' },
    picture_url: { type: ['string', 'null'] },
    email: { type: ['string', 'null'] },
    phone: { type: ['string', 'null'] },
    role: { type: 'string' },
  },
};

export default async function meRoutes(app) {
  const { db } = app.deps;

  app.get('/me', {
    preHandler: requireUser,
    schema: { response: { 200: meSchema } },
  }, async (req) => req.user);

  app.patch('/me', {
    preHandler: requireUser,
    schema: {
      body: {
        type: 'object',
        required: ['phone'],
        additionalProperties: false,
        properties: { phone: { type: 'string', pattern: '^0[0-9]{8,9}$' } },
      },
      response: { 200: meSchema },
    },
  }, async (req) => {
    await db.query('update users set phone = $1 where id = $2', [req.body.phone, req.user.id]);
    return { ...req.user, phone: req.body.phone };
  });
}
