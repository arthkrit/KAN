import pg from 'pg';
import { loadEnv } from '../db/env.js';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { createLineClient } from './clients/line.js';
import { createOmiseClient } from './clients/omise.js';
import { expireOrders } from './jobs/expireOrders.js';

loadEnv();
const config = loadConfig(process.env);
const pool = new pg.Pool({ connectionString: config.databaseUrl });
const omise = createOmiseClient(config);
const app = await buildApp({ config, db: pool, line: createLineClient(config), omise, logger: true });
// An idle client losing its connection emits 'error' on the pool; without a listener Node would exit.
pool.on('error', (err) => app.log.error({ err }, 'idle pg client error'));

let running = false;
const timer = setInterval(async () => {
  if (running) return; // previous run still in flight
  running = true;
  try {
    const { cancelled } = await expireOrders({ db: pool, omise, config, now: () => new Date(), log: (...a) => app.log.error(a.join(' ')) });
    if (cancelled) app.log.info({ cancelled }, 'expired orders');
  } catch (err) {
    app.log.error({ err }, 'expireOrders failed');
  } finally {
    running = false;
  }
}, 60_000);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  try {
    await app.close();
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
