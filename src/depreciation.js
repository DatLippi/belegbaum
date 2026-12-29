'use strict';

/**
 * Depreciation of assets (AfA) for the cash basis accounting: pure calculation without a database.
 *
 * Preview, not reviewed by a tax adviser. Sources (read 2026-12-29):
 * - § 7 (1) EStG: equal yearly amounts over the useful life; in the first year one twelfth less for every full month before the
 *   month of purchase
 * - § 7 (2) EStG: declining amounts for movable assets bought from 2025-07-01 to 2027-12-31, a fixed rate of the book value, at
 *   most three times the linear rate and 30 %; § 7 (3) EStG: change to equal amounts of the remaining value is allowed
 * - § 7 (2a) EStG: electric vehicles bought in the same time: 75, 10, 5, 5, 3 and 2 % of the cost, not reduced in the first year
 *   https://www.gesetze-im-internet.de/estg/__7.html
 * - § 6 (2) EStG: up to 800 euros net at once; § 6 (2a) EStG: collective item (Sammelposten) for more than 250 and up to 1,000 euros
 *   net, one fifth a year, unchanged when an asset leaves. Both limits apply to purchases from 2018 on (§ 52 (12) EStG)
 *   https://www.gesetze-im-internet.de/estg/__6.html
 * - § 7g (5) EStG: special depreciation of up to 40 % (20 % for purchases before 2024) spread freely over five years
 *   https://www.gesetze-im-internet.de/estg/__7g.html
 * - § 7a (9) EStG and R 7a (10) EStR: afterwards the remaining value over the remaining useful life; declining amounts may go on
 *   https://www.gesetze-im-internet.de/estg/__7a.html
 * - R 7.4 (8) EStR: in the year in which the asset leaves only the part of the year until then. The rest of the book value is an
 *   expense of the same year, so the split does not change the profit. Belegbaum counts the month of leaving in full.
 *   https://esth.bundesfinanzministerium.de/esth/2025/A-Einkommensteuergesetz/II-Einkommen-2-24b/3-Gewinn-4-7i/Paragraf-7/r-7-4.html
 * - Computers and software may be deducted in full in the year of purchase: instructions for lines 32 to 34 of the form
 *   "Anlage EÜR 2026" and letter of the Federal Ministry of Finance of 2022-02-22
 */

/** linear, declining, electric (vehicles), immediate (low-value), pool (collective item), digital (computers and software) */
const METHODS = ['linear', 'declining', 'electric', 'immediate', 'pool', 'digital'];
/** Methods with a useful life; they also allow special depreciation. */
const WITH_LIFE = ['linear', 'declining'];
/** Methods that can start in a later year; without a useful life the book value follows from the cost. */
const WITH_OPENING = [...WITH_LIFE, 'electric', 'pool'];
/** First and last day of purchase for § 7 (2) and (2a) EStG. */
const BOOSTER = { from: '2025-07-01', to: '2027-12-31' };
const LOW_VALUE = { from: '2018-01-01', small: 250, immediate: 800, pool: 1000 };
const DIGITAL_FROM = '2021-01-01';
const DECLINING = { factor: 3, max: 0.3 };
/** Percent of the cost written off by the end of the first, second … year. */
const ELECTRIC = [75, 85, 90, 95, 98, 100];
const POOL_YEARS = 5;
/** § 7g (5) EStG: year of purchase and the four after it. */
const SPECIAL_YEARS = 5;

const yearOf = (iso) => Number(String(iso).slice(0, 4));
const monthOf = (iso) => Number(String(iso).slice(5, 7));
const cents = (n) => Math.round(Number(n || 0) * 100);
const euros = (c) => c / 100;

/** Highest total of the special depreciation in euros. */
const specialLimit = (asset) => euros(Math.floor(cents(asset.cost) * (yearOf(asset.acquired_on) >= 2024 ? 0.4 : 0.2) + 1e-6));

/** Fixed rate of the declining amounts, between 0 and 1. */
const decliningRate = (usefulLife) => Math.min(DECLINING.factor / usefulLife, DECLINING.max);

/** Months of use before 1 January of `year`. */
const monthsBefore = (asset, year) => Math.max(0, (year - yearOf(asset.acquired_on)) * 12 - (monthOf(asset.acquired_on) - 1));

/**
 * Methods whose yearly shares follow from the cost alone. `shares`: percent written off by the end of each year.
 * @param {any} asset
 * @param {number[]} shares
 */
function fixedShares(asset, shares) {
  const first = yearOf(asset.acquired_on);
  const cost = cents(asset.cost);
  // A collective item and what is already written off in full do not change when the asset leaves
  const left = asset.disposed_on && asset.method === 'electric' ? asset.disposed_on : null;
  const rows = [];
  let book = cost;
  for (const [i, share] of shares.entries()) {
    const year = first + i;
    const row = { year, book_start: i ? book : 0, additions: i ? 0 : cost, special: 0, depreciation: book - (cost - Math.round((cost * share) / 100)), disposal: 0, book_end: 0 };
    if (left && yearOf(left) === year) {
      const start = i ? 0 : monthOf(asset.acquired_on) - 1;
      row.depreciation = Math.round((row.depreciation * (monthOf(left) - start)) / (12 - start));
      row.disposal = book - row.depreciation;
      rows.push(row);
      break;
    }
    book -= row.depreciation;
    row.book_end = book;
    rows.push(row);
  }
  return asset.opening_year ? rows.filter((r) => r.year >= asset.opening_year) : rows;
}

