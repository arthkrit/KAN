export const PAYMENT_TTL_MS = 30 * 60 * 1000;

const LABELS = {
  pending_payment: ['รอชำระเงิน', 'wait'],
  paid: ['ชำระแล้ว', 'ok'],
  packing: ['กำลังแพ็ก', 'ok'],
  shipped: ['จัดส่งแล้ว', 'ship'],
  delivered: ['ได้รับแล้ว', 'done'],
  refunded: ['คืนเงินแล้ว', 'off'],
};

export function statusLabel(order) {
  if (order.status === 'cancelled') {
    const created = Date.parse(order.created_at);
    const cancelled = order.cancelled_at ? Date.parse(order.cancelled_at) : NaN;
    if (!Number.isNaN(created) && !Number.isNaN(cancelled) && cancelled - created >= PAYMENT_TTL_MS) {
      return { text: 'หมดเวลาชำระ', tone: 'off' };
    }
    return { text: 'ยกเลิกแล้ว', tone: 'off' };
  }
  const hit = LABELS[order.status];
  if (hit) return { text: hit[0], tone: hit[1] };
  return { text: String(order.status), tone: 'off' };
}
