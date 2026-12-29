'use strict';

const path = require('path');
const PDFDocument = require('pdfkit');
const { translator } = require('./i18n');
const { qrModules } = require('./girocode');

const fmt = (n) =>
  (Number(n) || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtDate = (d) => {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return y && m && day ? `${day}.${m}.${y}` : d;
};

const STATUS_KEY = {
  draft: 'status_draft',
  sent: 'status_sent',
  viewed: 'status_viewed',
  partial: 'status_partial',
  paid: 'status_paid',
  overdue: 'status_overdue',
  cancelled: 'status_cancelled',
  approved: 'status_approved',
  expired: 'status_expired',
  converted: 'status_converted',
};

/** Checks whether a string is a valid hex colour (white label). */
function isHexColor(v) {
  return typeof v === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v.trim());
}

/* ------------------------------------------------------------------ *
 * Designs (themes)
 *
 * All designs use the same drawing functions; they differ only in the values of
 * these theme objects (font, sizes, spacing, colours, header band, zebra rows,
 * table header style). `classic` reproduces the original layout unchanged.
 * ------------------------------------------------------------------ */

const GRAY = '#64748b';
const DARK = '#0f172a';
const PAGE_WIDTH = 595.28;

const THEMES = {
  classic: {
    id: 'classic',
    label: 'Klassisch',
    description: 'Das bisherige, schlichte Layout mit heller Tabellenkopfzeile.',
    fonts: { regular: 'Helvetica', bold: 'Helvetica-Bold' },
    band: 0, // height of the coloured header band (0 = none)
    topY: 50,
    logo: { top: 44, fit: [150, 52], bottom: 106 },
    name: { size: 20, accent: false, offset: 24 },
    addr: { size: 9, line: 12 },
    title: { size: 22, y: 50 },
    meta: { size: 10, y: 80, step: 15, statusSize: 9 },
    recipient: { minY: 195, size: 10, line: 13, lineGap: 2, labelAccent: false, tableGap: 30, tableMinY: 310 },
    head: { h: 22, fill: '#f1f5f9', accentFill: false, color: GRAY, size: 9, textDy: 7 },
    rows: { size: 9, start: 30, minH: 12, gap: 6, line: '#e2e8f0', zebra: null, limit: 730, top: 60 },
    totals: { size: 9, gap: 14, totalSize: 12, totalGap: 18, box: false },
    text: { size: 9, limit: 740 },
    footer: { y: 805, size: 7, rule: false },
  },
  modern: {
    id: 'modern',
    label: 'Modern',
    description: 'Farbiges Kopfband in der Markenfarbe, farbige Tabellenkopfzeile und Zebra-Zeilen.',
    fonts: { regular: 'Helvetica', bold: 'Helvetica-Bold' },
    band: 16,
    topY: 50,
    logo: { top: 44, fit: [150, 52], bottom: 106 },
    name: { size: 20, accent: true, offset: 24 },
    addr: { size: 9, line: 12 },
    title: { size: 26, y: 46 },
    meta: { size: 10, y: 80, step: 15, statusSize: 9 },
    recipient: { minY: 195, size: 10, line: 13, lineGap: 2, labelAccent: true, tableGap: 30, tableMinY: 310 },
    head: { h: 24, fill: null, accentFill: true, color: '#ffffff', size: 9, textDy: 8 },
    rows: { size: 9, start: 32, minH: 12, gap: 8, line: '#e2e8f0', zebra: '#f1f5f9', limit: 730, top: 60 },
    totals: { size: 9, gap: 14, totalSize: 12, totalGap: 22, box: true },
    text: { size: 9, limit: 740 },
    footer: { y: 805, size: 7, rule: true },
  },
  compact: {
    id: 'compact',
    label: 'Kompakt',
    description: 'Kleinere Schrift und engere Zeilen – passt deutlich mehr Positionen auf eine Seite.',
    fonts: { regular: 'Helvetica', bold: 'Helvetica-Bold' },
    band: 0,
    topY: 40,
    logo: { top: 34, fit: [110, 38], bottom: 80 },
    name: { size: 15, accent: false, offset: 19 },
    addr: { size: 8, line: 10 },
    title: { size: 17, y: 40 },
    meta: { size: 8.5, y: 64, step: 12, statusSize: 8 },
    recipient: { minY: 150, size: 9, line: 11.5, lineGap: 1, labelAccent: false, tableGap: 20, tableMinY: 225 },
    head: { h: 18, fill: '#f1f5f9', accentFill: false, color: GRAY, size: 8, textDy: 5 },
    rows: { size: 8, start: 24, minH: 10, gap: 3, line: '#e2e8f0', zebra: null, limit: 760, top: 45 },
    totals: { size: 8, gap: 12, totalSize: 10, totalGap: 15, box: false },
    text: { size: 8, limit: 745 },
    footer: { y: 815, size: 6.5, rule: false },
  },
};

