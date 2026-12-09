'use strict';

const db = require('./db');

/**
 * Liest limit/offset aus der Query. Ohne `limit` bleibt die Liste unbegrenzt
 * (abwärtskompatibel); mit `limit` wird paginiert.
 */
function parsePagination(query = {}, { maxLimit = 500 } = {}) {
  const rawLimit = query.limit !== undefined && query.limit !== '' ? parseInt(query.limit, 10) : 0;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, maxLimit) : 0;
  const rawOffset = parseInt(query.offset, 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  return { limit, offset, paginated: limit > 0 };
}

/**
 * Führt eine Listenabfrage aus und liefert bei Paginierung die Gesamtzahl mit.
 * `countSql` muss dieselben WHERE-Parameter erwarten wie `baseSql`.
 */
async function fetchPage(baseSql, countSql, params, pagination) {
  const { limit, offset, paginated } = pagination;
  const rows = await db.all(paginated ? `${baseSql} LIMIT ? OFFSET ?` : baseSql, ...params, ...(paginated ? [limit, offset] : []));
  let total = rows.length;
  if (paginated) {
    const counted = await db.get(countSql, ...params);
    total = counted ? counted.n : rows.length;
  }
  return { rows, total, limit: paginated ? limit : null, offset };
}

module.exports = { parsePagination, fetchPage };
