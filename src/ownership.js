'use strict';

/**
 * Tenant check for IDs referenced in the request (client, invoice, project …).
 *
 * Routes may take IDs from the body only if the record belongs to the current company – otherwise,
 * for example, payments could be booked on foreign invoices or foreign client data could be read
 * through one's own document.
 */

const db = require('./db');

const KINDS = {
  client: { table: 'clients', label: 'Kunde' },
  group: { table: 'client_groups', label: 'Kundengruppe' },
  invoice: { table: 'invoices', label: 'Rechnung' },
  quote: { table: 'quotes', label: 'Angebot' },
  project: { table: 'projects', label: 'Projekt' },
  task: { table: 'tasks', label: 'Aufgabe' },
  vendor: { table: 'vendors', label: 'Lieferant' },
  product: { table: 'products', label: 'Produkt' },
  payment: { table: 'payments', label: 'Zahlung' },
  expense: { table: 'expenses', label: 'Ausgabe' },
  purchase_order: { table: 'purchase_orders', label: 'Bestellung' },
  time: { table: 'time_entries', label: 'Zeiteintrag' },
  // user ID of a member of the company (e.g. person responsible for a task)
  member: { table: 'company_users', label: 'Teammitglied', idCol: 'user_id' },
};

const isEmpty = (v) => v === undefined || v === null || v === '' || v === 0;

/**
 * Throws HTTP 400 if one of the given IDs does not belong to the company.
 * Empty values are allowed (optional references); arrays are checked one by one.
 *
 * @param {number} companyId
 * @param {Partial<Record<keyof typeof KINDS, any>>} refs e.g. { client: b.client_id, product: [..] }
 */
async function assertOwned(companyId, refs, q = db) {
  for (const [kind, value] of Object.entries(refs)) {
    const def = KINDS[kind];
    if (!def) throw new Error(`Unbekannter Verweistyp: ${kind}`);
    const ids = [...new Set((Array.isArray(value) ? value : [value]).filter((v) => !isEmpty(v)).map(Number))];
    if (!ids.length) continue;
    if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
      throw Object.assign(new Error(`${def.label} nicht gefunden.`), { status: 400 });
    }
    const row = await q.get(`SELECT COUNT(*) AS n FROM ${def.table} WHERE company_id=? AND ${def.idCol || 'id'} = ANY(?)`, companyId, ids);
    if (!row || row.n !== ids.length) {
      throw Object.assign(new Error(`${def.label} nicht gefunden.`), { status: 400 });
    }
  }
}

/** Product IDs from document items. */
const itemProducts = (items) => (Array.isArray(items) ? items.map((it) => it && it.product_id) : []);

module.exports = { assertOwned, itemProducts };
