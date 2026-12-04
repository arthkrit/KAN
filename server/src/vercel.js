import pg from 'pg';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { createLineClient } from './clients/line.js';
import { createOmiseClient } from './clients/omise.js';
import { lazyExpirePlugin } from './jobs/lazyExpire.js';

// Serverless entry: one Fastify app per function instance, built on the first request.
// server.js stays the entry for long-running hosts and local dev.
export function createHandler(env) {
  let state = null; // { app, pool } once built
  let building = null;

  async function build() {
    const config = loadConfig(env);
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 3 });
    const app = await buildApp({
      config,
      db: pool,
      line: createLineClient(config),
      omise: createOmiseClient(config),
      logger: true,
      plugins: [lazyExpirePlugin()],
    });
    pool.on('error', (err) => app.log.error({ err }, 'idle pg client error'));
    return { app, pool };
  }

  async function handler(req, res) {
    if (!state) {
      building ??= build().finally(() => { building = null; });
      try {
        state = await building;
      } catch (err) {
        console.error('API failed to start:', err.message);
        res.statusCode = 500;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { code: 'server_misconfigured', message: 'API failed to start' } }));
        return;
      }
    }
    state.app.server.emit('request', req, res);
  }

  handler.close = async () => {
    if (!state) return;
    await state.app.close();
    await state.pool.end();
    state = null;
  };
  return handler;
}
