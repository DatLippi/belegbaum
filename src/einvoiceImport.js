'use strict';

/**
 * Read incoming e-invoices: XRechnung/PEPPOL as UBL (Invoice, CreditNote), XRechnung/Factur-X as CII
 * (CrossIndustryInvoice) and ZUGFeRD/Factur-X PDFs with embedded XML. The result is a uniform record
 * (vendor, number, date, amounts, tax, items) plus notes from a plausibility check
 * (calculation rules, recipient, profile). It does not replace a complete Schematron validation.
 */
const zlib = require('zlib');
const { parseXml, first, all, text } = require('./xml');
const { countryCode, validIban } = require('./exports');

const MAX_XML_BYTES = 10 * 1024 * 1024;
const MAX_INFLATE_BYTES = MAX_XML_BYTES;

function importError(message) {
  const err = /** @type {Error & { status?: number }} */ (new Error(message));
  err.status = 400;
  return err;
}

const num = (v) => {
  const n = Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
/** Date from ISO (YYYY-MM-DD) or CII format 102 (YYYYMMDD) → YYYY-MM-DD; otherwise ''. */
function isoDate(v) {
  const s = String(v || '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : '';
}
const normId = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();

/* ---------------------------------------------------------------- *
 * PDF: find the embedded XML (ZUGFeRD/Factur-X)
 * ---------------------------------------------------------------- */

const isInvoiceXml = (s) => /<([A-Za-z0-9_-]+:)?(CrossIndustryInvoice|CrossIndustryDocument|Invoice|CreditNote)[\s>]/.test(s.slice(0, 4096));

/**
 * Looks for the embedded invoice XML in the PDF. It considers data streams whose dictionary marks them as an embedded
 * file or XML (`/EmbeddedFile`, subtype `…xml`); compressed streams (FlateDecode) are unpacked with a size limit.
 * Encrypted PDFs are rejected.
 * @param {Buffer} buf
 * @returns {string | null}
 */
function extractXmlFromPdf(buf) {
  const s = buf.toString('latin1');
  if (/\/Encrypt\s/.test(s)) throw importError('Verschlüsselte PDFs werden nicht unterstützt.');
  const re = /\bstream\r?\n/g;
  let m;
  let candidates = 0;
  let streams = 0;
  while ((m = re.exec(s))) {
    // Stay linear: look for the dictionary only in a limited window before "stream" (otherwise quadratic run time
    // with many streams) and limit the number of streams considered
    if (++streams > 5000) break;
    const windowStart = Math.max(0, m.index - 4096);
    const rel = s.slice(windowStart, m.index).lastIndexOf('obj');
    if (rel < 0) continue;
    const dict = s.slice(windowStart + rel, m.index);
    if (!/\/EmbeddedFile\b|\/Subtype\s*\/(?:text|application)#2F(?:xml)/i.test(dict)) continue;
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    if (++candidates > 50) break;
    let data = buf.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_INFLATE_BYTES });
      } catch (_) {
        continue; // damaged or differently encoded stream
      }
    } else if (/\/Filter/.test(dict)) {
      continue; // other filters (ASCII85, LZW …) practically never occur in e-invoices
    }
    const xml = data.toString('utf8').replace(/^\uFEFF/, '').trim();
    if (isInvoiceXml(xml)) return xml;
    re.lastIndex = end;
  }
  return null;
}

/* ---------------------------------------------------------------- *
 * UBL (Invoice-2, CreditNote-2)
 * ---------------------------------------------------------------- */

function ublParty(party) {
  const taxScheme = (id) => all(party, 'PartyTaxScheme').find((p) => text(p, 'TaxScheme/ID').toUpperCase() === id);
  const endpoint = first(party, 'EndpointID');
  return {
    name: text(party, 'PartyLegalEntity/RegistrationName') || text(party, 'PartyName/Name'),
    vat_number: taxScheme('VAT') ? text(taxScheme('VAT'), 'CompanyID') : '',
    tax_number: taxScheme('FC') ? text(taxScheme('FC'), 'CompanyID') : '',
    email: (endpoint && /^EM$/i.test(endpoint.attrs.schemeID || '') ? endpoint.text.trim() : '') || text(party, 'Contact/ElectronicMail'),
    phone: text(party, 'Contact/Telephone'),
    contact_name: text(party, 'Contact/Name'),
    address1: text(party, 'PostalAddress/StreetName'),
    address2: text(party, 'PostalAddress/AdditionalStreetName'),
    postal_code: text(party, 'PostalAddress/PostalZone'),
    city: text(party, 'PostalAddress/CityName'),
    country: text(party, 'PostalAddress/Country/IdentificationCode'),
  };
}

