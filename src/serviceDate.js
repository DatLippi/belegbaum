'use strict';

/**
 * Date of supply of an invoice (§ 14 (4) no. 6 UStG): `service_from`/`service_to`, equal for a single day, both NULL
 * if not stated.
 */
const { addDays } = require('./utils');

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

/** Calendar date 'YYYY-MM-DD' or null when empty; anything else is an input error. */
function readDay(value) {
  if (!value) return null;
  const s = String(value).slice(0, 10);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw badInput('Invalid date of supply (format: YYYY-MM-DD).');
  return s;
}

/**
 * Date of supply from a request. One value alone means a single day. A field that is left out keeps its `existing`
 * value; only the end of a single day follows a new start.
 * @param {Record<string, any>} data
 * @param {Record<string, any>} [existing]
 * @returns {{ from: string | null, to: string | null }}
 */
function readServiceDates(data, existing = {}) {
  const keepEnd = data.service_from === undefined || existing.service_to !== existing.service_from;
  const start = readDay(data.service_from === undefined ? existing.service_from : data.service_from);
  const end = readDay(data.service_to === undefined ? keepEnd && existing.service_to : data.service_to);
  const from = start || end;
  const to = end || start;
  if (from && to && from > to) throw badInput('The service period must not end before it starts.');
  return { from, to };
}

/**
 * Date of supply for output, or null. Only an intra-Community invoice issued before the field existed keeps the invoice
 * date it was issued with (`service_date_legacy`).
 * @param {Record<string, any>} invoice
 * @returns {{ from: string, to: string, period: boolean } | null}
 */
function serviceDates(invoice) {
  const day = (v) => String(v).slice(0, 10);
  if (invoice.service_from) {
    const from = day(invoice.service_from);
    const to = day(invoice.service_to || invoice.service_from);
    return { from, to, period: from !== to };
  }
  if (invoice.service_date_legacy && invoice.tax_mode === 'intra_eu') {
    const date = day(invoice.invoice_date);
    return { from: date, to: date, period: false };
  }
  return null;
}

/**
 * Rules of a recurring template: '' = not stated, `date` = day of the invoice, `current` = the period that starts on
 * the invoice date, `previous` = the period that ended the day before it.
 */
const SERVICE_PERIODS = ['', 'date', 'current', 'previous'];

/** Rule from a request; `fallback` if it is left out. */
function readServicePeriod(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  if (!SERVICE_PERIODS.includes(value)) throw badInput('Invalid service period');
  return value;
}

/** Start of the interval before `date`; a missing day (31 February) becomes the last day of the month. */
function intervalBefore(date, frequency, count) {
  if (frequency === 'daily') return addDays(date, -count);
  if (frequency === 'weekly') return addDays(date, -7 * count);
  const months = count * (frequency === 'quarterly' ? 3 : frequency === 'yearly' ? 12 : 1);
  const [y, m, d] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

/**
 * Date of supply of an invoice generated from a template.
 * @param {string} rule  one of SERVICE_PERIODS
 * @param {{ date: string, next: string, last?: string | null, frequency: string, count: number }} run  invoice date, next
 *   one, the one before if this run follows it directly, rhythm
 */
function recurringServiceDates(rule, { date, next, last, frequency, count: rawCount }) {
  const count = Math.min(Math.max(Math.trunc(Number(rawCount)) || 1, 1), 120); // same limits as computeNextRun()
  const day = String(date).slice(0, 10);
  if (rule === 'date') return { service_from: day, service_to: day };
  if (rule === 'current') return { service_from: day, service_to: addDays(next, -1) };
  if (rule === 'previous') return { service_from: last || intervalBefore(day, frequency, count), service_to: addDays(day, -1) };
  return {};
}

module.exports = { readServiceDates, serviceDates, SERVICE_PERIODS, readServicePeriod, recurringServiceDates };
