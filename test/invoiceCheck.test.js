// Mandatory details before issuing and pre-filled due date (public/js/invoiceCheck.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public/js/invoiceCheck.js')).href);
const COMPANY = { name: 'Muster GmbH', address1: 'Weg 1', postal_code: '10115', city: 'Berlin', vat_number: 'DE1', tax_number: '30/1' };
const INVOICE = { service_from: '2026-03-01', due_date: '2026-03-15', client: { address1: 'Gasse 2', postal_code: '20095', city: 'Hamburg' } };

test('bank details are recommended unless the invoice names a way to pay', async () => {
  const { missingPaymentDetails } = await load();
  const check = (/** @type {any} */ invoice, bank = '') => missingPaymentDetails({ total: 119, terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.', ...invoice }, { bank_details: bank });
  assert.deepEqual(check({}), ['company.bank'], '"Zahlbar" is not "bar"');
  assert.deepEqual(check({}, '  '), ['company.bank']);
  assert.deepEqual(check({}, 'IBAN DE89 3704 0044 0532 0130 00'), []);
  assert.deepEqual(check({ total: 0 }), []);
  for (const notes of ['Betrag bar erhalten', 'Paid in cash', 'PayPal: shop@example.org', 'DE89 3704 0044 0532 0130 00', 'DE89370400440532013000', 'NL91 ABNA 0417 1643 00', 'Der Betrag wird per Lastschrift eingezogen', 'We charge your card']) assert.deepEqual(check({ notes }), [], notes);
});

test('words that only look like a way to pay do not count', async () => {
  const { missingPaymentDetails } = await load();
  const check = (/** @type {string} */ notes) => missingPaymentDetails({ total: 119, notes }, {});
  for (const notes of ['KW12 Lieferung', 'KW12 LIEFERUNG AB LAGER', 'Nicht in bar', 'Keine Barzahlung, keine Kartenzahlung', 'No cash', "We don't accept PayPal", 'Prüfdruck 6 bar', 'DE89 3704 0044 0532 0130 01', 'PayPal ist leider nicht möglich', 'Keine PayPal- oder Kreditkartenzahlung', 'Hochdruckreiniger 2000 bar']) {
    assert.deepEqual(check(notes), ['company.bank'], notes);
  }
  for (const notes of ['de89 3704 0044 0532 0130 00', 'Konto:DE89370400440532013000.', 'Bitte an DE89 3704 0044 0532 0130 00 überweisen', 'GB82 WEST 1234 5698 7654 32', 'Nicht überweisen, sondern bar zahlen', 'Zahlbar ohne Abzug per PayPal', 'Bar bezahlt',
    'Kein Skonto bei Zahlung per PayPal', 'Bitte die Rechnungsnummer nicht vergessen und per PayPal zahlen', 'Do not forget to pay by card', 'Nicht in bar, sondern per PayPal',
    'Am 12.03.2026 bar erhalten', 'Zahlbar bis 15.01.2027 bar oder per Überweisung', 'Anzahlung 100 bar erhalten', 'Barzahlung bei Abholung',
    'DE89 3704 0044 0532 0130 00/COBADEFFXXX', 'Konto=DE89370400440532013000']) {
    assert.deepEqual(check(notes), [], notes);
  }
});

test('no bank details needed when the client can pay online', async () => {
  const { missingPaymentDetails } = await load();
  const way = { method: 'paypal', min_amount: null, max_amount: null, currencies: null };
  const check = (/** @type {any} */ limits, /** @type {any} */ invoice = {}) => missingPaymentDetails({ total: 119, currency: 'EUR', client: { portal_enabled: true }, ...invoice }, { currency: 'EUR', online_payment: [{ ...way, ...limits }] });
  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ min_amount: 119, max_amount: 119, currencies: ['EUR'] }), []);
  assert.deepEqual(check({}, { client: { portal_enabled: false } }), ['company.bank'], 'paying online needs the client portal');
  assert.deepEqual(check({}, { client: { portal_enabled: true, portal_password_set: false } }), ['company.bank'], 'the invitation has not been accepted yet');
  assert.deepEqual(check({}, { client: { portal_enabled: true, portal_password_set: true } }), []);
  assert.deepEqual(check({}, { client: {} }), [], 'a member without the right for clients does not see the portal state');
  assert.deepEqual(check({ min_amount: 120 }), ['company.bank']);
  assert.deepEqual(check({ max_amount: 100 }), ['company.bank']);
  assert.deepEqual(check({ currencies: ['EUR'] }, { currency: 'USD' }), ['company.bank']);
});