const DEFAULT_DESIGN = 'classic';
const DESIGN_IDS = Object.keys(THEMES);

/** Checks whether a design name is known (allow list). */
const isDesign = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(THEMES, id);

/** Metadata of the available designs (for the selection in the interface). */
const listDesigns = () => DESIGN_IDS.map((id) => ({ id, label: THEMES[id].label, description: THEMES[id].description }));

/** Documents without a due date and payments. */
const NOT_INVOICE = ['quote', 'order_confirmation', 'delivery_note'];

/** Title key of the document: quote, order confirmation, delivery note, credit note, pro forma, deposit invoice or invoice. */
function titleKey(doc) {
  if (NOT_INVOICE.includes(doc.kind)) return doc.kind;
  if (doc.invoice_type === 'credit') return 'credit';
  if (doc.invoice_type === 'proforma') return 'proforma';
  if (doc.is_deposit) return 'deposit';
  return 'invoice';
}

/** Builds the drawing context (translation, formatters, theme, colours) for a document. */
function createContext(pdf, doc, { company, client, items, logo, accent: accentOpt, design }) {
  const locale = company.locale === 'en' ? 'en' : 'de';
  const numLocale = locale === 'de' ? 'de-DE' : 'en-US';
  return {
    pdf,
    doc,
    company,
    client,
    items,
    logo,
    theme: THEMES[isDesign(design) ? design : DEFAULT_DESIGN],
    isQuote: NOT_INVOICE.includes(doc.kind),
    noPrices: doc.kind === 'delivery_note',
    tr: translator(locale),
    quantity: (n) => (Number(n) || 0).toLocaleString(numLocale, { maximumFractionDigits: 4 }),
    percent: (n) => (Number(n) || 0).toLocaleString(numLocale, { maximumFractionDigits: 2 }),
    num: (n) => (Number(n) || 0).toLocaleString(numLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    dfmt: (d) => {
      if (!d) return '';
      const [y, m, day] = String(d).slice(0, 10).split('-');
      if (!y || !m || !day) return d;
      return locale === 'de' ? `${day}.${m}.${y}` : `${m}/${day}/${y}`;
    },
    accent: isHexColor(accentOpt) ? accentOpt : isHexColor(company.brand_color) ? company.brand_color : '#2563eb',
    gray: GRAY,
    dark: DARK,
    currency: doc.currency || company.currency || 'EUR',
    y: 0,
    tableTop: 0,
    rightEdge: 545,
  };
}

/** Header: logo, company block, title/meta on the right, recipient. Sets `ctx.tableTop`. */
function drawHeader(ctx) {
  const { pdf, doc, company, client, logo, theme, tr, dfmt, accent, gray, dark, isQuote } = ctx;
  const { regular, bold } = theme.fonts;

  let topY = theme.topY;
  if (logo && logo.buffer) {
    try {
      pdf.image(logo.buffer, 50, theme.logo.top, { fit: theme.logo.fit });
      topY = theme.logo.bottom;
    } catch (_) {
      topY = theme.topY;
    }
  }

  pdf.font(bold).fontSize(theme.name.size).fillColor(theme.name.accent ? accent : dark).text(company.name || 'Meine Firma', 50, topY);
  pdf.font(regular).fontSize(theme.addr.size).fillColor(gray);
  const addr = [
    company.address1,
    company.address2,
    [company.postal_code, company.city].filter(Boolean).join(' '),
    company.country,
  ].filter(Boolean);
  let yy = topY + theme.name.offset;
  const step = theme.addr.line;
  for (const line of addr) {
    pdf.text(line, 50, yy, { width: 240 });
    yy += step;
  }
  if (company.email) {
    pdf.text(company.email, 50, yy);
    yy += step;
  }
  if (company.phone) {
    pdf.text(company.phone, 50, yy);
    yy += step;
  }
  if (company.vat_number) {
    pdf.text(`${tr('vat_id')}: ${company.vat_number}`, 50, yy);
    yy += step;
  }
  // Tax number (§ 14 Abs. 4 Nr. 2 UStG: tax number or VAT ID)
  if (company.tax_number) {
    pdf.text(`${tr('tax_number')}: ${company.tax_number}`, 50, yy);
    yy += step;
  }

  const m = theme.meta;
  // A long title gets smaller instead of running into the lines below
  const title = tr(titleKey(doc));
  const titleWidth = pdf.font(bold).fontSize(theme.title.size).widthOfString(title);
  if (titleWidth > 244) pdf.fontSize(Math.floor((theme.title.size * 2440) / titleWidth) / 10);
  pdf.fillColor(accent).text(title, 300, theme.title.y, { width: 245, align: 'right' });
  pdf.font(regular).fontSize(m.size).fillColor(dark);
  pdf.text(`${tr('number')}: ${doc.number}`, 300, m.y, { width: 245, align: 'right' });
  pdf.text(`${tr(isQuote ? 'quote_date' : 'invoice_date')}: ${dfmt(doc.document_date)}`, 300, m.y + m.step, {
    width: 245,
    align: 'right',
  });
  let metaY = m.y + 2 * m.step;
  if (doc.source) {
    pdf.text(tr(`source_${doc.source.kind}`, { number: doc.source.number, date: dfmt(doc.source.date) }), 300, metaY, { width: 245, align: 'right' });
    metaY += m.step;
  }
  if (doc.delivery_date) {
    pdf.text(`${tr(ctx.noPrices ? 'delivery_date' : 'expected_delivery')}: ${dfmt(doc.delivery_date)}`, 300, metaY, { width: 245, align: 'right' });
    metaY += m.step;
  }
  // Date of supply (§ 14 Abs. 4 Nr. 6 UStG)
  if (doc.service) {
    const { from, to, period } = doc.service;
    const text = period ? `${tr('service_period')}: ${dfmt(from)} – ${dfmt(to)}` : `${tr('service_date')}: ${dfmt(from)}`;
    pdf.text(text, 300, metaY, { width: 245, align: 'right' });
    metaY += m.step;
  }
  if (!isQuote && doc.due_date) {
    pdf.text(`${tr('due_date')}: ${dfmt(doc.due_date)}`, 300, metaY, { width: 245, align: 'right' });
    metaY += m.step;
  }
  if (isQuote && doc.valid_until) {
    pdf.text(`${tr('valid_until')}: ${dfmt(doc.valid_until)}`, 300, metaY, { width: 245, align: 'right' });
    metaY += m.step;
  }
  if (doc.po_number) {
    pdf.text(`${tr('po_number')}: ${doc.po_number}`, 300, metaY, { width: 245, align: 'right' });
    metaY += m.step;
  }
  const statusText = STATUS_KEY[doc.status] ? tr(STATUS_KEY[doc.status]) : '';
  if (statusText) {
    pdf.font(bold).fontSize(m.statusSize).fillColor(accent);
    pdf.text(statusText, 300, metaY, { width: 245, align: 'right' });
  }

  const r = theme.recipient;
  const boxY = Math.max(yy + 10, r.minY);
  pdf.font(bold).fontSize(r.size).fillColor(r.labelAccent ? accent : dark).text(tr(doc.delivery_address ? 'delivery_address' : 'recipient'), 50, boxY);
  pdf.font(regular).fontSize(r.size).fillColor(dark);
  const cAddr = [
    client.name,
    client.contact_name,
    client.address1,
    client.address2,
    [client.postal_code, client.city].filter(Boolean).join(' '),
    client.country,
    client.vat_number ? `${tr('vat_id')}: ${client.vat_number}` : '',
  ].filter(Boolean);
  const address = doc.delivery_address || cAddr.join('\n');
  const addressOptions = { width: 240, lineGap: r.lineGap };
  pdf.text(address, 50, boxY + 16, addressOptions);

  // A delivery address is free text: its lines can wrap
  const addressHeight = doc.delivery_address ? pdf.heightOfString(address, addressOptions) : cAddr.length * r.line;
  ctx.tableTop = Math.max(boxY + 16 + addressHeight + r.tableGap, r.tableMinY);
}

/** Item table with header row, row separators, optional zebra rows and page break. */
function drawItems(ctx) {
  const { pdf, items, theme, tr, num, dark, accent, tableTop, rightEdge, noPrices } = ctx;
  const { regular, bold } = theme.fonts;
  // Small business: the amount in one sum, without a rate or a VAT amount (§ 34a no. 5 UStDV)
  const noVat = ctx.doc.tax_mode === 'small_business';
  const cols = noPrices
    ? { pos: 50, desc: 72, qty: 487, price: 0, tax: 0, total: 0 }
    : noVat
    ? { pos: 50, desc: 72, qty: 350, price: 415, tax: 0, total: 487 }
    : { pos: 50, desc: 72, qty: 320, price: 372, tax: 438, total: 487 };
  const descWidth = noPrices ? 400 : 240;
  const qtyWidth = noPrices ? 58 : 45;
  const h = theme.head;
  const rw = theme.rows;

  pdf.rect(50, tableTop, rightEdge - 50, h.h).fill(h.accentFill ? accent : h.fill);
  pdf.fillColor(h.color).font(bold).fontSize(h.size);
  const ty = tableTop + h.textDy;
  pdf.text(tr('col_pos'), cols.pos, ty);
  pdf.text(tr('col_description'), cols.desc, ty);
  pdf.text(tr('col_qty'), cols.qty, ty, { width: qtyWidth, align: 'right' });
  if (!noPrices) {
    pdf.text(tr('col_unit_price'), cols.price, ty, { width: 60, align: 'right' });
    if (!noVat) pdf.text(tr('col_tax'), cols.tax, ty, { width: 40, align: 'right' });
    pdf.text(tr('col_total'), cols.total, ty, { width: 58, align: 'right' });
  }

  let y = tableTop + rw.start;
  pdf.font(regular).fontSize(rw.size);
  items.forEach((it, i) => {
    const desc = it.description || '';
    const descHeight = pdf.heightOfString(desc, { width: descWidth });
    if (y + descHeight + 10 > rw.limit) {
      pdf.addPage();
      y = rw.top;
    }
    const rowH = Math.max(descHeight, rw.minH) + rw.gap;
    if (rw.zebra && i % 2 === 1) {
      pdf.rect(50, y - 4, rightEdge - 50, rowH).fill(rw.zebra);
    }
    pdf.fillColor(dark).text(String(i + 1), cols.pos, y);
    pdf.text(desc, cols.desc, y, { width: descWidth });
    pdf.text(ctx.doc.source ? ctx.quantity(it.quantity) : String(it.quantity), cols.qty, y, { width: qtyWidth, align: 'right' });
    if (!noPrices) {
      pdf.text(num(it.unit_price), cols.price, y, { width: 60, align: 'right' });
      if (!noVat) pdf.text(`${it.tax_rate}%`, cols.tax, y, { width: 40, align: 'right' });
      pdf.text(num(it.line_total), cols.total, y, { width: 58, align: 'right' });
    }
    y += rowH;
    pdf.moveTo(50, y - 3).lineTo(rightEdge, y - 3).strokeColor(rw.line).lineWidth(0.5).stroke();
  });
  ctx.y = y;
}

/** Totals block (subtotal, discount, tax, total, paid/open balance if applicable). */
function drawTotals(ctx) {
  const { pdf, doc, theme, tr, num, gray, dark, accent, currency, isQuote, rightEdge } = ctx;
  const { regular, bold } = theme.fonts;
  const t = theme.totals;
  let y = ctx.y + 8;
  const sumLabelX = 340;
  const sumValX = 440;
  const line = (label, value, opts = {}) => {
    pdf.font(opts.bold ? bold : regular).fontSize(opts.size || t.size).fillColor(opts.color || gray);
    pdf.text(label, sumLabelX, y, { width: 100, align: 'right' });
    pdf.fillColor(opts.valueColor || dark).text(value, sumValX, y, { width: 105, align: 'right' });
    y += opts.gap || t.gap;
  };
  const noVat = doc.tax_mode === 'small_business';
  if (!noVat || doc.discount_total > 0) line(tr('subtotal'), num(doc.subtotal));
  if (doc.discount_total > 0) line(tr('discount'), `- ${num(doc.discount_total)}`);
  // With several tax rates show the tax per rate (e.g. 19 % and 7 %), otherwise one line
  const rates = (doc.tax_breakdown || []).filter((g) => g.rate > 0);
  if (noVat) {
    // no VAT line, the note is in the text blocks
  } else if (rates.length > 1) {
    for (const g of rates) line(tr('tax_rate', { rate: g.rate }), num(g.tax));
  } else {
    line(tr('tax'), num(doc.tax_total));
  }
  y += 4;
  if (t.box) {
    pdf.rect(sumLabelX - 20, y - 6, rightEdge - (sumLabelX - 20), t.totalGap).fill(accent);
    line(tr('total'), `${num(doc.total)} ${currency}`, {
      bold: true, size: t.totalSize, color: '#ffffff', valueColor: '#ffffff', gap: t.totalGap,
    });
  } else {
    pdf.moveTo(sumLabelX - 20, y - 4).lineTo(rightEdge, y - 4).strokeColor(accent).lineWidth(1).stroke();
    line(tr('total'), `${num(doc.total)} ${currency}`, { bold: true, size: t.totalSize, color: dark, gap: t.totalGap });
  }
  if (!isQuote && doc.amount_paid > 0) {
    line(tr('amount_paid'), `- ${num(doc.amount_paid)} ${currency}`);
    if (doc.cash_discount_taken > 0) line(tr('cash_discount'), `- ${num(doc.cash_discount_taken)} ${currency}`);
    line(tr('balance'), `${num(doc.balance)} ${currency}`, { bold: true, color: dark, gap: t.totalGap });
  }
  y += 12;
  ctx.y = y;
}

/** Text blocks: terms, bank details, tax note, notes, footer text. */
function drawTextBlocks(ctx) {
  const { pdf, doc, company, theme, tr, num, gray, dark, currency } = ctx;
  const { regular, bold } = theme.fonts;
  const size = theme.text.size;
  const textBlock = (label, value) => {
    if (!value) return;
    if (ctx.y > theme.text.limit) {
      pdf.addPage();
      ctx.y = theme.rows.top;
    }
    pdf.font(bold).fontSize(size).fillColor(gray).text(label, 50, ctx.y);
    pdf.font(regular).fontSize(size).fillColor(dark).text(value, 50, ctx.y + 12, { width: 495, lineGap: 2 });
    ctx.y += 12 + pdf.heightOfString(value, { width: 495 }) + 10;
  };
  if (ctx.noPrices) {
    textBlock(tr('notes'), doc.notes);
    drawReceipt(ctx);
    return;
  }
  textBlock(tr('terms'), doc.terms);
  // Stated on the document because it was agreed in advance (§ 14 Abs. 4 Nr. 7 UStG)
  if (doc.cash_discount) {
    const { percent, until, payable } = doc.cash_discount;
    textBlock(tr('cash_discount'), tr('cash_discount_terms', { percent: ctx.percent(percent), date: ctx.dfmt(until), payable: `${num(payable)} ${currency}`, total: `${num(doc.total)} ${currency}` }));
  }
  if (doc.girocode) drawBankDetails(ctx);
  else if (company.bank_details) textBlock(tr('bank_details'), company.bank_details);
  const taxKey = { reverse_charge: 'tax_reverse_charge', intra_eu: 'tax_intra_eu', export: 'tax_export', small_business: 'tax_small_business' }[doc.tax_mode];
  if (taxKey) textBlock(tr('tax_notice'), tr(taxKey));
  // Shows VAT separately, so it says what it is not (§ 14c UStG)
  textBlock(tr('notes'), doc.kind === 'order_confirmation' ? [doc.notes, tr('not_an_invoice')].filter(Boolean).join('\n') : doc.notes);
  textBlock(tr('footer'), doc.footer || company.invoice_footer);
}

const QR_SIDE = 80; // points, about 28 mm
const QR_QUIET = 4; // modules of white around the code (ISO/IEC 18004)

/** Bank details with the GiroCode on the right. Everything in the code is also there as text (EPC069-12). */
function drawBankDetails(ctx) {
  const { pdf, doc, company, theme, tr, num, gray, dark, rightEdge } = ctx;
  const { regular, bold } = theme.fonts;
  const { name, amount, reference, payload } = doc.girocode;
  const { size, isDark } = qrModules(payload);
  const module = QR_SIDE / size;
  const quiet = QR_QUIET * module;
  const width = rightEdge - QR_SIDE - 2 * quiet - 50;
  const textOptions = { width, lineGap: 2 };
  const hint = [
    tr('girocode_hint', { amount: `${num(amount)} EUR`, name, reference }),
    doc.cash_discount && amount === Number(doc.total) ? tr('girocode_cash_discount') : '',
  ].filter(Boolean).join(' ');

  pdf.font(regular).fontSize(theme.text.size);
  const bankHeight = pdf.heightOfString(company.bank_details, textOptions);
  const height = Math.max(12 + bankHeight + 6 + pdf.heightOfString(hint, textOptions), QR_SIDE + quiet);
  // Beyond maxY() pdfkit breaks the text itself and would tear the block apart
  const limit = Math.min(theme.footer.y - 20, pdf.page.maxY());
  if (ctx.y > theme.text.limit || (ctx.y + height > limit && ctx.y > theme.rows.top)) {
    pdf.addPage();
    ctx.y = theme.rows.top;
  }
  const top = ctx.y;
  pdf.font(bold).fontSize(theme.text.size).fillColor(gray).text(tr('bank_details'), 50, top, { width });
  pdf.font(regular).fillColor(dark).text(company.bank_details, 50, top + 12, textOptions);
  pdf.fillColor(gray).text(hint, 50, top + 12 + bankHeight + 6, textOptions);

  // One path for all modules: filled one by one, viewers show hairlines between them
  const left = rightEdge - QR_SIDE;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!isDark(row, col)) continue;
      const start = col;
      while (col + 1 < size && isDark(row, col + 1)) col++;
      pdf.rect(left + start * module, top + row * module, (col - start + 1) * module, module);
    }
  }
  pdf.fill('#000000');
  ctx.y = top + height + 10;
}

