'use strict';

const db = require('./db');
const { round } = require('./utils');

/**
 * Preisregeln je Kunde: Kundenpreis → Gruppenpreis → Listenpreis abzgl. Gruppenrabatt → Listenpreis.
 * `q` ist `db` oder der Executor einer Transaktion.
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
 * Positionen mit `product_id` ergänzen: fehlender Einzelpreis → Preis für diesen Kunden (siehe oben),
 * fehlende Beschreibung/Steuersatz → Werte des Produkts. Angegebene Werte bleiben unverändert.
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
 * Preissperre (`companies.lock_prices`): Produktpositionen müssen den Preis für den Kunden tragen und dürfen keinen
 * Positionsrabatt haben. Wirft HTTP 400 mit der ersten Abweichung. Fehlende Preise ergänzt `fillProductDefaults`.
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
/** Positionstabelle und Fremdschlüssel je sperrbarer Tabelle (gespeicherte Positionen beim Kundenwechsel). */
const ITEMS_OF = {
  invoices: ['invoice_items', 'invoice_id'],
  quotes: ['quote_items', 'quote_id'],
  recurring_invoices: ['recurring_invoice_items', 'recurring_invoice_id'],
  recurring_quotes: ['recurring_quote_items', 'recurring_quote_id'],
};

/**
 * Für Routen: Sperre nur, wenn eingeschaltet, Positionen mitgeschickt und ohne Schreibrecht „Verwaltung“.
 * Ohne `client_id` im Body (Ändern) gilt der Kunde des bestehenden Datensatzes (`table` aus LOCKABLE, `id`).
 * @param {any} req
 * @param {{ items: any, clientId?: any, table?: string, id?: any, body?: any }} opts
 */
async function enforceLockedPrices(req, { items, clientId, table, id, body = null }) {
  if (!req.company.lock_prices || req.can('admin', 'write')) return;
  // Auch ohne Positionen: Belegrabatt und Fremdwährung würden den gesperrten Preis ebenso unterlaufen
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
    // Kundenwechsel ohne Positionen: Die gespeicherten Preise müssen auch für den neuen Kunden stimmen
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
 * Bei Preissperre bestimmen Listen-, Kunden- und Gruppenpreise sowie Gruppenrabatte den einzig zulässigen Preis –
 * ändern darf sie dann nur, wer auch von gesperrten Preisen abweichen darf (Verwaltung). Ohne Sperre: Modulrecht.
 * @param {any} req
 * @param {boolean} [touchesPrice] betrifft die Änderung überhaupt Preis/Rabatt/Steuersatz?
 */
function assertPriceChangeAllowed(req, touchesPrice = true) {
  if (!touchesPrice || !req.company.lock_prices || req.can('admin', 'write')) return;
  throw Object.assign(new Error('Preise sind gesperrt: Preise und Rabatte ändern nur Eigentümer und Administratoren.'), { status: 403 });
}

module.exports = { priceContext, effectivePrice, fillProductDefaults, assertLockedPrices, enforceLockedPrices, assertPriceChangeAllowed };