test('complete invoice: nothing is missing', async () => {
  const { missingInvoiceDetails } = await load();
  assert.deepEqual(missingInvoiceDetails(INVOICE, COMPANY), []);
});

test('every empty detail is named, one by one and in the order of the document', async () => {
  const { missingInvoiceDetails } = await load();
  for (const empty of ['', '  ', null, undefined]) {
    for (const f of ['address1', 'postal_code', 'city']) {
      assert.deepEqual(missingInvoiceDetails(INVOICE, { ...COMPANY, [f]: empty }), ['company.address'], `company without ${f}`);
      assert.deepEqual(missingInvoiceDetails({ ...INVOICE, client: { ...INVOICE.client, [f]: empty } }, COMPANY), ['client.address'], `client without ${f}`);
    }
    // VAT ID or tax number is enough
    assert.deepEqual(missingInvoiceDetails(INVOICE, { ...COMPANY, vat_number: empty }), []);
    assert.deepEqual(missingInvoiceDetails(INVOICE, { ...COMPANY, tax_number: empty }), []);
    assert.deepEqual(missingInvoiceDetails(INVOICE, { ...COMPANY, vat_number: empty, tax_number: empty }), ['company.tax']);
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, service_from: empty }, COMPANY), ['invoice.service_date']);
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, service_from: empty, is_deposit: true }, COMPANY), [], 'deposit: before the supply');
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, service_from: empty, is_deposit: true, tax_mode: 'intra_eu', client: { ...INVOICE.client, vat_number: 'ATU12345678' } }, COMPANY), ['invoice.service_date']);
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, due_date: empty }, COMPANY), ['invoice.due_date']);
  }
  assert.deepEqual(missingInvoiceDetails({}, {}), ['company.name', 'company.address', 'company.tax', 'client.address', 'invoice.service_date', 'invoice.due_date']);
});

test('due date: invoice date plus payment term, across month and year boundaries and the clock change', async () => {
  const { dueDateFor } = await load();
  assert.equal(dueDateFor('2026-03-01', 14), '2026-03-15');
  assert.equal(dueDateFor('2026-12-22', '30'), '2027-01-21');
  assert.equal(dueDateFor('2028-02-28', 1), '2028-02-29');
  assert.equal(dueDateFor('2026-03-28', 2), '2026-03-30');
  assert.equal(dueDateFor('2026-10-24', 2), '2026-10-26');
  assert.equal(dueDateFor('2026-03-01T10:00:00Z', 7), '2026-03-08');
  assert.equal(dueDateFor('2026-03-01', 0), '2026-03-01', 'due immediately');
  assert.equal(dueDateFor('2026-03-01', 7.9), '2026-03-08');
  for (const none of ['', null, undefined, -1, 'x']) assert.equal(dueDateFor('2026-03-01', none), '2026-03-15', `default for ${none}`);
  for (const bad of ['', null, undefined, '1.3.2026']) assert.equal(dueDateFor(bad, 14), '');
});

test('VAT IDs of both sides for EU supplies and for reverse charge abroad (§ 14a UStG)', async () => {
  const { missingInvoiceDetails } = await load();
  const company = { ...COMPANY, vat_number: '' };
  const both = ['company.vat_id', 'client.vat_id'];
  const abroad = { ...INVOICE, client: { ...INVOICE.client, country: 'Österreich' } };
  assert.deepEqual(missingInvoiceDetails({ ...INVOICE, tax_mode: 'intra_eu' }, company), both);
  assert.deepEqual(missingInvoiceDetails({ ...abroad, tax_mode: 'reverse_charge' }, company), both);
  for (const country of ['', 'DE', 'Deutschland', 'Bundesrepublik Deutschland', 'Schweiz', 'USA', 'unbekannt']) {
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, tax_mode: 'reverse_charge', client: { ...INVOICE.client, country } }, company), [], `not in another EU country: "${country}"`);
  }
  assert.deepEqual(missingInvoiceDetails({ ...abroad, tax_mode: 'reverse_charge', client: { ...abroad.client, vat_number: 'ATU12345678' } }, COMPANY), []);
  // The form fills in Germany, and the API needs no country: the VAT ID decides
  for (const country of ['', 'Deutschland']) {
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, tax_mode: 'reverse_charge', client: { ...INVOICE.client, country, vat_number: 'ATU 12345678' } }, company), ['company.vat_id']);
  }
  const { countryCode } = require('../src/exports');
  const { EU_COUNTRIES } = require('../src/revenueKey');
  const names = require('node:fs').readFileSync(path.join(__dirname, '..', 'src/exports.js'), 'utf8').match(/const COUNTRY_CODES = \{([\s\S]*?)\n\};/)[1];
  for (const [, quoted, plain] of names.matchAll(/(?:'([^']+)'|([\p{L}]+)): '/gu)) {
    const country = quoted || plain;
    const eu = EU_COUNTRIES.includes(countryCode(country));
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, tax_mode: 'reverse_charge', client: { ...INVOICE.client, country } }, COMPANY), eu ? ['client.vat_id'] : [], country);
  }
  assert.deepEqual(missingInvoiceDetails({ ...INVOICE, tax_mode: 'intra_eu' }, { ...company, tax_number: '' }), ['company.tax', 'client.vat_id'], 'named only once');
});

