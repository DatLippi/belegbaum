'use strict';

const express = require('express');
const db = require('../db');
const docs = require('../documents');
const { round, log, businessToday, assertPeriodOpen, BUSINESS_TZ } = require('../utils');
const { assertOwned } = require('../ownership');
const { clientWithoutSecrets } = require('../redact');
const { requireModule, assertCan } = require('../permissions');
const archive = require('../archive');
const { parsePagination, fetchPage } = require('../pagination');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { versionClause, resolveStaleUpdate, assertVersion } = require('../concurrency');

// The router is mounted under `/api` (root); the module right "projects" applies only to its paths.
router.use(['/projects', '/tasks', '/time'], requireModule('projects'));

/* ----------------------------- Projects ----------------------------- */
router.get('/projects', async (req, res) => {
  const since = await updatedSince(req, 'p.updated_at');
  const rows = await db.all(
    // Times grouped once per company instead of two subqueries per project (load test: 1.3 s → a few ms)
    `SELECT p.*, c.name AS client_name, COALESCE(te.minutes, 0) AS minutes, COALESCE(te.unbilled, 0) AS unbilled
     FROM projects p
     LEFT JOIN clients c ON c.id=p.client_id
     LEFT JOIN (
       SELECT project_id, SUM(minutes) AS minutes,
              SUM(CASE WHEN billable AND invoiced_invoice_id IS NULL THEN minutes*hourly_rate/60.0 ELSE 0 END) AS unbilled
       FROM time_entries WHERE company_id=? AND project_id IS NOT NULL GROUP BY project_id
     ) te ON te.project_id=p.id
     WHERE p.company_id=?${since.sql} ORDER BY p.created_at DESC`,
    req.company.id,
    req.company.id,
    ...since.params
  );
  res.json({ data: rows, ...serverTimeField(since) });
});

router.get('/projects/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM projects WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  p.client = clientWithoutSecrets(await db.get('SELECT * FROM clients WHERE id=? AND company_id=?', p.client_id, req.company.id));
  p.tasks = await db.all(
    `SELECT ${TASK_COLS} FROM tasks t LEFT JOIN users u ON u.id=t.assigned_user_id WHERE t.project_id=? AND t.company_id=? ORDER BY t.sort_order, t.id`,
    p.id,
    req.company.id
  );
  p.time_entries = await db.all('SELECT * FROM time_entries WHERE project_id=? AND company_id=? ORDER BY entry_date DESC, id DESC', p.id, req.company.id);
  res.json({ data: p });
});

