'use strict';

/** Asset register: worked examples for every rule in src/depreciation.js, src/assets.js and their part in src/cashBasis.js. */
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { decliningRate, inYear, schedule, specialLimit } = require('../src/depreciation');
const { FORM_LINES, POOL_LINES, buildRegister, expenseCost, readAsset } = require('../src/assets');
const { buildReport } = require('../src/cashBasis');

test.after(() => db.pool.end());

const company = { currency: 'EUR' };
let nextId = 1;
const input = (extra) => ({ name: 'Gerät', kind: 'office', method: 'linear', acquired_on: '2026-01-10', cost: 1200, useful_life: 3, ...extra });
const asset = (extra) => ({ id: nextId++, ...readAsset(input(extra)) });
const rows = (a) => schedule(a).rows;
const yearly = (a) => rows(a).map((r) => [r.year, r.depreciation]);
const refused = (extra, pattern) => assert.throws(() => readAsset(input(extra)), (/** @type {any} */ e) => e.status === 400 && pattern.test(e.message), JSON.stringify(extra));
const amounts = (list) => Object.fromEntries(list.map((r) => [r.code, r.amount]));

test('equal amounts: one twelfth less for every full month before the purchase (§ 7 (1) EStG)', () => {
  // 1,200 over 3 years = 400 a year; bought in October: 3/12 = 100 in the first year, 9/12 = 300 in the last
  assert.deepEqual(yearly(asset({ acquired_on: '2025-10-31' })), [[2025, 100], [2026, 400], [2027, 400], [2028, 300]]);
  assert.deepEqual(yearly(asset({ acquired_on: '2026-01-31' })), [[2026, 400], [2027, 400], [2028, 400]]);
  assert.deepEqual(yearly(asset({ acquired_on: '2025-12-01', useful_life: 1 })), [[2025, 100], [2026, 1100]]);
});

test('the years add up to the cost to the cent, and each year follows from the one before', () => {
  const cases = [
    { cost: 1000, acquired_on: '2026-04-01', useful_life: 7 }, { cost: 999.99, acquired_on: '2025-11-05', useful_life: 13 },
    { method: 'declining', cost: 7777.77, acquired_on: '2025-08-01', useful_life: 13 }, { method: 'declining', cost: 4321.09, acquired_on: '2026-03-01', useful_life: 6, special: { 2026: 500.5, 2028: 700.01 } },
    { cost: 5555.55, acquired_on: '2026-07-01', useful_life: 9, special: { 2027: 1111.11 } },
    { method: 'electric', kind: 'vehicle', cost: 38999.99 }, { method: 'pool', cost: 999.99 }, { method: 'digital', cost: 2499 },
  ];
  for (const c of cases) {
    const list = rows(asset(c));
    const cents = (n) => Math.round(n * 100);
    assert.equal(list.reduce((s, r) => s + cents(r.depreciation) + cents(r.special), 0), cents(c.cost), JSON.stringify(c));
    assert.equal(list.at(-1).book_end, 0);
    list.forEach((r, i) => {
      assert.equal(cents(r.book_start), i ? cents(list[i - 1].book_end) : 0);
      assert.equal(cents(r.book_end), cents(r.book_start) + cents(r.additions) - cents(r.special) - cents(r.depreciation) - cents(r.disposal));
    });
  }
});

test('declining amounts: three times the linear rate, at most 30 %, then equal amounts (§ 7 (2) and (3) EStG)', () => {
  assert.equal(decliningRate(13).toFixed(4), '0.2308'); // 3 × 7.69 %
  assert.equal(decliningRate(8), 0.3); // 3 × 12.5 % would be 37.5 %
  // 30,000 over 10 years, bought in July: 30 % × 6/12 = 4,500; then 30 % of 25,500, of 17,850 …
  const a = asset({ method: 'declining', cost: 30000, acquired_on: '2025-07-01', useful_life: 10 });
  const s = schedule(a);
  assert.deepEqual(s.rows.slice(0, 4).map((r) => r.depreciation), [4500, 7650, 5355, 3748.5]);
  // 2033: 2,100.03 left for 30 months = 840.01 a year, more than 30 % = 630.01
  assert.equal(s.switched, 2033);
  assert.deepEqual(s.rows.slice(-3).map((r) => [r.year, r.depreciation]), [[2033, 840.01], [2034, 840.01], [2035, 420.01]]);
});

