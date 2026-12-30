'use strict';

/** Dates of recurring templates (invoices, quotes, expenses). */

/** Rhythms that count in days; all others count in calendar months. */
const DAYS = { daily: 1, weekly: 7 };
const MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };

const monthsOf = (frequency) => (Object.hasOwn(MONTHS, frequency) ? MONTHS[frequency] : 1);
/** Interval 1–120: 0/negative values would not move the date forward (a new document on every run). */
const limited = (count) => Math.min(Math.max(Math.trunc(Number(count)) || 1, 1), 120);
const parts = (dateStr) => String(dateStr).slice(0, 10).split('-').map(Number);
const iso = (year, month, day) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/**
 * Date of the next run. A month without the day ends the run on its last day: 31 January → 28 February.
 * @param {string} dateStr
 * @param {string} frequency  daily, weekly, monthly, quarterly, yearly; anything else counts as monthly
 * @param {number} [rawCount]
 * @param {number | null} [anchor]  intended day of the month, so that 28 February is followed by 31 March again
 */
function computeNextRun(dateStr, frequency, rawCount = 1, anchor = null) {
  const count = limited(rawCount);
  // Calculate in UTC so that daylight saving changes do not shift the date by a day.
  const [y, m, d] = parts(dateStr);
  if (Object.hasOwn(DAYS, frequency)) return iso(y, m - 1, d + DAYS[frequency] * count);
  const month = m - 1 + monthsOf(frequency) * count;
  const lastDay = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return iso(y, month, Math.min(anchor || d, lastDay));
}

/** Intended day of the month of a template (`anchor_day`; NULL = the day of its next run), null if it counts in days. */
const anchorDay = (template) => (Object.hasOwn(DAYS, template.frequency) ? null : template.anchor_day || parts(template.next_run_date)[2]);

/** `anchor_day` after an update: a new date for the next run also sets a new day of the month. */
const anchorAfterUpdate = (existing, nextRunDate) =>
  (nextRunDate && String(nextRunDate).slice(0, 10) !== String(existing.next_run_date).slice(0, 10) ? null : existing.anchor_day);

/** Is the next run of a template the one directly after its last run, not a date that the user has moved? */
function followsLastRun({ last_run_date: last, next_run_date: next, frequency, interval_count: count, anchor_day: anchor }) {
  if (!last) return false;
  const day = String(next).slice(0, 10);
  if (computeNextRun(last, frequency, count, anchor) === day) return true;
  // Date from a version without `anchor_day`: it moved a missing day into the following month (31 October → 1 December)
  const [y, m, d] = parts(last);
  return !anchor && !Object.hasOwn(DAYS, frequency) && iso(y, m - 1 + monthsOf(frequency) * limited(count), d) === day;
}

module.exports = { computeNextRun, anchorDay, anchorAfterUpdate, followsLastRun };
