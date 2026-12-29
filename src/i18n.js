'use strict';

/**
 * Minimal translation system (German/English) for server-generated
 * content (PDF, email). The language comes from `companies.locale`.
 */

const DICT = {
  de: {
    invoice: 'Rechnung',
    quote: 'Angebot',
    credit: 'Gutschrift',
    proforma: 'Proforma-Rechnung',
    deposit: 'Anzahlungsrechnung',
    deposit_line: 'Anzahlung {percent} % auf Angebot {quote}',
    deposit_deduction: 'abzgl. Anzahlung {number} vom {date}',
    deposit_rate_suffix: ', USt {rate} %',
    tax_rate: 'MwSt. {rate} %',
    number: 'Nr.',
    invoice_date: 'Rechnungsdatum',
    quote_date: 'Datum',
    service_date: 'Leistungsdatum',
    service_period: 'Leistungszeitraum',
    due_date: 'Fällig',
    valid_until: 'Gültig bis',
    po_number: 'Ihre Bestellnr.',
    recipient: 'Empfänger',
    vat_id: 'USt-IdNr.',
    tax_number: 'Steuernummer',
    col_pos: 'Pos',
    col_description: 'Beschreibung',
    col_qty: 'Menge',
    col_unit_price: 'Einzelpreis',
    col_tax: 'MwSt',
    col_total: 'Betrag',
    subtotal: 'Zwischensumme',
    discount: 'Rabatt',
    tax: 'MwSt.',
    total: 'Gesamt',
    amount_paid: 'Bereits bezahlt',
    cash_discount: 'Skonto',
    cash_discount_terms: '{percent} % Skonto bei Zahlung bis {date}: {payable} statt {total}.',
    cash_discount_deduction: 'abzgl. Skonto zu Rechnung {number}',
    balance: 'Offener Betrag',
    terms: 'Zahlungsbedingungen',
    bank_details: 'Bankverbindung',
    tax_notice: 'Steuerhinweis',
    notes: 'Hinweise',
    footer: 'Fußtext',
    page: 'Seite',
    of: 'von',
    status_draft: 'ENTWURF',
    status_sent: 'OFFEN',
    status_viewed: 'ANGESEHEN',
    status_partial: 'TEILZAHLUNG',
    status_paid: 'BEZAHLT',
    status_overdue: 'ÜBERFÄLLIG',
    status_cancelled: 'STORNIERT',
    status_approved: 'ANGENOMMEN',
    status_expired: 'ABGELAUFEN',
    status_converted: 'UMGEWANDELT',
    tax_reverse_charge: 'Steuerschuldnerschaft des Leistungsempfängers (Reverse-Charge-Verfahren).',
    tax_intra_eu: 'Innergemeinschaftliche Lieferung/Leistung – steuerfrei nach § 4 Nr. 1b UStG.',
    tax_export: 'Ausfuhrlieferung – steuerfrei.',
    tax_small_business: 'Steuerbefreiung für Kleinunternehmer nach § 19 UStG. Es wird keine Umsatzsteuer berechnet.',
  },
  en: {
    invoice: 'Invoice',
    quote: 'Quote',
    credit: 'Credit note',
    proforma: 'Proforma invoice',
    deposit: 'Deposit invoice',
    deposit_line: 'Deposit {percent} % on quote {quote}',
    deposit_deduction: 'less deposit {number} dated {date}',
    deposit_rate_suffix: ', VAT {rate} %',
    tax_rate: 'VAT {rate} %',
    number: 'No.',
    invoice_date: 'Invoice date',
    quote_date: 'Date',
    service_date: 'Date of supply',
    service_period: 'Service period',
    due_date: 'Due',
    valid_until: 'Valid until',
    po_number: 'Your PO no.',
    recipient: 'Bill to',
    vat_id: 'VAT ID',
    tax_number: 'Tax number',
    col_pos: 'Pos',
    col_description: 'Description',
    col_qty: 'Qty',
    col_unit_price: 'Unit price',
    col_tax: 'VAT',
    col_total: 'Amount',
    subtotal: 'Subtotal',
    discount: 'Discount',
    tax: 'VAT',
    total: 'Total',
    amount_paid: 'Amount paid',
    cash_discount: 'Cash discount',
    cash_discount_terms: '{percent} % cash discount for payment by {date}: {payable} instead of {total}.',
    cash_discount_deduction: 'less cash discount on invoice {number}',
    balance: 'Balance due',
    terms: 'Payment terms',
    bank_details: 'Bank details',
    tax_notice: 'Tax notice',
    notes: 'Notes',
    footer: 'Footer',
    page: 'Page',
    of: 'of',
    status_draft: 'DRAFT',
    status_sent: 'OPEN',
    status_viewed: 'VIEWED',
    status_partial: 'PARTIALLY PAID',
    status_paid: 'PAID',
    status_overdue: 'OVERDUE',
    status_cancelled: 'CANCELLED',
    status_approved: 'APPROVED',
    status_expired: 'EXPIRED',
    status_converted: 'CONVERTED',
    tax_reverse_charge: 'Reverse charge: VAT is due by the recipient of the service.',
    tax_intra_eu: 'Intra-Community supply/service – VAT exempt.',
    tax_export: 'Export delivery – VAT exempt.',
    tax_small_business: 'VAT exemption for small businesses (section 19 of the German VAT Act, UStG). No VAT is charged.',
  },
};

const SUPPORTED = Object.keys(DICT);
const normalize = (locale) => (SUPPORTED.includes(String(locale || '').slice(0, 2)) ? String(locale).slice(0, 2) : 'de');

function t(locale, key, vars) {
  const lang = normalize(locale);
  let s = (DICT[lang] && DICT[lang][key]) || (DICT.de && DICT.de[key]) || key;
  if (vars) {
    s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? vars[k] : `{${k}}`));
  }
  return s;
}

/** Creates a translation function bound to one language. */
function translator(locale) {
  const lang = normalize(locale);
  return (key, vars) => t(lang, key, vars);
}

module.exports = { t, translator, normalize, SUPPORTED, DICT };
