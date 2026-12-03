import { randomBytes } from 'node:crypto';
import { clearSessionCookie, createSession, setSessionCookie, SESSION_COOKIE, hashToken } from '../http/auth.js';

const OAUTH_COOKIE = 'kan_oauth';
const OAUTH_TTL_SEC = 600;
const SAFE_REDIRECT = /^\/(?![/\\])[^\s\\]*$/;

export default async function authRoutes(app) {
  const { config, db, line } = app.deps;
  const cookieOpts = { httpOnly: true, sameSite: 'lax', path: '/', secure: config.cookieSecure };

  app.get('/auth/line/login', {
    schema: {
      querystring: { type: 'object', properties: { redirect: { type: 'string', maxLength: 500 } } },
    },
  }, async (req, reply) => {
    const r = req.query.redirect;
    const redirect = typeof r === 'string' && SAFE_REDIRECT.test(r) ? r : '/';
    const state = randomBytes(16).toString('base64url');
    const nonce = randomBytes(16).toString('base64url');
    reply.setCookie(OAUTH_COOKIE, JSON.stringify({ state, nonce, redirect }), {
      ...cookieOpts,
      signed: true,
      maxAge: OAUTH_TTL_SEC,
    });
    return reply.redirect(line.authorizeUrl(state, nonce), 302);
  });

  app.get('/auth/line/callback', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          code: { type: 'string', maxLength: 2000 },
          state: { type: 'string', maxLength: 500 },
          error: { type: 'string', maxLength: 200 },
          error_description: { type: 'string', maxLength: 1000 },
        },
      },
    },
  }, async (req, reply) => {
    const fail = (flag) => {
      reply.clearCookie(OAUTH_COOKIE, cookieOpts);
      return reply.redirect(`${config.appOrigin}/?login=${flag}`, 302);
    };

    let stored = null;
    const raw = req.cookies[OAUTH_COOKIE];
    if (raw) {
      const un = req.unsignCookie(raw);
      if (un.valid) {
        try { stored = JSON.parse(un.value); } catch { stored = null; }
      }
    }
    const { code, state, error } = req.query;
    if (!stored || !state || state !== stored.state) return fail('failed');
    if (error) return fail('cancelled');
    if (!code) return fail('failed');

    let profile;
    try {
      const { id_token: idToken } = await line.exchangeCode(code);
      profile = await line.verifyIdToken(idToken, stored.nonce);
    } catch (err) {
      req.log.warn({ err }, 'LINE login failed');
      return fail('failed');
    }
    if (!profile?.sub) return fail('failed');

    const isAdmin = config.adminLineUserIds.includes(profile.sub);
    let token;
    try {
    const { rows } = await db.query(
      `insert into users (line_user_id, display_name, picture_url, email, role, last_login_at)
       values ($1, $2, $3, $4, case when $5 then 'admin' else 'customer' end, now())
       on conflict (line_user_id) do update set
         display_name = excluded.display_name,
         picture_url = coalesce(excluded.picture_url, users.picture_url),
         email = coalesce(excluded.email, users.email),
         role = case when $5 then 'admin' else 'customer' end,
         last_login_at = now()
       returning id::int as id`,
      [profile.sub, profile.name || 'LINE user', profile.picture ?? null, profile.email ?? null, isAdmin],
    );
    token = await createSession(db, rows[0].id, {
      userAgent: req.headers['user-agent'] ?? null,
      ip: req.ip,
      ttlDays: config.sessionTtlDays,
    });
    } catch (err) {
      req.log.error({ err }, 'LINE login: user/session creation failed');
      return fail('failed');
    }
    setSessionCookie(reply, token, config);
    reply.clearCookie(OAUTH_COOKIE, cookieOpts);
    return reply.redirect(`${config.appOrigin}${stored.redirect}`, 302);
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      await db.query('update sessions set revoked_at = now() where token_hash = $1 and revoked_at is null', [hashToken(token)]);
    }
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });
}