/** Equal or declining amounts, with special depreciation and an opening book value. */
function overUsefulLife(asset) {
  const first = yearOf(asset.acquired_on);
  const life = asset.useful_life * 12;
  const cost = cents(asset.cost);
  const special = asset.special || {};
  const hasSpecial = Object.values(special).some((v) => Number(v) > 0);
  const opened = !!asset.opening_year;
  const rate = decliningRate(asset.useful_life);

  let year = opened ? asset.opening_year : first;
  let elapsed = opened ? monthsBefore(asset, year) : 0;
  let book = opened ? cents(asset.opening_value) : cost;
  // Amount that is spread evenly, the months it is spread over and how many of them are over. Differences between rounded sums, so that
  // the years add up to the cent
  let even = { amount: book, months: life - elapsed, done: 0 };
  let linear = asset.method === 'linear';
  let switched = null;
  const rows = [];
  while (book > 0 && elapsed < life) {
    const firstYear = year === first;
    const start = firstYear ? monthOf(asset.acquired_on) - 1 : 0;
    const months = Math.min(12 - start, life - elapsed);
    const leaves = !!asset.disposed_on && yearOf(asset.disposed_on) === year;
    const used = leaves ? Math.min(months, monthOf(asset.disposed_on) - start) : months;
    if (hasSpecial && year === first + SPECIAL_YEARS) even = { amount: book, months: life - elapsed, done: 0 };
    if (!linear) {
      even = { amount: book, months: life - elapsed, done: 0 };
      if ((book * months) / even.months >= book * rate * (months / 12)) {
        linear = true;
        switched = year;
      }
    }
    const extra = cents(special[year]);
    const share = (m) => Math.round((even.amount * m) / even.months);
    const regular = linear ? share(even.done + used) - share(even.done) : Math.round((book * rate * used) / 12);
    const depreciation = Math.min(regular, Math.max(0, book - extra));
    const row = { year, book_start: firstYear ? 0 : book, additions: firstYear ? cost : 0, special: extra, depreciation, disposal: 0, book_end: 0 };
    const rest = book - extra - depreciation;
    rows.push(row);
    if (leaves) {
      row.disposal = rest;
      break;
    }
    even.done += used;
    elapsed += used;
    book = rest;
    row.book_end = rest;
    year++;
  }
  return { rows, switched };
}

/**
 * All years of an asset. Amounts in euros; `book_end` = `book_start` + `additions` - `special` - `depreciation` - `disposal`.
 * `switched`: year in which declining amounts turn into equal ones, because these are higher from then on (§ 7 (3) EStG).
 * @param {{ method: string, cost: number, acquired_on: string, useful_life?: number|null, opening_year?: number|null, opening_value?: number|null,
 *   special?: Record<string, number>, disposed_on?: string|null }} asset
 */
function schedule(asset) {
  let result;
  if (WITH_LIFE.includes(asset.method)) result = overUsefulLife(asset);
  else {
    const shares = asset.method === 'electric' ? ELECTRIC
      : asset.method === 'pool' ? Array.from({ length: POOL_YEARS }, (_, i) => (100 / POOL_YEARS) * (i + 1)) : [100];
    result = { rows: fixedShares(asset, shares), switched: null };
  }
  const rows = result.rows.map(({ year, ...amounts }) => ({ year, ...Object.fromEntries(Object.entries(amounts).map(([k, v]) => [k, euros(v)])) }));
  return { rows, switched: result.switched, rate: asset.method === 'declining' ? decliningRate(asset.useful_life) : null };
}

/**
 * The asset in one year, null = not in the register of that year. An asset that is written off stays with a book value of 0 until it
 * leaves; low-value assets show up only in the year of purchase and a collective item for five years.
 */
function inYear(asset, year) {
  const { rows } = schedule(asset);
  const row = rows.find((r) => r.year === year);
  if (row) return row;
  if (asset.method === 'immediate' || asset.method === 'pool') return null;
  if (year < (asset.opening_year || yearOf(asset.acquired_on)) || (asset.disposed_on && year > yearOf(asset.disposed_on))) return null;
  return { year, book_start: 0, additions: 0, special: 0, depreciation: 0, disposal: 0, book_end: 0 };
}

module.exports = {
  METHODS, WITH_LIFE, WITH_OPENING, BOOSTER, LOW_VALUE, DIGITAL_FROM, POOL_YEARS, SPECIAL_YEARS,
  cents, decliningRate, inYear, monthsBefore, schedule, specialLimit, yearOf,
};
