const NF = new Intl.NumberFormat('en-US');

export function formatBaht(satang) {
  const whole = Math.trunc(satang / 100);
  const frac = Math.abs(satang % 100);
  const sign = satang < 0 && whole === 0 ? '-' : '';
  const body = NF.format(whole);
  return '฿' + sign + body + (frac ? '.' + String(frac).padStart(2, '0') : '');
}
