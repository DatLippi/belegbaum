'use strict';

const { buildPdfBuffer, isHexColor, isDesign, DEFAULT_DESIGN } = require('./pdf');
const { assertOriginalHere } = require('./legacyInvoices');
const { calculateTotals, openAmount, withBilledPrices } = require('./utils');
const { discountOffer } = require('./cashDiscount');
const { serviceDates } = require('./serviceDate');
const { girocode } = require('./girocode');
const { facturxXml, facturxIssues, facturxXmp, zugferdApplies, FACTURX_FILENAME } = require('./zugferd');

function dataUrlToBuffer(dataUrl) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) return null;
  return { buffer: Buffer.from(m[2], 'base64'), mime: m[1] };
}

/** Permitted logo: PNG or JPEG as a Base64 data URL (this is how the interface uploads logos). */
const LOGO_RE = /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=\s]+$/i;
// Limits against "decompression bombs": pdfkit unpacks the image synchronously on every PDF generation
const LOGO_MAX_BYTES = 1024 * 1024;
const LOGO_MAX_SIDE = 3000;
const LOGO_MAX_PIXELS = 6000000;

/**
 * Width/height of a PNG (IHDR) or JPEG (SOF marker) without decoding; null if not readable.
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

/** Is the image small enough for PDF generation? */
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
 * Resolves the company logo to a buffer pdfkit can use – only from data URLs (PNG/JPEG).
 * URLs and file paths are deliberately no longer loaded: they allowed requests to internal services and
 * reading arbitrary server files. `securityChecks` reports such old values on start.
 */
async function resolveLogo(company) {
  const logo = company && company.logo;
  if (!logo || typeof logo !== 'string' || !logo.startsWith('data:image')) return null;
  try {
    const parsed = dataUrlToBuffer(logo);
    // Older data without a check on saving: better to leave out images that are too large than to block the server
    if (parsed && /jpe?g|png/i.test(parsed.mime) && logoWithinLimits(parsed.buffer)) return parsed;
  } catch (_) {
    /* the logo is optional */
  }
  return null;
}

function toDocShape(record, kind) {
  const isQuote = kind === 'quote';
  return {
    kind,
    invoice_type: record.invoice_type || 'invoice',
    is_deposit: !isQuote && !!record.is_deposit,
    credited: !!record.credited,
    number: record.number,
    status: record.status,
    document_date: isQuote ? record.quote_date : record.invoice_date,
    due_date: record.due_date,
    service: !isQuote && record.service_from ? serviceDates(record) : null,
    valid_until: record.valid_until,
    // A credit note names the invoice it corrects; POST /:id/credit also stores that number as the purchase order number
    source: !isQuote && record.credit_for ? { kind: 'invoice', number: record.credit_for.number, date: record.credit_for.invoice_date } : null,
    po_number: record.credit_for && record.po_number === record.credit_for.number ? '' : record.po_number,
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
    cash_discount: isQuote ? null : discountOffer(record),
    cash_discount_taken: record.cash_discount_taken || 0,
    balance:
      kind === 'quote'
        ? record.total
        : record.balance != null
          ? record.balance
          : openAmount(record),
    items: record.items || [],
    // Tax per rate (only for the breakdown in the totals block when there are several rates)
    tax_breakdown: calculateTotals(withBilledPrices(record.items), record.discount, record.is_amount_discount).tax_breakdown,
  };
}

/** PDF design of the company; unknown or missing values fall back to `classic`. */
const resolveDesign = (company) => (company && isDesign(company.pdf_design) ? company.pdf_design : DEFAULT_DESIGN);

/** @param {{ einvoice?: { xml: string, filename: string, xmp: string } }} [extra] */
function generatePdf(record, company, kind, extra = {}) {
  const shape = toDocShape(record, kind);
  return drawShape({ ...shape, girocode: girocode(shape, company) }, record.client, company, extra);
}

/** @param {{ einvoice?: { xml: string, filename: string, xmp: string } }} [extra] */
async function drawShape(shape, client, company, extra = {}) {
  const logo = await resolveLogo(company);
  return buildPdfBuffer(shape, {
    company,
    client: client || {},
    items: shape.items,
    logo,
    accent: isHexColor(company && company.brand_color) ? company.brand_color : '#2563eb',
    design: resolveDesign(company),
    einvoice: extra.einvoice,
  });
}

/**
 * Invoice PDF; with ZUGFeRD switched on (`companies.zugferd`) as PDF/A-3 with an embedded e-invoice
 * (Factur-X, profile EN 16931). If mandatory details are missing, the normal PDF is created – `zugferd: 'incomplete'`
 * together with `issues` then says why. The invoice needs items, client, `applied_deposits` and, for credit notes,
 * `credit_for` (like `docs.getInvoice()` + `docs.attachCreditFor()`).
 * @returns {Promise<{ buffer: Buffer, zugferd: 'embedded'|'incomplete'|null, issues: Array<{ level: string, field:
 *   string, message: string }> }>}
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
 * Invoice PDF as a buffer. `{ einvoice: true }` embeds the e-invoice if the company has ZUGFeRD switched on –
 * for everything that goes to customers or is archived (download, email, portal, public link, GoBD archive);
 * without it, it stays the plain print image.
 * @param {{ einvoice?: boolean }} [opts]
 */
const generateInvoicePdf = async (invoice, company, opts = {}) => {
  assertOriginalHere(invoice);
  return opts.einvoice ? (await buildInvoicePdf(invoice, company)).buffer : generatePdf(invoice, company, 'invoice');
};
const generateQuotePdf = (quote, company) => generatePdf(quote, company, 'quote');

/** Order confirmation or delivery note (`src/orderDocuments.js`); items with the quantity 0 are not part of the delivery. */
function generateOrderDocumentPdf(record, company) {
  const shape = {
    ...toDocShape(record, record.kind),
    document_date: record.document_date,
    due_date: null,
    // An issued document carries no status, only a draft and a cancelled one do
    status: record.status === 'issued' ? '' : record.status,
    source: { kind: record.source_kind, number: record.source_number, date: record.source_date },
    delivery_date: record.delivery_date,
    delivery_address: record.delivery_address,
    cash_discount: null,
    items: (record.items || []).filter((it) => record.kind !== 'delivery_note' || Number(it.quantity) !== 0),
  };
  return drawShape(shape, record.client, company);
}

/**
 * Short-lived PDF cache: generating PDFs is the most expensive operation behind public document links.
 * Identical keys are served from memory for `ttlMs` – simultaneous requests share one generation too. At most `max`
 * entries (the oldest drop out first); failed generations do not stay in the cache. The key must contain the
 * modification state of the document.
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
    // Do not cache a failed generation (remove only our own entry, never a newer one)
    promise.catch(() => entries.get(key)?.promise === promise && entries.delete(key));
    while (entries.size > max) entries.delete(entries.keys().next().value);
    return promise;
  };
}

module.exports = { generatePdf, generateInvoicePdf, buildInvoicePdf, generateQuotePdf, generateOrderDocumentPdf, toDocShape, resolveLogo, resolveDesign, isValidLogo, createPdfCache };
