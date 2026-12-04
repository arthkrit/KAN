export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function createApi(fetchFn = globalThis.fetch) {
  return async function api(path, { method = 'GET', body } = {}) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchFn('/api' + path, init);
    } catch {
      throw new ApiError(0, 'network');
    }
    if (res.status === 204) return null;
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON body */ }
    if (!res.ok) {
      const e = data && data.error;
      throw new ApiError(res.status, (e && e.code) || 'http_' + res.status, e && e.message);
    }
    return data;
  };
}

export function loginUrl(redirectPath) {
  return '/api/auth/line/login?redirect=' + encodeURIComponent(redirectPath);
}

const TEXTS = {
  out_of_stock: 'สินค้าบางรายการหมด',
  cart_empty: 'ตะกร้ายังว่าง',
  product_inactive: 'สินค้าบางรายการไม่มีจำหน่ายแล้ว',
  bundle_incomplete: 'เลือกรสให้ครบ 3 ถุงก่อน',
  qty_too_large: 'จำนวนมากเกินไป',
  order_not_payable: 'คำสั่งซื้อนี้ชำระเงินไม่ได้แล้ว',
  payment_window_closing: 'ใกล้หมดเวลาชำระ กรุณาสั่งซื้อใหม่',
  unauthenticated: 'กรุณาเข้าสู่ระบบ',
  network: 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง',
  upstream_unavailable: 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง',
};

export function errorText(err) {
  return (err && Object.hasOwn(TEXTS, err.code) && TEXTS[err.code]) || 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง';
}
