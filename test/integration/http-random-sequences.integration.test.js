'use strict';

/**
 * E2E: random but repeatable sequences of transactions, entered through the API. After each sequence every report has to show the
 * same money as all others. The amounts themselves are proven by the sample year (`http-sample-year.integration.test.js`); here it
 * is about orders of events that nobody thinks of.
 *
 * `npm run test:sequences` runs many of them:
 *   BELEGBAUM_SEQUENCES   how many (default here 25, with the command 1000)
 *   BELEGBAUM_SEED        seed of the first one, the others follow (default 1)
 * A failure names its seed and the steps. BELEGBAUM_SEED=<seed> BELEGBAUM_SEQUENCES=1 repeats it alone.
 *
 * Where two reports differ for a reason, `compare()` calculates the difference and says why. Never loosen a comparison to get it green.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startApp, seedUser } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const SEQUENCES = Number(process.env.BELEGBAUM_SEQUENCES) || 25;
const FIRST_SEED = Number(process.env.BELEGBAUM_SEED) || 1;
const { mock } = test;

/** Every sequence starts here and crosses the turn of the year. */
const START = '2026-10-01';
const LAST_START_DAY = 150;
const YEARS = [2026, 2027];
/** Months in which something can happen, with a margin for the dates of supply. */
const MONTHS = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06'];
const QUARTERS = ['2026-Q3', '2026-Q4', '2027-Q1', '2027-Q2'];
const FROM = '2026-07-01';
const TO = '2027-06-30';

/** For deposits: a part at 0 % is not declared before the supply (instructions USt 1 E, line 35), see `test/vatReturn.test.js`. */
const TAXED = [19, 19, 7];

const addDays = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const cents = (n) => Math.round(Number(n) * 100);
const lastDay = (month) => addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
/** Cents at an exchange rate, half cents away from zero. */
const convert = (value, rate) => Math.sign(value) * Math.round((Math.abs(value) * Math.round(Number(rate) * 1e6)) / 1e6) + 0;
const sum = (list, value) => list.reduce((s, x) => s + value(x), 0);

/** Random numbers from a seed (mulberry32). */
function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (from, to) => from + Math.floor(next() * (to - from + 1));
  return { int, chance: (p) => next() < p, pick: (list) => list[int(0, list.length - 1)] };
}

let app;
let smtp;
let db;
let user;
/** How often each step was accepted and refused. @type {Map<string, { done: number, refused: number }>} */
const steps = new Map();

/** One company with its own transactions. */
class Sequence {
  constructor(seed) {
    this.seed = seed;
    this.r = random(seed);
    this.today = START;
    this.log = [];
    /** Payments as they were entered: this is what the reports are measured by. @type {Map<number, any>} */
    this.payments = new Map();
    this.expenses = new Map();
    this.invoices = new Set();
    this.clients = [];
    // Without dates of supply and money received in advance, VAT report and advance VAT return agree in every month
    this.sameMonth = this.r.chance(0.5);
    this.smallBusiness = this.r.chance(0.12);
    this.abroad = !this.smallBusiness && this.r.chance(0.3);
    // The VAT on a deposit is due with its payment, so the months cannot agree
    this.deposits = !this.sameMonth && this.r.chance(0.4);
    /** Quotes with their deposits, not converted yet. */
    this.quotes = new Set();
  }

  async start() {
    this.goTo(START);
    const c = await db.run(
      `INSERT INTO companies (user_id, name, email, currency, cash_basis_report, vat_return_report, cash_book, cash_discount_enabled, datev_chart, small_business, smtp_host, smtp_port)
       VALUES (?,?,?,'EUR',true,true,true,true,'03',?,'127.0.0.1',?)`,
      user.id, `Folge ${this.seed}`, 'folge@test.de', this.smallBusiness, smtp.port
    );
    this.companyId = c.lastInsertRowid;
    await db.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', this.companyId, user.id, 'owner');
    // A session would not outlive the months of a sequence
    const token = `blb_${crypto.randomBytes(24).toString('hex')}`;
    await db.run('INSERT INTO api_tokens (company_id, user_id, name, token_hash) VALUES (?,?,?,?)', this.companyId, user.id, 'test', crypto.createHash('sha256').update(token).digest('hex'));
    this.a = app.client();
    this.a.headers.Authorization = `Bearer ${token}`;
    for (const client of [{ name: 'Kunde A' }, { name: 'Kunde B' }, { name: 'Kunde Wien', country: 'Österreich', vat_number: 'ATU12345678' }, { name: 'Kunde Zürich', country: 'Schweiz' }]) {
      this.clients.push((await this.ok(this.a.post('/api/clients', { ...client, email: 'kunde@test.de' }))).id);
    }
    await this.ok(this.a.post('/api/cash-book/start', { date: START, amount: 50000 }));
    await this.ok(this.a.put('/api/dunning/levels', { levels: [{ level: 1, days_after_due: 7, fee: 5 }, { level: 2, days_after_due: 21, fee: 7.5 }] }));
  }

