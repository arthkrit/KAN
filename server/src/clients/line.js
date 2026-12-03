export function createLineClient(
  config,
  fetchImpl = fetch,
  { authBase = 'https://access.line.me', apiBase = 'https://api.line.me' } = {},
) {
  async function postForm(url, params) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    if (!res.ok) throw new Error(`LINE request failed: ${res.status}`);
    return res.json();
  }

  return {
    authorizeUrl(state, nonce) {
      const q = new URLSearchParams({
        response_type: 'code',
        client_id: config.lineChannelId,
        redirect_uri: config.lineCallbackUrl,
        state,
        scope: 'openid profile email',
        nonce,
      });
      return `${authBase}/oauth2/v2.1/authorize?${q}`;
    },

    exchangeCode(code) {
      return postForm(`${apiBase}/oauth2/v2.1/token`, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.lineCallbackUrl,
        client_id: config.lineChannelId,
        client_secret: config.lineChannelSecret,
      });
    },

    verifyIdToken(idToken, nonce) {
      return postForm(`${apiBase}/oauth2/v2.1/verify`, {
        id_token: idToken,
        client_id: config.lineChannelId,
        nonce,
      });
    },
  };
}
