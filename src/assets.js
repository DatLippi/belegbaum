'use strict';

/**
 * Asset register (Anlagenverzeichnis, § 4 (3) sentence 5 EStG): preview, not reviewed by a tax adviser, off by default.
 * The rules of depreciation and their sources are in src/depreciation.js.
 *
 * - An asset takes its cost out of the linked expense: the cash basis report counts the depreciation instead. The input tax stays
 *   with the expense. What the asset does not cover (shipping, consumables) stays in the category of the expense.
 * - Nothing is stored per year: every report calculates the years anew. So a change must not touch a year that is locked as
 *   a whole (`companies.lock_date` on or after 31 December); `assertYearsOpen()` compares the years before and after it.
 * - VAT in the cost counts only for those who cannot deduct it (§ 9b (1) EStG); the limits for low-value assets are net for
 *   everyone (R 9b (2) EStR).
 *   https://esth.bundesfinanzministerium.de/esth/2025/A-Einkommensteuergesetz/II-Einkommen-2-24b/4a-Umsatzsteuerrechtlicher-Vorsteuerabzug-9b/Paragraf-9b/r-9b.html
 * - Lock order: asset, expense, company, chain, like everywhere (src/cashBook.js).
 *
 * Not included: buildings and land, investment deductions (§ 7g (1) EStG), subsequent costs, private use, exceptional wear.
 */
const db = require('./db');
const { httpError } = require('./errorHandler');
const { assertOwned } = require('./ownership');
const { VAT_PAYMENT, paidOn } = require('./expensePayment');
const { isSmallBusiness } = require('./taxMode');
const { METHODS, WITH_LIFE, WITH_OPENING, BOOSTER, LOW_VALUE, DIGITAL_FROM, POOL_YEARS, SPECIAL_YEARS, cents, inYear, monthsBefore, schedule, specialLimit, yearOf } = require('./depreciation');
const { round, log, assertPeriodOpen, businessToday, isIsoDate } = require('./utils');
const { EXPENSE_AMOUNT, EXPENSE_NO_RATE, EXPENSE_TAX, converted } = require('./companyCurrency');

/** Groups of the form "Anlage AVEÜR". */
const KINDS = ['vehicle', 'office', 'other', 'intangible'];
const DISPOSALS = ['sold', 'withdrawn', 'scrapped'];
const FIRST_DAY = '1990-01-01';
const MAX_LIFE = 50;
const MAX_AMOUNT = 1e9;

/** Line and field code on the "Anlage AVEÜR"; the same for 2025 and 2026 (forms see src/cashBasis.js). */
const FORM_LINES = {
  vehicle: { cost: [40, 400], book_start: [41, 401], additions: [42, 402], special: [43, 403], depreciation: [44, 404], disposal: [45, 405], book_end: [46, 406] },
  office: { cost: [48, 410], book_start: [49, 411], additions: [50, 412], special: [51, 413], depreciation: [52, 414], disposal: [53, 415], book_end: [54, 416] },
  other: { cost: [55, 420], book_start: [56, 421], additions: [57, 422], special: [58, 423], depreciation: [59, 424], disposal: [60, 425], book_end: [61, 426] },
  intangible: { cost: [34, 320], book_start: [35, 321], additions: [36, 322], depreciation: [37, 324], disposal: [38, 325], book_end: [39, 326] },
};
/** The same for the collective items, by their age in years. */
const POOL_LINES = [
  { additions: [64, 432], depreciation: [65, 434], book_end: [66, 436] },
  { cost: [67, 440], book_start: [68, 441], depreciation: [69, 444], book_end: [70, 446] },
  { cost: [71, 450], book_start: [72, 451], depreciation: [73, 454], book_end: [74, 456] },
  { cost: [75, 460], book_start: [76, 461], depreciation: [77, 464], book_end: [78, 466] },
  { cost: [79, 470], book_start: [80, 471], depreciation: [81, 474] },
];
const FORM_YEARS = [2025, 2026];
const AMOUNTS = ['cost', 'book_start', 'additions', 'special', 'depreciation', 'disposal', 'book_end'];

