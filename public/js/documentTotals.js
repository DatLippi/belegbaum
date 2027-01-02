// Totals of an invoice or quote while it is being edited. Pure functions without a DOM; mirrors calculateTotals() in src/utils.js,
// test/documentTotals.test.js compares the two.
const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Decimals of an item as the database stores them. */
const DECIMALS = { quantity: 4, unit_price: 6, tax_rate: 3, discount: 3 };
const roundTo = (/** @type {any} */ n, /** @type {number} */ decimals) => Math.round((Number(n) || 0) * 10 ** decimals) / 10 ** decimals + 0;
const lineTotal = (/** @type {any} */ it) => {
  const gross = it.quantity * it.unit_price;
  return round(gross - gross * ((Number(it.discount) || 0) / 100));
};

/**
 * Unit price of a stored item that gives its billed amount, see billedPrice() in src/utils.js: an older document can have the price 0.13
 * with the amount for 0.125.
 */
export function billedPrice(/** @type {any} */ item) {
  const price = Number(item.unit_price) || 0;
  const billed = Number(item.line_total) || 0;
  const factor = (Number(item.quantity) || 0) * (1 - (Number(item.discount) || 0) / 100);
  if (!factor || item.line_total == null || lineTotal(item) === billed) return price;
  for (let decimals = 2; decimals < DECIMALS.unit_price; decimals++) {
    const candidate = roundTo(billed / factor, decimals);
    if (lineTotal({ ...item, unit_price: candidate }) === billed) return candidate;
  }
  return roundTo(billed / factor, DECIMALS.unit_price);
}

/** Neither deposit deductions nor dunning fees get the document discount. */
const isExempt = (it) => !!it.deposit_invoice_id || it.discount_exempt === true;

/**
 * @param {any[]} list items with quantity, unit_price, tax_rate and discount in per cent
 * @param {number} [discount] document discount in per cent, or as an amount
 * @param {boolean} [isAmount]
 */
export function documentTotals(list, discount = 0, isAmount = false) {
  const items = list.map((it) => {
    const item = { ...it };
    for (const [field, decimals] of Object.entries(DECIMALS)) item[field] = roundTo(it[field], decimals);
    item.line_total = lineTotal(item);
    return item;
  });
  const subtotal = round(items.reduce((s, it) => s + it.line_total, 0));
  const base = round(items.reduce((s, it) => s + (isExempt(it) ? 0 : it.line_total), 0));
  const value = round(discount);
  const discount_total = base > 0 ? round(isAmount ? Math.max(0, Math.min(value, base)) : base * (value / 100)) : 0;

  const groups = new Map();
  for (const it of items) {
    const g = groups.get(it.tax_rate) || { rate: it.tax_rate, net: 0, eligible: 0, allowance: 0 };
    g.net += it.line_total;
    if (!isExempt(it)) g.eligible += it.line_total;
    groups.set(it.tax_rate, g);
  }
  const discounted = [...groups.values()].filter((g) => round(g.eligible) !== 0).sort((a, b) => b.rate - a.rate);
  const eligible = discounted.reduce((s, g) => s + g.eligible, 0);
  let rest = discount_total;
  discounted.forEach((g, i) => {
    g.allowance = i === discounted.length - 1 ? rest : round((discount_total * g.eligible) / eligible);
    rest = round(rest - g.allowance);
  });
  const tax_total = round([...groups.values()].reduce((s, g) => s + round((round(round(g.net) - g.allowance) * g.rate) / 100), 0));
  return { items, subtotal, discount_total, tax_total, total: round(subtotal - discount_total + tax_total) };
}
