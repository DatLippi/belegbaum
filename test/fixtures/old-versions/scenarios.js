'use strict';

/**
 * What a business did with an old version, one company per error. `scripts/old-version-fixtures.js` runs this against the real old program,
 * so the errors in the fixtures are those of that version and not imitations.
 *
 * `expect`: check of `src/updateReview.js` → numbers of the documents it has to name after the update. Only checks for errors fixed after the
 * old version count; `[]` stands for a point without documents. `since`: first version that can do it. All names are invented.
 */
const item = (net, tax_rate = 19, extra = {}) => ({ description: 'Beratung', quantity: 1, unit_price: net, tax_rate, ...extra });

const SCENARIOS = [
  {
    name: 'Clean',
    async run(b) {
      const inv = await b.invoice([item(1000)], { due_date: b.today });
      await b.pay(inv, 1190);
      await b.expense({ vendor: 'Papier Muster', category: 'Bürobedarf', amount: 119, tax_amount: 19 });
      return {};
    },
  },
  {
    name: 'Discount',
    async run(b) {
      const inv = await b.invoice([item(1000)], { discount: 10 });
      return { vat_discount: [inv.number] };
    },
  },
  {
    name: 'Discount without VAT',
    async run(b) {
      const inv = await b.invoice([item(1000)], { discount: 10, tax_mode: 'reverse_charge' });
      return { vat_discount: [inv.number] };
    },
  },
  {
    name: 'Discount on one rate and zero',
    async run(b) {
      const inv = await b.invoice([item(19.62), item(33.33, 0)], { discount: 5.3, is_amount_discount: true });
      return { vat_discount: [inv.number], rounding: [inv.number] };
    },
  },
  {
    name: 'Fee with discount',
    async run(b) {
      const inv = await b.invoice([item(1000)], { discount: 10, due_date: b.day(-10) });
      await b.dun(inv, 5);
      return { vat_discount: [inv.number], fee_discounted: [inv.number], fee_not_received: [inv.number] };
    },
  },
  {
    name: 'Deposit with another tax mode',
    until: '0.9.0',
    async run(b) {
      const dep = await b.deposit([item(1000)], 500);
      const final = await b.invoice([item(1000)], { status: 'draft', tax_mode: 'reverse_charge', client_id: dep.client_id });
      await b.post(`/invoices/${final.id}/apply-deposits`, { deposit_ids: [dep.id] });
      await b.status(final, 'sent');
      return { deposit_tax_mode: [final.number] };
    },
  },
  {
    name: 'Credit note with another tax mode',
    until: '0.9.0',
    async run(b) {
      const client = await b.client('Umsteller', { tax_mode: 'standard' });
      const inv = await b.invoice([item(300)], { client_id: client.id });
      await b.put(`/clients/${client.id}`, { name: 'Umsteller', tax_mode: 'reverse_charge' });
      const credit = await b.credit(inv);
      return { credit_tax_mode: [credit.number], credit_notes: [credit.number] };
    },
  },
  {
    name: 'Payment on credit note',
    until: '0.10.0',
    async run(b) {
      const client = await b.client('Zahler');
      const credit = await b.credit(await b.invoice([item(100)], { client_id: client.id }));
      // Without choosing an invoice: the oldest open document was the credit note as soon as the invoice was settled
      await b.payClient(client, 238);
      const p = (await b.get('/payments')).filter((x) => Number(x.invoice_id) === credit.id);
      if (p.length !== 1) throw new Error('The payment did not reach the credit note');
      return { payment_on_credit: [p[0].number], credit_notes: [credit.number] };
    },
  },
  {
    name: 'Credit notes',
    async run(b) {
      const a = await b.invoice([item(500)]);
      const credit = await b.credit(a);
      return { credit_notes: [credit.number] };
    },
  },
  {
    name: 'Dunned despite credit note',
    async run(b) {
      const inv = await b.invoice([item(400)], { due_date: b.day(-10) });
      const credit = await b.credit(inv);
      if (b.before('0.12.0')) await b.dun(inv, 5);
      return { dunned_despite_credit: [inv.number], credit_notes: [credit.number], fee_not_received: b.before('0.12.0') ? [inv.number] : null };
    },
  },
  {
    name: 'Interest on a dunning fee',
    async run(b) {
      await b.put('/settings/company', { dunning_interest_rate: 9 });
      const inv = await b.invoice([item(1000)], { due_date: b.day(-30) });
      const once = await b.invoice([item(1000)], { due_date: b.day(-30) });
      await b.dun(once, 5);
      await b.dun(inv, 5);
      await b.dunAgain(inv);
      return { interest_on_fee: [inv.number], fee_not_received: [inv.number, once.number] };
    },
  },
  {
    name: 'Draft and pro forma',
    async run(b) {
      const draft = await b.invoice([item(50)], { status: 'draft' });
      const proforma = await b.invoice([item(700)], { invoice_type: 'proforma' });
      return { not_sales: [draft.number, proforma.number] };
    },
  },
  {
    name: 'Foreign currency with rate',
    async run(b) {
      const inv = await b.invoice([item(100.01, 0), item(33.33, 0)], { currency: 'USD', exchange_rate: 0.9137 });
      await b.pay(inv, 50.01);
      await b.pay(inv, 50.02);
      return { foreign_client_sums: [inv.number], foreign_cents: [inv.number], receipt_month: ['ZA-1', 'ZA-2'] };
    },
  },
  {
    name: 'Credit note without the rate',
    async run(b) {
      const inv = await b.invoice([item(200, 0)], { currency: 'USD', exchange_rate: 0.5 });
      const credit = await b.credit(inv);
      const wrong = b.before('0.12.0');
      return { credit_notes: [credit.number], foreign_client_sums: wrong ? [inv.number] : [], rate_missing: wrong ? [credit.number] : null };
    },
  },
  {
    name: 'Currency changed',
    async run(b) {
      const inv = await b.invoice([item(800, 0)], { status: 'draft', currency: 'USD', exchange_rate: 0.9 });
      await b.put(`/invoices/${inv.id}`, { client_id: inv.client_id, currency: 'EUR', items: [item(800, 0)], invoice_date: b.today });
      await b.status(inv, 'sent');
      return { currency_changed: [inv.number], foreign_client_sums: [inv.number] };
    },
  },
  {
    name: 'Without rate',
    async run(b) {
      const inv = await b.invoice([item(100, 0)], { currency: 'USD' });
      await b.expense({ vendor: 'Cloud Muster', category: 'Software/Abos', amount: 100, tax_amount: 0, currency: 'USD' });
      return { rate_missing: [inv.number, 'Cloud Muster'] };
    },
  },
  {
    name: 'Fee on a deposit',
    async run(b) {
      const dep = await b.deposit([item(1000)], 500, b.day(-10));
      if (b.before('0.12.0')) await b.dun(dep, 5);
      const final = await b.invoice([item(1000)], { status: 'draft', client_id: dep.client_id });
      await b.post(`/invoices/${final.id}/apply-deposits`, { deposit_ids: [dep.id] });
      await b.status(final, 'sent');
      return { deposit_fee: [final.number], ...(b.before('0.12.0') && { fee_not_received: [dep.number] }) };
    },
  },
  {
    name: 'Fee on a tax-free invoice',
    async run(b) {
      const inv = await b.invoice([item(500)], { tax_mode: 'reverse_charge', due_date: b.day(-10) });
      await b.dun(inv, 5);
      return { datev_fee_account: [inv.number], fee_not_received: [inv.number] };
    },
  },
  {
    name: 'Bank statements',
    until: '0.11.0',
    async run(b) {
      const one = await b.invoice([item(100, 0)], { client_id: (await b.client('Kurz')).id });
      const longer = `${one.number}0`;
      const csv = [
        'Buchungstag;Name;Verwendungszweck;Betrag',
        `${b.german(b.today)};Lang;Rechnung ${longer};100,00`,
        `${b.german(b.today)};Miete Muster;Miete;-450,00`,
        `${b.german(b.today)};Großkunde;Abschlag;1,234.56`,
        'unlesbar;Ohne Datum;Erstattung;77,00',
      ].join('\n');
      await b.post('/banks/import', { csv });
      await b.post('/banks/import', { csv: csv.split('\n').slice(0, 3).join('\n') });
      await b.post('/banks/auto-match', {});
      const wrong = (await b.get('/payments'))[0];
      const other = await b.invoice([item(77, 0)]);
      const refund = (await b.get('/banks')).find((t) => t.counterparty === 'Ohne Datum');
      await b.post(`/banks/${refund.id}/match`, { invoice_id: other.id });
      await b.del(`/payments/${(await b.get('/payments')).find((p) => Number(p.amount) === 77).id}`);
      return {
        bank_wrong_invoice: [wrong.number], bank_twice: ['Lang', 'Miete Muster'], bank_amount: ['Großkunde'], bank_date: ['Ohne Datum'], bank_payment_deleted: ['Ohne Datum'],
      };
    },
  },
  {
    name: 'CSV import',
    until: '0.11.0',
    async run(b) {
      await b.importCsv('expenses', 'Datum;Lieferant;Kategorie;Betrag\n' + `${b.today};Werkzeug Muster;Material;"1,234.56"`);
      return { csv_amounts: [] };
    },
  },
  {
    name: 'Cash refund',
    since: '0.12.0',
    async run(b) {
      await b.put('/settings/company', { cash_book: true });
      await b.post('/cash-book/start', { amount: 1000, date: b.today });
      const inv = await b.invoice([item(100)]);
      await b.pay(inv, 119, { method: 'cash' });
      const credit = await b.credit(inv);
      await b.pay(credit, 119, { method: 'cash' });
      return { cash_refunds: ['3'] };
    },
  },
  {
    name: 'Paid in another month',
    async run(b) {
      const inv = await b.invoice([item(1000)], { invoice_date: '2025-11-20', due_date: '2025-12-04' });
      await b.pay(inv, 1190, { payment_date: '2026-01-15' });
      return { receipt_month: ['ZA-1'] };
    },
  },
  {
    name: 'Detached refund',
    async run(b) {
      const inv = await b.invoice([item(200)]);
      await b.pay(inv, 238);
      const credit = await b.credit(inv);
      const refund = await b.pay(credit, 238);
      await b.put(`/payments/${refund}`, { invoice_id: null });
      return { credit_notes: [credit.number], detached_payment: ['ZA-2'] };
    },
  },
  {
    name: 'Payment without invoice',
    async run(b) {
      const inv = await b.invoice([item(100)]);
      const payment = await b.pay(inv, 119);
      await b.put(`/payments/${payment}`, { invoice_id: null });
      return { payment_without_invoice: ['ZA-1'] };
    },
  },
  {
    name: 'Recurring on the 31st',
    async run(b) {
      const client = await b.client('Abo Kunde');
      const template = { client_id: client.id, frequency: 'monthly', start_date: '2026-01-31', items: [item(20)], end_date: null };
      await b.post('/recurring', template);
      await b.post('/recurring-expenses', { vendor: 'Garage Muster', category: 'Miete', amount: 80, tax_amount: 0, frequency: 'monthly', next_run_date: '2026-01-31' });
      for (let i = 0; i < 14; i++) {
        await b.post('/recurring/run', {});
        await b.post('/recurring-expenses/run', {});
      }
      const drafts = (await b.get('/invoices?limit=100')).map((i) => i.number).reverse();
      return { recurring_day: ['Abo Kunde', 'Garage Muster'], not_sales: drafts };
    },
  },
  {
    name: 'Timer after midnight',
    async run(b) {
      const project = await b.post('/projects', { name: 'Nachtschicht' });
      await b.post('/time/timer/start', { project_id: project.id, description: 'Umbau' });
      await b.sql("UPDATE running_timers SET started_at=(date_trunc('day', now()) - interval '30 minutes') WHERE company_id=?");
      await b.post('/time/timer/stop', {});
      return { timer_day: ['Umbau'] };
    },
  },
  {
    name: 'Cancelled although paid',
    async run(b) {
      const inv = await b.invoice([item(600)]);
      await b.pay(inv, 714);
      await b.status(inv, 'cancelled');
      return { cancelled_paid: [inv.number] };
    },
  },
  {
    name: 'Money on a pro forma invoice',
    since: '0.11.0',
    async run(b) {
      await b.put('/settings/company', { cash_basis_report: true });
      const inv = await b.invoice([item(600)], { invoice_type: 'proforma' });
      await b.pay(inv, 714);
      return { proforma_paid: [inv.number], not_sales: [inv.number] };
    },
  },
  {
    name: 'Reduced below the payment',
    async run(b) {
      const inv = await b.invoice([item(1000)]);
      await b.pay(inv, 1190);
      await b.put(`/invoices/${inv.id}`, { client_id: inv.client_id, items: [item(500)], invoice_date: b.today });
      return { overpaid: [inv.number] };
    },
  },
  {
    name: 'Rest of a payment lost',
    async run(b) {
      const client = await b.client('Großzügig');
      await b.invoice([item(100)], { client_id: client.id });
      await b.payClient(client, 200);
      const nothing = await b.client('Vorauszahler');
      await b.payClient(nothing, 50);
      // Deleted on purpose: no money is missing
      const later = await b.invoice([item(10)], { client_id: nothing.id });
      await b.del(`/payments/${await b.pay(later, 11.9)}`);
      return { lost_rest: ['ZA-1', ''] };
    },
  },
  {
    name: 'Rounded once',
    async run(b) {
      // 1.9038 + 0.7042 = 2.608: 2.61 in one sum, 1.90 + 0.70 per rate
      const inv = await b.invoice([item(10.02, 19), item(10.06, 7)]);
      await b.invoice([item(100, 19), item(100, 7)]);
      return { rounding: [inv.number] };
    },
  },
  {
    name: 'Fee after a part payment',
    since: '0.11.0',
    async run(b) {
      await b.put('/settings/company', { cash_basis_report: true });
      const inv = await b.invoice([item(1000)], { due_date: b.day(-10) });
      await b.pay(inv, 500);
      await b.dun(inv, 5);
      return { fee_split: [inv.number], receipt_month: ['ZA-1'], fee_not_received: [inv.number] };
    },
  },
  {
    name: 'Fee and cash discount',
    since: '0.12.0',
    async run(b) {
      await b.put('/settings/company', { cash_basis_report: true, cash_discount_enabled: true });
      const inv = await b.invoice([item(1000)], { due_date: b.day(-10), cash_discount_percent: 2, cash_discount_days: 10 });
      await b.dun(inv, 5);
      await b.pay(inv, 1171.2, { cash_discount: 23.8 });
      return { fee_cash_discount: [inv.number], fee_not_received: [inv.number] };
    },
  },
  {
    name: 'Fee changes other lines',
    async run(b) {
      const inv = await b.invoice([item(0.125, 19, { quantity: 1000 })], { due_date: b.day(-10) });
      await b.dun(inv, 5);
      return { fee_lines: b.before('0.10.0') ? null : [inv.number], fee_not_received: [inv.number] };
    },
  },
  {
    name: 'Unit price with three decimals',
    async run(b) {
      const client_id = (await b.client('Schrauben Muster')).id;
      const parts = [item(0.125, 19, { description: 'Schrauben', quantity: 1000 })];
      const inv = await b.invoice(parts, { client_id });
      const credit = await b.credit(inv);
      const quote = await b.post('/quotes', { client_id, items: parts });
      const converted = await b.post(`/quotes/${quote.id}/convert`, {});
      // Only a half cent, which database and program round differently: nothing to report
      await b.invoice([item(0.35, 19, { quantity: 1.5 }), item(1.01, 19, { quantity: 0.5 })], { client_id });
      // The converted invoice is still a draft
      return { unit_price: [inv.number, credit.number, converted.number], credit_notes: [credit.number], not_sales: [converted.number] };
    },
  },
  {
    name: 'Return with discount',
    async run(b) {
      const inv = await b.invoice([item(500, 19), item(100, 7, { quantity: -1 })], { discount: 10 });
      return { einvoice_return: [inv.number], vat_discount: [inv.number] };
    },
  },
  {
    name: 'Deposit paid back by a small business',
    since: '0.12.0',
    async run(b) {
      await b.put('/settings/company', { small_business: true, vat_return_report: true });
      const dep = await b.deposit([item(1000)], 500);
      await b.pay(dep, 500);
      const credit = await b.credit(dep);
      await b.pay(credit, 500);
      return { deposit_refund: [credit.number] };
    },
  },
  {
    name: 'Tax-free deposit paid back',
    since: '0.12.0',
    async run(b) {
      await b.put('/settings/company', { vat_return_report: true });
      const credits = [];
      // Exports are declared with the supply, domestic reverse charge already with the payment
      for (const tax_mode of ['export', 'reverse_charge']) {
        const dep = await b.deposit([item(1000)], 500, b.day(14), { tax_mode });
        await b.pay(dep, 500);
        const credit = await b.credit(dep);
        await b.pay(credit, 500);
        credits.push(credit.number);
      }
      return { deposit_refund: [credits[0]], credit_notes: null };
    },
  },
  {
    name: 'Refunds in an own report',
    async run(b) {
      const inv = await b.invoice([item(100)]);
      await b.pay(inv, 119);
      const credit = await b.credit(inv);
      await b.pay(credit, 119);
      await b.post('/reports/saved', { name: 'Zahlungen', definition: { entity: 'payments', metrics: [{ fn: 'sum', field: 'amount' }] } });
      return { credit_notes: [credit.number], builder_refunds: ['ZA-2'], payment_on_credit: ['ZA-2'] };
    },
  },
  {
    name: 'Stock not returned',
    async run(b) {
      const product = (name, extra = {}) => b.post('/products', { name, price: 10, tax_rate: 19, track_stock: true, stock_quantity: 100, ...extra });
      const of = (p, quantity) => item(10, 19, { product_id: p.id, quantity });
      const shelf = await product('Regal');
      const lamp = await product('Lampe');
      const sold = await product('Stuhl');
      const untracked = await product('Montage', { track_stock: false });
      await b.status(await b.invoice([of(shelf, 10), of(untracked, 1)]), 'cancelled');
      await b.del(`/invoices/${(await b.invoice([of(shelf, 2.5), of(lamp, 3)], { status: 'draft' })).id}`);
      await b.invoice([of(sold, 4)]);
      return { stock_not_returned: ['Regal', 'Lampe'] };
    },
  },
  {
    name: 'Deposit for a sold asset paid back',
    since: '0.12.0',
    async run(b) {
      await b.put('/settings/company', { cash_basis_report: true, asset_register: true });
      const dep = await b.deposit([item(1000)], 200);
      await b.pay(dep, 238);
      // An applied deposit can no longer be credited, so the credit note comes first
      const credit = await b.credit(dep);
      await b.pay(credit, 238);
      const final = await b.invoice([item(1000)], { status: 'draft', client_id: dep.client_id });
      await b.post(`/invoices/${final.id}/apply-deposits`, { deposit_ids: [dep.id] });
      await b.status(final, 'sent');
      await b.post('/assets', { name: 'Kamera', kind: 'office', method: 'linear', acquired_on: '2025-01-15', cost: 1200, useful_life: 3, disposed_on: b.today, disposal_kind: 'sold', disposal_invoice_id: final.id });
      return { asset_deposit_refund: [credit.number], deposit_credited: [final.number] };
    },
  },
  {
    name: 'Credit note before the refund',
    since: '0.12.0',
    async run(b) {
      await b.put('/settings/company', { vat_return_report: true });
      const date = { invoice_date: b.day(-60), service_from: b.day(-60), service_to: b.day(-60) };
      const paid = await b.invoice([item(250)], date);
      await b.pay(paid, 297.5, { payment_date: b.day(-50) });
      const kept = await b.credit(paid);
      // Paid back on the day of the credit note, and never paid: both counted in the right month
      const settled = await b.invoice([item(100)], date);
      await b.pay(settled, 119, { payment_date: b.day(-50) });
      await b.pay(await b.credit(settled), 119);
      await b.credit(await b.invoice([item(80)], date));
      // The payments were entered in a later month than the one they belong to
      return { credit_refund: [kept.number], receipt_month: ['ZA-1', 'ZA-2'] };
    },
  },
];

module.exports = { SCENARIOS };