router.post('/projects', async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Project name is required' });
  await assertOwned(req.company.id, { client: b.client_id });
  const info = await db.run(
    `INSERT INTO projects (company_id, client_id, name, description, budget, hourly_rate, start_date, due_date, status)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    req.company.id,
    b.client_id || null,
    b.name,
    b.description || '',
    round(b.budget),
    round(b.hourly_rate),
    b.start_date || null,
    b.due_date || null,
    b.status || 'active'
  );
  res.status(201).json({ data: await db.get('SELECT * FROM projects WHERE id=?', info.lastInsertRowid) });
});

router.put('/projects/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM projects WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id });
  const map = {
    client_id: () => b.client_id || null,
    name: () => b.name,
    description: () => b.description,
    budget: () => round(b.budget),
    hourly_rate: () => round(b.hourly_rate),
    start_date: () => b.start_date || null,
    due_date: () => b.due_date || null,
    status: () => b.status,
  };
  const cols = Object.keys(map).filter((k) => b[k] !== undefined);
  if (cols.length) {
    // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
    const ver = versionClause(req);
    const result = await db.run(
      `UPDATE projects SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=?${ver.sql}`,
      ...cols.map((c) => map[c]()),
      p.id,
      req.company.id,
      ...ver.params
    );
    if (!result.changes) await resolveStaleUpdate(() => db.get('SELECT * FROM projects WHERE id=? AND company_id=?', p.id, req.company.id), 'Project not found');
  } else {
    assertVersion(req, p);
  }
  res.json({ data: await db.get('SELECT * FROM projects WHERE id=?', p.id) });
});

router.delete('/projects/:id', async (req, res) => {
  const p = await db.get('SELECT * FROM projects WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  await db.run('DELETE FROM projects WHERE id=?', p.id);
  res.json({ ok: true });
});

/* -------------------------------- Tasks ------------------------------- */
/** Allowed statuses = columns of the task board (order = display). */
const TASK_STATUS = ['open', 'in_progress', 'done'];

/** Checks the status; throws HTTP 400 for unknown values. */
function assertTaskStatus(status) {
  if (!TASK_STATUS.includes(status)) {
    throw Object.assign(new Error(`Invalid status – allowed: ${TASK_STATUS.join(', ')}`), { status: 400 });
  }
  return status;
}

/** Task columns including the name of the person responsible (alias t = tasks, u = users). */
// Only the name – email addresses of the team are visible to owner/admins alone
const TASK_COLS = 't.*, u.name AS assigned_name';
const taskById = (id) => db.get(`SELECT ${TASK_COLS} FROM tasks t LEFT JOIN users u ON u.id=t.assigned_user_id WHERE t.id=?`, id);
const assigneeOf = (v) => (v === undefined ? undefined : Number(v) || null);

/** SQL fragment: next sort position at the end of a column (company, project, status). */
const NEXT_SORT_SQL = `(SELECT COALESCE(MAX(sort_order) + 1, 0) FROM tasks WHERE company_id=? AND project_id IS NOT DISTINCT FROM ? AND status=?)`;

/**
 * Tasks, optionally filtered: `project_id`, `status`, `assigned` = me | none | <user ID>.
 * Across projects sorted by project, then board order; `project_name` for the overall board.
 */
router.get('/tasks', async (req, res) => {
  const params = [req.company.id];
  let where = 't.company_id=?';
  if (req.query.project_id) {
    where += ' AND t.project_id=?';
    params.push(req.query.project_id);
  }
  if (req.query.status) {
    where += ' AND t.status=?';
    params.push(assertTaskStatus(req.query.status));
  }
  const assigned = req.query.assigned;
  if (assigned === 'me') {
    where += ' AND t.assigned_user_id=?';
    params.push(req.user.id);
  } else if (assigned === 'none') {
    where += ' AND t.assigned_user_id IS NULL';
  } else if (assigned !== undefined && assigned !== '') {
    if (!Number.isInteger(Number(assigned)) || Number(assigned) <= 0) return res.status(400).json({ error: 'assigned: me, none or a user ID' });
    where += ' AND t.assigned_user_id=?';
    params.push(Number(assigned));
  }
  const since = await updatedSince(req, 't.updated_at');
  where += since.sql;
  params.push(...since.params);
  res.json({
    data: await db.all(
      `SELECT ${TASK_COLS}, p.name AS project_name FROM tasks t
         LEFT JOIN users u ON u.id=t.assigned_user_id
         LEFT JOIN projects p ON p.id=t.project_id AND p.company_id=t.company_id
       WHERE ${where} ORDER BY p.name NULLS LAST, t.project_id, t.sort_order, t.id`,
      params
    ),
    ...serverTimeField(since),
  });
});

router.post('/tasks', async (req, res) => {
  const b = req.body || {};
  const status = b.status === undefined || b.status === null || b.status === '' ? 'open' : assertTaskStatus(b.status);
  await assertOwned(req.company.id, { project: b.project_id, member: b.assigned_user_id });
  const projectId = b.project_id || null;
  const info = await db.run(
    `INSERT INTO tasks (company_id, project_id, description, billable, hourly_rate, status, assigned_user_id, sort_order)
     VALUES (?,?,?,?,?,?,?, ${NEXT_SORT_SQL})`,
    req.company.id,
    projectId,
    b.description || '',
    b.billable !== false,
    round(b.hourly_rate),
    status,
    assigneeOf(b.assigned_user_id) || null,
    req.company.id,
    projectId,
    status
  );
  res.status(201).json({ data: await taskById(info.lastInsertRowid) });
});

/**
 * Set the board order of a column: `{ project_id, status, ids: [taskId, …] }`.
 * All tasks in `ids` get the status of the column and `sort_order` = index (one transaction).
 * Must come before `PUT /tasks/:id`. Foreign/unknown IDs or tasks of another project → 400.
 */
router.put('/tasks/reorder', async (req, res) => {
  const b = req.body || {};
  const status = assertTaskStatus(b.status);
  if (!Number.isInteger(Number(b.project_id)) || Number(b.project_id) <= 0) {
    return res.status(400).json({ error: 'project_id is required' });
  }
  if (!Array.isArray(b.ids)) return res.status(400).json({ error: 'ids must be a list' });
  const projectId = Number(b.project_id);
  const ids = b.ids.map(Number);
  if (ids.some((n) => !Number.isInteger(n) || n <= 0) || new Set(ids).size !== ids.length) {
    return res.status(400).json({ error: 'ids contains invalid or duplicate task IDs' });
  }
  await assertOwned(req.company.id, { project: projectId, task: ids });
  const data = await db.tx(async (t) => {
    const out = [];
    for (let i = 0; i < ids.length; i++) {
      const row = await t.get(
        'UPDATE tasks SET status=?, sort_order=? WHERE id=? AND company_id=? AND project_id=? RETURNING *',
        status,
        i,
        ids[i],
        req.company.id,
        projectId
      );
      if (!row) throw Object.assign(new Error('Task does not belong to the project.'), { status: 400 });
      out.push(row);
    }
    return out;
  });
  res.json({ data });
});

router.put('/tasks/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM tasks WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Task not found' });
  const b = req.body || {};
  if (b.status !== undefined) assertTaskStatus(b.status);
  await assertOwned(req.company.id, { project: b.project_id, member: b.assigned_user_id });
  // sort_order is deliberately not taken over here (only via /tasks/reorder); if the task changes
  // column or project, it ends up at the end of the target column.
  const newStatus = b.status !== undefined ? b.status : t.status;
  const newProject = b.project_id !== undefined ? b.project_id || null : t.project_id;
  const map = {
    description: () => b.description,
    billable: () => b.billable !== false,
    hourly_rate: () => round(b.hourly_rate),
    status: () => b.status,
    project_id: () => b.project_id || null,
    assigned_user_id: () => assigneeOf(b.assigned_user_id),
  };
  const cols = Object.keys(map).filter((k) => b[k] !== undefined);
  const sets = cols.map((c) => `${c}=?`);
  const values = cols.map((c) => map[c]());
  if (newStatus !== t.status || Number(newProject || 0) !== Number(t.project_id || 0)) {
    sets.push(`sort_order=${NEXT_SORT_SQL}`);
    values.push(req.company.id, newProject, newStatus);
  }
  if (sets.length) {
    // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
    const ver = versionClause(req);
    const result = await db.run(`UPDATE tasks SET ${sets.join(',')} WHERE id=? AND company_id=?${ver.sql}`, ...values, t.id, req.company.id, ...ver.params);
    if (!result.changes) await resolveStaleUpdate(() => taskById(t.id), 'Task not found');
  } else {
    assertVersion(req, t, () => taskById(t.id));
  }
  res.json({ data: await taskById(t.id) });
});

router.delete('/tasks/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM tasks WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Task not found' });
  await db.run('DELETE FROM tasks WHERE id=?', t.id);
  res.json({ ok: true });
});

/* --------------------------- Time tracking --------------------------- */
router.get('/time', async (req, res) => {
  const { project_id, from, to, billable, uninvoiced } = req.query;
  const params = [req.company.id];
  let where = 't.company_id=?';
  if (project_id) {
    where += ' AND t.project_id=?';
    params.push(project_id);
  }
  if (from) {
    where += ' AND t.entry_date >= ?';
    params.push(from);
  }
  if (to) {
    where += ' AND t.entry_date <= ?';
    params.push(to);
  }
  if (billable !== undefined && billable !== '') {
    where += ' AND t.billable=?';
    params.push(billable === 'true' || billable === '1');
  }
  if (uninvoiced === 'true') where += ' AND t.invoiced_invoice_id IS NULL';
  const since = await updatedSince(req, 't.updated_at');
  where += since.sql;
  params.push(...since.params);
  // Page by page (limit/offset as with the documents); totals over all hits via SQL instead of over loaded rows
  const page = await fetchPage(
    `SELECT t.*, p.name AS project_name, c.name AS client_name FROM time_entries t
     LEFT JOIN projects p ON p.id=t.project_id AND p.company_id=t.company_id
     LEFT JOIN clients c ON c.id=p.client_id AND c.company_id=t.company_id
     WHERE ${where} ORDER BY t.entry_date DESC, t.id DESC`,
    `SELECT COUNT(*) AS n FROM time_entries t WHERE ${where}`,
    params,
    parsePagination(req.query)
  );
  const sums = await db.get(
    `SELECT COALESCE(SUM(minutes),0) AS minutes,
            COALESCE(SUM(CASE WHEN billable AND invoiced_invoice_id IS NULL THEN minutes*hourly_rate/60.0 ELSE 0 END),0) AS unbilled
     FROM time_entries t WHERE ${where}`,
    params
  );
  res.json({ data: page.rows, total: page.total, limit: page.limit, offset: page.offset, total_minutes: Number(sums.minutes), unbilled: round(sums.unbilled), ...serverTimeField(since) });
});

router.post('/time', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { project: b.project_id, task: b.task_id });
  const info = await db.run(
    `INSERT INTO time_entries (company_id, project_id, task_id, user_id, entry_date, minutes, description, billable, hourly_rate)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    req.company.id,
    b.project_id || null,
    b.task_id || null,
    req.user.id,
    b.entry_date || businessToday(),
    Number(b.minutes) || 0,
    b.description || '',
    b.billable !== false,
    round(b.hourly_rate)
  );
  res.status(201).json({ data: await db.get('SELECT * FROM time_entries WHERE id=?', info.lastInsertRowid) });
});

