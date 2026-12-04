import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi, fakeLine, loginAs, ORIGIN, testConfig } from './harness.js';
import { requireAdmin } from '../../src/http/auth.js';

const post = { origin: ORIGIN };

function cookieHeader(res, name) {
  const raw = [].concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
  return raw ? raw.split(';')[0] : null;
}

async function startLogin(app, redirect) {
  const url = redirect === undefined ? '/auth/line/login' : `/auth/line/login?redirect=${encodeURIComponent(redirect)}`;
  const res = await app.inject({ method: 'GET', url });
  const loc = new URL(res.headers.location);
  return { res, state: loc.searchParams.get('state'), nonce: loc.searchParams.get('nonce'), oauth: cookieHeader(res, 'kan_oauth') };
}

async function completeLogin(app, { redirect } = {}) {
  const { state, oauth } = await startLogin(app, redirect);
  return app.inject({
    method: 'GET',
    url: `/auth/line/callback?code=abc&state=${encodeURIComponent(state)}`,
    headers: { cookie: oauth },
  });
}

test('login redirects to LINE with state and nonce, sets kan_oauth cookie', async () => {
  const line = fakeLine();
  await withApi(async ({ app }) => {
    const { res, state, nonce } = await startLogin(app, '/orders');
    assert.equal(res.statusCode, 302);
    assert.ok(res.headers.location.startsWith('https://access.line.me/oauth2/v2.1/authorize'));
    assert.ok(state && nonce);
    assert.match(res.headers.location, /scope=openid(%20|\+)profile(%20|\+)email/);
    assert.match(res.headers.location, /client_id=/);
    const setCookie = [].concat(res.headers['set-cookie']).find((c) => c.startsWith('kan_oauth='));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Max-Age=600/i);
  }, { line });
});

test('login ignores redirect not starting with /', async () => {
  await withApi(async ({ app }) => {
    for (const bad of ['https://evil.example', '//evil.example']) {
      const { res, state, oauth } = await startLogin(app, bad);
      assert.equal(res.statusCode, 302);
      const cb = await app.inject({
        method: 'GET',
        url: `/auth/line/callback?code=abc&state=${encodeURIComponent(state)}`,
        headers: { cookie: oauth },
      });
      assert.equal(cb.headers.location, `${ORIGIN}/`);
    }
  });
});

test('callback with wrong state redirects to APP_ORIGIN/?login=failed and creates no user', async () => {
  await withApi(async ({ app, pool }) => {
    const { oauth } = await startLogin(app);
    const res = await app.inject({ method: 'GET', url: '/auth/line/callback?code=abc&state=wrong', headers: { cookie: oauth } });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${ORIGIN}/?login=failed`);
    const nocookie = await app.inject({ method: 'GET', url: '/auth/line/callback?code=abc&state=wrong' });
    assert.equal(nocookie.headers.location, `${ORIGIN}/?login=failed`);
    const { rows } = await pool.query('select count(*)::int as n from users');
    assert.equal(rows[0].n, 0);
  });
});

test('callback with LINE error param redirects to ?login=cancelled', async () => {
  await withApi(async ({ app, pool }) => {
    const { state, oauth } = await startLogin(app);
    const res = await app.inject({
      method: 'GET',
      url: `/auth/line/callback?error=access_denied&state=${state}`,
      headers: { cookie: oauth },
    });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${ORIGIN}/?login=cancelled`);
    const { rows } = await pool.query('select count(*)::int as n from users');
    assert.equal(rows[0].n, 0);
  });
});

