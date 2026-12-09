'use strict';

const { buildPdfBuffer, isHexColor, isDesign, DEFAULT_DESIGN } = require('./pdf');
const { calculateTotals } = require('./utils');
const { facturxXml, facturxIssues, facturxXmp, zugferdApplies, FACTURX_FILENAME } = require('./zugferd');

function dataUrlToBuffer(dataUrl) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) return null;
  return { buffer: Buffer.from(m[2], 'base64'), mime: m[1] };
}

/** Zulässiges Logo: PNG oder JPEG als Base64-Data-URL (so lädt die Oberfläche Logos hoch). */
const LOGO_RE = /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=\s]+$/i;
// Grenzen gegen „Dekompressionsbomben“: pdfkit entpackt das Bild bei jeder PDF-Erzeugung synchron
const LOGO_MAX_BYTES = 1024 * 1024;
const LOGO_MAX_SIDE = 3000;
const LOGO_MAX_PIXELS = 6000000;

/**
 * Breite/Höhe eines PNG (IHDR) bzw. JPEG (SOF-Marker) ohne Dekodieren; null, wenn nicht lesbar.
 * @param {Buffer} buf
 * @returns {{ width: number, height: number, interlaced?: boolean } | null}
 */
function imageSize(buf) {
  if (buf.length >= 29 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), interlaced: buf[28] === 1 };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** Bild klein genug für die PDF-Erzeugung? */
function logoWithinLimits(buf) {
  if (!buf || buf.length > LOGO_MAX_BYTES) return false;
  const size = imageSize(buf);
  return !!size && !size.interlaced && size.width > 0 && size.height > 0 && size.width <= LOGO_MAX_SIDE &&
    size.height <= LOGO_MAX_SIDE && size.width * size.height <= LOGO_MAX_PIXELS;
}

const isValidLogo = (value) => {
  if (typeof value !== 'string' || !LOGO_RE.test(value)) return false;
  const parsed = dataUrlToBuffer(value);
  return !!parsed && logoWithinLimits(parsed.buffer);
};

/**
 * Löst das Firmenlogo zu einem pdfkit-fähigen Buffer auf – ausschließlich aus Data-URLs (PNG/JPEG).
 * URLs und Dateipfade werden bewusst nicht mehr geladen: Sie erlaubten Anfragen an interne Dienste und das
 * Lesen beliebiger Serverdateien. Solche Alt-Werte meldet `securityChecks` beim Start.
 */
async function resolveLogo(company) {
  const logo = company && company.logo;
  if (!logo || typeof logo !== 'string' || !logo.startsWith('data:image')) return null;
  try {
    const parsed = dataUrlToBuffer(logo);
    // Altbestand ohne Prüfung beim Speichern: zu große Bilder lieber weglassen als den Server blockieren
    if (parsed && /jpe?g|png/i.test(parsed.mime) && logoWithinLimits(parsed.buffer)) return parsed;
  } catch (_) {
    /* Logo ist optional */
  }
  return null;
}

function toDocShape(record, kind) {
  const isQuote = kind === 'quote';
  return {
    kind,
    invoice_type: record.invoice_type || 'invoice',
    is_deposit: !isQuote && !!record.is_deposit,
    number: record.number,
    status: record.status,
    document_date: isQuote ? record.quote_date : record.invoice_date,
    due_date: record.due_date,
    valid_until: record.valid_until,
    po_number: record.po_number,
    tax_mode: record.tax_mode,
    currency: record.currency,
    notes: record.notes,
    terms: record.terms,
    footer: record.footer,
    subtotal: record.subtotal,
    discount_total: record.discount_total,
    tax_total: record.tax_total,
    total: record.total,
    amount_paid: record.amount_paid || 0,
    balance:
      kind === 'quote'
        ? record.total
        : record.balance != null
          ? record.balance
          : record.total - (record.amount_paid || 0),
    items: record.items || [],
    // Steuer je Satz (nur für die Aufschlüsselung im Summenblock bei mehreren Sätzen)
    tax_breakdown: calculateTotals(record.items || [], record.discount, record.is_amount_discount).tax_breakdown,
  };
}

/** PDF-Design der Firma; unbekannte oder fehlende Werte fallen auf `classic` zurück. */
const resolveDesign = (company) => (company && isDesign(company.pdf_design) ? company.pdf_design : DEFAULT_DESIGN);

