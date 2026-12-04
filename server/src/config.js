const REQUIRED = ['DATABASE_URL', 'LINE_CHANNEL_ID', 'LINE_CHANNEL_SECRET', 'OMISE_PUBLIC_KEY', 'OMISE_SECRET_KEY'];

function int(env, name, def) {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`invalid env: ${name}`);
  return n;
}

function str(env, name, def) {
  const raw = env[name];
  return raw === undefined || raw === '' ? def : raw;
}

export function loadConfig(env) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`missing env: ${missing.join(', ')}`);

  const apiBaseUrl = str(env, 'API_BASE_URL', 'http://localhost:3000');
  return Object.freeze({
    databaseUrl: env.DATABASE_URL,
    port: int(env, 'PORT', 3000),
    appOrigin: str(env, 'APP_ORIGIN', 'http://localhost:5179').replace(/\/+$/, ''),
    apiBaseUrl,
    cookieSecure: env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === 'true',
    sessionTtlDays: int(env, 'SESSION_TTL_DAYS', 30),
    lineChannelId: env.LINE_CHANNEL_ID,
    lineChannelSecret: env.LINE_CHANNEL_SECRET,
    lineCallbackUrl: str(env, 'LINE_CALLBACK_URL', `${apiBaseUrl}/auth/line/callback`),
    omisePublicKey: env.OMISE_PUBLIC_KEY,
    omiseSecretKey: env.OMISE_SECRET_KEY,
    shippingFeeSatang: int(env, 'SHIPPING_FEE_SATANG', 5000),
    freeShippingMinSatang: int(env, 'FREE_SHIPPING_MIN_SATANG', 100000),
    orderPaymentTtlMin: int(env, 'ORDER_PAYMENT_TTL_MIN', 30),
    adminLineUserIds: (env.ADMIN_LINE_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  });
}