/** Delivery note: line for the signature of the person who receives the goods. */
function drawReceipt(ctx) {
  const { pdf, theme, tr, gray, dark } = ctx;
  if (ctx.y + 64 > theme.text.limit) {
    pdf.addPage();
    ctx.y = theme.rows.top;
  }
  pdf.font(theme.fonts.regular).fontSize(theme.text.size).fillColor(dark).text(tr('goods_received'), 50, ctx.y + 8, { width: 495 });
  const lineY = ctx.y + 56;
  pdf.moveTo(50, lineY).lineTo(290, lineY).strokeColor(gray).lineWidth(0.5).stroke();
  pdf.fillColor(gray).text(tr('received_signature'), 50, lineY + 4, { width: 240 });
}

/** Across pages: header band (if the design has one) and footer with the page number on every page. */
function drawFooter(ctx) {
  const { pdf, company, theme, tr, gray, accent } = ctx;
  const f = theme.footer;
  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    const oldBottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    if (theme.band) pdf.rect(0, 0, PAGE_WIDTH, theme.band).fill(accent);
    if (f.rule) pdf.moveTo(50, f.y - 8).lineTo(545, f.y - 8).strokeColor(accent).lineWidth(0.75).stroke();
    pdf.font(theme.fonts.regular).fontSize(f.size).fillColor(gray);
    const footerLine = [company.name, company.email, company.website].filter(Boolean).join(' · ');
    pdf.text(footerLine, 50, f.y, { width: 380, align: 'left', lineBreak: false });
    pdf.text(`${tr('page')} ${i + 1} ${tr('of')} ${range.count}`, 430, f.y, { width: 115, align: 'right', lineBreak: false });
    pdf.page.margins.bottom = oldBottom;
  }
}