/** Field code of the "Anlage EÜR" for the yearly amount. */
const depreciationCode = (asset) =>
  (asset.method === 'immediate' ? '132' : asset.method === 'pool' ? '137' : asset.kind === 'intangible' ? '131' : '130');

const day = (value) => (value ? String(value).slice(0, 10) : null);
const empty = (value) => value === undefined || value === null || value === '';

/** What an expense costs without the input tax that can be deducted; `expense` in the company currency (`converted()`). */
function expenseCost(company, expense) {
  return round(round(expense.amount) - (isSmallBusiness(company, day(expense.expense_date)) ? 0 : round(expense.tax_amount)));
}

function readAmount(value, message, { zero = false } = {}) {
  const n = empty(value) || typeof value === 'object' || typeof value === 'boolean' ? NaN : Number(value);
  if (!Number.isFinite(n) || n < 0 || n >= MAX_AMOUNT || Math.abs(round(n) - n) > 1e-6 || (!zero && round(n) === 0)) throw httpError(400, message);
  return round(n);
}

function readId(value, message) {
  if (empty(value)) return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, message);
  return id;
}

/** Special depreciation per year: `{ "2026": 1000 }`, zeros are dropped. */
function readSpecial(value) {
  if (empty(value)) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw httpError(400, 'Please enter the special depreciation as one amount per year.');
  const result = {};
  for (const [year, amount] of Object.entries(value)) {
    if (!/^(19|20)\d\d$/.test(year)) throw httpError(400, 'Please enter the special depreciation as one amount per year.');
    if (empty(amount)) continue;
    const n = readAmount(amount, 'Please enter the special depreciation as one amount per year.', { zero: true });
    if (n) result[year] = n;
  }
  return result;
}

function checkMethod(a) {
  const net = round(a.cost - a.vat_included);
  const booster = a.acquired_on >= BOOSTER.from && a.acquired_on <= BOOSTER.to;
  if (a.kind === 'intangible' && !['linear', 'digital'].includes(a.method)) {
    throw httpError(400, 'Intangible assets can only be depreciated in equal amounts, software also in full in the year of purchase.');
  }
  if (a.method === 'declining' && !booster) {
    throw httpError(400, 'Declining amounts are only possible for purchases from 1 July 2025 to 31 December 2027 (§ 7 (2) EStG).');
  }
  if (a.method === 'electric' && (!booster || a.kind !== 'vehicle')) {
    throw httpError(400, 'This method is only possible for electric vehicles bought from 1 July 2025 to 31 December 2027 (§ 7 (2a) EStG).');
  }
  if (a.method === 'digital' && (!['office', 'intangible'].includes(a.kind) || a.acquired_on < DIGITAL_FROM)) {
    throw httpError(400, 'This method is only possible for computers and software bought from 2021 on.');
  }
  if (['immediate', 'pool'].includes(a.method) && a.acquired_on < LOW_VALUE.from) {
    throw httpError(400, 'For low-value assets and collective items Belegbaum only knows the limits for purchases from 2018 on.');
  }
  if (a.method === 'immediate' && net > LOW_VALUE.immediate) {
    throw httpError(400, 'Only assets of up to 800 euros net can be written off at once (§ 6 (2) EStG).');
  }
  if (a.method === 'pool' && (net <= LOW_VALUE.small || net > LOW_VALUE.pool)) {
    throw httpError(400, 'A collective item takes assets of more than 250 and up to 1,000 euros net (§ 6 (2a) EStG).');
  }
}

