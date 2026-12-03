import { AppError } from './errors.js';

// CSRF defence: every non-GET request outside /webhooks/* must come from APP_ORIGIN.
export function originHook(config) {
  return async function checkOrigin(req) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (req.url.startsWith('/webhooks/')) return;
    if (req.headers.origin !== config.appOrigin) {
      throw new AppError(403, 'forbidden', 'Origin not allowed');
    }
  };
}
