'use strict';

const express = require('express');
const db = require('../db');
const { round, businessToday, lastMonths } = require('../utils');
const { invMoney, NOT_PROFORMA, NOT_LEGACY, ISSUED, OPEN_ITEMS, receiptsByMonth } = require('../invoiceAmounts');
const { EXPENSE_AMOUNT, withoutRate } = require('../companyCurrency');
const { turnoverWatch } = require('../turnover');
const recurring = require('../recurring');
const recurringExpenses = require('../routes/recurringExpenses');
const router = express.Router();

/**
 * Start page: never blocked completely. Key figures/lists without a read right for their source module
 * are hidden (`null` or an empty list) and named in `hidden`; chart and top clients
 * count as a report and additionally need the module "reports".
 */
router.get('/', async (req, res) => {
  const cid = req.company.id;
  const canInv = req.can('invoices', 'read');
  const canExp = req.can('expenses', 'read');
  const canCli = req.can('clients', 'read');
  const canPay = req.can('payments', 'read');
  const canRep = req.can('reports', 'read');
  // Revenue is made of payments on invoices: it needs both read rights
  const canRev = canInv && canPay;
  const hidden = [];
  if (!canInv) hidden.push('invoices');
  if (!canExp) hidden.push('expenses');
  if (!canCli) hidden.push('clients');
  if (!canPay) hidden.push('payments');
  if (!canRep) hidden.push('reports');
  // Automatically create due recurring invoices/expenses (best effort)
  // (atomic per template; only someone who may write invoices or expenses triggers it – not every read access)
  try {
    if (req.can('invoices', 'write')) await recurring.runDue(req.company);
    if (req.can('expenses', 'write')) await recurringExpenses.runDue(req.company);
  } catch (_) {
    /* generators must not block the dashboard */
  }
  const today = businessToday();
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);
  const months = lastMonths(thisMonth, 12); // begins in January of the current year at the latest
  const windowStart = `${months[0]}-01`;
  const none = async () => null;

  // Independent queries in parallel. Invoices: status overview and drafts from one grouped query; open and overdue
  // amounts from the open items; revenue is the money received, by payment date.
  // Money received on a pro forma invoice is revenue received, its total is not a claim.
  const [byStatus, openSums, expRows, clientRow, revRows, recentRows, topClients, recentPayments, skipped, turnover] = await Promise.all([
    !canInv ? none() : db.all(
      `SELECT i.status, COUNT(*) AS count,
              COALESCE(SUM(${invMoney('total')}) FILTER (WHERE ${NOT_PROFORMA}),0) AS total
       FROM invoices i WHERE i.company_id=? GROUP BY i.status ORDER BY i.status`,
      cid
    ),
    !canInv ? none() : db.get(
      `WITH ${OPEN_ITEMS}
       SELECT COALESCE(SUM(amount),0) AS balance, COALESCE(SUM(amount) FILTER (WHERE due_date < ?),0) AS overdue FROM open_items`,
      cid,
      today
    ),
    // Expenses per month from the start of the window: yields year, month and chart series from one query
    !canExp ? none() : db.all(
      `SELECT to_char(e.expense_date,'YYYY-MM') AS m, COALESCE(SUM(${EXPENSE_AMOUNT}),0) AS v
       FROM expenses e WHERE e.company_id=? AND e.expense_date >= ? GROUP BY 1`,
      cid,
      windowStart
    ),
    !canCli ? none() : db.get('SELECT COUNT(*) c FROM clients WHERE company_id=? AND archived=false', cid),
    // All months: yields total, current month and chart series from one query
    !canRev ? none() : db.all(receiptsByMonth(), cid),
    !canInv ? [] : db.all(
      `SELECT i.id, i.number, i.invoice_date, i.due_date, i.status, i.total, i.balance, i.amount_paid, i.currency, i.is_legacy, c.name AS client_name
       FROM invoices i JOIN clients c ON c.id=i.client_id WHERE i.company_id=? ORDER BY i.id DESC LIMIT 8`,
      cid
    ),
    // First sum up per client (index on invoices.company_id), then join only the five largest with names
    !(canRep && canInv && canCli) ? [] : db.all(
      `SELECT c.id, c.name, t.total
       FROM (SELECT i.client_id, SUM(${invMoney('total')}) AS total FROM invoices i
             WHERE i.company_id=? AND ${ISSUED} AND ${NOT_LEGACY} GROUP BY i.client_id HAVING SUM(${invMoney('total')}) > 0
             ORDER BY 2 DESC, i.client_id LIMIT 5) t
       JOIN clients c ON c.id=t.client_id AND c.company_id=?
       ORDER BY t.total DESC, c.id`,
      cid,
      cid
    ),
    !canPay ? [] : db.all(
      `SELECT p.id, p.number, p.payment_date, p.amount, p.method, c.name AS client_name, COALESCE(i.currency, '') AS currency
       FROM payments p JOIN clients c ON c.id=p.client_id LEFT JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
       WHERE p.company_id=? ORDER BY p.id DESC LIMIT 6`,
      cid
    ),
    // An invoice that is open or paid, or was cancelled although it had payments, is missing in the figures above until it has an exchange rate
    withoutRate(cid, {
      ...(canInv ? { invoices: { where: `((i.status NOT IN ('draft','cancelled') AND (${NOT_PROFORMA} OR i.amount_paid <> 0)) OR (i.status='cancelled' AND i.amount_paid <> i.legacy_paid))` } } : {}),
      ...(canExp ? { expenses: { where: 'e.expense_date >= ?', params: [windowStart] } } : {}),
    }),
    !canRev ? none() : turnoverWatch(req.company, today),
  ]);

  const expMap = Object.fromEntries((expRows || []).map((r) => [r.m, r.v]));
  const expSum = (prefix) => round(Object.keys(expMap).filter((m) => m.startsWith(prefix)).reduce((s, m) => s + expMap[m], 0));
  const revMap = Object.fromEntries((revRows || []).map((r) => [r.m, r.v]));
  const showRevenue = canRep && canRev;
  const showExpenses = canRep && canExp;
  // null, not 0: a hidden figure must not look like a month without money
  const revenueByMonth = months.map((m) => ({
    month: m,
    revenue: showRevenue ? round(revMap[m] || 0) : null,
    expenses: showExpenses ? round(expMap[m] || 0) : null,
  }));
  const statusCounts = (byStatus || []).map(({ status, count, total }) => ({ status, count, total }));
  const drafts = (byStatus || []).find((r) => r.status === 'draft');

  const recentInvoices = recentRows.map((i) => {
    let eff = i.status;
    if (eff !== 'draft' && eff !== 'cancelled') {
      if (i.balance <= 0.005 && i.total > 0) eff = 'paid';
      else if (i.amount_paid > 0) eff = 'partial';
      else if (i.due_date && String(i.due_date) < today) eff = 'overdue';
    }
    return { ...i, effective_status: eff };
  });

  res.json({
    data: {
      currency: req.company.currency,
      kpis: {
        totalRevenue: revRows ? round(revRows.reduce((s, r) => s + Number(r.v), 0)) : null,
        openBalance: openSums ? round(openSums.balance) : null,
        overdue: openSums ? round(openSums.overdue) : null,
        draftTotal: byStatus ? round(drafts ? drafts.total : 0) : null,
        expensesYear: expRows ? expSum(thisYear) : null,
        expensesMonth: expRows ? expSum(thisMonth) : null,
        revenueMonth: revRows ? round(revMap[thisMonth] || 0) : null,
        clientCount: clientRow ? clientRow.c : null,
      },
      statusCounts,
      revenueByMonth,
      recentInvoices,
      topClients,
      recentPayments,
      skipped,
      turnover,
      hidden,
    },
  });
});

module.exports = router;