function checkOpening(a, today) {
  if (!Number.isInteger(a.opening_year) || a.opening_year <= yearOf(a.acquired_on) || a.opening_year > yearOf(today)) {
    throw httpError(400, 'The year of the book value must lie after the year of purchase and not in the future.');
  }
  if (!WITH_LIFE.includes(a.method)) {
    if (!schedule(a).rows.length) throw httpError(400, 'This asset is already written off in the year from which Belegbaum calculates.');
    return;
  }
  if (a.opening_value > a.cost) throw httpError(400, 'The book value cannot be higher than the cost.');
  if (a.opening_value > 0 && monthsBefore(a, a.opening_year) >= a.useful_life * 12) {
    throw httpError(400, 'The useful life is over before the year of the book value. Please enter a longer useful life.');
  }
}

function checkSpecial(a) {
  const years = Object.keys(a.special).map(Number);
  if (!years.length) return;
  if (!WITH_LIFE.includes(a.method) || a.kind === 'intangible') throw httpError(400, 'Special depreciation is only possible for movable assets with a useful life (§ 7g (5) EStG).');
  if (a.opening_year) throw httpError(400, 'Special depreciation cannot be combined with a book value taken over from an earlier register.');
  const first = yearOf(a.acquired_on);
  if (years.some((y) => y < first || y >= first + SPECIAL_YEARS)) {
    throw httpError(400, 'Special depreciation is only possible in the year of purchase and the four years after it (§ 7g (5) EStG).');
  }
  const limit = specialLimit(a);
  if (cents(years.reduce((s, y) => s + a.special[y], 0)) > cents(limit)) {
    throw httpError(400, `The special depreciation is limited to ${limit.toFixed(2)} for this asset (§ 7g (5) EStG).`);
  }
  const { rows } = schedule(a);
  if (years.some((y) => !rows.some((r) => r.year === y && r.book_end >= 0 && r.disposal >= 0))) {
    throw httpError(400, 'The special depreciation is higher than the remaining book value.');
  }
}

/**
 * Complete asset from the request, for a change on top of the stored one. Checks everything that needs no database.
 * @param {any} b
 * @param {any} [current]
 */
function readAsset(b, current = {}) {
  const value = (field) => (b[field] === undefined ? current[field] : b[field]);
  const today = businessToday();
  const name = String(value('name') ?? '').trim().slice(0, 200);
  if (!name) throw httpError(400, 'Please enter a name for the asset.');
  const kind = String(value('kind') ?? '');
  const method = String(value('method') ?? '');
  if (!KINDS.includes(kind)) throw httpError(400, 'Unknown kind of asset.');
  if (!METHODS.includes(method)) throw httpError(400, 'Unknown method of depreciation.');
  const acquired_on = day(value('acquired_on'));
  if (!isIsoDate(acquired_on) || String(acquired_on) < FIRST_DAY) throw httpError(400, 'Invalid date.');
  if (String(acquired_on) > today) throw httpError(400, 'The purchase cannot lie in the future.');
  const cost = readAmount(value('cost'), 'Please enter the cost as an amount greater than 0 with at most two decimals.');
  const vat_included = empty(value('vat_included')) ? 0 : readAmount(value('vat_included'), 'Please enter an amount of at least 0 with at most two decimals.', { zero: true });
  if (vat_included >= cost) throw httpError(400, 'The VAT in the cost must be lower than the cost.');

  const withLife = WITH_LIFE.includes(method);
  const useful_life = withLife ? Number(value('useful_life')) : null;
  if (useful_life !== null && (!Number.isInteger(useful_life) || useful_life < 1 || useful_life > MAX_LIFE)) {
    throw httpError(400, 'Please enter the useful life in whole years, between 1 and 50.');
  }
  const opened = WITH_OPENING.includes(method) && !empty(value('opening_year'));
  const disposed_on = day(value('disposed_on'));
  const disposal_kind = disposed_on ? String(value('disposal_kind') ?? '') : null;
  const asset = {
    name, kind, method, acquired_on, cost, vat_included, useful_life,
    opening_year: opened ? Number(value('opening_year')) : null,
    opening_value: opened && withLife ? readAmount(value('opening_value'), 'Please enter the book value with at most two decimals.', { zero: true }) : null,
    // Left over from another method: not an error, the form hides the fields
    special: b.special === undefined && !withLife ? {} : readSpecial(value('special')),
    expense_id: readId(value('expense_id'), 'Expense not found.'),
    disposed_on, disposal_kind,
    disposal_value: disposal_kind === 'withdrawn' ? readAmount(value('disposal_value'), 'Please enter the value on the day of withdrawal.', { zero: true }) : null,
    disposal_invoice_id: disposal_kind === 'sold' ? readId(value('disposal_invoice_id'), 'Invoice not found.') : null,
    notes: String(value('notes') ?? '').trim().slice(0, 1000),
  };
  checkMethod(asset);
  if (opened) checkOpening(asset, today);
  if (disposed_on) {
    if (!isIsoDate(disposed_on)) throw httpError(400, 'Invalid date.');
    if (!DISPOSALS.includes(String(disposal_kind))) throw httpError(400, 'Please choose how the asset left the business.');
    if (disposed_on < String(acquired_on) || disposed_on > today) throw httpError(400, 'The asset can only leave between the purchase and today.');
    if (asset.opening_year && yearOf(disposed_on) < asset.opening_year) throw httpError(400, 'The asset left before the year of the book value. It does not belong in the register.');
  }
  checkSpecial(asset);
  return asset;
}