/**
 * Draws an invoice/quote document into a PDFKit document (without end()).
 * `opts.design` selects the theme (`classic`, `modern`, `compact`); unknown values fall back to `classic`.
 */
function drawDocument(pdf, doc, opts) {
  const ctx = createContext(pdf, doc, opts);
  drawHeader(ctx);
  drawItems(ctx);
  if (ctx.noPrices) ctx.y += 20;
  else drawTotals(ctx);
  drawTextBlocks(ctx);
  drawFooter(ctx);
}

// PDF/A requires embedded fonts; Liberation Sans (SIL OFL 1.1) has the same widths as Helvetica, so the layout stays
// unchanged. The standard PDFs still use Helvetica (not embedded).
const FONT_DIR = path.join(__dirname, 'fonts');
const EMBEDDED_FONTS = { Helvetica: path.join(FONT_DIR, 'LiberationSans-Regular.ttf'), 'Helvetica-Bold': path.join(FONT_DIR, 'LiberationSans-Bold.ttf') };

/**
 * PDF/A forbids references to the substitute glyph `.notdef`: characters that the embedded font does not know (such as
 * emojis in an item description) are output as "?", control characters except the line break as a space.
 * This also applies to the width calculation, so that line breaks and alignment match the printed text.
 */
function glyphSafe(pdfDoc) {
  const pdf = /** @type {any} */ (pdfDoc);
  const clean = (s) => {
    const font = pdf._font && pdf._font.font;
    if (!font || typeof font.hasGlyphForCodePoint !== 'function') return s;
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      out += cp === 10 ? ch : cp < 32 || (cp >= 0x7f && cp <= 0x9f) ? ' ' : font.hasGlyphForCodePoint(cp) ? ch : '?';
    }
    return out;
  };
  for (const method of ['text', 'widthOfString', 'heightOfString']) {
    const orig = pdf[method].bind(pdf);
    pdf[method] = (str, ...rest) => orig(typeof str === 'string' ? clean(str) : str, ...rest);
  }
}

