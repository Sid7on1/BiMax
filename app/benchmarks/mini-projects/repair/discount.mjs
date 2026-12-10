export function discountFor(total, coupon, limit) {
  if (coupon === 'SAVE10') return Math.max(total * 0.1, limit);
  return 0;
}