function parseUbl(root) {
  const isCreditNote = root.local === 'CreditNote';
  const currency = text(root, 'DocumentCurrencyCode');
  // With a different tax currency there are two TaxTotal – the one in the document currency counts
  const taxTotals = all(root, 'TaxTotal');
  const taxTotal = taxTotals.find((t) => (first(t, 'TaxAmount')?.attrs.currencyID || currency) === currency) || taxTotals[0] || null;
  const totals = first(root, 'LegalMonetaryTotal');
  const means = first(root, 'PaymentMeans');
  const lineTag = isCreditNote ? 'CreditNoteLine' : 'InvoiceLine';
  const qtyTag = isCreditNote ? 'CreditedQuantity' : 'InvoicedQuantity';
  return {
    syntax: 'UBL',
    profile: text(root, 'CustomizationID'),
    type_code: text(root, isCreditNote ? 'CreditNoteTypeCode' : 'InvoiceTypeCode') || (isCreditNote ? '381' : '380'),
    number: text(root, 'ID'),
    issue_date: isoDate(text(root, 'IssueDate')),
    due_date: isoDate(text(root, 'DueDate') || text(root, 'PaymentMeans/PaymentDueDate')),
    currency,
    buyer_reference: text(root, 'BuyerReference'),
    order_reference: text(root, 'OrderReference/ID'),
    preceding_invoice: text(root, 'BillingReference/InvoiceDocumentReference/ID'),
    notes: all(root, 'Note').map((n) => n.text.trim()).filter(Boolean),
    payment_terms: all(root, 'PaymentTerms/Note').map((n) => n.text.trim()).filter(Boolean).join(' '),
    seller: ublParty(first(root, 'AccountingSupplierParty/Party')),
    buyer: ublParty(first(root, 'AccountingCustomerParty/Party')),
    payment: {
      means_code: text(means, 'PaymentMeansCode'),
      iban: text(means, 'PayeeFinancialAccount/ID'),
      bic: text(means, 'PayeeFinancialAccount/FinancialInstitutionBranch/ID'),
      reference: text(means, 'PaymentID'),
    },
    lines: all(root, lineTag).map((l) => {
      const qty = first(l, qtyTag);
      return {
        description: text(l, 'Item/Name') || text(l, 'Item/Description'),
        quantity: num(qty && qty.text),
        unit: qty ? qty.attrs.unitCode || '' : '',
        unit_price: num(text(l, 'Price/PriceAmount')),
        net_amount: num(text(l, 'LineExtensionAmount')),
        tax_category: text(l, 'Item/ClassifiedTaxCategory/ID'),
        tax_rate: num(text(l, 'Item/ClassifiedTaxCategory/Percent')),
      };
    }),
    taxes: all(taxTotal, 'TaxSubtotal').map((t) => ({
      category: text(t, 'TaxCategory/ID'),
      rate: num(text(t, 'TaxCategory/Percent')),
      basis: num(text(t, 'TaxableAmount')),
      amount: num(text(t, 'TaxAmount')),
      exemption_reason: text(t, 'TaxCategory/TaxExemptionReason') || text(t, 'TaxCategory/TaxExemptionReasonCode'),
    })),
    totals: {
      line_total: num(text(totals, 'LineExtensionAmount')),
      allowance_total: num(text(totals, 'AllowanceTotalAmount')),
      charge_total: num(text(totals, 'ChargeTotalAmount')),
      tax_basis: num(text(totals, 'TaxExclusiveAmount')),
      tax_total: num(text(taxTotal, 'TaxAmount')),
      grand_total: num(text(totals, 'TaxInclusiveAmount')),
      prepaid: num(text(totals, 'PrepaidAmount')),
      rounding: num(text(totals, 'PayableRoundingAmount')),
      payable: num(text(totals, 'PayableAmount')),
    },
  };
}