/** Stored row in the form of `readAsset()`. */
const plain = (row) => ({ ...row, acquired_on: day(row.acquired_on), disposed_on: day(row.disposed_on), special: row.special || {} });

/**
 * The collective item is a choice for all assets of a year (§ 6 (2a) sentence 5 EStG). Other methods stay possible next to it: the
 * choice covers only assets that can be used on their own, which a monitor cannot, and Belegbaum does not know that.
 */
async function assertOneChoice(t, companyId, asset, id = 0) {
  const net = round(asset.cost - asset.vat_included);
  if (net <= LOW_VALUE.small || !['pool', 'immediate'].includes(asset.method)) return;
  const other = await t.get(
    `SELECT name FROM assets WHERE company_id=? AND id<>? AND method=? AND cost - vat_included > ? AND acquired_on BETWEEN ? AND ? ORDER BY id LIMIT 1`,
    companyId, id, asset.method === 'pool' ? 'immediate' : 'pool', LOW_VALUE.small, `${yearOf(asset.acquired_on)}-01-01`, `${yearOf(asset.acquired_on)}-12-31`
  );
  if (other) {
    throw httpError(409, `Collective item or full deduction: the choice applies to all assets over 250 euros net of a year (§ 6 (2a) EStG). “${other.name}” is entered differently.`);
  }
}

/** While the register is off, nobody can follow the advice to correct or delete the asset. */
function refuseWhileOff(company, name) {
  if (!company.asset_register) {
    throw httpError(409, `The asset “${name}” belongs to this expense, but the asset register is switched off. Please switch it on in the settings of the company and correct the asset first.`);
  }
}

/** The expense must cover the cost of all its assets. */
async function assertCovered(t, company, expenseId) {
  if (!expenseId) return;
  const sum = await t.get('SELECT COALESCE(SUM(cost),0) AS cost, MIN(name) AS name FROM assets WHERE company_id=? AND expense_id=?', company.id, expenseId);
  if (!sum.name) return;
  const stored = await t.get('SELECT * FROM expenses WHERE id=? AND company_id=?', expenseId, company.id);
  const e = stored && converted(stored, company.currency);
  if (!e || e.category === VAT_PAYMENT) {
    refuseWhileOff(company, sum.name);
    throw httpError(409, `An asset needs an expense that is not a VAT payment, in the currency of the company or with the amount converted into it (asset “${sum.name}”).`);
  }
  const available = expenseCost(company, e);
  if (cents(sum.cost) > cents(available)) {
    refuseWhileOff(company, sum.name);
    throw httpError(409, `The assets of this expense cost ${round(sum.cost).toFixed(2)} in total, but the expense only ${available.toFixed(2)} without deductible VAT. Please correct the asset “${sum.name}” first.`);
  }
}

