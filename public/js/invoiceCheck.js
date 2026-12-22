// Was auf einer Rechnung noch fehlt, bevor sie ausgestellt wird, und das vorbelegte Fälligkeitsdatum. Reine Funktionen
// ohne DOM, geprüft in test/invoiceCheck.test.js; die Rückfrage dazu steht in views/documents.js.
import { todayIso } from './ui.js';

const blank = (v) => !String(v ?? '').trim();

/**
 * Angaben, die vor dem Ausstellen noch fehlen, in der Reihenfolge des Belegs. Die Fälligkeit ist eine Empfehlung, keine Pflicht.
 * `company.*` ergänzt man in den Einstellungen, `client.address` beim Kunden, `invoice.due_date` in der Rechnung.
 * @param {Record<string, any>} invoice  Rechnung mit `client`
 * @param {Record<string, any>} company
 * @returns {string[]}
 */
export function missingInvoiceDetails(invoice, company) {
  const client = invoice.client || {};
  const missing = [];
  if (blank(company.address1) || blank(company.postal_code) || blank(company.city)) missing.push('company.address');
  if (blank(company.vat_number) && blank(company.tax_number)) missing.push('company.tax');
  if (blank(client.address1) || blank(client.postal_code) || blank(client.city)) missing.push('client.address');
  if (blank(invoice.due_date)) missing.push('invoice.due_date');
  return missing;
}

/**
 * Fälligkeit aus Rechnungsdatum und Zahlungsziel der Firma. Ohne gültiges Datum leer; ohne Zahlungsziel gelten 14 Tage
 * wie im Backend (src/db.js), 0 heißt sofort fällig.
 * @param {string} invoiceDate  JJJJ-MM-TT
 * @param {number | string | null | undefined} termDays
 */
export function dueDateFor(invoiceDate, termDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(invoiceDate || ''));
  if (!m) return '';
  const days = blank(termDays) || !(Number(termDays) >= 0) ? 14 : Math.floor(Number(termDays));
  return todayIso(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
}