test('electric vehicles: 75, 10, 5, 5, 3 and 2 %, also when bought late in the year (§ 7 (2a) EStG)', () => {
  const a = asset({ method: 'electric', kind: 'vehicle', cost: 40000, acquired_on: '2025-12-15' });
  assert.deepEqual(yearly(a), [[2025, 30000], [2026, 4000], [2027, 2000], [2028, 2000], [2029, 1200], [2030, 800]]);
  assert.equal(a.useful_life, null);
});

test('collective item: one fifth a year, unchanged when the asset leaves (§ 6 (2a) EStG)', () => {
  const a = asset({ method: 'pool', cost: 1000, acquired_on: '2025-11-30', disposed_on: '2026-02-01', disposal_kind: 'scrapped' });
  assert.deepEqual(yearly(a), [[2025, 200], [2026, 200], [2027, 200], [2028, 200], [2029, 200]]);
  assert.ok(rows(a).every((r) => r.disposal === 0));
  assert.equal(inYear(a, 2030), null);
});

test('low-value assets, computers and software: in full in the year of purchase', () => {
  assert.deepEqual(yearly(asset({ method: 'immediate', cost: 800, acquired_on: '2026-12-01' })), [[2026, 800]]);
  const laptop = asset({ method: 'digital', cost: 2499, acquired_on: '2025-12-01' });
  assert.deepEqual(yearly(laptop), [[2025, 2499]]);
  // Stays in the register with a book value of 0, a low-value asset does not
  assert.equal(inYear(laptop, 2026).book_end, 0);
  assert.equal(inYear(asset({ method: 'immediate', cost: 500, acquired_on: '2025-05-01' }), 2026), null);
});

test('special depreciation: on top of the regular amounts, afterwards the rest over the remaining life (§ 7g (5), § 7a (9) EStG)', () => {
  // 10,000 over 10 years from July 2025: 500, then 1,000 a year; 4,000 on top. After 2029: 1,500 for 66 months = 272.73 a year
  const a = asset({ cost: 10000, acquired_on: '2025-07-01', useful_life: 10, special: { 2025: 2500, 2027: 1500 } });
  const list = rows(a);
  assert.deepEqual(list.slice(0, 5).map((r) => [r.depreciation, r.special]), [[500, 2500], [1000, 0], [1000, 1500], [1000, 0], [1000, 0]]);
  assert.equal(list[4].book_end, 1500);
  assert.equal(list[5].depreciation, 272.73);
  assert.equal(list.at(-1).year, 2035);
  assert.equal(specialLimit({ cost: 10000, acquired_on: '2024-01-01' }), 4000);
  assert.equal(specialLimit({ cost: 10000, acquired_on: '2023-12-31' }), 2000);
  refused({ cost: 10000, special: { 2026: 4000.01 } }, /limited to 4000\.00/);
  refused({ cost: 10000, special: { 2031: 100 } }, /four years after/);
  refused({ cost: 10000, special: { 2025: 100 } }, /four years after/);
  refused({ method: 'digital', special: { 2026: 100 } }, /only possible for movable assets/);
  // Three years: after 2027 one third is left, and 40 % no longer fits
  refused({ cost: 9000, special: { 2028: 3600 } }, /higher than the remaining book value/);
});

test('special depreciation next to declining amounts: the next year starts from the lower book value', () => {
  const a = asset({ method: 'declining', cost: 10000, useful_life: 10, special: { 2026: 4000 } });
  // 30 % of 10,000 and 4,000 on top; then 30 % of 3,000
  assert.deepEqual(rows(a).slice(0, 2).map((r) => [r.depreciation, r.book_end]), [[3000, 3000], [900, 2100]]);
});

