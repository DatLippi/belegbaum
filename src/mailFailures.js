'use strict';

/** Invoices and reminders that did not reach the client, for the dashboard, and when the scheduler tries them again. */
const db = require('./db');
const { causeText, delivered } = require('./mailCauses');
const { PAYABLE } = require('./invoiceAmounts');
const { businessToday } = require('./utils');

/** More of them are not listed; `total` names the full number. */
const MAX_SHOWN = 20;

/**
 * The newest mail of each kind per invoice, where it did not arrive (completely) and is not settled. A later delivery or a cancelled
 * invoice ends the note, for reminders also one on which the client owes nothing, and for the reminder before the due date that date.
 */
async function openFailures(companyId) {
  const rows = await db.all(
    `SELECT l.id, l.kind, l.level, l.status, l.cause, l.rejected, l.to_email, l.created_at, i.id AS invoice_id, i.number, i.invoice_type, i.client_id,
            i.status AS invoice_status, c.name AS client_name, COUNT(*) OVER () AS total
     FROM (SELECT DISTINCT ON (entity_id, kind) * FROM email_log
           WHERE company_id=? AND entity='invoice' AND kind <> '' ORDER BY entity_id, kind, id DESC) l
     JOIN invoices i ON i.id=l.entity_id AND i.company_id=l.company_id
     JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
     WHERE l.status <> 'sent' AND l.resolved_at IS NULL AND i.status <> 'cancelled' AND (l.kind='invoice' OR (i.balance > 0 AND ${PAYABLE} > 0))
       AND (l.kind <> 'reminder_before' OR i.due_date >= ?::date)
     ORDER BY l.id DESC LIMIT ?`,
    companyId, businessToday(), MAX_SHOWN
  );
  return {
    total: rows.length ? Number(rows[0].total) : 0,
    items: rows.map(({ total: _, ...r }) => ({ ...r, error: causeText(r.cause) })),
  };
}

/** Marks an open note as settled. @returns {Promise<any>} the entry, or nothing if there is none */
const settle = (companyId, id, userId) =>
  db.get(
    `UPDATE email_log l SET resolved_at=COALESCE(l.resolved_at, now()), resolved_by=COALESCE(l.resolved_by, ?)
     FROM invoices i WHERE l.id=? AND l.company_id=? AND l.kind <> '' AND l.status <> 'sent' AND i.id=l.entity_id AND i.company_id=l.company_id
     RETURNING l.id, l.kind, l.to_email, i.id AS invoice_id, i.number`,
    userId, id, companyId
  );

/** Hours after which an automatic run tries a reminder again that did not go out. */
const RETRY_HOURS = 20;

/**
 * May an automatic run send this reminder (again)? Not if someone settled the last failure, and only about once a day: otherwise a wrong
 * address would add an entry to the log and the hash chain every half hour and hold up the reminders behind it.
 */
async function mayRetry(companyId, invoiceId, kind, level) {
  const last = await db.get(
    `SELECT status, (resolved_at IS NOT NULL) AS settled, created_at < now() - ?::int * interval '1 hour' AS old FROM email_log
     WHERE company_id=? AND entity='invoice' AND entity_id=? AND kind=? AND level=? ORDER BY id DESC LIMIT 1`,
    RETRY_HOURS, companyId, invoiceId, kind, level
  );
  return !last || delivered(last.status) || (!last.settled && last.old);
}

module.exports = { openFailures, settle, mayRetry };