/**
 * New PDF document for a document object, not finished yet. With `opts.einvoice` (`{ xml, filename, xmp }`) it becomes
 * a PDF/A-3b with an embedded e-invoice (ZUGFeRD/Factur-X): fonts embedded, sRGB output intent, the XML
 * as an associated file (`AFRelationship /Alternative`) and the Factur-X details in the XMP metadata.
 */
function createPdfDocument(doc, opts) {
  const einvoice = opts && opts.einvoice;
  const pdf = new PDFDocument({
    size: 'A4', margin: 50, bufferPages: true, autoFirstPage: true, ...(opts && opts.compress === false ? { compress: false } : {}),
    ...(einvoice ? { pdfVersion: '1.7', subset: 'PDF/A-3b', font: EMBEDDED_FONTS.Helvetica, info: { Creator: 'Belegbaum', Producer: 'Belegbaum (PDFKit)' } } : {}),
  });
  if (einvoice) {
    for (const [name, file] of Object.entries(EMBEDDED_FONTS)) pdf.registerFont(name, file);
    glyphSafe(pdf);
  }
  drawDocument(pdf, doc, opts);
  if (einvoice) {
    const now = new Date();
    pdf.file(Buffer.from(einvoice.xml, 'utf8'), {
      name: einvoice.filename, type: 'text/xml', relationship: 'Alternative', description: 'E-Rechnung (Factur-X/ZUGFeRD)', creationDate: now, modifiedDate: now,
    });
    pdf.appendXML(einvoice.xmp);
  }
  return pdf;
}

/** Streams the PDF into a writable stream (e.g. HTTP response). */
function renderDocument(doc, { stream, ...opts }) {
  const pdf = createPdfDocument(doc, opts);
  pdf.pipe(stream);
  pdf.end();
}

/** Creates a PDF buffer (promise). */
function buildPdfBuffer(doc, opts) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const pdf = createPdfDocument(doc, opts);
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.end();
  });
}

module.exports = {
  renderDocument, createPdfDocument, buildPdfBuffer, fmt, fmtDate, isHexColor,
  DEFAULT_DESIGN, DESIGN_IDS, isDesign, listDesigns,
};