/* ---------------------------------------------------------------- *
 * CII (CrossIndustryInvoice D16B: XRechnung-CII, ZUGFeRD 2.x, Factur-X)
 * ---------------------------------------------------------------- */

function ciiParty(party) {
  const reg = (scheme) => all(party, 'SpecifiedTaxRegistration/ID').find((e) => (e.attrs.schemeID || '').toUpperCase() === scheme);
  return {
    name: text(party, 'Name'),
    vat_number: reg('VA') ? reg('VA').text.trim() : '',
    tax_number: reg('FC') ? reg('FC').text.trim() : '',
    email: text(party, 'URIUniversalCommunication/URIID') || text(party, 'DefinedTradeContact/EmailURIUniversalCommunication/URIID'),
    phone: text(party, 'DefinedTradeContact/TelephoneUniversalCommunication/CompleteNumber'),
    contact_name: text(party, 'DefinedTradeContact/PersonName'),
    address1: text(party, 'PostalTradeAddress/LineOne'),
    address2: text(party, 'PostalTradeAddress/LineTwo'),
    postal_code: text(party, 'PostalTradeAddress/PostcodeCode'),
    city: text(party, 'PostalTradeAddress/CityName'),
    country: text(party, 'PostalTradeAddress/CountryID'),
  };
}

function parseCii(root) {
  const tx = first(root, 'SupplyChainTradeTransaction');
  const agreement = first(tx, 'ApplicableHeaderTradeAgreement');
  const settlement = first(tx, 'ApplicableHeaderTradeSettlement');
  const sums = first(settlement, 'SpecifiedTradeSettlementHeaderMonetarySummation');
  const currency = text(settlement, 'InvoiceCurrencyCode');
  const taxTotals = all(sums, 'TaxTotalAmount');
  const taxTotal = taxTotals.find((t) => (t.attrs.currencyID || currency) === currency) || taxTotals[0] || null;
  const means = first(settlement, 'SpecifiedTradeSettlementPaymentMeans');
  const terms = all(settlement, 'SpecifiedTradePaymentTerms');
  return {
    syntax: 'CII',
    profile: text(root, 'ExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID'),
    type_code: text(root, 'ExchangedDocument/TypeCode') || '380',
    number: text(root, 'ExchangedDocument/ID'),
    issue_date: isoDate(text(root, 'ExchangedDocument/IssueDateTime/DateTimeString')),
    due_date: isoDate(terms.map((t) => text(t, 'DueDateDateTime/DateTimeString')).find(Boolean)),
    currency,
    buyer_reference: text(agreement, 'BuyerReference'),
    order_reference: text(agreement, 'BuyerOrderReferencedDocument/IssuerAssignedID'),
    preceding_invoice: text(settlement, 'InvoiceReferencedDocument/IssuerAssignedID'),
    notes: all(root, 'ExchangedDocument/IncludedNote/Content').map((n) => n.text.trim()).filter(Boolean),
    payment_terms: terms.map((t) => text(t, 'Description')).filter(Boolean).join(' '),
    seller: ciiParty(first(agreement, 'SellerTradeParty')),
    buyer: ciiParty(first(agreement, 'BuyerTradeParty')),
    payment: {
      means_code: text(means, 'TypeCode'),
      iban: text(means, 'PayeePartyCreditorFinancialAccount/IBANID'),
      bic: text(means, 'PayeeSpecifiedCreditorFinancialInstitution/BICID'),
      reference: text(settlement, 'PaymentReference'),
    },
    lines: all(tx, 'IncludedSupplyChainTradeLineItem').map((l) => {
      const qty = first(l, 'SpecifiedLineTradeDelivery/BilledQuantity');
      return {
        description: text(l, 'SpecifiedTradeProduct/Name') || text(l, 'SpecifiedTradeProduct/Description'),
        quantity: num(qty && qty.text),
        unit: qty ? qty.attrs.unitCode || '' : '',
        unit_price: num(text(l, 'SpecifiedLineTradeAgreement/NetPriceProductTradePrice/ChargeAmount')),
        net_amount: num(text(l, 'SpecifiedLineTradeSettlement/SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount')),
        tax_category: text(l, 'SpecifiedLineTradeSettlement/ApplicableTradeTax/CategoryCode'),
        tax_rate: num(text(l, 'SpecifiedLineTradeSettlement/ApplicableTradeTax/RateApplicablePercent')),
      };
    }),
    taxes: all(settlement, 'ApplicableTradeTax').map((t) => ({
      category: text(t, 'CategoryCode'),
      rate: num(text(t, 'RateApplicablePercent')),
      basis: num(text(t, 'BasisAmount')),
      amount: num(text(t, 'CalculatedAmount')),
      exemption_reason: text(t, 'ExemptionReason') || text(t, 'ExemptionReasonCode'),
    })),
    totals: {
      line_total: num(text(sums, 'LineTotalAmount')),
      allowance_total: num(text(sums, 'AllowanceTotalAmount')),
      charge_total: num(text(sums, 'ChargeTotalAmount')),
      tax_basis: num(text(sums, 'TaxBasisTotalAmount')),
      tax_total: num(taxTotal && taxTotal.text),
      grand_total: num(text(sums, 'GrandTotalAmount')),
      prepaid: num(text(sums, 'TotalPrepaidAmount')),
      rounding: num(text(sums, 'RoundingAmount')),
      payable: num(text(sums, 'DuePayableAmount')),
    },
  };
}

