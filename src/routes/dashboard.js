'use strict';

const express = require('express');
const db = require('../db');
const { round, businessToday, lastMonths } = require('../utils');
const recurring = require('../recurring');
const recurringExpenses = require('../routes/recurringExpenses');
const router = express.Router();

/**
 * Startseite: wird nie komplett gesperrt. Kennzahlen/Listen ohne Leserecht auf ihr Quellmodul
 * werden ausgeblendet (`null` bzw. leere Liste) und in `hidden` genannt; Diagramm und Top-Kunden
 * zählen als Auswertung und brauchen zusätzlich das Modul „reports“.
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
  // Fällige wiederkehrende Rechnungen/Ausgaben automatisch erzeugen (best-effort)
  // (atomar je Vorlage; nur wer Rechnungen bzw. Ausgaben schreiben darf, stößt das an – nicht jeder Lesezugriff)
  try {
    if (req.can('invoices', 'write')) await recurring.runDue(req.company);
    if (req.can('expenses', 'write')) await recurringExpenses.runDue(req.company);
  } catch (_) {
    /* Generatoren dürfen das Dashboard nicht blockieren */
  }
  const today = businessToday();
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);
  const months = lastMonths(thisMonth, 12); // beginnt spätestens im Januar des laufenden Jahres
  const windowStart = `${months[0]}-01`;
  const none = async () => null;

  // Unabhängige Abfragen parallel. Rechnungen: Status-Übersicht und alle Rechnungs-Kennzahlen aus einer gruppierten
  // Abfrage (je Status die Teilsummen, daraus die Kennzahlen) statt je Kennzahl einem eigenen Durchlauf.
  const [byStatus, expRows, clientRow, revByMonth, recentRows, topClients, recentPayments] = await Promise.all([
    !canInv ? none() : db.all(
      `SELECT status, COUNT(*) AS count,
              COALESCE(SUM(total * exchange_rate),0) AS total,
              COALESCE(SUM(amount_paid * exchange_rate),0) AS paid,
              COALESCE(SUM(balance * exchange_rate),0) AS balance,
              COALESCE(SUM(balance * exchange_rate) FILTER (WHERE due_date < ?),0) AS overdue,
              COALESCE(SUM(amount_paid * exchange_rate) FILTER (WHERE to_char(paid_at,'YYYY-MM') = ?),0) AS paid_month
       FROM invoices WHERE company_id=? GROUP BY status`,
      today,
      thisMonth,
      cid
    ),
    // Ausgaben je Monat ab Fensterbeginn: liefert Jahr, Monat und Diagrammreihe aus einer Abfrage
    !canExp ? none() : db.all(
      `SELECT to_char(expense_date,'YYYY-MM') AS m, COALESCE(SUM(amount),0) AS v
       FROM expenses WHERE company_id=? AND expense_date >= ? GROUP BY 1`,
      cid,
      windowStart
    ),
    !canCli ? none() : db.get('SELECT COUNT(*) c FROM clients WHERE company_id=? AND archived=false', cid),
    !(canRep && canInv) ? [] : db.all(
      `SELECT to_char(paid_at,'YYYY-MM') AS m, COALESCE(SUM(amount_paid * exchange_rate),0) AS v
       FROM invoices WHERE company_id=? AND paid_at >= ? GROUP BY 1`,
      cid,
      windowStart
    ),
    !canInv ? [] : db.all(
      `SELECT i.id, i.number, i.invoice_date, i.due_date, i.status, i.total, i.balance, i.amount_paid, i.currency, c.name AS client_name
       FROM invoices i JOIN clients c ON c.id=i.client_id WHERE i.company_id=? ORDER BY i.id DESC LIMIT 8`,
      cid
    ),
    // Erst je Kunde summieren (Index auf invoices.company_id), dann nur die fünf größten mit Namen verknüpfen
    !(canRep && canInv && canCli) ? [] : db.all(
      `SELECT c.id, c.name, t.total
       FROM (SELECT client_id, SUM(total * exchange_rate) AS total FROM invoices
             WHERE company_id=? AND status <> 'cancelled' GROUP BY client_id ORDER BY total DESC, client_id LIMIT 5) t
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
  const OPEN = (s) => !['draft', 'cancelled', 'paid'].includes(s);
  /** Summe der Spalte `col` über die Status, für die `where(status)` gilt; ohne Leserecht `null`. */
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
        openBalance: kpi('balance', OPEN),
        overdue: kpi('overdue', OPEN),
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
