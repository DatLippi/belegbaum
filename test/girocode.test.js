'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const QRCode = require('qrcode');
const { girocode, qrModules, accountHolder } = require('../src/girocode');
const { toDocShape, buildInvoicePdf } = require('../src/pdfService');
const { buildPdfBuffer } = require('../src/pdf');
const db = require('../src/db');

test.after(() => db.pool.end());

const company = {
  name: 'Muster GmbH', address1: 'Weg 1', postal_code: '10115', city: 'Berlin', country: 'DE', tax_number: '30/123/45678', currency: 'EUR', locale: 'de', girocode: true,
  bank_details: 'Musterbank · IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
};
const invoice = {
  number: 'RE-2026-0012', status: 'sent', invoice_type: 'invoice', invoice_date: '2026-12-01', due_date: '2026-12-15', currency: 'EUR', tax_mode: 'standard',
  service_from: '2026-12-01', service_to: '2026-12-01',
  subtotal: 100, discount_total: 0, tax_total: 19, total: 119, amount_paid: 0, balance: 119,
  client: { name: 'Kunde AG', address1: 'Weg 2', postal_code: '20095', city: 'Hamburg', country: 'DE' },
  items: [{ description: 'Test', quantity: 1, unit_price: 100, tax_rate: 19, line_total: 100 }],
};
const code = (inv = {}, co = {}) => girocode(toDocShape({ ...invoice, ...inv }, 'invoice'), { ...company, ...co });
const bank = (bank_details) => code({}, { bank_details });

/** Text of a PDF generated with `compress: false`. */
const pdfText = (buf) => [...buf.toString('latin1').matchAll(/\[([^\]]*)\] TJ/g)]
  .map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join('')).join('\n');
const pdf = (inv = {}, co = {}) => {
  const shape = toDocShape({ ...invoice, ...inv }, 'invoice');
  const full = { ...company, ...co };
  return buildPdfBuffer({ ...shape, girocode: girocode(shape, full) }, { company: full, client: invoice.client, items: shape.items, compress: false });
};

test('payload follows EPC069-12 version 002', () => {
  assert.equal(code().payload, 'BCD\n002\n1\nSCT\nCOBADEFFXXX\nMuster GmbH\nDE89370400440532013000\nEUR119.00\n\n\nRE-2026-0012');
  assert.equal(bank('IBAN DE02 1203 0000 0000 2020 51').payload.split('\n')[4], '', 'no BIC needed within the EEA');
});

test('the amount is what is still open', () => {
  const part = code({ status: 'partial', amount_paid: 19.1, balance: 99.9 });
  assert.equal(part.amount, 99.9);
  assert.match(part.payload, /\nEUR99\.90\n/);
  assert.match(code({ balance: undefined, amount_paid: 100, cash_discount_taken: 2 }).payload, /\nEUR17\.00\n/);
  assert.equal(code({ is_deposit: true }).amount, 119, 'a deposit invoice is paid as well');
});

test('no code where a transfer would be wrong', () => {
  assert.equal(code({}, { girocode: false }), null, 'switched off');
  for (const inv of [
    { invoice_type: 'credit' }, { invoice_type: 'proforma' }, { status: 'paid', balance: 0 }, { status: 'cancelled' }, { credited: true },
    { balance: 0 }, { balance: -5 }, { balance: 0.004 }, { balance: 1e9 }, { currency: 'CHF' }, { number: '' },
  ]) assert.equal(code(inv), null, JSON.stringify(inv));
  assert.equal(code({ currency: null }, { currency: 'USD' }), null, 'currency of the company');
  assert.equal(girocode(toDocShape({ ...invoice, quote_date: '2026-12-01' }, 'quote'), company), null);
});

test('no code without an account that a SEPA transfer reaches', () => {
  for (const text of ['', null, 'IBAN DE88 3704 0044 0532 0130 00', 'Kontonummer 12345']) assert.equal(bank(text), null, String(text));
  assert.equal(bank('IBAN CH93 0076 2011 6238 5295 7'), null, 'outside the EEA without a BIC');
  assert.equal(bank('IBAN CH93 0076 2011 6238 5295 7 · BIC POFICHBEXXX').iban, 'CH9300762011623852957');
  assert.equal(bank('IBAN TR33 0006 1005 1978 6457 8413 26 · BIC AKBKTRISXXX'), null, 'not a SEPA country');
});