test('callback creates user, session, sets kan_session, redirects; second login updates profile', async () => {
  const line = fakeLine({ profile: { sub: 'U-abc', name: 'First', picture: 'http://p/1', email: 'a@x.test' } });
  await withApi(async ({ app, pool }) => {
    const res = await completeLogin(app, { redirect: '/orders' });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${ORIGIN}/orders`);
    const session = cookieHeader(res, 'kan_session');
    assert.ok(session);
    const raw = [].concat(res.headers['set-cookie']).find((c) => c.startsWith('kan_session='));
    assert.match(raw, /HttpOnly/i);
    assert.match(raw, /SameSite=Lax/i);
    const cleared = [].concat(res.headers['set-cookie']).find((c) => c.startsWith('kan_oauth='));
    assert.match(cleared, /Expires=Thu, 01 Jan 1970|Max-Age=0/i);

    const u1 = (await pool.query("select id, display_name, email::text as email, last_login_at from users where line_user_id = 'U-abc'")).rows[0];
    assert.equal(u1.display_name, 'First');
    assert.equal(u1.email, 'a@x.test');
    assert.equal((await pool.query('select count(*)::int as n from sessions')).rows[0].n, 1);

    const me = await app.inject({ method: 'GET', url: '/me', headers: { cookie: session } });
    assert.equal(me.statusCode, 200);

    await pool.query("update users set last_login_at = now() - interval '1 day' where id = $1", [u1.id]);
    line.profile = { sub: 'U-abc', name: 'Second' };
    const res2 = await completeLogin(app);
    assert.equal(res2.headers.location, `${ORIGIN}/`);
    const u2 = (await pool.query("select id, display_name, email::text as email, last_login_at from users where line_user_id = 'U-abc'")).rows;
    assert.equal(u2.length, 1);
    assert.equal(u2[0].id, u1.id);
    assert.equal(u2[0].display_name, 'Second');
    assert.equal(u2[0].email, 'a@x.test', 'email kept when LINE gives none');
    assert.ok(u2[0].last_login_at > new Date(Date.now() - 60_000));
  }, { line });
});

test('callback promotes sub in ADMIN_LINE_USER_IDS to admin', async () => {
  const line = fakeLine({ profile: { sub: 'U-boss', name: 'Boss' } });
  await withApi(async ({ app, pool }) => {
    await completeLogin(app);
    const { rows } = await pool.query("select role from users where line_user_id = 'U-boss'");
    assert.equal(rows[0].role, 'admin');
  }, { line, config: { adminLineUserIds: ['U-boss'] } });
});

test('callback with failing LINE exchange redirects to ?login=failed', async () => {
  const line = fakeLine();
  line.exchangeCode = async () => { throw new Error('boom'); };
  await withApi(async ({ app, pool }) => {
    const res = await completeLogin(app);
    assert.equal(res.headers.location, `${ORIGIN}/?login=failed`);
    assert.equal((await pool.query('select count(*)::int as n from users')).rows[0].n, 0);
  }, { line });
});

test('logout revokes session and clears cookie; next /me -> 401', async () => {
  await withApi(async ({ app, pool }) => {
    const login = await completeLogin(app);
    const session = cookieHeader(login, 'kan_session');
    const out = await app.inject({ method: 'POST', url: '/auth/logout', headers: { ...post, cookie: session } });
    assert.equal(out.statusCode, 204);
    assert.match([].concat(out.headers['set-cookie']).find((c) => c.startsWith('kan_session=')), /Expires=Thu, 01 Jan 1970|Max-Age=0/i);
    const { rows } = await pool.query('select revoked_at from sessions');
    assert.ok(rows[0].revoked_at);
    const me = await app.inject({ method: 'GET', url: '/me', headers: { cookie: session } });
    assert.equal(me.statusCode, 401);
  });
});

test('logout without session is 204', async () => {
  await withApi(async ({ app }) => {
    const out = await app.inject({ method: 'POST', url: '/auth/logout', headers: post });
    assert.equal(out.statusCode, 204);
  });
});

test('testConfig sanity: cookieSecure adds Secure', async () => {
  await withApi(async ({ app }) => {
    const { res } = await startLogin(app);
    assert.match([].concat(res.headers['set-cookie']).find((c) => c.startsWith('kan_oauth=')), /Secure/);
  }, { config: { cookieSecure: true } });
  assert.equal(testConfig().cookieSecure, false);
});

test('login rejects redirects with CR/LF, whitespace or backslash', async () => {
  await withApi(async ({ app }) => {
    for (const bad of ['/\r\nx', '/a b', '/\\evil', '/ok\\x']) {
      const { state, oauth } = await startLogin(app, bad);
      const cb = await app.inject({
        method: 'GET',
        url: `/auth/line/callback?code=abc&state=${encodeURIComponent(state)}`,
        headers: { cookie: oauth },
      });
      assert.equal(cb.headers.location, `${ORIGIN}/`, JSON.stringify(bad));
    }
  });
});

test('admin demoted on next login when removed from ADMIN_LINE_USER_IDS', async () => {
  const line = fakeLine({ profile: { sub: 'U-boss', name: 'Boss' } });
  await withApi(async ({ app, pool }) => {
    await completeLogin(app);
    assert.equal((await pool.query("select role from users where line_user_id = 'U-boss'")).rows[0].role, 'admin');
  }, { line, config: { adminLineUserIds: ['U-boss'] } });
  // second app run uses a fresh DB, so demote within one DB via a pre-set admin row:
  await withApi(async ({ app, pool }) => {
    await pool.query("insert into users (line_user_id, display_name, role) values ('U-boss', 'Boss', 'admin')");
    await completeLogin(app);
    assert.equal((await pool.query("select role from users where line_user_id = 'U-boss'")).rows[0].role, 'customer');
  }, { line, config: { adminLineUserIds: [] } });
});

test('requireAdmin rejects DB admin who is not in ADMIN_LINE_USER_IDS', async () => {
  const guarded = async (app) => {
    app.get('/t/admin', { preHandler: requireAdmin }, async () => ({ ok: true }));
  };
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool, { lineUserId: 'U-old', role: 'admin' });
    const res = await app.inject({ method: 'GET', url: '/t/admin', headers: { cookie } });
    assert.equal(res.statusCode, 403);
  }, { plugins: [guarded], config: { adminLineUserIds: [] } });
  await withApi(async ({ app, pool }) => {
    const { cookie } = await loginAs(pool, { lineUserId: 'U-old', role: 'admin' });
    const res = await app.inject({ method: 'GET', url: '/t/admin', headers: { cookie } });
    assert.equal(res.statusCode, 200);
  }, { plugins: [guarded], config: { adminLineUserIds: ['U-old'] } });
});

test('callback DB failure redirects to ?login=failed and clears kan_oauth', async () => {
  const line = fakeLine({ profile: { sub: 'U-bad', name: 'bad\u0000name' } });
  await withApi(async ({ app, pool }) => {
    const res = await completeLogin(app);
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${ORIGIN}/?login=failed`);
    assert.match([].concat(res.headers['set-cookie']).find((c) => c.startsWith('kan_oauth=')), /Expires=Thu, 01 Jan 1970|Max-Age=0/i);
    assert.equal((await pool.query('select count(*)::int as n from users')).rows[0].n, 0);
  }, { line });
});

