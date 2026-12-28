'use strict';

const db = require('./db');
const { businessClock } = require('./utils');

/*
 * Formula injection: Excel/LibreOffice evaluate cells that start with = + - @ tab or CR as a formula (=HYPERLINK(…),
 * DDE). Such texts get a leading ' (OWASP). Values consisting only of digits, spaces and arithmetic signs are exempt –
 * negative amounts (-12.50), phone numbers (+49 30 1234-5) –, because without letters and special characters such as
 * | ! there is neither a function call nor a cell reference.
 */
const FORMULA_START = /^[=+\-@\t\r]/;
const HARMLESS = /^[\d\s+\-().,/]*$/;

function neutralizeFormula(s) {
  return FORMULA_START.test(s) && !HARMLESS.test(s) ? "'" + s : s;
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = neutralizeFormula(String(v));
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * Text field in the DATEV booking batch: the lines are written without quotation marks, so `;`, `"` and line breaks
 * would break the format – they are replaced by spaces; formulas are defused as in `csvEscape()`.
 */
function datevText(v) {
  return neutralizeFormula(String(v == null ? '' : v).replace(/[;"\r\n]+/g, ' '));
}

/** CSV with semicolons (German Excel format) and a BOM for umlauts. */
function toCsv(columns, rows) {
  const head = columns.map((c) => csvEscape(c.label)).join(';');
  const body = rows
    .map((r) => columns.map((c) => csvEscape(typeof c.value === 'function' ? c.value(r) : r[c.key])).join(';'))
    .join('\r\n');
  return '\ufeff' + head + '\r\n' + body + '\r\n';
}

const dateStr = (d) => (d ? String(d).slice(0, 10) : '');
const deDate = (d) => {
  const s = dateStr(d);
  const [y, m, day] = s.split('-');
  return y && m && day ? `${day}.${m}.${y}` : '';
};

async function invoiceList(company, { from = "", to = "" }) {
  const rows = await db.all(
    `SELECT i.*, c.name AS client_name FROM invoices i JOIN clients c ON c.id=i.client_id
     WHERE i.company_id=? ${from ? 'AND i.invoice_date >= ?' : ''} ${to ? 'AND i.invoice_date <= ?' : ''}
     ORDER BY i.invoice_date`,
    ...[company.id, ...(from ? [from] : []), ...(to ? [to] : [])]
  );
  return toCsv(
    [
      { label: 'Nummer', key: 'number' },
      { label: 'Typ', value: (r) => r.invoice_type },
      { label: 'Kunde', key: 'client_name' },
      { label: 'Datum', value: (r) => deDate(r.invoice_date) },
      { label: 'Fällig', value: (r) => deDate(r.due_date) },
      { label: 'Status', key: 'status' },
      { label: 'Netto', key: 'subtotal' },
      { label: 'Rabatt', key: 'discount_total' },
      { label: 'USt.', key: 'tax_total' },
      { label: 'Gesamt', key: 'total' },
      { label: 'Bezahlt', key: 'amount_paid' },
      { label: 'Offen', key: 'balance' },
      { label: 'Währung', key: 'currency' },
    ],
    rows
  );
}

async function expenseList(company, { from = "", to = "" }) {
  const rows = await db.all(
    `SELECT e.*, c.name AS client_name, v.name AS vendor_name FROM expenses e
     LEFT JOIN clients c ON c.id=e.client_id LEFT JOIN vendors v ON v.id=e.vendor_id
     WHERE e.company_id=? ${from ? 'AND e.expense_date >= ?' : ''} ${to ? 'AND e.expense_date <= ?' : ''}
     ORDER BY e.expense_date`,
    ...[company.id, ...(from ? [from] : []), ...(to ? [to] : [])]
  );
  return toCsv(
    [
      { label: 'Datum', value: (r) => deDate(r.expense_date) },
      { label: 'Lieferant', value: (r) => r.vendor_name || r.vendor },
      { label: 'Kategorie', key: 'category' },
      { label: 'Kunde', key: 'client_name' },
      { label: 'Netto', value: (r) => (Number(r.amount) - Number(r.tax_amount)).toFixed(2) },
      { label: 'Steuer', key: 'tax_amount' },
      { label: 'Brutto', key: 'amount' },
      { label: 'Weiterberechnung', value: (r) => (r.billable ? 'ja' : 'nein') },
      { label: 'Notiz', key: 'notes' },
    ],
    rows
  );
}

async function paymentList(company, { from = "", to = "" }) {
  const rows = await db.all(
    `SELECT p.*, c.name AS client_name, i.number AS invoice_number FROM payments p
     JOIN clients c ON c.id=p.client_id LEFT JOIN invoices i ON i.id=p.invoice_id
     WHERE p.company_id=? ${from ? 'AND p.payment_date >= ?' : ''} ${to ? 'AND p.payment_date <= ?' : ''}
     ORDER BY p.payment_date`,
    ...[company.id, ...(from ? [from] : []), ...(to ? [to] : [])]
  );
  return toCsv(
    [
      { label: 'Nummer', key: 'number' },
      { label: 'Datum', value: (r) => deDate(r.payment_date) },
      { label: 'Kunde', key: 'client_name' },
      { label: 'Rechnung', key: 'invoice_number' },
      { label: 'Betrag', key: 'amount' },
      { label: 'Methode', key: 'method' },
      { label: 'Referenz', key: 'transaction_reference' },
    ],
    rows
  );
}

async function clientList(company) {
  const rows = await db.all('SELECT * FROM clients WHERE company_id=? ORDER BY name', company.id);
  return toCsv(
    [
      { label: 'Name', key: 'name' },
      { label: 'Ansprechpartner', key: 'contact_name' },
      { label: 'E-Mail', key: 'email' },
      { label: 'Telefon', key: 'phone' },
      { label: 'Straße', key: 'address1' },
      { label: 'PLZ', key: 'postal_code' },
      { label: 'Ort', key: 'city' },
      { label: 'Land', key: 'country' },
      { label: 'USt-IdNr.', key: 'vat_number' },
      { label: 'Währung', key: 'currency' },
    ],
    rows
  );
}

async function productList(company) {
  const rows = await db.all('SELECT * FROM products WHERE company_id=? ORDER BY name', company.id);
  return toCsv(
    [
      { label: 'Bezeichnung', key: 'name' },
      { label: 'Beschreibung', key: 'description' },
      { label: 'Preis', key: 'price' },
      { label: 'Einheit', key: 'unit' },
      { label: 'Steuersatz', key: 'tax_rate' },
    ],
    rows
  );
}

/** Simplified DATEV booking batch (EXTF, category 21). */
async function datevExtf(company, { from = "", to = "" }) {
  const invoices = await db.all(
    `SELECT i.*, c.name AS client_name FROM invoices i JOIN clients c ON c.id=i.client_id
     WHERE i.company_id=? AND i.status!='cancelled' ${from ? 'AND i.invoice_date >= ?' : ''} ${to ? 'AND i.invoice_date <= ?' : ''}
     ORDER BY i.invoice_date`,
    ...[company.id, ...(from ? [from] : []), ...(to ? [to] : [])]
  );
  const expenses = await db.all(
    `SELECT * FROM expenses WHERE company_id=? ${from ? 'AND expense_date >= ?' : ''} ${to ? 'AND expense_date <= ?' : ''}
     ORDER BY expense_date`,
    ...[company.id, ...(from ? [from] : []), ...(to ? [to] : [])]
  );

  // "Created at" in the header of the booking batch: local time of the company, not the (mostly UTC) time of the server
  const c = businessClock();
  const stamp = `${c.year}${c.month}${c.day}${c.hour}${c.minute}${c.second}`;
  const revenueAccount = company.datev_account_revenue || '8400';
  const debitAccount = company.datev_account_debit || '1200';

  const header = [
    'EXTF', '700', '21', 'Buchungsstapel', '13', stamp, '', '', 'Belegbaum',
    datevText(company.name), datevText(company.datev_consultant_number), datevText(company.datev_client_number),
    (from || `${c.year}0101`).replace(/-/g, ''), '4', (from || '').replace(/-/g, ''), (to || '').replace(/-/g, ''),
    datevText(`Belegbaum Export ${company.name || ''}`), '', '0', '0', '0', '', '', '', '', '', '', '', '', '', '', '', '',
  ].join(';');

  const rows = [];
  for (const inv of invoices) {
    // Net after the document discount: `subtotal` is the sum of the items before it
    const net = Number(inv.subtotal) - Number(inv.discount_total);
    rows.push([
      `${debitAccount}`, `${revenueAccount}`, deDate(inv.invoice_date).replace(/\./g, ''),
      datevText(inv.number).slice(0, 12), datevText(inv.client_name).slice(0, 30),
      net.toFixed(2), 'S', '', '', '', '0',
    ].join(';'));
    if (Number(inv.tax_total) > 0) {
      rows.push([
        `${revenueAccount}`, '1776', deDate(inv.invoice_date).replace(/\./g, ''),
        datevText(inv.number).slice(0, 12), datevText('USt. ' + inv.number), Number(inv.tax_total).toFixed(2), 'H', '', '', '', '0',
      ].join(';'));
    }
  }
  for (const e of expenses) {
    rows.push([
      `${company.datev_account_debit || '1200'}`, '1200', deDate(e.expense_date).replace(/\./g, ''),
      `AUS${e.id}`, datevText(e.vendor || e.category || 'Ausgabe').slice(0, 30),
      Number(e.amount).toFixed(2), 'H', '', '', '', '0',
    ].join(';'));
  }

  return '\ufeff' + header + '\r\n' + rows.join('\r\n') + '\r\n';
}

/* ---------------------------------------------------------------- *
 * XRechnung (UBL 2.1, EN16931 / XRechnung 3.0)
 * ---------------------------------------------------------------- */
function xmlEscape(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
const amt = (n) => (Number(n) || 0).toFixed(2);

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Prepare the totals for the XRechnung per tax rate so that the EN16931 calculation rules
 * work out: BT-106 (Σ item net amounts) − BT-107 (document discount, shown as an allowance
 * per tax rate) = BT-109; BT-109 + BT-110 (Σ tax per rate) = BT-112 = BT-115.
 *
 * Deposit deduction lines (quantity −1, positive price) of a final invoice are normal items
 * with a negative net amount; this corrects net and tax of the deposit per tax rate
 * (§ 14 Abs. 5 UStG). BT-113 (PrepaidAmount) is deliberately NOT used – it only reduces the
 * amount payable, not the tax, and would count the deposit already deducted twice.
 * Limitation: tax is rounded per rate; with a document discount and odd amounts, BT-112
 * may differ from the stored invoice total by one cent.
 */
function xrechnungTotals(invoice, items) {
  const groups = new Map();
  for (const it of items) {
    const rate = Number(it.tax_rate) || 0;
    const g = groups.get(rate) || { rate, net: 0, eligible: 0, allowance: 0 };
    const net = Number(it.line_total) || 0;
    g.net += net;
    if (!it.deposit_invoice_id) g.eligible += net;
    groups.set(rate, g);
  }
  const list = [...groups.values()];
  const discountTotal = r2(invoice.discount_total);
  const eligibleSum = list.reduce((s, g) => s + Math.max(0, g.eligible), 0);
  if (discountTotal > 0 && eligibleSum > 0) {
    let rest = discountTotal;
    const withBase = list.filter((g) => g.eligible > 0);
    withBase.forEach((g, i) => {
      g.allowance = i === withBase.length - 1 ? r2(rest) : r2((discountTotal * g.eligible) / eligibleSum);
      rest = r2(rest - g.allowance);
    });
  }
  for (const g of list) {
    g.net = r2(g.net);
    g.taxable = r2(g.net - g.allowance);
    g.tax = r2((g.taxable * g.rate) / 100);
  }
  const lineSum = r2(list.reduce((s, g) => s + g.net, 0));
  const allowanceSum = r2(list.reduce((s, g) => s + g.allowance, 0));
  const taxExclusive = r2(lineSum - allowanceSum);
  const taxTotal = r2(list.reduce((s, g) => s + g.tax, 0));
  const taxInclusive = r2(taxExclusive + taxTotal);
  return { groups: list, lineSum, allowanceSum, taxExclusive, taxTotal, taxInclusive, payable: taxInclusive };
}

/** Identifier of XRechnung 3.0 (BT-24) as the KoSIT test catalogue expects it (BR-DE-21). */
const XRECHNUNG_ID = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';

// Country names from the free-text field "Land" → ISO 3166-1 alpha-2 (two-letter codes are taken over directly)
const COUNTRY_CODES = {
  deutschland: 'DE', germany: 'DE', 'bundesrepublik deutschland': 'DE', österreich: 'AT', oesterreich: 'AT', austria: 'AT',
  schweiz: 'CH', switzerland: 'CH', liechtenstein: 'LI', frankreich: 'FR', france: 'FR', italien: 'IT', italy: 'IT',
  spanien: 'ES', spain: 'ES', portugal: 'PT', niederlande: 'NL', netherlands: 'NL', holland: 'NL', belgien: 'BE',
  belgium: 'BE', luxemburg: 'LU', luxembourg: 'LU', polen: 'PL', poland: 'PL', tschechien: 'CZ', czechia: 'CZ',
  'czech republic': 'CZ', slowakei: 'SK', slovakia: 'SK', slowenien: 'SI', slovenia: 'SI', ungarn: 'HU', hungary: 'HU',
  kroatien: 'HR', croatia: 'HR', rumänien: 'RO', romania: 'RO', bulgarien: 'BG', bulgaria: 'BG', griechenland: 'GR',
  greece: 'GR', zypern: 'CY', cyprus: 'CY', malta: 'MT', dänemark: 'DK', daenemark: 'DK', denmark: 'DK', schweden: 'SE',
  sweden: 'SE', finnland: 'FI', finland: 'FI', norwegen: 'NO', norway: 'NO', irland: 'IE', ireland: 'IE', estland: 'EE',
  estonia: 'EE', lettland: 'LV', latvia: 'LV', litauen: 'LT', lithuania: 'LT', 'vereinigtes königreich': 'GB',
  großbritannien: 'GB', grossbritannien: 'GB', 'united kingdom': 'GB', uk: 'GB', england: 'GB', usa: 'US',
  'vereinigte staaten': 'US', 'united states': 'US', türkei: 'TR', turkey: 'TR',
};

/** ISO country code for a country name; empty → `fallback` (Germany), unknown → null. */
function countryCode(country, fallback = 'DE') {
  const v = String(country || '').trim();
  if (!v) return fallback;
  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
  return COUNTRY_CODES[v.toLowerCase()] || null;
}

/** IBAN check digits according to ISO 13616 (mod 97). */
function validIban(iban) {
  const s = String(iban || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const ch of digits) rest = (rest * 10 + Number(ch)) % 97;
  return rest === 1;
}

/** Read IBAN and BIC from the company's free-text bank details; only an IBAN with valid check digits counts. */
function bankAccount(text) {
  const src = String(text || '').toUpperCase();
  let iban = null;
  for (const m of src.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,32}/g)) {
    const compact = m[0].replace(/\s+/g, '');
    for (let len = Math.min(compact.length, 34); len >= 15 && !iban; len--) {
      if (validIban(compact.slice(0, len))) iban = compact.slice(0, len);
    }
    if (iban) break;
  }
  const bic = /\bBIC\b[:\s]*([A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/.exec(src);
  return { iban, bic: bic ? bic[1] : null };
}

// Tax exemptions per tax mode (UNTDID 5305 + VATEX code, reason BT-120/BT-121)
const TAX_EXEMPTION = {
  reverse_charge: { id: 'AE', code: 'VATEX-EU-AE', reason: 'Steuerschuldnerschaft des Leistungsempfängers (Reverse-Charge-Verfahren)' },
  intra_eu: { id: 'K', code: 'VATEX-EU-IC', reason: 'Steuerfreie innergemeinschaftliche Lieferung' },
  export: { id: 'G', code: 'VATEX-EU-G', reason: 'Steuerfreie Ausfuhrlieferung' },
};
/** VAT category (BT-151/BT-118) from the tax mode of the document and the tax rate. */
function taxCategory(mode, rate) {
  const ex = TAX_EXEMPTION[mode];
  if (ex) return { ...ex, rate: 0 };
  return Number(rate) === 0 ? { id: 'Z', rate: 0 } : { id: 'S', rate: Number(rate) };
}

/**
 * Check the mandatory details for a valid XRechnung before exporting. Returns a list of
 * `{ level: 'error'|'warning', field, message }`; errors make the XRechnung invalid.
 * With `profile: 'en16931'` (ZUGFeRD/Factur-X) the details required only in the XRechnung are dropped:
 * contact of the seller, electronic addresses and Leitweg-ID.
 * @param {{ profile?: 'xrechnung'|'en16931' }} [opts]
 */
function xrechnungIssues(invoice, company, client, items = [], opts = {}) {
  const xr = (opts.profile || 'xrechnung') === 'xrechnung';
  const issues = [];
  const err = (field, message) => issues.push({ level: 'error', field, message });
  const warn = (field, message) => issues.push({ level: 'warning', field, message });
  const has = (v) => String(v ?? '').trim() !== '';
  const isCredit = invoice.invoice_type === 'credit';
  const mode = invoice.tax_mode || 'standard';

  if (xr && !has(company.email)) err('company.email', 'The company has no email address (electronic address and contact of the seller).');
  if (xr && !has(company.phone)) err('company.phone', 'The company has no phone number (contact of the seller).');
  else if (xr && (String(company.phone).match(/\d/g) || []).length < 3) warn('company.phone', 'The phone number of the company should contain at least three digits.');
  if (!has(company.postal_code) || !has(company.city)) err('company.address', 'Postcode and town of the company are missing.');
  if (!countryCode(company.country_code || company.country)) err('company.country', `Country of the company “${company.country}” not recognised – please enter a country name or ISO code (e.g. DE).`);
  if (!has(company.vat_number) && !has(company.tax_number)) err('company.vat_number', 'VAT ID or tax number of the company is missing.');
  else if (['intra_eu', 'export'].includes(mode) && !has(company.vat_number)) err('company.vat_number', 'The VAT ID of the company is mandatory for intra-community supplies and exports.');
  if (['reverse_charge', 'intra_eu'].includes(mode) && !has(client.vat_number)) err('client.vat_number', 'VAT ID of the client is missing (mandatory for reverse charge and intra-community supplies).');

  if (xr && !has(client.email)) err('client.email', 'The client has no email address (electronic address of the buyer).');
  if (!has(client.postal_code) || !has(client.city)) err('client.address', 'Postcode and town of the client are missing.');
  if (!countryCode(client.country_code || client.country)) err('client.country', `Country of the client “${client.country}” not recognised – please enter a country name or ISO code.`);
  if (xr && !has(client.buyer_reference) && !(has(invoice.po_number) && !isCredit)) {
    warn('client.buyer_reference', 'The client has no Leitweg-ID/buyer reference – mandatory for public-sector clients; “n/a” is entered.');
  }

  const payable = xrechnungTotals(invoice, items).payable;
  if (!isCredit && payable > 0) {
    // Formally valid even without bank details (payment means "not specified"), but the recipient cannot transfer
    // automatically
    if (!bankAccount(company.bank_details).iban) warn('company.bank_details', 'No valid IBAN in the bank details of the company (Settings → Payments & bank) – the e-invoice then contains no transfer details.');
    if (!invoice.due_date && !has(invoice.terms)) err('invoice.due_date', 'Due date or payment terms of the invoice are missing.');
  } else if (isCredit && !xr && payable > 0 && !invoice.due_date && !has(invoice.terms)) {
    // In CII (ZUGFeRD) BR-CO-25 also applies to credit notes; the UBL CreditNote of the XRechnung does not check it
    err('invoice.terms', 'Payment terms of the credit note are missing (e.g. “The amount will be transferred to you.”).');
  }
  return issues;
}

/**
 * XRechnung 3.0 in UBL 2.1 (EN16931). Invoices as `Invoice` (380, deposit 386), credit notes as `CreditNote`
 * (381, with a reference to the original invoice in `invoice.credit_for`). `xrechnungIssues()` checks mandatory
 * details.
 */
function xrechnung(invoice, company, client, items) {
  // ISO letters only: the code stands unescaped in attributes/elements of the XML (no XML injection)
  const currency = String(invoice.currency || company.currency || 'EUR').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'EUR';
  const totals = xrechnungTotals(invoice, items);
  const isCredit = invoice.invoice_type === 'credit';
  const root = isCredit ? 'CreditNote' : 'Invoice';
  const mode = invoice.tax_mode || 'standard';
  const has = (v) => String(v ?? '').trim() !== '';
  const cc = (p) => countryCode(p.country_code || p.country) || 'DE';

  const taxCategoryXml = (rate, withReason) => {
    const c = taxCategory(mode, rate);
    const reason = withReason && c.code ? `<cbc:TaxExemptionReasonCode>${c.code}</cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>${xmlEscape(c.reason)}</cbc:TaxExemptionReason>` : '';
    return `<cac:TaxCategory><cbc:ID>${c.id}</cbc:ID><cbc:Percent>${amt(c.rate)}</cbc:Percent>${reason}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
  };
  // 386 = prepayment/deposit invoice, 380 = commercial invoice, 381 = credit note (UNTDID 1001)
  const typeCode = isCredit ? '381' : invoice.is_deposit ? '386' : '380';

  const address = (p) => `
      <cac:PostalAddress>
        ${has(p.address1) ? `<cbc:StreetName>${xmlEscape(p.address1)}</cbc:StreetName>` : ''}
        ${has(p.address2) ? `<cbc:AdditionalStreetName>${xmlEscape(p.address2)}</cbc:AdditionalStreetName>` : ''}
        <cbc:CityName>${xmlEscape(p.city)}</cbc:CityName>
        <cbc:PostalZone>${xmlEscape(p.postal_code)}</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>${cc(p)}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>`;
  const taxSchemes = (p, withTaxNumber) =>
    (has(p.vat_number) ? `<cac:PartyTaxScheme><cbc:CompanyID>${xmlEscape(p.vat_number)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '') +
    // Tax number as the tax registration of the seller (BT-32)
    (withTaxNumber && has(p.tax_number) ? `<cac:PartyTaxScheme><cbc:CompanyID>${xmlEscape(p.tax_number)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>FC</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '');
  const contact = (name, phone, email) =>
    has(name) || has(phone) || has(email)
      ? `<cac:Contact>${has(name) ? `<cbc:Name>${xmlEscape(name)}</cbc:Name>` : ''}${has(phone) ? `<cbc:Telephone>${xmlEscape(phone)}</cbc:Telephone>` : ''}${
          has(email) ? `<cbc:ElectronicMail>${xmlEscape(email)}</cbc:ElectronicMail>` : ''
        }</cac:Contact>`
      : '';

  const supplier = `
    <cac:Party>
      <cbc:EndpointID schemeID="EM">${xmlEscape(company.email)}</cbc:EndpointID>
      ${
        // Without a VAT ID, BR-CO-26 requires a seller identifier (BT-29): the tax number
        !has(company.vat_number) && has(company.tax_number) ? `<cac:PartyIdentification><cbc:ID>${xmlEscape(company.tax_number)}</cbc:ID></cac:PartyIdentification>` : ''
      }
      <cac:PartyName><cbc:Name>${xmlEscape(company.name)}</cbc:Name></cac:PartyName>${address(company)}
      ${taxSchemes(company, true)}
      <cac:PartyLegalEntity><cbc:RegistrationName>${xmlEscape(company.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
      ${contact(company.contact_name || company.name, company.phone, company.email)}
    </cac:Party>`;
  const customer = `
    <cac:Party>
      <cbc:EndpointID schemeID="EM">${xmlEscape(client.email)}</cbc:EndpointID>
      <cac:PartyName><cbc:Name>${xmlEscape(client.name)}</cbc:Name></cac:PartyName>${address(client)}
      ${taxSchemes(client, false)}
      <cac:PartyLegalEntity><cbc:RegistrationName>${xmlEscape(client.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
      ${contact(client.contact_name, client.phone, client.email)}
    </cac:Party>`;

  const lines = items
    .map((it, idx) => {
      // Show the item discount as an allowance, so that quantity × price − allowance = item net amount (BR-LIN)
      const gross = r2((Number(it.quantity) || 0) * (Number(it.unit_price) || 0));
      // BR-27: no negative price – move the sign into the quantity (quantity × price stays the same)
      const negPrice = (Number(it.unit_price) || 0) < 0;
      const qty = negPrice ? -(Number(it.quantity) || 0) : Number(it.quantity) || 0;
      const lineAllowance = r2(gross - (Number(it.line_total) || 0));
      const allowanceXml =
        lineAllowance > 0
          ? `
      <cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Rabatt</cbc:AllowanceChargeReason><cbc:Amount currencyID="${currency}">${amt(lineAllowance)}</cbc:Amount></cac:AllowanceCharge>`
          : '';
      const c = taxCategory(mode, it.tax_rate);
      return `
    <cac:${root}Line>
      <cbc:ID>${idx + 1}</cbc:ID>
      <cbc:${isCredit ? 'CreditedQuantity' : 'InvoicedQuantity'} unitCode="C62">${qty.toFixed(4)}</cbc:${isCredit ? 'CreditedQuantity' : 'InvoicedQuantity'}>
      <cbc:LineExtensionAmount currencyID="${currency}">${amt(it.line_total)}</cbc:LineExtensionAmount>${allowanceXml}
      <cac:Item>
        <cbc:Name>${xmlEscape(it.description)}</cbc:Name>
        <cac:ClassifiedTaxCategory>
          <cbc:ID>${c.id}</cbc:ID>
          <cbc:Percent>${amt(c.rate)}</cbc:Percent>
          <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
        </cac:ClassifiedTaxCategory>
      </cac:Item>
      <cac:Price><cbc:PriceAmount currencyID="${currency}">${amt(Math.abs(Number(it.unit_price) || 0))}</cbc:PriceAmount></cac:Price>
    </cac:${root}Line>`;
    })
    .join('');

  // Document discount per tax rate as an allowance at document level (BG-20)
  const allowances = totals.groups
    .filter((g) => g.allowance > 0)
    .map(
      (g) => `
  <cac:AllowanceCharge>
    <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
    <cbc:AllowanceChargeReason>Rabatt</cbc:AllowanceChargeReason>
    <cbc:Amount currencyID="${currency}">${amt(g.allowance)}</cbc:Amount>
    ${taxCategoryXml(g.rate, false)}
  </cac:AllowanceCharge>`
    )
    .join('');

  const taxSubtotals = totals.groups
    .map(
      (g) => `
      <cac:TaxSubtotal>
        <cbc:TaxableAmount currencyID="${currency}">${amt(g.taxable)}</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="${currency}">${amt(TAX_EXEMPTION[mode] ? 0 : g.tax)}</cbc:TaxAmount>
        ${taxCategoryXml(g.rate, true)}
      </cac:TaxSubtotal>`
    )
    .join('');

  // Preceding invoices (BG-3): applied deposits or the credited invoice
  const refs = [...(invoice.applied_deposits || [])];
  if (isCredit && (invoice.credit_for || invoice.po_number)) refs.push(invoice.credit_for || { number: invoice.po_number });
  const billingRefs = refs
    .map(
      (d) =>
        `<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${xmlEscape(d.number)}</cbc:ID>${
          d.invoice_date ? `<cbc:IssueDate>${dateStr(d.invoice_date)}</cbc:IssueDate>` : ''
        }</cac:InvoiceDocumentReference></cac:BillingReference>`
    )
    .join('\n  ');

  // Leitweg-ID/buyer reference (BT-10, mandatory in XRechnung); order number as a substitute, otherwise "n/a"
  const buyerReference = has(client.buyer_reference) ? client.buyer_reference : !isCredit && has(invoice.po_number) ? invoice.po_number : 'n/a';
  const orderRef = !isCredit && has(invoice.po_number) ? `<cac:OrderReference><cbc:ID>${xmlEscape(invoice.po_number)}</cbc:ID></cac:OrderReference>` : '';

  // Payment instructions (BG-16): transfer to the company's IBAN; credit notes without a payment route of the client
  const bank = bankAccount(company.bank_details);
  const paymentMeans =
    !isCredit && bank.iban
      ? `<cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cbc:PaymentID>${xmlEscape(invoice.number)}</cbc:PaymentID>
    <cac:PayeeFinancialAccount><cbc:ID>${bank.iban}</cbc:ID><cbc:Name>${xmlEscape(company.name)}</cbc:Name>${
      bank.bic ? `<cac:FinancialInstitutionBranch><cbc:ID>${bank.bic}</cbc:ID></cac:FinancialInstitutionBranch>` : ''
    }</cac:PayeeFinancialAccount>
  </cac:PaymentMeans>`
      : `<cac:PaymentMeans><cbc:PaymentMeansCode>1</cbc:PaymentMeansCode></cac:PaymentMeans>`;
  const paymentTerms = has(invoice.terms) ? `<cac:PaymentTerms><cbc:Note>${xmlEscape(invoice.terms)}</cbc:Note></cac:PaymentTerms>` : '';

  // Intra-community supply: delivery date and destination country are mandatory (BR-IC-11/12)
  const delivery =
    mode === 'intra_eu'
      ? `<cac:Delivery><cbc:ActualDeliveryDate>${dateStr(invoice.invoice_date)}</cbc:ActualDeliveryDate><cac:DeliveryLocation>${address(client)
          .replace('<cac:PostalAddress>', '<cac:Address>')
          .replace('</cac:PostalAddress>', '</cac:Address>')}</cac:DeliveryLocation></cac:Delivery>`
      : '';

  const ns = isCredit ? 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2' : 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
  // Header: for invoices the due date (BT-9) before the type code; the UBL CreditNote has no DueDate at document level
  const head = isCredit
    ? `<cbc:CreditNoteTypeCode>${typeCode}</cbc:CreditNoteTypeCode>`
    : `${invoice.due_date ? `<cbc:DueDate>${dateStr(invoice.due_date)}</cbc:DueDate>\n  ` : ''}<cbc:InvoiceTypeCode>${typeCode}</cbc:InvoiceTypeCode>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="${ns}"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>${XRECHNUNG_ID}</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>${xmlEscape(invoice.number)}</cbc:ID>
  <cbc:IssueDate>${dateStr(invoice.invoice_date)}</cbc:IssueDate>
  ${head}
  ${has(invoice.notes) ? `<cbc:Note>${xmlEscape(invoice.notes)}</cbc:Note>` : ''}
  <cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>${xmlEscape(buyerReference)}</cbc:BuyerReference>
  ${orderRef}
  ${billingRefs}
  <cac:AccountingSupplierParty>${supplier}</cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>${customer}</cac:AccountingCustomerParty>
  ${delivery}
  ${paymentMeans}
  ${paymentTerms}${allowances}
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currency}">${amt(TAX_EXEMPTION[mode] ? 0 : totals.taxTotal)}</cbc:TaxAmount>${taxSubtotals}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${currency}">${amt(totals.lineSum)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${currency}">${amt(totals.taxExclusive)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${currency}">${amt(TAX_EXEMPTION[mode] ? totals.taxExclusive : totals.taxInclusive)}</cbc:TaxInclusiveAmount>${
      totals.allowanceSum > 0 ? `\n    <cbc:AllowanceTotalAmount currencyID="${currency}">${amt(totals.allowanceSum)}</cbc:AllowanceTotalAmount>` : ''
    }
    <cbc:PayableAmount currencyID="${currency}">${amt(TAX_EXEMPTION[mode] ? totals.taxExclusive : totals.payable)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>${lines}
</${root}>`;
}

module.exports = {
  toCsv, csvEscape, datevText, invoiceList, expenseList, paymentList, clientList, productList, datevExtf, xrechnung, xrechnungTotals,
  xrechnungIssues, countryCode, validIban, bankAccount, taxCategory, deDate,
};
