'use strict';

/** Reading the cells of an import; errors carry a message for the user and become row errors. */

const { numStrict, parseDate } = require('./csv');

/** Read a number: empty → `fallback`, invalid → error. */
function readNumber(value, label, fallback = 0) {
  const n = numStrict(value);
  if (n === null) return fallback;
  if (Number.isNaN(n)) throw new Error(`${label} “${value}” is not a valid number`);
  return n;
}

/** Read a date: empty → `fallback`, invalid → error. */
function readDate(value, label, fallback = null) {
  const d = parseDate(value);
  if (d === null) throw new Error(`${label} “${value}” is not a valid date (allowed: YYYY-MM-DD or DD.MM.YYYY)`);
  return d || fallback;
}

/** Client by name (optionally email to tell them apart) – only within the company. */
async function findClient(ctx, name, email = '') {
  const key = `client|${name.toLowerCase()}|${email.toLowerCase()}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  let rows = await ctx.q.all('SELECT id, email FROM clients WHERE company_id=? AND lower(name)=lower(?) ORDER BY id', ctx.company.id, name);
  if (email) rows = rows.filter((r) => String(r.email).toLowerCase() === email.toLowerCase());
  if (!rows.length) throw new Error(`Client “${name}” not found`);
  if (rows.length > 1) throw new Error(`Client “${name}” is not unique (several matches) – fill in the column “Kunden-E-Mail”`);
  ctx.cache.set(key, rows[0].id);
  return rows[0].id;
}

module.exports = { readNumber, readDate, findClient };
