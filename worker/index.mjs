// Cloudflare Worker entry (Workers + static assets; see wrangler.jsonc).
// Static files come from site/ via the ASSETS binding. The worker only runs first for
// /api/* (proxied to the API so the login cookie stays first-party) and /orders/* (SPA route).
import { proxy } from '../src/web/proxy.js';

export async function handle(request, env, fetchFn = fetch) {
  const url = new URL(request.url);
  if (/^\/api(?=\/|$)/.test(url.pathname)) return proxy(request, env.API_ORIGIN, fetchFn);
  if (url.pathname.startsWith('/orders/')) {
    return env.ASSETS.fetch(new Request(new URL('/orders', url), request));
  }
  return env.ASSETS.fetch(request);
}

export default {
  fetch: (request, env) => handle(request, env),
};