/* Live timer: at most one per user and company; the routes come before `/time/:id`. */
const TIMER_SQL = `SELECT r.*, p.name AS project_name,
       FLOOR(EXTRACT(EPOCH FROM (now() - r.started_at)))::int AS elapsed_seconds
     FROM running_timers r LEFT JOIN projects p ON p.id=r.project_id
     WHERE r.company_id=? AND r.user_id=?`;

router.get('/time/timer', async (req, res) => {
  res.json({ data: (await db.get(TIMER_SQL, req.company.id, req.user.id)) || null });
});

router.post('/time/timer/start', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { project: b.project_id, task: b.task_id });
  if (await db.get('SELECT id FROM running_timers WHERE company_id=? AND user_id=?', req.company.id, req.user.id)) {
    return res.status(409).json({ error: 'A timer is already running – please stop it first.' });
  }
  const task = b.task_id ? await db.get('SELECT * FROM tasks WHERE id=? AND company_id=?', b.task_id, req.company.id) : null;
  // The task must belong to the selected project
  if (task && b.project_id && Number(task.project_id) !== Number(b.project_id)) {
    return res.status(400).json({ error: 'The task belongs to a different project.' });
  }
  const projectId = b.project_id || (task && task.project_id) || null;
  const project = projectId ? await db.get('SELECT * FROM projects WHERE id=? AND company_id=?', projectId, req.company.id) : null;
  const rate = b.hourly_rate != null && b.hourly_rate !== '' ? round(b.hourly_rate) : round((task && task.hourly_rate) || (project && project.hourly_rate) || 0);
  await db.run(
    `INSERT INTO running_timers (company_id, user_id, project_id, task_id, description, billable, hourly_rate)
     VALUES (?,?,?,?,?,?,?)`,
    req.company.id,
    req.user.id,
    projectId,
    b.task_id || null,
    b.description || (task && task.description) || '',
    b.billable !== false,
    rate
  );
  res.status(201).json({ data: await db.get(TIMER_SQL, req.company.id, req.user.id) });
});

