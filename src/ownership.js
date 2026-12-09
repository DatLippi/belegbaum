'use strict';

/**
 * Mandantenprüfung für referenzierte IDs aus dem Request (Kunde, Rechnung, Projekt …).
 *
 * Routen dürfen IDs aus dem Body nur übernehmen, wenn der Datensatz zur aktuellen Firma
 * gehört – sonst könnten z. B. Zahlungen auf fremde Rechnungen gebucht oder fremde
 * Kundendaten über einen eigenen Beleg ausgelesen werden.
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
  // Benutzer-ID eines Mitglieds der Firma (z. B. zuständige Person einer Aufgabe)
  member: { table: 'company_users', label: 'Teammitglied', idCol: 'user_id' },
};

const isEmpty = (v) => v === undefined || v === null || v === '' || v === 0;

/**
 * Wirft HTTP 400, wenn eine der angegebenen IDs nicht zur Firma gehört.
 * Leere Werte sind erlaubt (optionale Verweise); Arrays werden einzeln geprüft.
 *
 * @param {number} companyId
 * @param {Partial<Record<keyof typeof KINDS, any>>} refs z. B. { client: b.client_id, product: [..] }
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

/** Produkt-IDs aus Belegpositionen. */
const itemProducts = (items) => (Array.isArray(items) ? items.map((it) => it && it.product_id) : []);

module.exports = { assertOwned, itemProducts };