/** @param {{ einvoice?: { xml: string, filename: string, xmp: string } }} [extra] */
async function generatePdf(record, company, kind, extra = {}) {
  const logo = await resolveLogo(company);
  return buildPdfBuffer(toDocShape(record, kind), {
    company,
    client: record.client || {},
    items: record.items || [],
    logo,
    accent: isHexColor(company && company.brand_color) ? company.brand_color : '#2563eb',
    design: resolveDesign(company),
    einvoice: extra.einvoice,
  });
}

/**
 * Rechnungs-PDF, bei eingeschaltetem ZUGFeRD (`companies.zugferd`) als PDF/A-3 mit eingebetteter E-Rechnung
 * (Factur-X, Profil EN 16931). Fehlen Pflichtangaben, entsteht das normale PDF – `zugferd: 'incomplete'` samt
 * `issues` sagt dann, warum. Die Rechnung braucht Positionen, Kunde, `applied_deposits` und bei Gutschriften
 * `credit_for` (wie `docs.getInvoice()` + `docs.attachCreditFor()`).
 * @returns {Promise<{ buffer: Buffer, zugferd: 'embedded'|'incomplete'|null, issues: Array<{ level: string, field: string, message: string }> }>}
 */
async function buildInvoicePdf(invoice, company) {
  if (!zugferdApplies(company, invoice)) return { buffer: await generatePdf(invoice, company, 'invoice'), zugferd: null, issues: [] };
  const client = invoice.client || {};
  const items = invoice.items || [];
  const issues = facturxIssues(invoice, company, client, items);
  if (issues.some((i) => i.level === 'error')) return { buffer: await generatePdf(invoice, company, 'invoice'), zugferd: 'incomplete', issues };
  const einvoice = { xml: facturxXml(invoice, company, client, items), filename: FACTURX_FILENAME, xmp: facturxXmp() };
  return { buffer: await generatePdf(invoice, company, 'invoice', { einvoice }), zugferd: 'embedded', issues };
}

/**
 * Rechnungs-PDF als Buffer. `{ einvoice: true }` bettet die E-Rechnung ein, sofern die Firma ZUGFeRD eingeschaltet hat –
 * für alles, was an Kunden geht oder archiviert wird (Download, E-Mail, Portal, öffentlicher Link, GoBD-Archiv);
 * ohne bleibt es das reine Druckbild.
 * @param {{ einvoice?: boolean }} [opts]
 */
const generateInvoicePdf = async (invoice, company, opts = {}) =>
  opts.einvoice ? (await buildInvoicePdf(invoice, company)).buffer : generatePdf(invoice, company, 'invoice');
const generateQuotePdf = (quote, company) => generatePdf(quote, company, 'quote');

/**
 * Kurzlebiger PDF-Cache: Die PDF-Erzeugung ist die teuerste Operation hinter öffentlichen
 * Beleglinks. Gleiche Schlüssel werden `ttlMs` lang aus dem Speicher bedient – auch gleichzeitige Anfragen teilen sich
 * eine Erzeugung. Höchstens `max` Einträge (älteste fallen zuerst heraus); fehlgeschlagene Erzeugungen bleiben nicht
 * im Cache. Der Schlüssel muss den Änderungsstand des Belegs enthalten.
 * @param {{ ttlMs?: number, max?: number, now?: () => number }} [opts]
 * @returns {(key: string, build: () => Promise<Buffer>) => Promise<Buffer>}
 */
function createPdfCache({ ttlMs = 60 * 1000, max = 50, now = Date.now } = {}) {
  const entries = new Map();
  return function cachedPdf(key, build) {
    const t = now();
    for (const [k, v] of entries) if (v.expires <= t) entries.delete(k);
    const hit = entries.get(key);
    if (hit) return hit.promise;
    const promise = Promise.resolve().then(build);
    entries.set(key, { promise, expires: t + ttlMs });
    // Fehlgeschlagene Erzeugung nicht zwischenspeichern (nur den eigenen Eintrag entfernen, nie einen neueren)
    promise.catch(() => entries.get(key)?.promise === promise && entries.delete(key));
    while (entries.size > max) entries.delete(entries.keys().next().value);
    return promise;
  };
}

module.exports = { generatePdf, generateInvoicePdf, buildInvoicePdf, generateQuotePdf, toDocShape, resolveLogo, resolveDesign, isValidLogo, createPdfCache };
