// Mandatory details before issuing and pre-filled due date (public/js/invoiceCheck.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public/js/invoiceCheck.js')).href);
const COMPANY = { address1: 'Weg 1', postal_code: '10115', city: 'Berlin', vat_number: 'DE1', tax_number: '30/1' };
const INVOICE = { service_from: '2026-03-01', due_date: '2026-03-15', client: { address1: 'Gasse 2', postal_code: '20095', city: 'Hamburg' } };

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
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, service_from: empty, is_deposit: true, tax_mode: 'intra_eu' }, COMPANY), ['invoice.service_date']);
    assert.deepEqual(missingInvoiceDetails({ ...INVOICE, due_date: empty }, COMPANY), ['invoice.due_date']);
  }
  assert.deepEqual(missingInvoiceDetails({}, {}), ['company.address', 'company.tax', 'client.address', 'invoice.service_date', 'invoice.due_date']);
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