/** After a change of the currency or of the time as a small business: both decide what an expense costs. */
async function assertAllCovered(t, company) {
  const linked = await t.all('SELECT DISTINCT expense_id FROM assets WHERE company_id=? AND expense_id IS NOT NULL ORDER BY expense_id', company.id);
  for (const { expense_id } of linked) await assertCovered(t, company, expense_id);
}

/** Before an expense is deleted. */
async function assertExpenseFree(t, company, expenseId) {
  const asset = await t.get('SELECT name FROM assets WHERE company_id=? AND expense_id=? ORDER BY id LIMIT 1', company.id, expenseId);
  if (asset) refuseWhileOff(company, asset.name);
  if (asset) throw httpError(409, `This expense belongs to the asset “${asset.name}”. Please delete the asset first.`);
}

/** What an asset does to the reports, by year: only used to compare the state before and after a change. */
async function effect(t, companyId, asset) {
  const years = new Map();
  if (!asset) return years;
  const add = (year, what) => years.set(year, [...(years.get(year) || []), ...what]);
  for (const r of schedule(asset).rows) add(r.year, [depreciationCode(asset), asset.kind, asset.cost, ...AMOUNTS.slice(1).map((k) => r[k])]);
  if (asset.disposed_on) add(yearOf(asset.disposed_on), [asset.disposal_kind, asset.disposal_value]);
  const expense = asset.expense_id && await t.get('SELECT * FROM expenses WHERE id=? AND company_id=?', asset.expense_id, companyId);
  if (expense && paidOn(expense)) add(yearOf(paidOn(expense)), ['expense', expense.id, asset.cost]);
  if (asset.disposal_invoice_id) {
    // Also its deposits and the credit notes for either, as belongsToSale() in src/cashBasis.js
    const paid = await t.all(
      `SELECT DISTINCT to_char(p.payment_date, 'YYYY') AS y FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
       LEFT JOIN invoices o ON o.id=i.credit_for_invoice_id AND o.company_id=i.company_id
       WHERE p.company_id=? AND ? IN (i.id, i.deposit_applied_to, i.credit_for_invoice_id, o.deposit_applied_to) ORDER BY 1`,
      companyId, asset.disposal_invoice_id
    );
    for (const p of paid) add(Number(p.y), ['invoice', asset.disposal_invoice_id]);
  }
  return years;
}

/** A year that is locked as a whole keeps its figures. */
async function assertYearsOpen(t, company, before, after) {
  const [a, b] = [await effect(t, company.id, before), await effect(t, company.id, after)];
  for (const year of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (JSON.stringify(a.get(year)) !== JSON.stringify(b.get(year))) assertPeriodOpen(company, `${year}-12-31`);
  }
}

const FIELDS = [
  'name', 'kind', 'acquired_on', 'cost', 'vat_included', 'method', 'useful_life', 'opening_year', 'opening_value', 'special', 'expense_id',
  'disposed_on', 'disposal_kind', 'disposal_value', 'disposal_invoice_id', 'notes',
];
const stored = (asset) => FIELDS.map((f) => (f === 'special' ? JSON.stringify(asset[f]) : asset[f]));
/** One value for the hash chain, so that the earlier content stays recognisable. */
const shown = (value) => (value === null || value === undefined || value === '' ? 'leer' : typeof value === 'object' ? JSON.stringify(value) : String(value));
const describe = (asset) => FIELDS.filter((f) => f !== 'name' && shown(asset[f]) !== 'leer' && shown(asset[f]) !== '{}').map((f) => `${f}=${shown(asset[f])}`).join(', ');

