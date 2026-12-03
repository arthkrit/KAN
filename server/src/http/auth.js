import { createHash, randomBytes } from 'node:crypto';
import { AppError } from './errors.js';

export const SESSION_COOKIE = 'kan_session';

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

export function hashToken(token) {
  return createHash('sha256').update(token).digest();
}

export async function createSession(db, userId, { userAgent = null, ip = null, ttlDays }) {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `insert into sessions (user_id, token_hash, user_agent, ip, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(days => $5::int))`,
    [userId, hashToken(token), userAgent, ip, ttlDays],
  );
  return token;
}

function cookieOptions(config) {
  return { httpOnly: true, sameSite: 'lax', path: '/', secure: config.cookieSecure };
}

export function setSessionCookie(reply, token, config) {
  reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions(config), maxAge: config.sessionTtlDays * 86400 });
}

export function clearSessionCookie(reply, config) {
  reply.clearCookie(SESSION_COOKIE, cookieOptions(config));
}

export async function requireUser(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) throw new AppError(401, 'unauthenticated', 'Login required');
  const { rows } = await req.server.deps.db.query(
    `select u.id::int as id, u.line_user_id, u.display_name, u.picture_url, u.email::text as email,
            u.phone, u.role, s.id as session_id
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and s.revoked_at is null`,
    [hashToken(token)],
  );
  if (!rows.length) throw new AppError(401, 'unauthenticated', 'Login required');
  const { session_id: sessionId, ...user } = rows[0];
  req.user = user;
  req.sessionId = sessionId;
}

export async function requireAdmin(req) {
  await requireUser(req);
  if (req.user.role !== 'admin' || !req.server.deps.config.adminLineUserIds.includes(req.user.line_user_id)) throw new AppError(403, 'forbidden', 'Admin only');
}