/* ---------------------------------------------------------------- *
 * Reading + plausibility check
 * ---------------------------------------------------------------- */

/** Label for the interface from syntax, profile and origin (PDF). */
function formatLabel(inv, fromPdf) {
  const p = inv.profile.toLowerCase();
  const kind = p.includes('xrechnung') ? 'XRechnung' : fromPdf ? 'ZUGFeRD/Factur-X' : p.includes('peppol') ? 'PEPPOL' : 'E-Rechnung';
  let level = '';
  if (p.includes('minimum')) level = ' MINIMUM';
  else if (p.includes('basicwl')) level = ' BASIC WL';
  else if (p.includes('basic')) level = ' BASIC';
  else if (p.includes('extended')) level = ' EXTENDED';
  else if (p.startsWith('urn:cen.eu:en16931:2017') && !p.includes('#')) level = ' EN 16931';
  return `${kind}${level} (${inv.syntax})`;
}

/**
 * Plausibility: mandatory fields (otherwise errors), calculation rules, recipient, profile (notes).
 * @param {ReturnType<typeof parseUbl>} inv
 * @param {{ name?: string, vat_number?: string, currency?: string }} [company]
 */
function checkInvoice(inv, company = {}) {
  const missing = [];
  if (!inv.number) missing.push('Rechnungsnummer');
  if (!inv.issue_date) missing.push('Rechnungsdatum');
  if (!inv.seller.name) missing.push('Name des Verkäufers');
  if (!inv.currency) missing.push('Währung');
  if (missing.length) throw importError(`Keine vollständige E-Rechnung – es fehlt: ${missing.join(', ')}.`);

  const warnings = [];
  const t = inv.totals;
  const near = (a, b, tol = 0.01) => Math.abs(r2(a) - r2(b)) <= tol + 1e-9;
  if (inv.lines.length) {
    const sumLines = inv.lines.reduce((s, l) => s + l.net_amount, 0);
    if (!near(sumLines, t.line_total, 0.01 * inv.lines.length)) warnings.push(`Summe der Positionen (${r2(sumLines).toFixed(2)}) weicht von der Nettosumme (${t.line_total.toFixed(2)}) ab.`);
  }
  if (!near(t.line_total - t.allowance_total + t.charge_total, t.tax_basis)) warnings.push('Nettosumme, Nachlässe und Zuschläge ergeben nicht den steuerpflichtigen Betrag.');
  if (!near(t.tax_basis + t.tax_total, t.grand_total)) warnings.push('Netto plus Steuer ergibt nicht den Bruttobetrag.');
  if (inv.taxes.length && !near(inv.taxes.reduce((s, x) => s + x.amount, 0), t.tax_total)) warnings.push('Die Steueraufschlüsselung ergibt nicht die Steuersumme.');
  if (!near(t.grand_total - t.prepaid + t.rounding, t.payable)) warnings.push('Brutto abzüglich Vorauszahlung ergibt nicht den Zahlbetrag.');
  if (t.prepaid > 0) warnings.push(`Die Rechnung verrechnet bereits ${t.prepaid.toFixed(2)} ${inv.currency} Anzahlung – prüfen, ob die Anzahlungsrechnung schon als Ausgabe erfasst ist.`);

  const p = inv.profile.toLowerCase();
  if (p.includes('minimum') || p.includes('basicwl')) {
    warnings.push('Profil MINIMUM/BASIC WL: kein vollständiger Rechnungsdatensatz, gilt nicht als E-Rechnung im Sinne des § 14 UStG.');
  }
  if (inv.taxes.some((x) => x.category === 'AE')) warnings.push('Reverse-Charge: Die Umsatzsteuer schuldet Ihre Firma als Leistungsempfänger (§ 13b UStG) – Steuer und Vorsteuer selbst erfassen.');
  if (company.currency && inv.currency !== company.currency) warnings.push(`Rechnungswährung ${inv.currency} (Firmenwährung ${company.currency}).`);
  // Recipient: VAT ID or name should match the own company
  const buyerVat = normId(inv.buyer.vat_number);
  const ownVat = normId(company.vat_number);
  if (buyerVat && ownVat) {
    if (buyerVat !== ownVat) warnings.push(`Rechnungsempfänger hat die USt-IdNr. ${inv.buyer.vat_number} – nicht die Ihrer Firma.`);
  } else if (company.name && inv.buyer.name && !inv.buyer.name.toLowerCase().includes(company.name.toLowerCase().split(/\s+/)[0])) {
    warnings.push(`Rechnungsempfänger ist „${inv.buyer.name}“ – bitte prüfen, ob die Rechnung an Ihre Firma gerichtet ist.`);
  }
  if (inv.payment.iban && !validIban(inv.payment.iban)) warnings.push(`Die IBAN ${inv.payment.iban} hat keine gültige Prüfziffer.`);
  return warnings;
}

