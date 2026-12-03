// Minimal Omise Charges API client (no SDK). Every method resolves to the Omise charge JSON.
export function createOmiseClient(config, fetchImpl = fetch, { apiBase = 'https://api.omise.co' } = {}) {
  const authorization = `Basic ${Buffer.from(`${config.omiseSecretKey}:`).toString('base64')}`;

  async function request(method, path, form) {
    const res = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers: {
        authorization,
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    });
    if (!res.ok) throw new Error(`Omise request failed: ${res.status} ${method} ${path}`);
    return res.json();
  }

  return {
    createPromptPayCharge({ amount, orderNo }) {
      return request('POST', '/charges', {
        amount: String(amount),
        currency: 'thb',
        'source[type]': 'promptpay',
        'metadata[order_no]': orderNo,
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