test('asset that leaves: part of the year, the rest of the book value on the same day (R 7.4 (8) EStR)', () => {
  // 1,200 over 3 years from January 2025; sold in March 2026: 3/12 of 400 = 100, remaining 700
  const a = asset({ acquired_on: '2025-01-01', disposed_on: '2026-03-10', disposal_kind: 'scrapped' });
  assert.deepEqual(rows(a).map((r) => [r.year, r.depreciation, r.disposal, r.book_end]), [[2025, 400, 0, 800], [2026, 100, 700, 0]]);
  assert.equal(inYear(a, 2027), null);
  // Bought and gone within a year: May to August
  const short = rows(asset({ acquired_on: '2026-05-02', disposed_on: '2026-08-30', disposal_kind: 'scrapped' }));
  assert.deepEqual(short.map((r) => [r.depreciation, r.disposal]), [[133.33, 1066.67]]);
  const car = rows(asset({ method: 'electric', kind: 'vehicle', cost: 40000, acquired_on: '2025-10-01', disposed_on: '2026-06-30', disposal_kind: 'scrapped' }));
  assert.deepEqual(car.map((r) => [r.depreciation, r.disposal]), [[30000, 0], [2000, 8000]]);
  // Written off long ago: nothing left to deduct, still in the register until it leaves
  const old = asset({ acquired_on: '2019-01-01', disposed_on: '2026-02-01', disposal_kind: 'scrapped' });
  assert.equal(inYear(old, 2026).disposal, 0);
  assert.equal(inYear(old, 2027), null);
});

test('book value taken over from an earlier register: the rest over the remaining life, nothing before', () => {
  // Bought in March 2023 for 6 years: on 1 January 2026 34 months are over and 38 are left
  const a = asset({ cost: 12000, acquired_on: '2023-03-01', useful_life: 6, opening_year: 2026, opening_value: 3800 });
  assert.deepEqual(rows(a).map((r) => [r.year, r.book_start, r.depreciation]), [[2026, 3800, 1200], [2027, 2600, 1200], [2028, 1400, 1200], [2029, 200, 200]]);
  assert.equal(inYear(a, 2025), null);
  refused({ acquired_on: '2022-12-01', opening_year: 2026, opening_value: 100 }, /longer useful life/);
  refused({ acquired_on: '2025-03-01', opening_year: 2025, opening_value: 100 }, /after the year of purchase/);
  refused({ acquired_on: '2025-03-01', opening_year: 2026, opening_value: 1300 }, /higher than the cost/);
  refused({ acquired_on: '2025-03-01', opening_year: 2026, opening_value: 800, special: { 2026: 10 } }, /cannot be combined/);
});

test('collective item and electric vehicle from an earlier register: the year is enough, the book value follows from the cost', () => {
  const pool = schedule(asset({ method: 'pool', cost: 900, acquired_on: '2024-05-01', opening_year: 2026 })).rows;
  assert.deepEqual(pool.map((r) => [r.year, r.book_start, r.depreciation, r.additions]), [[2026, 540, 180, 0], [2027, 360, 180, 0], [2028, 180, 180, 0]]);
  const car = schedule(asset({ method: 'electric', kind: 'vehicle', cost: 40000, acquired_on: '2025-09-01', opening_year: 2026 })).rows;
  assert.deepEqual([car[0].year, car[0].book_start, car[0].depreciation], [2026, 10000, 4000]);
  refused({ method: 'pool', cost: 900, acquired_on: '2020-05-01', opening_year: 2026 }, /already written off/);
});

