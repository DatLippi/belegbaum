'use strict';

const express = require('express');
const db = require('../db');
const { round, businessToday, lastMonths } = require('../utils');
const { invMoney, NOT_PROFORMA, NOT_LEGACY, RECEIVED, ISSUED, OPEN_ITEMS } = require('../invoiceAmounts');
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

  // Independent queries in parallel. Invoices: status overview, revenue and drafts from one grouped query (the
  // subtotals per status, from them the key figures); open and overdue amounts from the open items.
  // Money received on a pro forma invoice is revenue received, its total is not a claim.
  const [byStatus, openSums, expRows, clientRow, revByMonth, recentRows, topClients, recentPayments] = await Promise.all([
    !canInv ? none() : db.all(
      `SELECT i.status, COUNT(*) AS count,
              COALESCE(SUM(${invMoney('total')}) FILTER (WHERE ${NOT_PROFORMA}),0) AS total,
              COALESCE(SUM(${RECEIVED}),0) AS paid,
              COALESCE(SUM(${RECEIVED}) FILTER (WHERE to_char(i.paid_at,'YYYY-MM') = ?),0) AS paid_month
       FROM invoices i WHERE i.company_id=? GROUP BY i.status`,
      thisMonth,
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
      `SELECT to_char(expense_date,'YYYY-MM') AS m, COALESCE(SUM(amount),0) AS v
       FROM expenses WHERE company_id=? AND expense_date >= ? GROUP BY 1`,
      cid,
      windowStart
    ),
    !canCli ? none() : db.get('SELECT COUNT(*) c FROM clients WHERE company_id=? AND archived=false', cid),
    !(canRep && canInv) ? [] : db.all(
      `SELECT to_char(i.paid_at,'YYYY-MM') AS m, COALESCE(SUM(${RECEIVED}),0) AS v
       FROM invoices i WHERE i.company_id=? AND i.paid_at >= ? GROUP BY 1`,
      cid,
      windowStart
    ),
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
      `SELECT p.id, p.number, p.payment_date, p.amount, p.method, c.name AS client_name
       FROM payments p JOIN clients c ON c.id=p.client_id WHERE p.company_id=? ORDER BY p.id DESC LIMIT 6`,
      cid
    ),
  ]);

  const expMap = Object.fromEntries((expRows || []).map((r) => [r.m, r.v]));
  const expSum = (prefix) => round(Object.keys(expMap).filter((m) => m.startsWith(prefix)).reduce((s, m) => s + expMap[m], 0));
  const revMap = Object.fromEntries(revByMonth.map((r) => [r.m, r.v]));
  const showExpenses = canRep && canExp;
  const revenueByMonth = months.map((m) => ({
    month: m,
    revenue: round(revMap[m] || 0),
    expenses: round((showExpenses && expMap[m]) || 0),
  }));
  const statusCounts = (byStatus || []).map(({ status, count, total }) => ({ status, count, total }));
  /** Sum of the column `col` over the statuses for which `where(status)` holds; `null` without a read right. */
  const kpi = (col, where) => (byStatus ? round(byStatus.filter((r) => where(r.status)).reduce((s, r) => s + Number(r[col]), 0)) : null);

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
        totalRevenue: kpi('paid', (s) => s !== 'cancelled'),
        openBalance: openSums ? round(openSums.balance) : null,
        overdue: openSums ? round(openSums.overdue) : null,
        draftTotal: kpi('total', (s) => s === 'draft'),
        expensesYear: expRows ? expSum(thisYear) : null,
        expensesMonth: expRows ? expSum(thisMonth) : null,
        revenueMonth: kpi('paid_month', (s) => s !== 'cancelled'),
        clientCount: clientRow ? clientRow.c : null,
      },
      statusCounts,
      revenueByMonth,
      recentInvoices,
      topClients,
      recentPayments,
      hidden,
    },
  });
});

module.exports = router;
