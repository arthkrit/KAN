import { expireOrders } from './expireOrders.js';

// Serverless hosts (Vercel) have no long-lived process for server.js's 60 s timer, and a
// scheduled trigger would wake the database around the clock. Instead, expiry runs at the
// start of a request, at most once per interval per instance. Abandoned orders only matter
// when someone is using the shop, and then this runs before their request is handled.
// While a run is in flight, other requests proceed without waiting for it.
export function lazyExpirePlugin({
  run = (deps) => expireOrders({ db: deps.db, omise: deps.omise, config: deps.config, now: deps.now }),
  intervalMs = 60_000,
  nowMs = Date.now,
  log,
} = {}) {
  let last = -Infinity;
  let inflight = null;

  async function plugin(app) {
    const report = log ?? ((err) => app.log.error({ err }, 'lazy expireOrders failed'));
    app.addHook('onRequest', async () => {
      if (inflight) return;
      const t = nowMs();
      if (t - last < intervalMs) return;
      last = t;
      inflight = Promise.resolve()
        .then(() => run(app.deps))
        .catch(report)
        .finally(() => { inflight = null; });
      await inflight;
    });
  }
  // Same effect as fastify-plugin: the hook applies to every route, not just this plugin's scope.
  plugin[Symbol.for('skip-override')] = true;
  return plugin;
}