test('limits: net for everyone, also when the VAT is part of the cost (R 9b (2) EStR)', () => {
  // A small business pays 952 for a net price of 800: allowed, and 952 are deducted
  assert.deepEqual(yearly(asset({ method: 'immediate', cost: 952, vat_included: 152 })), [[2026, 952]]);
  refused({ method: 'immediate', cost: 952 }, /up to 800 euros net/);
  refused({ method: 'pool', cost: 250 }, /more than 250/);
  assert.ok(asset({ method: 'pool', cost: 1190, vat_included: 190 }));
  refused({ method: 'pool', cost: 1000.01 }, /up to 1,000/);
  refused({ cost: 100, vat_included: 100 }, /lower than the cost/);
});

test('methods are tied to the time of purchase and the kind of asset', () => {
  refused({ method: 'declining', acquired_on: '2025-06-30' }, /1 July 2025/);
  assert.ok(asset({ method: 'declining', acquired_on: '2025-07-01' }));
  refused({ method: 'electric' }, /electric vehicles/);
  refused({ method: 'electric', kind: 'vehicle', acquired_on: '2025-06-30' }, /electric vehicles/);
  refused({ method: 'digital', acquired_on: '2020-12-31' }, /from 2021 on/);
  refused({ method: 'digital', kind: 'vehicle' }, /computers and software/);
  refused({ method: 'immediate', cost: 400, acquired_on: '2017-12-31' }, /from 2018 on/);
  refused({ method: 'declining', kind: 'intangible' }, /Intangible assets/);
});

test('input: names, dates, amounts', () => {
  refused({ name: ' ' }, /name/);
  refused({ kind: 'building' }, /kind of asset/);
  refused({ method: 'toString' }, /method/);
  refused({ acquired_on: '2026-02-30' }, /Invalid date/);
  refused({ acquired_on: '2999-01-01' }, /future/);
  for (const cost of [0, -5, '', null, 'abc', 1.001, 1e12, [5], true]) refused({ cost }, /cost/);
  for (const useful_life of [0, 1.5, 51, '', null, 'x']) refused({ useful_life }, /useful life/);
  refused({ special: [100] }, /one amount per year/);
  refused({ special: { x: 1 } }, /one amount per year/);
  refused({ disposed_on: '2026-03-01' }, /how the asset left/);
  refused({ disposed_on: '2025-03-01', disposal_kind: 'scrapped' }, /between the purchase and today/);
  refused({ disposed_on: '2026-03-01', disposal_kind: 'withdrawn' }, /value on the day/);
});

test('cost of an expense: without deductible input tax, gross for a small business', () => {
  const e = { amount: 1190, tax_amount: 190, expense_date: '2026-03-01' };
  assert.equal(expenseCost(company, e), 1000);
  assert.equal(expenseCost({ ...company, small_business: true }, e), 1190);
});

test('register of a year with the lines of the Anlage AVEÜR', () => {
  const list = [
    asset({ kind: 'vehicle', cost: 12000, acquired_on: '2025-01-01', useful_life: 6 }),
    asset({ kind: 'office', cost: 1300, acquired_on: '2026-07-01', useful_life: 13 }),
    asset({ method: 'pool', cost: 500, acquired_on: '2025-05-01' }),
    asset({ method: 'pool', cost: 600, acquired_on: '2026-05-01' }),
    asset({ method: 'immediate', cost: 700 }),
    asset({ kind: 'intangible', cost: 3000, useful_life: 3 }),
  ];
  const r = buildRegister(list, 2026);
  assert.deepEqual(r.groups.map((g) => g.key), ['vehicle', 'office', 'intangible', 'pool_2026', 'pool_2025', 'immediate']);
  const lines = (key) => r.groups.find((g) => g.key === key).amounts.filter((x) => x.line).map((x) => [x.line, x.code, x.amount]);
  // The cost line names only what was there on 1 January
  assert.deepEqual(lines('vehicle'), [[40, '400', 12000], [41, '401', 10000], [42, '402', 0], [43, '403', 0], [44, '404', 2000], [45, '405', 0], [46, '406', 8000]]);
  assert.deepEqual(lines('office'), [[48, '410', 0], [49, '411', 0], [50, '412', 1300], [51, '413', 0], [52, '414', 50], [53, '415', 0], [54, '416', 1250]]);
  assert.deepEqual(lines('pool_2026'), [[64, '432', 600], [65, '434', 120], [66, '436', 480]]);
  assert.deepEqual(lines('pool_2025'), [[67, '440', 500], [68, '441', 400], [69, '444', 100], [70, '446', 300]]);
  assert.deepEqual(lines('immediate'), []);
  assert.equal(buildRegister(list, 2025).assets.length, 2);
  // No line numbers for years whose form is not known
  assert.ok(buildRegister(list, 2028).groups.every((g) => g.amounts.every((x) => x.line === null)));
  const all = [...Object.values(FORM_LINES), ...POOL_LINES].flatMap((g) => Object.values(g));
  assert.equal(new Set(all.map((x) => x[0])).size, all.length);
  assert.equal(new Set(all.map((x) => x[1])).size, all.length);
});