test('forged unsigned kan_oauth cookie is rejected', async () => {
  await withApi(async ({ app, pool }) => {
    const forged = `kan_oauth=${encodeURIComponent(JSON.stringify({ state: 'evil', nonce: 'n', redirect: '/' }))}`;
    const res = await app.inject({ method: 'GET', url: '/auth/line/callback?code=abc&state=evil', headers: { cookie: forged } });
    assert.equal(res.headers.location, `${ORIGIN}/?login=failed`);
    assert.equal((await pool.query('select count(*)::int as n from users')).rows[0].n, 0);
  });
});

test('trustProxy: session ip comes from x-forwarded-for only when enabled', async () => {
  for (const [trustProxy, expected] of [[true, '203.0.113.9'], [false, '127.0.0.1']]) {
    await withApi(async ({ app, pool }) => {
      const { state, oauth } = await startLogin(app);
      const res = await app.inject({
        method: 'GET',
        url: `/auth/line/callback?code=abc&state=${encodeURIComponent(state)}`,
        headers: { cookie: oauth, 'x-forwarded-for': '203.0.113.9' },
      });
      assert.equal(res.statusCode, 302);
      const { rows } = await pool.query('select host(ip) as ip from sessions');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].ip, expected);
    }, { config: { trustProxy } });
  }
});
