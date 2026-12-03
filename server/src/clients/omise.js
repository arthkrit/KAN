// Minimal Omise Charges API client (no SDK). Every method resolves to the Omise charge JSON.
// Non-2xx and timeouts throw; a non-2xx error carries `.status` (e.g. 404 for an unknown charge).
export function createOmiseClient(
  config,
  fetchImpl = fetch,
  { apiBase = 'https://api.omise.co', timeoutMs = 20000 } = {},
) {
  const authorization = `Basic ${Buffer.from(`${config.omiseSecretKey}:`).toString('base64')}`;

  async function request(method, path, form) {
    const res = await fetchImpl(`${apiBase}${path}`, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        authorization,
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    });
    if (!res.ok) {
      throw Object.assign(new Error(`Omise request failed: ${res.status} ${method} ${path}`), { status: res.status });
    }
    return res.json();
  }

  return {
    // expiresAt (ISO 8601, optional): Omise expires the QR itself at this time.
    createPromptPayCharge({ amount, orderNo, expiresAt }) {
      return request('POST', '/charges', {
        amount: String(amount),
        currency: 'thb',
        'source[type]': 'promptpay',
        'metadata[order_no]': orderNo,
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      });
    },

    createCardCharge({ amount, token, orderNo, returnUri }) {
      return request('POST', '/charges', {
        amount: String(amount),
        currency: 'thb',
        card: token,
        return_uri: returnUri,
        'metadata[order_no]': orderNo,
      });
    },

    getCharge(id) {
      return request('GET', `/charges/${encodeURIComponent(id)}`);
    },
  };
}