/** Company row and chain locked for writing; `lock_date` cannot move in between. */
async function openRegister(t, companyId) {
  const company = await t.get('SELECT * FROM companies WHERE id=? FOR SHARE', companyId);
  if (!company.asset_register) throw httpError(409, 'The asset register is switched off. You can switch it on in the settings of the company.');
  // Same key as the hash chain: two changes at once cannot both pass the checks across several assets
  await t.query('SELECT pg_advisory_xact_lock(?, ?)', [companyId, 1]);
  return company;
}

async function checkAndLock(t, companyId, asset, before = null) {
  await assertOwned(companyId, { expense: asset.expense_id, invoice: asset.disposal_invoice_id }, t);
  const expenses = [asset.expense_id, before && before.expense_id].filter(Boolean);
  if (expenses.length) await t.all('SELECT id FROM expenses WHERE company_id=? AND id = ANY(?) ORDER BY id FOR UPDATE', companyId, expenses);
  const company = await openRegister(t, companyId);
  if (asset.disposal_invoice_id) {
    const invoice = await t.get('SELECT invoice_type, status FROM invoices WHERE id=? AND company_id=?', asset.disposal_invoice_id, companyId);
    if (invoice.invoice_type !== 'invoice') throw httpError(400, 'Please choose the regular invoice of the sale.');
    // A draft can be deleted, and the asset would lose its invoice without a trace
    if (invoice.status === 'draft') throw httpError(400, 'Please issue the invoice of the sale first.');
  }
  await assertOneChoice(t, companyId, asset, before ? before.id : 0);
  await assertYearsOpen(t, company, before, asset);
  return company;
}

function create(companyId, userId, b) {
  return db.tx(async (t) => {
    const asset = readAsset(b);
    const company = await checkAndLock(t, companyId, asset);
    const row = await t.get(
      `INSERT INTO assets (company_id, ${FIELDS.join(', ')}) VALUES (?${',?'.repeat(FIELDS.length)}) RETURNING *`, companyId, ...stored(asset)
    );
    await assertCovered(t, company, asset.expense_id);
    await log(companyId, userId, 'asset', row.id, 'created', `Anlage „${asset.name}“ erfasst: ${describe(asset)}`, t);
    return plain(row);
  });
}

const lockAsset = async (t, companyId, id) => {
  const row = await t.get('SELECT * FROM assets WHERE id=? AND company_id=? FOR UPDATE', id, companyId);
  if (!row) throw httpError(404, 'Asset not found');
  return plain(row);
};

/** @param {(row: any) => void} [assertVersion] refuses if the caller saw another state (ADR-0011) */
function update(companyId, userId, id, b, assertVersion = () => {}) {
  return db.tx(async (t) => {
    const before = await lockAsset(t, companyId, id);
    assertVersion(before);
    const asset = readAsset(b, before);
    const changed = FIELDS.filter((f) => shown(asset[f]) !== shown(before[f]));
    if (!changed.length) return before;
    const company = await checkAndLock(t, companyId, asset, before);
    const row = await t.get(`UPDATE assets SET ${FIELDS.map((f) => `${f}=?`).join(', ')} WHERE id=? AND company_id=? RETURNING *`, ...stored(asset), id, companyId);
    await assertCovered(t, company, asset.expense_id);
    await log(companyId, userId, 'asset', id, 'updated', `Anlage „${before.name}“ geändert: ${changed.map((f) => `${f}: ${shown(before[f])} → ${shown(asset[f])}`).join(', ')}`, t);
    return plain(row);
  });
}

function remove(companyId, userId, id) {
  return db.tx(async (t) => {
    const before = await lockAsset(t, companyId, id);
    const company = await openRegister(t, companyId);
    await assertYearsOpen(t, company, before, null);
    await t.run('DELETE FROM assets WHERE id=? AND company_id=?', id, companyId);
    await log(companyId, userId, 'asset', id, 'deleted', `Anlage „${before.name}“ gelöscht: ${describe(before)}`, t);
  });
}

