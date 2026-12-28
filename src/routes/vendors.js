'use strict';

const express = require('express');
const db = require('../db');
const { calculateTotals, businessToday, assertPeriodOpen, log } = require('../utils');
const { assertOwned } = require('../ownership');
const router = express.Router();

/* ------------------------------- Vendors ------------------------------ */
router.get('/', async (req, res) => {
  const params = [req.company.id];
  let where = 'company_id=?';
  if (req.query.q) {
    where += ' AND (name ILIKE ? OR email ILIKE ?)';
    params.push(`%${req.query.q}%`, `%${req.query.q}%`);
  }
  res.json({ data: await db.all(`SELECT * FROM vendors WHERE ${where} ORDER BY name`, params) });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Name is required' });
  const info = await db.run(
    `INSERT INTO vendors (company_id, name, contact_name, email, phone, address1, postal_code, city, country, vat_number, iban, notes)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    req.company.id,
    b.name,
    b.contact_name || '',
    b.email || '',
    b.phone || '',
    b.address1 || '',
    b.postal_code || '',
    b.city || '',
    b.country || '',
    b.vat_number || '',
    b.iban || '',
    b.notes || ''
  );
  res.status(201).json({ data: await db.get('SELECT * FROM vendors WHERE id=?', info.lastInsertRowid) });
});

router.put('/:id', async (req, res) => {
  const v = await db.get('SELECT * FROM vendors WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!v) return res.status(404).json({ error: 'Vendor not found' });
  const b = req.body || {};
  const cols = ['name', 'contact_name', 'email', 'phone', 'address1', 'postal_code', 'city', 'country', 'vat_number', 'iban', 'notes'].filter(
    (k) => b[k] !== undefined
  );
  if (cols.length) {
    await db.run(`UPDATE vendors SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => b[c]), v.id);
    // IBAN changes are relevant to fraud (diverted payments) → log them
    await log(req.company.id, req.user.id, 'vendor', v.id, 'updated', `Lieferant ${v.name} geändert (${cols.join(', ')})`);
  }
  res.json({ data: await db.get('SELECT * FROM vendors WHERE id=?', v.id) });
});

router.delete('/:id', async (req, res) => {
  const v = await db.get('SELECT * FROM vendors WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!v) return res.status(404).json({ error: 'Vendor not found' });
  await db.run('DELETE FROM vendors WHERE id=? AND company_id=?', v.id, req.company.id);
  await log(req.company.id, req.user.id, 'vendor', v.id, 'deleted', `Lieferant ${v.name} gelöscht`);
  res.json({ ok: true });
});

/* ------------------------- Purchase orders -------------------------- */
async function getPo(companyId, id) {
  const po = await db.get(
    `SELECT po.*, v.name AS vendor_name FROM purchase_orders po JOIN vendors v ON v.id=po.vendor_id
     WHERE po.id=? AND po.company_id=?`,
    id,
    companyId
  );
  if (!po) return null;
  po.items = await db.all('SELECT * FROM purchase_order_items WHERE purchase_order_id=? ORDER BY sort_order', id);
  return po;
}

router.get('/purchase-orders', async (req, res) => {
  const rows = await db.all(
    `SELECT po.*, v.name AS vendor_name FROM purchase_orders po JOIN vendors v ON v.id=po.vendor_id
     WHERE po.company_id=? ORDER BY po.po_date DESC, po.id DESC`,
    req.company.id
  );
  res.json({ data: rows });
});

router.get('/purchase-orders/:id', async (req, res) => {
  const po = await getPo(req.company.id, req.params.id);
  if (!po) return res.status(404).json({ error: 'Purchase order not found' });
  res.json({ data: po });
});

router.post('/purchase-orders', async (req, res) => {
  const b = req.body || {};
  if (!b.vendor_id) return res.status(400).json({ error: 'Vendor is required' });
  await assertOwned(req.company.id, { vendor: b.vendor_id });
  const calc = calculateTotals(b.items, 0, false);
  const number = b.number || `BE-${Date.now().toString().slice(-7)}`;
  const info = await db.run(
    `INSERT INTO purchase_orders (company_id, vendor_id, number, po_date, due_date, status, notes, subtotal, tax_total, total)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    req.company.id,
    b.vendor_id,
    number,
    b.po_date || businessToday(),
    b.due_date || null,
    b.status || 'draft',
    b.notes || '',
    calc.subtotal,
    calc.tax_total,
    calc.total
  );
  const id = info.lastInsertRowid;
  let order = 0;
  for (const it of calc.items) {
    await db.run(
      `INSERT INTO purchase_order_items (purchase_order_id, description, quantity, unit_price, tax_rate, line_total, sort_order)
       VALUES (?,?,?,?,?,?,?)`,
      id,
      it.description || '',
      it.quantity,
      it.unit_price,
      it.tax_rate,
      it.line_total,
      order++
    );
  }
  res.status(201).json({ data: await getPo(req.company.id, id) });
});

router.delete('/purchase-orders/:id', async (req, res) => {
  const po = await db.get('SELECT * FROM purchase_orders WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!po) return res.status(404).json({ error: 'Purchase order not found' });
  await db.run('DELETE FROM purchase_orders WHERE id=?', po.id);
  res.json({ ok: true });
});

/** Take over a purchase order as an expense. */
router.post('/purchase-orders/:id/expense', async (req, res) => {
  const po = await getPo(req.company.id, req.params.id);
  if (!po) return res.status(404).json({ error: 'Purchase order not found' });
  if (po.status === 'invoiced') return res.status(409).json({ error: 'The purchase order has already been converted into an expense.' });
  assertPeriodOpen(req.company, po.po_date);
  // Switch the status only once (parallel requests) and the expense with its log entry in the same transaction
  const expenseId = await db.tx(async (t) => {
    const claimed = await t.run(
      `UPDATE purchase_orders SET status='invoiced' WHERE id=? AND company_id=? AND status<>'invoiced'`,
      po.id,
      req.company.id
    );
    if (!claimed.changes) throw Object.assign(new Error('The purchase order has already been converted into an expense.'), { status: 409 });
    const info = await t.run(
      `INSERT INTO expenses (company_id, vendor_id, vendor, category, amount, tax_amount, expense_date, currency, notes, billable, payment_open)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      req.company.id,
      po.vendor_id,
      po.vendor_name,
      'Material',
      po.total,
      po.tax_total,
      po.po_date,
      req.company.currency,
      `Aus Bestellung ${po.number}`,
      false,
      true
    );
    await log(req.company.id, req.user.id, 'expense', info.lastInsertRowid, 'created', `Ausgabe aus Bestellung ${po.number} erfasst`, t);
    return info.lastInsertRowid;
  });
  res.status(201).json({ data: await db.get('SELECT * FROM expenses WHERE id=? AND company_id=?', expenseId, req.company.id) });
});

module.exports = router;
