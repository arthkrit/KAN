import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import { errorHandler, notFoundHandler } from './http/errors.js';
import { originHook } from './http/auth.js';
import publicRoutes from './routes/public.js';
import authRoutes from './routes/auth.js';
import meRoutes from './routes/me.js';
import addressRoutes from './routes/addresses.js';
import cartRoutes from './routes/cart.js';
import orderRoutes from './routes/orders.js';
import paymentRoutes from './routes/payments.js';
import webhookRoutes from './routes/webhooks.js';
import adminRoutes from './routes/admin.js';

// Later tasks append their route plugins here.
const routePlugins = [publicRoutes, authRoutes, meRoutes, addressRoutes, cartRoutes, orderRoutes, paymentRoutes, webhookRoutes, adminRoutes];

export async function buildApp({ config, db, line, omise, now = () => new Date(), logger = false, plugins = [] }) {
  const app = Fastify({ logger, trustProxy: config.trustProxy, ajv: { customOptions: { removeAdditional: false } } }); // reject (not strip) unknown body props
  app.decorate('deps', { config, db, line, omise, now });

  await app.register(cookie, { secret: config.lineChannelSecret });
  await app.register(cors, { origin: config.appOrigin, credentials: true });
  app.addHook('onRequest', originHook(config));
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  for (const plugin of [...routePlugins, ...plugins]) await app.register(plugin);
  await app.ready();
  return app;
}
