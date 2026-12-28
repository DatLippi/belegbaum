'use strict';

const db = require('./db');
const { round } = require('./utils');

/**
 * Price rules per client: client price → group price → list price less group discount → list price.
 * `q` is `db` or the executor of a transaction.
 */
async function priceContext(q, companyId, clientId) {
  const ctx = { clientPrices: new Map(), groupPrices: new Map(), discount: 0 };
  if (!clientId) return ctx;
  for (const p of await q.all('SELECT product_id, price FROM client_product_prices WHERE client_id=? AND company_id=?', clientId, companyId)) {
    ctx.clientPrices.set(Number(p.product_id), Number(p.price));
  }
  const client = await q.get('SELECT group_id FROM clients WHERE id=? AND company_id=?', clientId, companyId);
  const group = client && client.group_id ? await q.get('SELECT discount FROM client_groups WHERE id=? AND company_id=?', client.group_id, companyId) : null;
  if (group) {
    ctx.discount = Number(group.discount) || 0;
    for (const p of await q.all('SELECT product_id, price FROM client_group_prices WHERE group_id=? AND company_id=?', client.group_id, companyId)) {
      ctx.groupPrices.set(Number(p.product_id), Number(p.price));
    }
  }
  return ctx;
}

/** @returns {{ price: number, source: 'client' | 'group' | 'standard' }} */
function effectivePrice(ctx, product) {
  const id = Number(product.id);
  if (ctx.clientPrices.has(id)) return { price: /** @type {number} */ (ctx.clientPrices.get(id)), source: 'client' };
  if (ctx.groupPrices.has(id)) return { price: /** @type {number} */ (ctx.groupPrices.get(id)), source: 'group' };
  if (ctx.discount > 0) return { price: round(Number(product.price) * (1 - ctx.discount / 100)), source: 'group' };
  return { price: Number(product.price), source: 'standard' };
}

const missing = (v) => v === undefined || v === null || v === '';

/**
 * Complete items with a `product_id`: missing unit price → price for this client (see above),
 * missing description/tax rate → values of the product. Given values stay unchanged.
 */
async function fillProductDefaults(q, companyId, clientId, items) {
  const list = items || [];
  const ids = [...new Set(list.filter((it) => it && it.product_id && (missing(it.unit_price) || missing(it.description) || missing(it.tax_rate))).map((it) => Number(it.product_id)))];
  if (!ids.length) return list;
  const products = new Map(
    (await q.all('SELECT id, name, description, price, tax_rate FROM products WHERE company_id=? AND id = ANY(?)', companyId, ids)).map((p) => [Number(p.id), p])
  );
  const ctx = await priceContext(q, companyId, clientId);
  return list.map((it) => {
    const p = it && it.product_id ? products.get(Number(it.product_id)) : null;
    if (!p) return it;
    return {
      ...it,
      unit_price: missing(it.unit_price) ? effectivePrice(ctx, p).price : it.unit_price,
      description: missing(it.description) ? (p.description ? `${p.name} – ${p.description}` : p.name) : it.description,
      tax_rate: missing(it.tax_rate) ? Number(p.tax_rate) : it.tax_rate,
    };
  });
}

/**
 * Price lock (`companies.lock_prices`): product items must carry the price for the client and must not have an item
 * discount. Throws HTTP 400 with the first deviation. `fillProductDefaults` fills in missing prices.
 */
