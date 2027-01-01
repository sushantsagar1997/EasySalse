// Pure bill arithmetic. Everything is whole paise; rates are basis points (500 = 5%).

const INDIA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function calculateBill({ lines, discountType, discountValue = 0, taxMode, taxRateBp }) {
  const gross = lines.reduce((sum, l) => sum + l.unitPricePaise * l.quantity, 0);
  let discount = 0;
  if (discountType === 'percent') discount = Math.round((gross * discountValue) / 10000);
  if (discountType === 'amount') discount = discountValue;
  const afterDiscount = gross - discount;

  let half = 0;
  let taxable = afterDiscount;
  let beforeRounding = afterDiscount;
  if (taxMode === 'exclusive') {
    half = Math.round((afterDiscount * taxRateBp) / 20000);
    beforeRounding = afterDiscount + 2 * half;
  } else if (taxMode === 'inclusive') {
    half = Math.round((afterDiscount * taxRateBp) / (2 * (10000 + taxRateBp)));
    taxable = afterDiscount - 2 * half;
  }
  const total = Math.round(beforeRounding / 100) * 100;
  return {
    gross, discount, taxable, cgst: half, sgst: half,
    roundOff: total - beforeRounding, total,
  };
}

// The discount as a share of the bill, rounded up so a limit can never be slipped past.
export function discountBp({ discountType, discountValue, gross }) {
  if (discountType === 'percent') return discountValue;
  if (discountType === 'amount' && discountValue > 0) {
    return gross > 0 ? Math.ceil((discountValue * 10000) / gross) : Infinity;
  }
  return 0;
}

export function financialYear(date) {
  const india = new Date(date.getTime() + INDIA_OFFSET_MS);
  const start = india.getUTCMonth() >= 3 ? india.getUTCFullYear() : india.getUTCFullYear() - 1;
  const two = (y) => String(y % 100).padStart(2, '0');
  return `${two(start)}-${two(start + 1)}`;
}

export function indiaDate(date) {
  return new Date(date.getTime() + INDIA_OFFSET_MS).toISOString().slice(0, 10);
}

// UTC start and end of an India-time calendar day, for comparing with stored times.
export function indiaDayRange(day) {
  const start = new Date(`${day}T00:00:00+05:30`);
  return [start.toISOString(), new Date(start.getTime() + 86400000).toISOString()];
}