/**
 * Read a file (XML or PDF) as an e-invoice.
 * @param {Buffer} buf
 * @param {{ name?: string, vat_number?: string, currency?: string }} [company] for checking the recipient
 */
function parseEinvoice(buf, company = {}) {
  if (!buf || !buf.length) throw importError('Leere Datei.');
  const isPdf = buf.subarray(0, 1024).toString('latin1').includes('%PDF-');
  let xml;
  if (isPdf) {
    xml = extractXmlFromPdf(buf);
    if (!xml) throw importError('Das PDF enthält keine E-Rechnung (kein eingebettetes ZUGFeRD/Factur-X-XML). Bitte als normale Ausgabe mit Beleg erfassen.');
  } else {
    if (buf.length > MAX_XML_BYTES) throw importError('Die XML-Datei ist zu groß.');
    xml = buf.toString('utf8');
  }
  const root = parseXml(xml);
  let inv;
  if (root.local === 'Invoice' || root.local === 'CreditNote') inv = parseUbl(root);
  else if (root.local === 'CrossIndustryInvoice') inv = parseCii(root);
  else if (root.local === 'CrossIndustryDocument') throw importError('ZUGFeRD 1.0 wird nicht unterstützt – bitte eine Rechnung nach ZUGFeRD 2 / XRechnung anfordern.');
  else throw importError(`Unbekanntes Format (Wurzelelement <${root.name}>) – erwartet werden XRechnung (UBL/CII) oder ZUGFeRD/Factur-X.`);
  inv.seller.country = countryCode(inv.seller.country, '') || inv.seller.country;
  inv.payment.iban = normId(inv.payment.iban);
  inv.is_credit = inv.type_code === '381' || root.local === 'CreditNote';
  inv.format = formatLabel(inv, isPdf);
  inv.from_pdf = isPdf;
  inv.warnings = checkInvoice(inv, company);
  return inv;
}

module.exports = { parseEinvoice, extractXmlFromPdf, isoDate };