async function assertLockedPrices(q, companyId, clientId, items) {
  const lines = (items || []).filter((it) => it && it.product_id);
  if (!lines.length) return;
  const ids = [...new Set(lines.map((it) => Number(it.product_id)))];
  const products = new Map(
    (await q.all('SELECT id, name, price FROM products WHERE company_id=? AND id = ANY(?)', companyId, ids)).map((p) => [Number(p.id), p])
  );
  const ctx = await priceContext(q, companyId, clientId);
  for (const it of lines) {
    const p = products.get(Number(it.product_id));
    if (!p) continue;
    const expected = effectivePrice(ctx, p).price;
    if (!missing(it.unit_price) && Math.abs(Number(it.unit_price) - expected) > 0.005) {
      throw Object.assign(
        new Error(`Preise sind gesperrt: „${p.name}“ kostet für diesen Kunden ${expected.toFixed(2)} (angegeben ${Number(it.unit_price).toFixed(2)}). Abweichen dürfen nur Eigentümer und Administratoren.`),
        { status: 400 }
      );
    }
    if (Number(it.discount) > 0) {
      throw Object.assign(new Error(`Preise sind gesperrt: kein Positionsrabatt auf „${p.name}“. Abweichen dürfen nur Eigentümer und Administratoren.`), { status: 400 });
    }
  }
}

const LOCKABLE = { invoices: 'invoices', quotes: 'quotes', recurring_invoices: 'recurring_invoices', recurring_quotes: 'recurring_quotes' };
/** Item table and foreign key per lockable table (stored items when the client changes). */
const ITEMS_OF = {
  invoices: ['invoice_items', 'invoice_id'],
  quotes: ['quote_items', 'quote_id'],
  recurring_invoices: ['recurring_invoice_items', 'recurring_invoice_id'],
  recurring_quotes: ['recurring_quote_items', 'recurring_quote_id'],
};

/**
 * For routes: lock only if switched on, items were sent along and there is no write right for "Verwaltung".
 * Without `client_id` in the body (change), the client of the existing record applies (`table` from LOCKABLE, `id`).
 * @param {any} req
 * @param {{ items: any, clientId?: any, table?: string, id?: any, body?: any }} opts
 */
async function enforceLockedPrices(req, { items, clientId, table, id, body = null }) {
  if (!req.company.lock_prices || req.can('admin', 'write')) return;
  // Even without items: a document discount or foreign currency would undercut the locked price just as well
  if (body && Number(body.discount) > 0) {
    throw Object.assign(new Error('Preise sind gesperrt: kein Belegrabatt. Abweichen dürfen nur Eigentümer und Administratoren.'), { status: 400 });
  }
  const companyCurrency = req.company.currency || 'EUR';
  if (body && body.currency && String(body.currency).toUpperCase() !== companyCurrency) {
    throw Object.assign(
      new Error(`Preise sind gesperrt: Belege nur in der Firmenwährung ${companyCurrency}. Abweichen dürfen nur Eigentümer und Administratoren.`),
      { status: 400 }
    );
  }
  if (!Array.isArray(items)) {
    // Change of client without items: the stored prices must be right for the new client too
    if (!clientId || !ITEMS_OF[table] || !id) return;
    const owner = await db.get(`SELECT id FROM ${LOCKABLE[table]} WHERE id=? AND company_id=?`, id, req.company.id);
    if (!owner) return;
    const [itemTable, fk] = ITEMS_OF[table];
    items = await db.all(`SELECT product_id, unit_price, discount FROM ${itemTable} WHERE ${fk}=?`, owner.id);
  }
  let client = clientId;
  if (!client && LOCKABLE[table] && id) {
    const row = await db.get(`SELECT client_id FROM ${LOCKABLE[table]} WHERE id=? AND company_id=?`, id, req.company.id);
    client = row && row.client_id;
  }
  await assertLockedPrices(db, req.company.id, client, items);
}

/**
 * With a price lock, list, client and group prices and group discounts determine the only permitted price –
 * then only those who may also deviate from locked prices (administration) may change them. Without a lock: module
 * right.
 * @param {any} req
 * @param {boolean} [touchesPrice] does the change concern price/discount/tax rate at all?
 */
function assertPriceChangeAllowed(req, touchesPrice = true) {
  if (!touchesPrice || !req.company.lock_prices || req.can('admin', 'write')) return;
  throw Object.assign(new Error('Preise sind gesperrt: Preise und Rabatte ändern nur Eigentümer und Administratoren.'), { status: 403 });
}

module.exports = { priceContext, effectivePrice, fillProductDefaults, assertLockedPrices, enforceLockedPrices, assertPriceChangeAllowed };