test('items at 0 % need a reason unless the tax mode prints one', async () => {
  const { missingInvoiceDetails } = await load();
  const items = [{ tax_rate: 19, line_total: 10 }, { tax_rate: 0, line_total: 5 }];
  const usual = { terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.', footer: 'Vielen Dank für Ihren Auftrag!' };
  assert.deepEqual(missingInvoiceDetails({ ...INVOICE, items, ...usual }, COMPANY), ['invoice.exemption_reason'], 'the texts of a new company are no reason');
  assert.deepEqual(missingInvoiceDetails({ ...INVOICE, items: [{ tax_rate: 0, line_total: 5, description: 'Kurs, umsatzsteuerfrei' }] }, COMPANY), []);
  for (const field of ['notes', 'terms', 'footer']) assert.deepEqual(missingInvoiceDetails({ ...INVOICE, items, [field]: 'Steuerfrei nach § 4 Nr. 21 UStG' }, COMPANY), []);
  assert.deepEqual(missingInvoiceDetails({ ...INVOICE, items, tax_mode: 'export' }, COMPANY), []);
  assert.deepEqual(missingInvoiceDetails({ ...INVOICE, items: [{ tax_rate: 0, line_total: 0 }] }, COMPANY), [], 'an item that costs nothing');
});

test('interface and server name the same details, and every code has its texts', async () => {
  const ui = await load();
  const server = require('../src/invoiceDetails');
  const pick = (values) => (n) => values[n % values.length];
  const seen = new Set();
  for (let n = 0; n < 3 * 2 * 2 * 5 * 3 * 2 * 3 * 2; n++) {
    let rest = n;
    const next = (values) => { const v = pick(values)(rest); rest = Math.floor(rest / values.length); return v; };
    const company = { ...COMPANY, small_business: n % 11 === 0, name: next(['Muster GmbH', 'Meine Firma', '']), vat_number: next(['DE1', '']), tax_number: next(['30/1', ' ']) };
    const invoice = {
      ...INVOICE, tax_mode: next(['standard', 'reverse_charge', 'intra_eu', 'export', 'small_business']), is_deposit: next([0, 1]),
      client: next([{}, { ...INVOICE.client, country: 'Frankreich' }, { ...INVOICE.client, country: 'germany', vat_number: 'DE2' }]),
      service_from: next(['2026-03-01', null]), notes: next(['', 'Steuerfrei', null]), due_date: n % 7 ? '2026-03-15' : null, tax_total: 1, items: [{ tax_rate: 0, line_total: 1 }],
    };
    const codes = server.missingInvoiceDetails(invoice, company);
    assert.deepEqual(ui.missingInvoiceDetails(invoice, company), codes, JSON.stringify({ invoice, company }));
    codes.forEach((c) => seen.add(c));
  }
  assert.deepEqual([...seen, 'company.address'].sort(), [...server.DETAIL_CODES].sort());
  const source = require('node:fs').readFileSync(path.join(__dirname, '..', 'public/js/i18n/locales/documents.js'), 'utf8');
  for (const code of server.DETAIL_CODES) assert.equal(source.split(`'incomplete.${code}'`).length - 1, 2, `${code} in German and English`);
});