router.post('/time/timer/stop', async (req, res) => {
  const entry = await db.tx(async (t) => {
    const timer = await t.get(
      `DELETE FROM running_timers WHERE company_id=? AND user_id=?
       RETURNING *, CEIL(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::int AS minutes, (started_at AT TIME ZONE current_setting('TimeZone') AT TIME ZONE ?)::date AS day`,
      req.company.id,
      req.user.id,
      BUSINESS_TZ
    );
    if (!timer) return null;
    const info = await t.run(
      `INSERT INTO time_entries (company_id, project_id, task_id, user_id, entry_date, minutes, description, billable, hourly_rate)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      req.company.id,
      timer.project_id,
      timer.task_id,
      req.user.id,
      timer.day,
      Math.max(1, timer.minutes),
      timer.description,
      timer.billable,
      timer.hourly_rate
    );
    return t.get('SELECT * FROM time_entries WHERE id=?', info.lastInsertRowid);
  });
  if (!entry) return res.status(404).json({ error: 'No timer running' });
  res.status(201).json({ data: entry });
});

router.delete('/time/timer', async (req, res) => {
  await db.run('DELETE FROM running_timers WHERE company_id=? AND user_id=?', req.company.id, req.user.id);
  res.json({ ok: true });
});

router.put('/time/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM time_entries WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Entry not found' });
  // Billed times are the basis of an invoice → can no longer be changed (otherwise document and evidence differ)
  if (t.invoiced_invoice_id) return res.status(409).json({ error: 'The entry has already been invoiced and can no longer be changed.' });
  const b = req.body || {};
  await assertOwned(req.company.id, { project: b.project_id, task: b.task_id });
  const map = {
    project_id: () => b.project_id || null,
    task_id: () => b.task_id || null,
    entry_date: () => b.entry_date,
    minutes: () => Number(b.minutes) || 0,
    description: () => b.description,
    billable: () => b.billable !== false,
    hourly_rate: () => round(b.hourly_rate),
  };
  const cols = Object.keys(map).filter((k) => b[k] !== undefined);
  if (cols.length) {
    // Conflict check (If-Match / expected_updated_at): update only if the state still matches (ADR-0011)
    const ver = versionClause(req);
    const result = await db.run(
      `UPDATE time_entries SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND company_id=?${ver.sql}`,
      ...cols.map((c) => map[c]()),
      t.id,
      req.company.id,
      ...ver.params
    );
    if (!result.changes) await resolveStaleUpdate(() => db.get('SELECT * FROM time_entries WHERE id=? AND company_id=?', t.id, req.company.id), 'Entry not found');
  } else {
    assertVersion(req, t);
  }
  res.json({ data: await db.get('SELECT * FROM time_entries WHERE id=?', t.id) });
});

router.delete('/time/:id', async (req, res) => {
  const t = await db.get('SELECT * FROM time_entries WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!t) return res.status(404).json({ error: 'Entry not found' });
  if (t.invoiced_invoice_id) return res.status(409).json({ error: 'The entry has already been invoiced and can no longer be changed.' });
  await db.run('DELETE FROM time_entries WHERE id=? AND company_id=?', t.id, req.company.id);
  res.json({ ok: true });
});

/** Create an invoice from selected time entries. */
router.post('/time/invoice', async (req, res) => {
  // Creates an invoice → needs the write right for invoices in addition to the module "Projekte"
  assertCan(req, 'invoices', 'write');
  const b = req.body || {};
  const ids = Array.isArray(b.entry_ids) ? b.entry_ids.map(Number).filter(Boolean) : [];
  if (!ids.length) return res.status(400).json({ error: 'No time entries selected' });
  const entries = await db.all(
    `SELECT t.*, p.name AS project_name, p.client_id AS project_client_id FROM time_entries t
     LEFT JOIN projects p ON p.id=t.project_id AND p.company_id=t.company_id
     WHERE t.company_id=? AND t.id = ANY(?) AND t.invoiced_invoice_id IS NULL`,
    req.company.id,
    ids
  );
  if (!entries.length) return res.status(400).json({ error: 'No open entries found' });
  await assertOwned(req.company.id, { client: b.client_id });
  const clientId = b.client_id || entries[0].project_client_id;
  if (!clientId) return res.status(400).json({ error: 'No client can be assigned – please specify a client.' });
  const taxRate = b.tax_rate != null && b.tax_rate !== '' ? Number(b.tax_rate) : 19;
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) return res.status(400).json({ error: 'Invalid tax rate' });

  const items = entries.map((e) => {
    const hours = round(e.minutes / 60);
    return {
      product_id: null,
      description: `${e.description || e.project_name || 'Leistung'} (${e.entry_date})`,
      quantity: hours,
      unit_price: e.hourly_rate,
      tax_rate: taxRate,
      discount: 0,
    };
  });
  const days = entries.map((e) => String(e.entry_date).slice(0, 10)).sort();
  const data = {
    client_id: clientId,
    invoice_date: b.invoice_date || businessToday(),
    due_date: b.due_date || '',
    // The period worked, unless the caller states another one
    service_from: b.service_from || b.service_to || days[0],
    service_to: b.service_to || b.service_from || days[days.length - 1],
    status: 'draft',
    currency: b.currency || req.company.currency,
    items,
  };
  assertPeriodOpen(req.company, data.invoice_date);
  const entryIds = entries.map((e) => e.id);
  // Invoice and marking in one transaction: only own entries that are still open; if two requests run
  // simultaneously, the second finds no open entries any more and is rolled back (no double billing).
  const invoice = await db.tx(async (t) => {
    const inv = await docs.createInvoiceTx(t, req.company, data);
    const marked = await t.run(
      'UPDATE time_entries SET invoiced_invoice_id=? WHERE company_id=? AND id = ANY(?) AND invoiced_invoice_id IS NULL',
      inv.id,
      req.company.id,
      entryIds
    );
    if (marked.changes !== entryIds.length) {
      throw Object.assign(new Error('Time entries have been invoiced in the meantime – please reload.'), { status: 409 });
    }
    return inv;
  });
  await log(req.company.id, req.user.id, 'invoice', invoice.id, 'created', `Rechnung ${invoice.number} aus Zeiterfassung erstellt`);
  await archive.archiveDocument(req.company, 'invoice', invoice, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  res.status(201).json({ data: invoice });
});

module.exports = router;
