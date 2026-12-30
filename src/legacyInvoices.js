'use strict';

/**
 * Invoices taken over from another program (`invoices.is_legacy`, ADR-0018): rules that hold after the take-over. The import
 * itself is in `src/legacyImport.js`; what the reports count is in `src/invoiceAmounts.js` and in the reports.
 */
const fail = (message) => Object.assign(new Error(message), { status: 409 });

/** Belegbaum has the amounts, not the document: a PDF or an e-invoice would be a second original with the same number. */
function assertOriginalHere(invoice) {
  if (invoice && invoice.is_legacy) throw fail(`Invoice ${invoice.number} was taken over from another program. The original document is there, so there is no PDF, e-invoice or sending here.`);
}

function assertEditable(invoice) {
  if (invoice && invoice.is_legacy) throw fail(`Invoice ${invoice.number} was taken over from another program and cannot be edited. If the import was wrong, undo the take-over and import it again.`);
}

/**
 * Cancelling undoes the take-over. That is final, because the number is free again afterwards. With payments, a dunning fee or a
 * credit note in Belegbaum it would tear a hole into the figures of their period, and money from an online payment that is still
 * running would end up on the cancelled invoice (a checkout that was not completed blocks for a day).
 * @param {any} t database or transaction; the caller holds the lock on the invoice
 */
async function assertStatusAllowed(t, invoice, status) {
  if (!invoice.is_legacy) return;
  if (invoice.status === 'cancelled') throw fail(`The take-over of invoice ${invoice.number} has been undone. Please import it again.`);
  if (status !== 'cancelled') return;
  const used = await t.get(
    `SELECT EXISTS (SELECT 1 FROM payments WHERE invoice_id=? AND company_id=?) AS payment,
            EXISTS (SELECT 1 FROM invoices WHERE credit_for_invoice_id=? AND company_id=? AND status <> 'cancelled') AS credit,
            EXISTS (SELECT 1 FROM invoice_reminders WHERE invoice_id=? AND company_id=? AND fee > 0) AS fee,
            EXISTS (SELECT 1 FROM payment_attempts WHERE invoice_id=? AND company_id=? AND (status='pending'
              OR (status='open' AND created_at > now() - interval '1 day'))) AS checkout`,
    invoice.id, invoice.company_id, invoice.id, invoice.company_id, invoice.id, invoice.company_id, invoice.id, invoice.company_id
  );
  if (used.payment) throw fail(`Invoice ${invoice.number} has payments in Belegbaum. Delete them before you undo the take-over.`);
  if (used.credit) throw fail(`Invoice ${invoice.number} has a credit note in Belegbaum. Cancel it before you undo the take-over.`);
  if (used.fee) throw fail(`Invoice ${invoice.number} already carries a dunning fee from Belegbaum. Write a credit note instead of undoing the take-over.`);
  if (used.checkout) throw fail(`An online payment for invoice ${invoice.number} is still running. Undo the take-over once it has been completed or cancelled.`);
}

module.exports = { assertOriginalHere, assertEditable, assertStatusAllowed };