const cost = (extra) => ({ id: nextId++, category: 'Bürobedarf', amount: 1428, tax_amount: 228, expense_date: '2026-01-10', payment_date: '2026-01-10', payment_open: false, currency: 'EUR', ...extra });
const report = (data, year = 2026, c = company) => buildReport(c, year, { payments: [], expenses: [], ...data });

test('EÜR: depreciation instead of the purchase, the input tax stays', () => {
  const e = cost();
  // 1,200 net over 3 years
  const r = report({ expenses: [e], assets: [asset({ expense_id: e.id })] });
  assert.deepEqual(r.expenses.map((x) => [x.line, x.code, x.amount]), [[34, '130', 400], [58, '185', 228]]);
  assert.equal(r.notices.possible_assets, 0);
  assert.equal(report({ expenses: [e] }).notices.possible_assets, 1);
  assert.deepEqual(amounts(report({ expenses: [e], assets: [asset({ expense_id: e.id })] }, 2027).expenses), { 130: 400 });
});

test('EÜR: bought in December, paid in January: depreciation counts from the purchase, input tax from the payment', () => {
  const e = cost({ expense_date: '2025-12-10', payment_date: '2026-01-05' });
  const a = asset({ acquired_on: '2025-12-10', expense_id: e.id });
  assert.deepEqual(amounts(report({ expenses: [e], assets: [a] }, 2025).expenses), { 130: 33.33 });
  assert.deepEqual(amounts(report({ expenses: [e], assets: [a] }, 2026).expenses), { 130: 400, 185: 228 });
});

test('EÜR: what the asset does not cover stays in the category; several assets on one expense', () => {
  const e = cost({ amount: 2380, tax_amount: 380 });
  const r = report({ expenses: [e], assets: [asset({ cost: 1200, expense_id: e.id }), asset({ method: 'immediate', cost: 700, expense_id: e.id })] });
  assert.deepEqual(amounts(r.expenses), { 130: 400, 132: 700, 229: 100, 185: 380 });
});

test('EÜR: every method in its line, in the order of the form', () => {
  const list = [
    asset({ kind: 'intangible', cost: 3000, useful_life: 3 }), asset({ cost: 1000, useful_life: 10, special: { 2026: 400 } }),
    asset({ method: 'immediate', cost: 300 }), asset({ method: 'pool', cost: 500, acquired_on: '2025-03-01' }),
    asset({ acquired_on: '2025-01-01', disposed_on: '2026-12-01', disposal_kind: 'scrapped' }),
  ];
  const r = report({ assets: list });
  assert.deepEqual(r.expenses.map((x) => [x.line, x.code, x.amount]), [[33, '131', 1000], [34, '130', 500], [35, '134', 400], [37, '132', 300], [38, '137', 100], [39, '135', 400]]);
  assert.ok(r.entries.every((e) => e.type === 'asset' && e.date === (e.code === '135' ? '2026-12-01' : '2026-12-31')));
});

