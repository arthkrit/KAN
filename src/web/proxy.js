const proxyHopHeaders = ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'expect', 'proxy-connection', 'te', 'trailer'];

function proxyUnavailable() {
  return new Response(
    JSON.stringify({ error: { code: 'upstream_unavailable', message: 'API unreachable' } }),
    { status: 502, headers: { 'content-type': 'application/json' } }
  );
}

export async function proxy(request, apiOrigin, fetchFn = fetch) {
  if (!apiOrigin) return proxyUnavailable();
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api(?=\/|$)/, '') || '/';
  const target = apiOrigin.replace(/\/+$/, '') + path + url.search;

  const headers = new Headers(request.headers);
  headers.delete('host');
  for (const h of proxyHopHeaders) headers.delete(h);
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp) headers.set('x-forwarded-for', clientIp);
  headers.set('x-forwarded-host', url.host);
  headers.set('x-forwarded-proto', url.protocol.replace(':', ''));

  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = await request.arrayBuffer();
  }

  let upstream;
  try {
    upstream = await fetchFn(target, init);
  } catch (e) {
    return proxyUnavailable();
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers,
  });
}