  goTo(date) {
    this.today = date;
    mock.timers.setTime(Date.parse(`${date}T11:00:00Z`));
  }

  async ok(request) {
    const res = await request;
    assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.data)}`);
    return res.data.data;
  }

  /** A step that may be refused, but never with a server error. Returns the data or null. */
  async step(name, what, request) {
    const res = await request;
    const accepted = res.status < 300;
    this.log.push(`${this.today} ${name} ${what} → ${res.status}${accepted ? '' : ` ${res.data && res.data.error}`}`);
    assert.ok(res.status < 500, `${name}: ${res.status} ${JSON.stringify(res.data)}`);
    const n = steps.get(name) || { done: 0, refused: 0 };
    n[accepted ? 'done' : 'refused']++;
    steps.set(name, n);
    return accepted ? res.data.data ?? res.data : null;
  }

  /** The invoices as they are now, with items. */
  async documents() {
    const list = [];
    for (const id of this.invoices) list.push(await this.ok(this.a.get(`/api/invoices/${id}`)));
    return list;
  }

  paidOn(invoiceId, except = null) {
    return sum([...this.payments.values()].filter((p) => p.invoice === invoiceId && p !== except), (p) => cents(p.amount) + cents(p.discount));
  }

  /** What is still open on the supply of a document: payments cover it first, a dunning fee last. */
  unpaidSupply(doc) {
    return Math.max(0, cents(doc.total) - this.feeOf(doc) - this.paidOn(doc.id));
  }

  /** Dunning fee in a document. */
  feeOf(doc) {
    return sum(doc.items.filter((it) => it.discount_exempt && !it.tax_rate && it.line_total > 0), (it) => cents(it.line_total));
  }

  /* --- The steps --- */

  items(rates = [19, 19, 19, 7, 7, 0]) {
    const { r } = this;
    return Array.from({ length: r.int(1, 4) }, (_, i) => ({
      description: `Leistung ${i + 1}`,
      quantity: r.pick([1, 1, 2, 3, 0.5, 2.25]),
      unit_price: r.int(1, 90000) / 100,
      tax_rate: r.pick(rates),
      discount: r.pick([0, 0, 0, 5, 12.5]),
    }));
  }

  async create() {
    const { r } = this;
    const client = r.pick(this.clients.slice(0, this.abroad ? 4 : 3));
    const swiss = client === this.clients[3];
    const abroad = swiss || client === this.clients[2];
    const date = addDays(this.today, -r.int(0, 12));
    /** @type {Record<string, any>} */
    const body = {
      client_id: client,
      status: r.chance(0.8) ? 'sent' : 'draft',
      invoice_date: date < START ? START : date,
      due_date: addDays(this.today, r.int(-5, 14)),
      items: this.items(),
      discount: r.pick([0, 0, 0, 10, 3.5]),
      ...(r.chance(0.1) ? { is_amount_discount: true } : {}),
      ...(r.chance(0.3) ? { cash_discount_percent: 2, cash_discount_days: 10 } : {}),
      ...(!this.smallBusiness && abroad && r.chance(0.7) ? { tax_mode: 'reverse_charge' } : {}),
      ...(swiss ? { currency: 'CHF', exchange_rate: r.pick([1.0512, 0.9137, 1.071325]) } : {}),
      ...(r.chance(0.05) ? { invoice_type: 'proforma' } : {}),
    };
    if (!this.sameMonth && r.chance(0.5)) {
      body.service_to = addDays(body.invoice_date, r.int(-50, 40));
      body.service_from = addDays(body.service_to, -r.int(0, 20));
    }
    const inv = await this.step('create', JSON.stringify(body), this.a.post('/api/invoices', body));
    if (inv) this.invoices.add(inv.id);
  }

  async edit({ id }) {
    const { r } = this;
    const doc = await this.ok(this.a.get(`/api/invoices/${id}`));
    // Sometimes only a detail, as a user would correct it
    const items = r.chance(0.4) ? doc.items.map((it) => ({ ...it, description: `${it.description}.` })) : this.items(this.deposits ? TAXED : undefined);
    const body = { items, discount: r.pick([doc.discount, 0, 5]), is_amount_discount: doc.is_amount_discount };
    if (doc.status === 'draft' && r.chance(0.3)) body.client_id = r.pick(this.clients.slice(0, 3));
    await this.step('edit', `${doc.number} ${JSON.stringify(body.items.map((i) => [i.quantity, i.unit_price, i.tax_rate, i.discount]))} ${body.discount}`, this.a.put(`/api/invoices/${doc.id}`, body));
  }

  async status(doc, status, name) {
    await this.step(name, doc.number, this.a.post(`/api/invoices/${doc.id}/status`, { status }));
  }

  /** A quote with a deposit, a further deposit for it, or the final invoice. */
  async deposit() {
    const { r } = this;
    let quote = this.quotes.size && r.chance(0.7) ? r.pick([...this.quotes]) : null;
    if (quote && r.chance(0.6)) {
      const final = await this.step('final invoice', String(quote), this.a.post(`/api/quotes/${quote}/convert`));
      if (!final) return;
      this.quotes.delete(quote);
      this.invoices.add(final.id);
      if (r.chance(0.8)) await this.status(final, 'sent', 'issue');
      return;
    }
    if (!quote) {
      quote = (await this.step('quote', '', this.a.post('/api/quotes', { client_id: r.pick(this.clients.slice(0, 2)), items: this.items(TAXED), discount: r.pick([0, 0, 5]) }))).id;
      this.quotes.add(quote);
    }
    const percent = r.pick([10, 30, 33.3]);
    const inv = await this.step('deposit', `${percent} % of ${quote}`, this.a.post(`/api/quotes/${quote}/deposit`, { percent }));
    if (!inv) return;
    this.invoices.add(inv.id);
    if (r.chance(0.9)) await this.status(inv, 'sent', 'issue');
  }

  async remove(doc) {
    if (await this.step('delete draft', doc.number, this.a.del(`/api/invoices/${doc.id}`))) this.invoices.delete(doc.id);
  }

  /** A day for a payment: today or some days ago; before the invoice only where that is allowed. */
  payday(doc) {
    const day = addDays(this.today, -this.r.int(0, 15));
    const earliest = this.sameMonth && doc ? String(doc.invoice_date).slice(0, 10) : START;
    return day < earliest ? earliest : day;
  }

  method() {
    return this.r.pick(['bank_transfer', 'bank_transfer', 'cash', 'cash', 'paypal']);
  }

  async pay({ id }) {
    const { r } = this;
    const doc = await this.ok(this.a.get(`/api/invoices/${id}`));
    const open = cents(doc.balance);
    const all = r.chance(0.5) || open < 2;
    let discount = 0;
    if (r.chance(0.3) && open > 200) discount = all && doc.cash_discount ? cents(doc.cash_discount.amount) : r.int(1, Math.floor(open / 20));
    const amount = all ? open - discount : r.int(1, open);
    const p = { client: doc.client_id, invoice: doc.id, amount: amount / 100, discount: discount / 100, date: this.payday(doc), method: this.method() };
    const body = { client_id: doc.client_id, invoice_id: doc.id, amount: p.amount, cash_discount: p.discount, payment_date: p.date, method: p.method };
    const res = await this.step(discount ? 'pay with discount' : doc.invoice_type === 'credit' ? 'pay out' : 'pay', `${doc.number} ${JSON.stringify(p)}`, this.a.post('/api/payments', body));
    if (res) this.payments.set(res.payment_id, p);
  }

  /** Several invoices of a client at once: the server decides what it is for. */
  async payLump() {
    const p = { amount: this.r.int(100, 150000) / 100, discount: 0, date: this.today, method: this.method() };
    const client = this.r.pick(this.clients);
    const res = await this.step('pay without invoice', JSON.stringify(p), this.a.post('/api/payments', {
      client_id: client, amount: p.amount, payment_date: p.date, method: p.method, allow_unallocated: this.r.chance(0.5),
    }));
    if (!res) return;
    for (const x of res.applied) this.payments.set(x.payment_id, { ...p, client, invoice: x.invoice_id, amount: x.amount });
    if (res.unallocated_payment_id) this.payments.set(res.unallocated_payment_id, { ...p, client, invoice: null, amount: res.remaining });
    assert.equal(sum(res.applied, (x) => cents(x.amount)) + cents(res.remaining), cents(p.amount), 'nothing of the payment is lost');
  }

  async markPaid(docs) {
    const res = await this.step('mark paid', docs.map((d) => d.number).join(), this.a.post('/api/invoices/bulk', { action: 'mark_paid', ids: docs.map((d) => d.id), method: 'cash' }));
    for (const item of res.items.filter((x) => x.ok)) {
      const [p] = (await this.ok(this.a.get(`/api/payments?invoice_id=${item.id}`))).filter((x) => !this.payments.has(x.id));
      const doc = docs.find((d) => d.id === item.id);
      this.payments.set(p.id, { client: doc.client_id, invoice: item.id, amount: doc.balance, discount: 0, date: this.today, method: 'cash' });
    }
  }

  async changePayment(id, documents) {
    const { r } = this;
    const p = this.payments.get(id);
    const doc = documents.find((d) => d.id === p.invoice);
    const next = { ...p };
    const what = r.pick(['amount', 'date', 'method', 'invoice', 'discount', 'unassign']);
    if (what === 'amount') next.amount = Math.max(1, cents(p.amount) + r.int(-5000, 5000)) / 100;
    if (what === 'date') next.date = this.payday(doc);
    if (what === 'method') next.method = this.method();
    if (what === 'discount') next.discount = r.chance(0.5) ? 0 : r.int(1, 500) / 100;
    if (what === 'unassign') Object.assign(next, { invoice: null, discount: 0 });
    if (what === 'invoice') {
      const to = r.pick(documents.filter((d) => d.client_id === p.client && (!this.sameMonth || String(d.invoice_date).slice(0, 10) <= p.date)));
      if (!to) return;
      next.invoice = to.id;
    }
    const body = { amount: next.amount, payment_date: next.date, method: next.method, invoice_id: next.invoice, cash_discount: next.discount };
    if (await this.step(`change payment: ${what}`, `${id} ${JSON.stringify(next)}`, this.a.put(`/api/payments/${id}`, body))) this.payments.set(id, next);
  }

  async deletePayment(id) {
    if (await this.step('delete payment', String(id), this.a.del(`/api/payments/${id}`))) this.payments.delete(id);
  }

  async credit(doc) {
    const { r } = this;
    const draft = await this.step('credit', doc.number, this.a.post(`/api/invoices/${doc.id}/credit`));
    if (!draft) return;
    this.invoices.add(draft.id);
    // A part of it: some lines, or a smaller quantity
    if (r.chance(0.35)) {
      const items = draft.items.length > 1 && r.chance(0.5) ? draft.items.slice(0, r.int(1, draft.items.length - 1)) : draft.items.map((it) => ({ ...it, quantity: it.quantity / 2 }));
      await this.step('part credit', draft.number, this.a.put(`/api/invoices/${draft.id}`, { items, discount: draft.discount, is_amount_discount: draft.is_amount_discount }));
    }
    if (r.chance(0.85)) await this.status(draft, 'sent', 'issue');
  }

  expenseBody() {
    const { r } = this;
    const rate = r.pick([19, 19, 7, 0]);
    const net = r.int(-5000, 40000);
    const tax = Math.round((net * rate) / 100);
    const date = this.payday(null);
    const paid = r.chance(0.8) ? addDays(date, r.int(0, 20)) : null;
    return {
      vendor: 'Lieferant', category: 'Material', amount: (net + tax || 1) / 100, tax_amount: tax / 100, expense_date: date,
      payment_date: paid && paid > this.today ? this.today : paid, payment_method: r.pick(['cash', 'bank_transfer']),
    };
  }

  async expense() {
    const body = this.expenseBody();
    const [id] = this.expenses.size && this.r.chance(0.5) ? this.r.pick([...this.expenses]) : [];
    if (id && this.r.chance(0.4)) {
      if (await this.step('delete expense', String(id), this.a.del(`/api/expenses/${id}`))) this.expenses.delete(id);
      return;
    }
    const res = await this.step(id ? 'change expense' : 'expense', JSON.stringify(body), id ? this.a.put(`/api/expenses/${id}`, body) : this.a.post('/api/expenses', body));
    if (res) this.expenses.set(id || res.id, body);
  }

  /** One random step. */
  async act() {
    const { r } = this;
    if (r.chance(0.55)) this.goTo(addDays(this.today, r.int(1, Math.min(18, Math.max(1, Math.round((Date.parse(addDays(START, LAST_START_DAY)) - Date.parse(this.today)) / 86400000))))));
    const documents = await db.all('SELECT * FROM invoices WHERE company_id=? ORDER BY id', this.companyId);
    const issued = documents.filter((d) => !['draft', 'cancelled'].includes(d.status));
    const drafts = documents.filter((d) => d.status === 'draft');
    const open = issued.filter((d) => d.balance > 0);
    const paid = [...this.payments.keys()];
    /** @type {[number, boolean, () => any][]} weight, possible, step */
    const choices = [
      [12, true, () => this.create()],
      [18, open.length > 0, () => this.pay(r.pick(open))],
      [3, open.length > 0, () => this.payLump()],
      [3, open.length > 0, () => this.markPaid(open.slice(0, 2))],
      [10, paid.length > 0, () => this.changePayment(r.pick(paid), documents)],
      [6, paid.length > 0, () => this.deletePayment(r.pick(paid))],
      [9, issued.length > 0, () => this.credit(r.pick(issued))],
      [6, documents.length > 0, () => this.status(r.pick(documents), 'cancelled', 'cancel')],
      [3, documents.length > 0, () => this.status(r.pick(documents), r.pick(['sent', 'viewed', 'overdue']), 'set status')],
      [5, drafts.length > 0, () => this.status(r.pick(drafts), 'sent', 'issue')],
      [2, drafts.length > 0, () => this.remove(r.pick(drafts))],
      [6, documents.length > 0, () => this.edit(r.pick(documents))],
      [8, open.length > 0, () => this.step('remind', '', this.a.post(`/api/dunning/invoice/${r.pick(open).id}`))],
      [8, true, () => this.expense()],
      [14, this.deposits, () => this.deposit()],
    ];
    const possible = choices.filter(([, can]) => can);
    let n = r.int(1, sum(possible, ([weight]) => weight));
    const [, , run] = possible.find(([weight]) => (n -= weight) <= 0) || possible[0];
    await run();
  }

  /* --- The comparison --- */

  /**
   * Credit notes for invoices (not for deposits): per month, in the company currency, what the VAT report deducts less what the return may
   * deduct. By the end of a day the return may deduct what was paid back, plus the rest as far as the invoice is unpaid.
   */
  creditShifts(documents, payments) {
    const live = documents.filter((d) => d.invoice_type === 'credit' && !['draft', 'cancelled'].includes(d.status));
    const until = (d, date) => {
      const list = payments.filter((p) => p.invoice === d.id && p.date <= date);
      const discount = sum(list, (p) => cents(p.discount));
      const price = cents(d.total) - this.feeOf(d) - discount;
      return { price, discount, money: Math.min(price, sum(list, (p) => cents(p.amount))) };
    };
    const allowed = (invoice, credit, date) => {
      const i = until(invoice, date);
      let unpaid = i.price - i.money;
      for (const c of live.filter((d) => d.credit_for_invoice_id === invoice.id).sort((x, y) => x.invoice_date.localeCompare(y.invoice_date) || x.id - y.id)) {
        if (c.invoice_date.slice(0, 10) > date) continue;
        const back = until(c, date);
        const covered = Math.min(back.price - back.money, unpaid);
        if (c.id === credit.id) return back.money + covered;
        unpaid -= covered;
      }
      return 0;
    };
    const pairs = live.map((c) => ({ credit: c, invoice: documents.find((d) => d.id === c.credit_for_invoice_id) })).filter((x) => x.invoice && !x.invoice.is_deposit);
    return pairs.map(({ credit, invoice }) => {
      const months = new Map();
      let before = 0;
      for (const month of MONTHS) {
        const now = convert(allowed(invoice, credit, lastDay(month)), credit.exchange_rate);
        const own = credit.invoice_date.slice(0, 7) === month ? convert(cents(credit.total) - this.feeOf(credit), credit.exchange_rate) : 0;
        const discounts = sum(payments.filter((p) => p.invoice === credit.id && p.date.slice(0, 7) === month), (p) => convert(cents(p.discount), credit.exchange_rate));
        months.set(month, own - discounts - (now - before));
        before = now;
      }
      return { months };
    });
  }

  report(url) {
    return this.ok(this.a.get(`/api/reports/${url}`));
  }

  /** Rows of a CSV file without its head. */
  async csv(url, skip = 1) {
    const res = await this.a.get(url);
    assert.equal(res.status, 200, `${url}: ${JSON.stringify(res.data)}`);
    return res.data.replace(/^\ufeff/, '').trim().split(/\r?\n/).slice(skip).map((l) => l.split(';').map((f) => f.replace(/^"|"$/g, '')));
  }

  /** Net and tax per rate in the advance VAT return, from the list of single documents. */
  async returned(period) {
    const rates = new Map();
    const input = { tax: 0 };
    for (const [, type, , , , rate, net, tax] of await this.csv(`/api/reports/vat-return?format=csv&period=${period}`)) {
      if (type === 'Ausgabe') input.tax += cents(tax);
      else {
        const g = rates.get(Number(rate)) || { net: 0, tax: 0 };
        rates.set(Number(rate), { net: g.net + cents(net), tax: g.tax + cents(tax) });
      }
    }
    return { rates, input: input.tax };
  }

  async compare() {
    const { a } = this;
    const documents = await this.documents();
    const byId = new Map(documents.map((d) => [d.id, d]));
    const sign = (d) => (d && d.invoice_type === 'credit' ? -1 : 1);
    // In the company currency: every document is converted once, and its payments add up to that
    const own = (d, value) => sign(d) * convert(value, d ? d.exchange_rate : 1);
    const paid = new Map();
    const payments = [...this.payments].sort(([x, p], [y, q]) => p.date.localeCompare(q.date) || x - y).map(([, p]) => {
      const doc = byId.get(p.invoice);
      const before = doc ? paid.get(doc.id) || 0 : 0;
      if (doc) paid.set(doc.id, before + cents(p.amount));
      return { ...p, doc, value: own(doc, before + cents(p.amount)) - own(doc, before), discounted: own(doc, cents(p.discount)) };
    });
    const expenses = [...this.expenses.values()];
    const inMonth = (month) => (x) => String(x.date || x.invoice_date).slice(0, 7) === month;
    const same = (actual, wanted, what) => assert.deepEqual(actual, wanted, what);

    // Payments: the list holds exactly what was entered
    const list = await this.ok(a.get('/api/payments?limit=500'));
    same(
      list.map((p) => [p.id, p.invoice_id, cents(p.amount), cents(p.cash_discount), String(p.payment_date).slice(0, 10), p.method]).sort((x, y) => x[0] - y[0]),
      [...this.payments].map(([id, p]) => [id, p.invoice, cents(p.amount), cents(p.discount), p.date, p.method]).sort((x, y) => x[0] - y[0]),
      'list of payments'
    );

    // Every document: open amount = total less payments and cash discounts
    for (const d of documents) {
      const of = payments.filter((p) => p.invoice === d.id);
      same([cents(d.amount_paid), cents(d.cash_discount_taken), cents(d.balance)], [sum(of, (p) => cents(p.amount)), sum(of, (p) => cents(p.discount)), cents(d.total) - this.paidOn(d.id)], `amounts of ${d.number}`);
    }

    // Money received: payments = dashboard = profit and loss = cash basis accounting = report builder
    const dashboard = await this.ok(a.get('/api/dashboard'));
    const received = (month) => sum(payments.filter(inMonth(month)), (p) => p.value);
    for (const m of dashboard.revenueByMonth) same(cents(m.revenue), received(m.month), `dashboard, revenue ${m.month}`);
    same(cents(dashboard.kpis.totalRevenue), sum(payments, (p) => p.value), 'dashboard, revenue');
    const built = await this.ok(a.post('/api/reports/builder/run', { definition: { entity: 'payments', metrics: [{ fn: 'sum', field: 'amount' }], filters: [] } }));
    same(cents(built[0].sum_amount || 0), sum(payments, (p) => p.value), 'report builder, payments');
    // Turnover of a small business = money received less dunning fees. The fee is paid last, so it is what goes beyond the supplies
    if (this.smallBusiness) {
      const year = Number(this.today.slice(0, 4));
      const counted = sum(payments.filter((p) => p.date.slice(0, 4) === String(year) && p.date <= this.today), (p) => p.value);
      const { current } = dashboard.turnover;
      const fees = documents.some((d) => this.feeOf(d));
      assert.ok(current.year === year && (fees ? cents(current.total) <= counted : cents(current.total) === counted), `turnover ${current.total}, received ${counted / 100}`);
    } else same(dashboard.turnover, null, 'turnover without the exemption');
    const outputTax = {};
    for (const year of YEARS) {
      const pl = await this.report(`profit-loss?year=${year}`);
      for (const m of pl.months) same(cents(m.revenue), received(m.month), `profit and loss, revenue ${m.month}`);
      const ofYear = (date) => !!date && Number(date.slice(0, 4)) === year;
      same(cents(pl.totals.expenses), sum(expenses.filter((e) => ofYear(e.expense_date)), (e) => cents(e.amount)), `profit and loss, expenses ${year}`);
      const cash = await this.report(`cash-basis?year=${year}`);
      same(cents(cash.totals.income), cents(pl.totals.revenue), `cash basis and profit and loss, income ${year}`);
      // Expenses count on the day of the payment there (§ 11 EStG), in profit and loss on the day of the document
      same(cents(cash.totals.expenses), sum(expenses.filter((e) => ofYear(e.payment_date)), (e) => cents(e.amount)), `cash basis, expenses ${year}`);
      same(cash.skipped, [], 'cash basis, skipped');
      const amount = (code) => cents((cash.income.find((x) => x.code === code) || { amount: 0 }).amount);
      outputTax[year] = { net: amount('112'), tax: amount('140'), unknown: amount('unassigned') };
    }

    // VAT: report = DATEV in every month, both go by the date of the invoice and of the payment with a cash discount
    const summary = new Map();
    for (const month of MONTHS) {
      const range = `from=${month}-01&to=${lastDay(month)}`;
      const s = await this.report(`tax-summary?${range}`);
      const rates = new Map(s.rows.map((x) => [Number(x.tax_rate), { net: cents(x.net), tax: cents(x.tax) }]));
      summary.set(month, { rates, input: cents(s.expenseTax) });
      const counted = documents.filter((d) => !['draft', 'cancelled'].includes(d.status) && d.invoice_type !== 'proforma');
      const discounts = payments.filter((p) => p.doc && !['draft', 'cancelled'].includes(p.doc.status));
      same(
        sum([...rates.values()], (g) => g.net + g.tax),
        sum(counted.filter(inMonth(month)), (d) => own(d, cents(d.total))) - sum(discounts.filter(inMonth(month)), (p) => p.discounted),
        `VAT report and invoices ${month}`
      );
      const batch = { 19: 0, 7: 0, 0: 0 };
      let input = 0;
      for (const f of await this.csv(`/api/exports/datev.csv?${range}`, 2)) {
        const value = Number(f[0].replace(',', '')) * (f[1] === 'S' ? 1 : -1);
        if (f[7] === '4900') input -= f[8] ? value - Math.round(value / (f[8] === '9' ? 1.19 : 1.07)) : 0;
        else batch[['8400', '8736'].includes(f[7]) ? 19 : ['8300', '8731'].includes(f[7]) ? 7 : 0] += value;
      }
      for (const rate of [19, 7, 0]) {
        const g = rates.get(rate) || { net: 0, tax: 0 };
        same(batch[rate], g.net + g.tax, `DATEV and VAT report ${month}, ${rate} %`);
      }
      // DATEV calculates the input tax from the gross amount, and a small business has none
      if (this.smallBusiness) same([input, summary.get(month).input], [0, 0], `input tax ${month}`);
      else same(input, summary.get(month).input, `DATEV and VAT report, input tax ${month}`);
    }

    // Advance VAT return on supplies = VAT report. Two rules make a difference:
    // - A dunning fee is damages and no supply (UStAE 1.3): the VAT report shows it at 0 %, the return leaves it out
    // - The day of the supply or an earlier payment decides (§ 13 (1) no. 1 a UStG), in the VAT report the date of the invoice. So the
    //   months only agree without both (`sameMonth`), otherwise the sum of all months
    // - What a client had paid reduces the VAT only when it is paid back (UStAE 17.1 (2) sentence 3). `later()` is what the VAT report deducts for
    //   credit notes in a month (or in all) beyond the return
    const shifted = this.creditShifts(documents, payments);
    const later = (month) => sum(shifted, (c) => (month ? c.months.get(month) : sum([...c.months.values()], (x) => x)));
    const fees = (month) => sum(documents.filter((d) => !['draft', 'cancelled'].includes(d.status) && d.invoice_type !== 'proforma' && (!month || inMonth(month)(d))),
      (d) => {
        const fee = this.feeOf(d);
        return own(d, cents(d.total)) - own(d, cents(d.total) - fee);
      });
    const gross = (list) => sum(list, ([, net, tax]) => net + tax);
    const total = { report: new Map(), returned: new Map() };
    const add = (to, rates) => { for (const [rate, g] of rates) { const t = to.get(rate) || { net: 0, tax: 0 }; to.set(rate, { net: t.net + g.net, tax: t.tax + g.tax }); } };
    const withoutFees = (rates, month) => [19, 7, 0].map((rate) => {
      const g = rates.get(rate) || { net: 0, tax: 0 };
      return [rate, g.net - (rate === 0 ? fees(month) : 0), g.tax];
    });
    const plain = (rates) => [19, 7, 0].map((rate) => { const g = rates.get(rate) || { net: 0, tax: 0 }; return [rate, g.net, g.tax]; });
    for (const month of MONTHS) {
      const r = await this.returned(month);
      add(total.report, summary.get(month).rates);
      add(total.returned, r.rates);
      if (this.sameMonth && shifted.some((c) => c.months.get(month))) {
        same(gross(plain(r.rates)), gross(withoutFees(summary.get(month).rates, month)) + later(month), `VAT return and VAT report with refunds ${month}`);
      } else if (this.sameMonth) same(plain(r.rates), withoutFees(summary.get(month).rates, month), `VAT return and VAT report ${month}`);
      same(r.input, summary.get(month).input, `VAT return and VAT report, input tax ${month}`);
    }
    // - The VAT on a deposit is due with its payment (sentence 4), until the final invoice declares the whole supply. Money back for it counts
    //   when it is paid out (§ 17 (2) no. 2 UStG), at the latest with the final invoice. Until then, whatever is unpaid is missing in the return.
    // - Without VAT (small business) a deposit is not declared before the supply (instructions USt 1 E, line 35): it is missing as a whole,
    //   and so is the credit note for it.
    const live = (id) => { const d = byId.get(id); return !!d && !['draft', 'cancelled'].includes(d.status); };
    const depositOf = (d) => (d.is_deposit ? d : d.invoice_type === 'credit' ? byId.get(d.credit_for_invoice_id) : null);
    const supplied = (d) => { const deposit = depositOf(d); return !deposit || !deposit.is_deposit || live(deposit.deposit_applied_to); };
    const waiting = documents.filter((d) => live(d.id) && (!supplied(d)));
    if (waiting.length || shifted.some((c) => sum([...c.months.values()], (x) => x))) {
      const missing = (d) => (this.smallBusiness ? cents(d.total) - this.feeOf(d) : this.unpaidSupply(d));
      same(gross(plain(total.returned)), gross(withoutFees(total.report, null)) - sum(waiting, (d) => missing(d) * sign(d)) + later(null), 'VAT return and VAT report with deposits, all months');
    } else same(plain(total.returned), withoutFees(total.report, null), 'VAT return and VAT report, all months');

    // Advance VAT return on receipts (§ 20 UStG) = VAT received in the cash basis accounting
    await db.run('UPDATE companies SET vat_on_receipts=true WHERE id=?', this.companyId);
    for (const [i, year] of YEARS.entries()) {
      const net = { net: 0, tax: 0, unknown: 0 };
      for (const period of QUARTERS.slice(i * 2, i * 2 + 2)) {
        // Payments without an issued invoice: named in both, their VAT is unknown
        if (!this.smallBusiness) net.unknown += cents((await this.report(`vat-return?period=${period}`)).notices.open_payments.total);
        for (const [rate, g] of (await this.returned(period)).rates) if (rate > 0) { net.net += g.net; net.tax += g.tax; }
      }
      same(net, outputTax[year], `VAT return on receipts and cash basis ${year}`);
    }
    await db.run('UPDATE companies SET vat_on_receipts=false WHERE id=?', this.companyId);

    // Cash book = cash payments and expenses in cash, on the day of the payment
    const boxed = [
      ...payments.filter((p) => p.method === 'cash').map((p) => ({ date: p.date, value: p.value })),
      ...expenses.filter((e) => e.payment_method === 'cash' && e.payment_date).map((e) => ({ date: e.payment_date, value: -cents(e.amount) })),
    ];
    let box = 0;
    for (const month of MONTHS) {
      const book = await this.ok(a.get(`/api/cash-book?period=${month}`));
      same(cents(book.opening), box, `cash book, opening ${month}`);
      box += (month === START.slice(0, 7) ? cents(50000) : 0) + sum(boxed.filter(inMonth(month)), (x) => x.value);
      same(cents(book.closing), box, `cash book, closing ${month}`);
    }

    // Open items = invoices less credit notes, payments and cash discounts
    const owed = new Map(documents.filter((d) => !['draft', 'cancelled'].includes(d.status) && d.invoice_type !== 'proforma').map((d) => [d.id, own(d, cents(d.total) - this.paidOn(d.id))]));
    const wanted = sum([...owed.values()], (x) => x);
    const aged = await this.report('aged-receivables');
    same(cents(aged.total), wanted, 'open items and invoices');
    same(cents(dashboard.kpis.openBalance), cents(aged.total), 'dashboard and open items');
    same(sum(Object.values(aged.buckets), cents), cents(aged.total), 'open items by age');
    const sales = new Map((await this.report(`sales-by-client?from=${FROM}&to=${TO}`)).rows.map((x) => [x.id, x]));
    for (const id of this.clients) {
      const client = await this.ok(a.get(`/api/clients/${id}`));
      const open = sum(documents.filter((d) => d.client_id === id), (d) => owed.get(d.id) || 0);
      same(cents(client.open_balance), open, `client ${id}, open`);
      const s = sales.get(id) || { total: 0, paid: 0, balance: 0 };
      // Money without an invoice is on the page of the client only: the other report is about invoices
      s.paid += sum(payments.filter((p) => p.client === id && !p.invoice), (p) => p.value) / 100;
      same([s.total, s.paid, s.balance].map(cents), [client.total_invoiced, client.total_paid, client.open_balance].map(cents), `sales by client and client ${id}`);
    }
  }
}

/** Runs a sequence. With `everyStep` the comparison follows each step, to find the one that caused a difference. */
async function run(seed, everyStep = false) {
  const s = new Sequence(seed);
  await s.start();
  const count = s.r.int(6, 26);
  try {
    for (let i = 0; i < count; i++) {
      await s.act();
      if (everyStep) await s.compare();
    }
    if (!everyStep) await s.compare();
    return null;
  } catch (e) {
    return { seed, log: s.log, error: /** @type {Error} */ (e) };
  }
}

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer(); // a reminder that does not go out costs no fee
  app = await startApp({ BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1', BELEGBAUM_TIMEZONE: 'Europe/Berlin', BELEGBAUM_RATELIMIT_MAX: '1000000000' });
  const testDb = require('../helpers/testDb');
  db = testDb.db;
  await testDb.reset();
  ({ user } = await seedUser({ email: 'folgen@test.de' }));
  mock.timers.enable({ apis: ['Date'], now: Date.parse(`${START}T11:00:00Z`) });
});

test.after(async () => {
  mock.timers.reset();
  if (smtp) smtp.server.close();
  if (app) await app.close();
});

test(`${SEQUENCES} random sequences from seed ${FIRST_SEED}: all reports agree`, { skip: !enabled }, async (t) => {
  const failed = [];
  for (let i = 0; i < SEQUENCES; i++) {
    const failure = await run(FIRST_SEED + i);
    if (failure) failed.push((await run(failure.seed, true)) || failure);
    if (failed.length >= 5) break;
    if ((i + 1) % 250 === 0) t.diagnostic(`${i + 1} sequences, last seed ${FIRST_SEED + i}, ${failed.length} failed`);
  }
  for (const [name, n] of [...steps].sort()) t.diagnostic(`${name}: ${n.done} done, ${n.refused} refused`);
  assert.equal(failed.length, 0, failed.map((f) => `Seed ${f.seed}: ${f.error.message}\n  ${f.log.join('\n  ')}`).join('\n\n'));
});