test('EÜR: sale on an invoice goes to the line for sold assets, its VAT does not', () => {
  const invoice = { id: 77, number: 'RE-77', invoice_type: 'invoice', exchange_rate: 1, currency: 'EUR', tax_mode: 'standard', invoice_date: '2026-06-01', discount_total: 0 };
  const items = [{ line_total: 500, tax_rate: 19 }];
  const payment = (inv, amount) => ({ id: nextId++, number: 'ZA', date: '2026-06-10', amount, name: 'K', invoice: inv, items });
  const sold = asset({ acquired_on: '2025-01-01', disposed_on: '2026-06-01', disposal_kind: 'sold', disposal_invoice_id: 77 });
  const r = report({ payments: [payment(invoice, 595)], assets: [sold] });
  assert.deepEqual(r.income.map((x) => [x.line, x.code, x.amount]), [[17, '140', 95], [19, '102', 500]]);
  assert.deepEqual(amounts(r.expenses), { 130: 200, 135: 600 });
  assert.deepEqual(r.notices.sold_without_invoice, []);
  // Small business: gross in the same line, not in line 12
  const small = { ...company, small_business: true };
  const free = { ...invoice, tax_mode: 'small_business' };
  const s = buildReport(small, 2026, { payments: [{ ...payment(free, 500), items: [{ line_total: 500, tax_rate: 0 }] }], expenses: [], assets: [sold] });
  assert.deepEqual(amounts(s.income), { 102: 500 });
  assert.deepEqual(report({ assets: [{ ...sold, disposal_invoice_id: null }] }).notices.sold_without_invoice, ['Gerät']);
});

test('EÜR: a refunded deposit for a sold asset leaves the line for sold assets again', () => {
  const doc = (id, extra) => ({ id, number: `RE-${id}`, invoice_type: 'invoice', status: 'sent', exchange_rate: 1, currency: 'EUR', tax_mode: 'standard', invoice_date: '2026-06-01', discount_total: 0, ...extra });
  const payment = (invoice, net) => ({ id: nextId++, number: 'ZA', date: '2026-06-10', amount: net * 1.19, name: 'K', invoice, items: [{ line_total: net, tax_rate: 19 }] });
  const sold = asset({ acquired_on: '2025-01-01', disposed_on: '2026-06-01', disposal_kind: 'sold', disposal_invoice_id: 77 });
  // Deposit of 200 received and paid back, 300 received on the final invoice: proceeds 300, VAT 57
  const payments = [
    payment(doc(76, { deposit_applied_to: 77 }), 200),
    payment(doc(78, { invoice_type: 'credit', credit_for_invoice_id: 76, credited_deposit_applied_to: 77 }), 200),
    payment(doc(77), 300),
  ];
  assert.deepEqual(amounts(report({ payments, assets: [sold] }).income), { 140: 57, 102: 300 });
});

test('EÜR: money on a cancelled invoice for a sold asset stays money without an issued invoice', () => {
  const invoice = { id: 77, number: 'RE-77', invoice_type: 'invoice', status: 'cancelled', exchange_rate: 1, currency: 'EUR', tax_mode: 'standard', invoice_date: '2026-06-01', discount_total: 0 };
  const payment = { id: nextId++, number: 'ZA', date: '2026-06-10', amount: 595, name: 'K', invoice, items: [{ line_total: 500, tax_rate: 19 }] };
  const sold = asset({ acquired_on: '2025-01-01', disposed_on: '2026-06-01', disposal_kind: 'sold', disposal_invoice_id: 77 });
  assert.deepEqual(amounts(report({ payments: [payment], assets: [sold] }).income), { unassigned: 595 });
});

test('EÜR: an asset withdrawn for private use counts with its value on that day', () => {
  const a = asset({ acquired_on: '2025-01-01', disposed_on: '2026-06-30', disposal_kind: 'withdrawn', disposal_value: 650 });
  const r = report({ assets: [a] });
  assert.deepEqual(amounts(r.income), { 102: 650 });
  assert.deepEqual(r.notices.withdrawn, ['Gerät']);
  assert.deepEqual(report({ assets: [a] }, 2027).totals, { income: 0, expenses: 0, profit: 0 });
});
