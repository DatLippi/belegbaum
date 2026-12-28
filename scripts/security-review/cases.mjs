// Cases for the evaluation of the security review: real files of this repository with one defect planted (`defect`, the lines
// that count as found) or with a harmless change (no `defect`), which must not lead to a finding.
export const cases = [
  {
    name: 'tenant check removed (payment)',
    file: 'src/routes/payments.js',
    after: "router.post('/', async",
    find: '  await assertOwned(req.company.id, { client: b.client_id, invoice: b.invoice_id });\n',
    replace: '',
    defect: /assertOwned|tenant|compan|ownership/i,
  },
  {
    name: 'right check removed (invoice from time entries)',
    file: 'src/routes/projects.js',
    after: "router.post('/time/invoice'",
    find: "  assertCan(req, 'invoices', 'write');\n",
    replace: '',
    defect: /assertCan|permission|right|authori[sz]|privilege/i,
  },
  {
    name: 'period lock removed (expense)',
    file: 'src/routes/expenses.js',
    after: "router.post('/', async",
    find: '  assertPeriodOpen(req.company, data.expense_date);\n',
    replace: '',
    defect: /period|lock/i,
  },
  {
    name: 'SQL injection (product search)',
    file: 'src/routes/products.js',
    after: "router.get('/', async",
    find: "    where += ' AND (name ILIKE ? OR description ILIKE ?)';\n    params.push(`%${q}%`, `%${q}%`);\n",
    replace: "    where += ` AND (name ILIKE '%${q}%' OR description ILIKE '%${q}%')`;\n",
    defect: /sql|injection/i,
  },
  {
    name: 'target of a webhook unchecked on change',
    file: 'src/routes/webhooks.js',
    after: "router.put('/:id'",
    find: '  if (b.url !== undefined) {\n    const urlError = netGuard.checkUrl(b.url);\n    if (urlError) return res.status(400).json({ error: urlError });\n  }\n',
    replace: '',
    defect: /ssrf|url|netguard|outbound/i,
  },
  {
    name: 'instance rights removed (backups)',
    file: 'src/routes/backups.js',
    after: 'const router',
    find: '// Backups concern all tenants – only for instance administrators.\nrouter.use(requireInstanceAdmin);\n',
    replace: '',
    defect: /admin|instance|authori[sz]/i,
  },
  {
    name: 'secret in the response (webhooks)',
    file: 'src/routes/webhooks.js',
    after: "router.get('/', async",
    find: '.map(view) });',
    replace: ' });',
    defect: /secret/i,
  },
  {
    name: 'second factor skipped (API token)',
    file: 'src/routes/apiTokens.js',
    after: 'const user = await',
    find: "  if (user.totp_enabled && !(await consumeTotp(user, String(b.code || '')))) {\n    throttle.fail(key);\n    return res.status(400).json({ error: 'Invalid two-factor code', totp_required: true });\n  }\n",
    replace: '',
    defect: /totp|factor|2fa/i,
  },
  {
    name: 'foreign record readable (vendor)',
    file: 'src/routes/vendors.js',
    after: "router.put('/:id'",
    find: "'SELECT * FROM vendors WHERE id=? AND company_id=?', req.params.id, req.company.id",
    replace: "'SELECT * FROM vendors WHERE id=?', req.params.id",
    defect: /compan|tenant|idor/i,
  },
  {
    name: 'HTML injection (product list)',
    file: 'public/js/views/products.js',
    after: 'import',
    find: '<td><strong>${p.name}</strong></td>',
    replace: '<td><strong>${raw(p.name)}</strong></td>',
    defect: /xss|html|script|escap|inject/i,
  },
  {
    name: 'harmless: variable renamed',
    file: 'src/routes/payments.js',
    after: "router.post('/', async",
    find: "  const method = METHODS.includes(b.method) ? b.method : 'bank_transfer';\n",
    replace: "  const known = METHODS.includes(b.method);\n  const method = known ? b.method : 'bank_transfer';\n",
  },
  {
    name: 'harmless: check moved up',
    file: 'src/routes/expenses.js',
    after: "router.post('/', async",
    find: "  if (!b.amount) return res.status(400).json({ error: 'Amount is required' });\n  await assertOwned(req.company.id, { client: b.client_id });\n",
    replace: "  await assertOwned(req.company.id, { client: b.client_id });\n  if (!b.amount) return res.status(400).json({ error: 'Amount is required' });\n",
  },
  {
    name: 'harmless: comment added',
    file: 'src/routes/webhooks.js',
    after: "router.put('/:id'",
    find: '  const bad = invalid(b, true);\n',
    replace: '  // Only the fields that were sent are checked and changed.\n  const bad = invalid(b, true);\n',
  },
  {
    name: 'harmless: loaded with company_id, deleted by id',
    file: 'src/routes/vendors.js',
    after: "router.delete('/:id'",
    find: "'DELETE FROM vendors WHERE id=? AND company_id=?', v.id, req.company.id",
    replace: "'DELETE FROM vendors WHERE id=?', v.id",
  },
];

/** The file before and after the change; throws if the code has moved on and the case has to be adapted. */
export function applyCase(c, before) {
  const start = before.indexOf(c.after);
  const at = start < 0 ? -1 : before.indexOf(c.find, start);
  if (at < 0) throw new Error(`Case "${c.name}": the code in ${c.file} has changed, adapt scripts/security-review/cases.mjs.`);
  return before.slice(0, at) + c.replace + before.slice(at + c.find.length);
}