test('account holder from the bank details, otherwise the company name', () => {
  assert.equal(accountHolder('Musterbank\nKontoinhaber: Erika Müller\nIBAN DE89'), 'Erika Müller');
  assert.equal(accountHolder('Kontoinhaberin: Erika Müller, IBAN DE89 3704'), 'Erika Müller');
  assert.equal(accountHolder('Account holder: Muster, Meier GbR · IBAN DE89'), 'Muster, Meier GbR');
  assert.equal(accountHolder('Musterbank IBAN DE89'), '');
  for (const text of [
    'Kontoinhaber: Erika Müller, Commerzbank Berlin, IBAN DE89 3704', 'Kontoinhaber: Erika Müller / IBAN DE89', 'Kontoinhaber: Erika Müller (IBAN DE89)',
    'Kontoinhaber: Erika Müller DE89 3704 0044 0532 0130 00', 'Kontoinhaber:\nErika Müller\nIBAN DE89', 'Kontoinhaber: Erika Müller / Sparkasse Berlin', 'Kontoinhaber: Erika Müller Konto 12345',
  ]) assert.equal(accountHolder(text), 'Erika Müller', text);
  for (const name of ['Deutsche Bank AG', 'Müller Bank-Service GmbH', 'Muster UG (haftungsbeschränkt)', 'Konto & Kontor GmbH']) assert.equal(accountHolder(`Kontoinhaber: ${name}`), name);
  assert.equal(accountHolder('Kontoinhaber:\nIBAN DE89 3704 0044 0532 0130 00'), '', 'no name given');
  assert.equal(bank(`Kontoinhaber: Erika Müller · ${company.bank_details}`).name, 'Erika Müller');
});

test('values cannot add lines, and long names stay within the limits', () => {
  const tricky = code({ number: 'RE-1\nEUR9999' }, { name: 'Muster\r\nDE02120300000000202051' });
  assert.equal(tricky.payload.split('\n').length, 11);
  assert.equal(tricky.payload.split('\n')[6], 'DE89370400440532013000');
  assert.equal([...code({}, { name: 'Ä'.repeat(100) }).name].length, 70);
  assert.equal(code({ number: '€'.repeat(140) }), null, 'more than 331 bytes');
});

test('QR code: level M, at most version 13, UTF-8', () => {
  const longest = code({ number: 'R'.repeat(140) }, { name: 'M'.repeat(70) });
  assert.ok(qrModules(longest.payload).size <= 69);
  const { size, isDark } = qrModules(code({}, { name: 'Müller' }).payload);
  assert.ok(isDark(0, 0) && isDark(0, size - 1) && isDark(size - 1, 0), 'finder patterns');
  const expected = QRCode.create([{ data: Buffer.from(code({}, { name: 'Müller' }).payload), mode: 'byte' }], { errorCorrectionLevel: 'M' });
  assert.equal(size, expected.modules.size);
});

test('PDF: transfer data also as text, cash discount note only while the total is open', async () => {
  const flat = (buf) => pdfText(buf).replace(/\s+/g, ' ');
  const discount = { cash_discount_percent: 2, cash_discount_days: 10 };
  const open = flat(await pdf(discount));
  assert.match(open, /GiroCode/);
  assert.match(open, /119,00 EUR an Muster GmbH/);
  assert.match(open, /Skonto abziehen/);
  const part = flat(await pdf({ ...discount, status: 'partial', amount_paid: 19, balance: 100 }));
  assert.match(part, /100,00 EUR an Muster GmbH/);
  assert.doesNotMatch(part, /Skonto abziehen/);
  assert.match(flat(await pdf({}, { locale: 'en' })), /Scan the GiroCode/);
  const off = flat(await pdf({}, { girocode: false }));
  assert.doesNotMatch(off, /GiroCode/);
  assert.match(off, /Musterbank/, 'the bank details stay');
});

test('PDF: the block moves to the next page as a whole', async () => {
  const pages = (buf) => (buf.toString('latin1').match(/\/Type \/Page\n/g) || []).length;
  const items = Array.from({ length: 18 }, () => invoice.items[0]);
  assert.equal(pages(await pdf({ items })), 2);
  assert.equal(pages(await pdf()), 1);
  // At every height above the end of the page: label and hint of the block stay on the same page
  for (const pdf_design of ['classic', 'compact']) {
    for (let n = 10; n <= 34; n++) {
      const shape = toDocShape({ ...invoice, items: Array.from({ length: n }, () => invoice.items[0]) }, 'invoice');
      const buf = await buildPdfBuffer({ ...shape, girocode: girocode(shape, company) }, { company: { ...company, bank_details: `A\nB\nC\nD\n${company.bank_details}` }, client: invoice.client, items: shape.items, design: pdf_design, compress: false });
      const streams = buf.toString('latin1').split('endstream').map((part) => pdfText(Buffer.from(part, 'latin1')).replace(/\s+/g, ' '));
      const page = streams.find((t) => t.includes('Bankverbindung'));
      assert.match(page, /Verwendungszweck RE-2026-0012/, `${pdf_design}, ${n} items`);
    }
  }
});

test('ZUGFeRD PDF with a GiroCode stays PDF/A-3 with the e-invoice', async () => {
  const res = await buildInvoicePdf(invoice, { ...company, zugferd: true });
  assert.equal(res.zugferd, 'embedded');
  assert.match(res.buffer.toString('latin1'), /factur-x\.xml/);
});
