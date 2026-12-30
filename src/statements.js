'use strict';

const PDFDocument = require('pdfkit');
const { businessToday } = require('./utils');

const fmt = (n, cur = 'EUR') =>
  (Number(n) || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + cur;
const deDate = (d) => {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return y && m && day ? `${day}.${m}.${y}` : d;
};

/** Money that belongs to no invoice yet reduces what the client owes. */
const withoutInvoice = (p) => p.invoice_id === null;

/** Account statement (overview of receivables) for a client. */
function buildStatementBuffer({ company, client, invoices, payments }) {
  return new Promise((resolve, reject) => {
    const cur = company.currency || 'EUR';
    const pdf = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const dark = '#0f172a';
    const gray = '#64748b';
    const accent = '#2563eb';

    pdf.font('Helvetica-Bold').fontSize(20).fillColor(dark).text('Kontoauszug', 50, 50);
    pdf.font('Helvetica').fontSize(9).fillColor(gray).text(company.name, 50, 78);
    pdf.text([company.address1, [company.postal_code, company.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), 50, 90);
    pdf.text(`Erstellt am: ${deDate(businessToday())}`, 50, 102);

    pdf.font('Helvetica-Bold').fontSize(11).fillColor(dark).text('Kunde', 330, 50);
    pdf.font('Helvetica').fontSize(9).fillColor(dark);
    pdf.text(
      [client.name, client.contact_name, client.address1, [client.postal_code, client.city].filter(Boolean).join(' '), client.country]
        .filter(Boolean)
        .join('\n'),
      330,
      66,
      { width: 220 }
    );

    let y = 150;
    pdf.rect(50, y, 495, 20).fill('#f1f5f9');
    pdf.fillColor(gray).font('Helvetica-Bold').fontSize(9);
    pdf.text('Datum', 56, y + 6);
    pdf.text('Beleg', 110, y + 6);
    pdf.text('Vorgang', 210, y + 6);
    pdf.text('Betrag', 380, y + 6, { width: 80, align: 'right' });
    pdf.text('Offen', 465, y + 6, { width: 70, align: 'right' });
    y += 28;

    pdf.font('Helvetica').fontSize(9);
    const entries = [
      // Amounts in the currency of the respective document (not in the company currency across the board)
      ...invoices.map((i) => ({ date: i.invoice_date, number: i.number, type: { credit: 'Gutschrift', proforma: 'Proforma-Rechnung' }[i.invoice_type] || 'Rechnung', amount: i.total, balance: i.balance, cur: i.currency || cur })),
      // Without a day: it was paid in the other program, at the latest on the day of the take-over
      ...invoices.filter((i) => i.legacy_paid > 0).map((i) => ({ date: i.legacy_since, number: i.number, type: 'Vor der Übernahme bezahlt', amount: -i.legacy_paid, balance: 0, cur: i.currency || cur })),
      ...payments.flatMap((p) => {
        const entry = { date: p.payment_date, number: p.number, balance: 0, cur: p.currency || cur };
        return [{ ...entry, type: 'Zahlung', amount: -p.amount, balance: withoutInvoice(p) ? -p.amount : 0 }, ...(p.cash_discount > 0 ? [{ ...entry, type: 'Skonto', amount: -p.cash_discount }] : [])];
      }),
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));

    for (const e of entries) {
      if (y > 760) {
        pdf.addPage();
        y = 60;
      }
      pdf.fillColor(dark);
      pdf.text(deDate(e.date), 56, y);
      pdf.text(String(e.number || ''), 110, y, { width: 95 });
      pdf.text(e.type, 210, y, { width: 165 });
      pdf.text(fmt(e.amount, e.cur), 380, y, { width: 80, align: 'right' });
      pdf.text(e.balance ? fmt(e.balance, e.cur) : '–', 465, y, { width: 70, align: 'right' });
      y += 15;
    }

    y += 8;
    pdf.moveTo(350, y).lineTo(545, y).strokeColor(accent).lineWidth(1).stroke();
    y += 8;
    // Open balance per currency (do not add up amounts in different currencies)
    const open = new Map();
    for (const i of invoices) open.set(i.currency || cur, (open.get(i.currency || cur) || 0) + Number(i.balance || 0));
    for (const p of payments.filter(withoutInvoice)) open.set(cur, (open.get(cur) || 0) - Number(p.amount));
    if (!open.size) open.set(cur, 0);
    pdf.font('Helvetica-Bold').fontSize(12).fillColor(dark);
    pdf.text('Offener Saldo', 330, y, { width: 100, align: 'right' });
    for (const [c, total] of open) {
      pdf.text(fmt(total, c), 435, y, { width: 110, align: 'right' });
      y += 16;
    }

    pdf.font('Helvetica').fontSize(7).fillColor(gray).text(`${company.name} · ${company.email}`, 50, 800, { width: 495, align: 'center' });
    pdf.end();
  });
}

module.exports = { buildStatementBuffer };