const LIST = `SELECT a.*, e.vendor AS expense_vendor, e.document_number AS expense_number, i.number AS disposal_invoice_number
  FROM assets a
  LEFT JOIN expenses e ON e.id=a.expense_id AND e.company_id=a.company_id
  LEFT JOIN invoices i ON i.id=a.disposal_invoice_id AND i.company_id=a.company_id
  WHERE a.company_id=?`;

const load = async (companyId) => (await db.all(`${LIST} ORDER BY a.acquired_on, a.id`, companyId)).map(plain);

async function find(companyId, id) {
  const row = await db.get(`${LIST} AND a.id=?`, companyId, id);
  if (!row) throw httpError(404, 'Asset not found');
  const asset = plain(row);
  return { ...asset, schedule: schedule(asset) };
}

/** Register of one year with the sums for the "Anlage AVEÜR". */
function buildRegister(assets, year) {
  const rows = assets.flatMap((a) => {
    const amounts = inYear(a, year);
    return amounts ? [{ ...a, ...amounts, year: undefined, acquisition_cost: a.cost }] : [];
  });
  const groups = [];
  const sum = (key, list, lines) => {
    if (!list.length) return;
    const total = (field) => round(list.reduce((s, r) => s + (field === 'cost' ? (r.additions ? 0 : r.cost) : r[field]), 0));
    groups.push({
      key,
      amounts: AMOUNTS.map((field) => ({ field, amount: total(field), line: lines && lines[field] && FORM_YEARS.includes(year) ? lines[field][0] : null, code: lines && lines[field] ? String(lines[field][1]) : null })),
    });
  };
  const regular = rows.filter((r) => r.method !== 'immediate' && r.method !== 'pool');
  for (const kind of KINDS) sum(kind, regular.filter((r) => r.kind === kind), FORM_LINES[kind]);
  for (let age = 0; age < POOL_YEARS; age++) sum(`pool_${year - age}`, rows.filter((r) => r.method === 'pool' && yearOf(r.acquired_on) === year - age), POOL_LINES[age]);
  sum('immediate', rows.filter((r) => r.method === 'immediate'), null);
  const first_year = assets.reduce((min, a) => Math.min(min, a.opening_year || yearOf(a.acquired_on)), year);
  return { year, first_year, form: FORM_YEARS.includes(year), form_pending: year > Math.max(...FORM_YEARS), assets: rows, groups };
}

const register = async (company, year) => ({ ...buildRegister(await load(company.id), year), currency: company.currency || 'EUR' });

/** Expenses that may be an asset: enough money left that no asset covers yet. `include`: stays in the list whatever is left. */
async function candidates(company, include = null) {
  const rows = await db.all(
    `SELECT e.id, e.vendor, e.document_number, e.category, ${EXPENSE_AMOUNT} AS amount, ${EXPENSE_TAX} AS tax_amount, e.expense_date,
            COALESCE((SELECT SUM(a.cost) FROM assets a WHERE a.expense_id=e.id AND a.company_id=e.company_id), 0) AS covered
     FROM expenses e WHERE e.company_id=? AND e.category<>? AND NOT ${EXPENSE_NO_RATE} AND (${EXPENSE_AMOUNT} > ? OR e.id=?)
     ORDER BY (e.id=?) DESC, e.expense_date DESC, e.id DESC LIMIT 300`,
    company.id, VAT_PAYMENT, LOW_VALUE.small, include || 0, include || 0
  );
  return rows.flatMap((e) => {
    const total = expenseCost(company, e);
    const available = round(total - e.covered);
    const vat = round(total - round(e.amount - e.tax_amount));
    if (e.id !== include && available <= LOW_VALUE.small) return [];
    return [{ id: e.id, vendor: e.vendor, document_number: e.document_number, category: e.category, expense_date: day(e.expense_date), available, vat_included: e.covered ? 0 : vat }];
  });
}

module.exports = {
  FORM_LINES, POOL_LINES, KINDS, AMOUNTS, assertAllCovered, assertCovered, assertExpenseFree, buildRegister, candidates, create, depreciationCode, expenseCost, find, load, readAsset, register, remove, update,
};
