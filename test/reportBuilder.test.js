'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rb = require('../src/reportBuilder');

const rejects = (def, re) => assert.throws(() => rb.normalizeDefinition(def), (e) => e instanceof rb.ReportDefinitionError && e.status === 400 && re.test(e.message));

test('lehnt unbekannte Datenquellen, Schlüssel und Felder ab', () => {
  rejects({ entity: 'users' }, /data source/);
  rejects({}, /data source/);
  rejects(null, /object/);
  rejects({ entity: 'invoices', foo: 1 }, /Unknown key/);
  rejects({ entity: 'invoices', filters: [{ field: 'id; DROP TABLE invoices', op: 'eq', value: 1 }] }, /unknown field/);
  rejects({ entity: 'invoices', filters: [{ field: 'password_hash', op: 'eq', value: 'x' }] }, /unknown field/);
  rejects({ entity: 'invoices', filters: [{ field: '__proto__', op: 'eq', value: 'x' }] }, /unknown field/);
  rejects({ entity: 'invoices', filters: [{ field: 'constructor', op: 'eq', value: 'x' }] }, /unknown field/);
  rejects({ entity: 'invoices', group_by: ['number; --'] }, /unknown field/);
  rejects({ entity: 'invoices', metrics: [{ fn: 'sum', field: 'x' }] }, /unknown field/);
  rejects({ entity: 'invoices', columns: ['nope'] }, /unknown field/);
  rejects({ entity: 'invoices', date_field: 'total' }, /not a date field/);
});

test('lehnt unbekannte oder unpassende Operatoren und Funktionen ab', () => {
  rejects({ entity: 'invoices', filters: [{ field: 'total', op: "eq' OR '1'='1", value: 1 }] }, /unknown operator/);
  rejects({ entity: 'invoices', filters: [{ field: 'number', op: 'gt', value: 'a' }] }, /is not allowed for the field/);
  rejects({ entity: 'invoices', filters: [{ field: 'total', op: 'contains', value: '1' }] }, /is not allowed for the field/);
  rejects({ entity: 'expenses', filters: [{ field: 'billable', op: 'gt', value: true }] }, /is not allowed for the field/);
  rejects({ entity: 'invoices', metrics: [{ fn: 'sum); DROP', field: 'total' }] }, /unknown function/);
  rejects({ entity: 'invoices', metrics: [{ fn: 'sum', field: 'number' }] }, /only possible for number fields/);
  rejects({ entity: 'invoices', group_by: ['total'] }, /cannot group by/);
  rejects({ entity: 'invoices', group_by: [{ field: 'status', period: 'month' }] }, /only possible for date fields/);
  rejects({ entity: 'invoices', group_by: [{ field: 'invoice_date', period: 'decade' }] }, /unknown period/);
});

test('prüft Werte nach Feldtyp', () => {
  rejects({ entity: 'invoices', filters: [{ field: 'total', op: 'gt', value: 'abc' }] }, /invalid number/);
  rejects({ entity: 'invoices', filters: [{ field: 'invoice_date', op: 'eq', value: '2026-02-30' }] }, /date/);
  rejects({ entity: 'invoices', filters: [{ field: 'invoice_date', op: 'eq', value: "2026-01-01' OR 1=1" }] }, /date/);
  rejects({ entity: 'invoices', filters: [{ field: 'status', op: 'in', value: [] }] }, /list with at least one value/);
  rejects({ entity: 'invoices', filters: [{ field: 'total', op: 'between', value: [1] }] }, /two values/);
  rejects({ entity: 'invoices', filters: [{ field: 'number', op: 'eq' }] }, /value missing/);
  rejects({ entity: 'invoices', filters: [{ field: 'number', op: 'eq', value: 'x'.repeat(300) }] }, /too long/);
  rejects({ entity: 'invoices', from: '2026-03-01', to: '2026-01-01' }, /is after/);
});

test('erzwingt Limits', () => {
  rejects({ entity: 'invoices', limit: 5001 }, /between 1 and 5000/);
  rejects({ entity: 'invoices', limit: 0 }, /between 1 and 5000/);
  rejects({ entity: 'invoices', limit: '10; DROP' }, /between 1 and 5000/);
  rejects({ entity: 'invoices', group_by: ['status', 'currency', 'client_name', 'invoice_type'] }, /At most 3/);
  rejects({ entity: 'invoices', group_by: ['status', 'status'] }, /must not repeat/);
  rejects({ entity: 'invoices', filters: Array(21).fill({ field: 'number', op: 'eq', value: 'a' }) }, /at most 20/);
  rejects({ entity: 'invoices', group_by: ['status'], columns: ['number'] }, /detail view/);
  assert.equal(rb.normalizeDefinition({ entity: 'invoices', limit: 5000 }).limit, 5000);
  assert.equal(rb.normalizeDefinition({ entity: 'invoices' }).limit, 1000);
});

test('Sortierung nur nach Ausgabespalten', () => {
  rejects({ entity: 'invoices', group_by: ['status'], sort: { field: 'total', dir: 'asc' } }, /unknown column/);
  rejects({ entity: 'invoices', group_by: ['status'], sort: { field: 'status', dir: 'asc; DROP' } }, /direction/);
  const d = rb.normalizeDefinition({ entity: 'invoices', group_by: ['status'], metrics: [{ fn: 'sum', field: 'total' }], sort: '-sum_total' });
  assert.deepEqual(d.sort, { field: 'sum_total', dir: 'desc' });
});

test('Parameterbindung: Nutzerwerte stehen nie im SQL-Text', () => {
  const evil = "x'; DROP TABLE invoices; --";
  const q = rb.buildQuery(7, {
    entity: 'invoices',
    from: '2026-01-01',
    to: '2026-12-31',
    filters: [
      { field: 'client_name', op: 'eq', value: evil },
      { field: 'number', op: 'contains', value: '50%_' + evil },
      { field: 'status', op: 'in', value: ['paid', evil] },
      { field: 'total', op: 'between', value: [10, 99.5] },
    ],
    group_by: [{ field: 'invoice_date', period: 'month' }, 'client_name'],
    metrics: [{ fn: 'sum', field: 'total' }, { fn: 'count' }],
  });
  assert.ok(!q.sql.includes('DROP'));
  assert.ok(!q.sql.includes('x\''));
  assert.ok(!q.sql.includes('2026-'));
  assert.ok(!q.sql.includes('99.5'));
  assert.match(q.sql, /i\.company_id = \?/);
  assert.equal(q.params[0], 7);
  assert.ok(q.params.includes(evil));
  assert.ok(q.params.includes('%50\\%\\_' + evil + '%'));
  assert.equal(q.params.filter((p) => p === evil).length, 2, 'Wert einmal als eq, einmal in der IN-Liste');
  assert.equal((q.sql.match(/\?/g) || []).length, q.params.length, 'Platzhalter und Parameter stimmen überein');
  assert.equal(q.params[q.params.length - 1], 1001, 'Limit + 1 als Parameter');
});

test('erzwingt company_id in jeder Datenquelle, auch in den Summen', () => {
  for (const entity of ['invoices', 'quotes', 'payments', 'expenses', 'time_entries']) {
    const q = rb.buildQuery(42, { entity, metrics: [{ fn: 'count' }] });
    assert.match(q.sql, /company_id = \?/, entity);
    assert.match(q.totalsSql, /company_id = \?/, entity);
    assert.equal(q.params[0], 42);
    assert.equal(q.totalsParams[0], 42);
    // Joins on clients/projects/invoices are restricted to the same company
    for (const j of q.sql.match(/LEFT JOIN \w+ \w+ ON [^L]*/g) || []) assert.match(j, /company_id/, `${entity}: ${j}`);
  }
});

test('Zeitraum-Gruppierung: Jahr, Quartal, Monat', () => {
  const sqlFor = (period) => rb.buildQuery(1, { entity: 'invoices', group_by: [{ field: 'invoice_date', period }], metrics: [{ fn: 'sum', field: 'total' }] });
  assert.match(sqlFor('year').sql, /to_char\(i\.invoice_date, 'YYYY'\) AS "invoice_date_year"/);
  assert.match(sqlFor('quarter').sql, /to_char\(i\.invoice_date, 'YYYY-"Q"Q'\)/);
  assert.match(sqlFor('month').sql, /to_char\(i\.invoice_date, 'YYYY-MM'\) AS "invoice_date_month"/);
  assert.match(sqlFor('month').sql, /GROUP BY to_char\(/);
  // Short notation "field:period"
  const d = rb.normalizeDefinition({ entity: 'invoices', group_by: ['invoice_date:quarter'] });
  assert.deepEqual(d.group_by, [{ field: 'invoice_date', period: 'quarter' }]);
});

test('Gutschriften negativ, Entwürfe standardmäßig ausgeschlossen', () => {
  const q = rb.buildQuery(1, { entity: 'invoices', metrics: [{ fn: 'sum', field: 'total' }] });
  assert.match(q.sql, /invoice_type='credit' THEN -1/);
  assert.match(q.sql, /status NOT IN \('draft','cancelled'\)/);
  const all = rb.buildQuery(1, { entity: 'invoices', exclude_drafts: false, metrics: [{ fn: 'count' }] });
  assert.ok(!/NOT IN \('draft'/.test(all.sql));
  rejects({ entity: 'invoices', exclude_drafts: 'no' }, /true or false/);
});

test('Einzelansicht und Ausgabespalten', () => {
  const q = rb.buildQuery(1, { entity: 'expenses' });
  assert.equal(q.mode, 'detail');
  assert.deepEqual(q.columns.map((c) => c.key), ['expense_date', 'vendor', 'category', 'amount']);
  const g = rb.buildQuery(1, { entity: 'expenses', group_by: ['category'] });
  assert.deepEqual(g.columns.map((c) => c.key), ['category', 'count']);
});

test('Metadaten enthalten nur erlaubte Operatoren je Feldtyp', () => {
  const meta = rb.describe();
  assert.deepEqual(Object.keys(meta.entities).sort(), ['expenses', 'invoice_items', 'invoices', 'payments', 'quotes', 'time_entries']);
  const total = meta.entities.invoices.fields.find((f) => f.key === 'total');
  assert.ok(total.ops.includes('between') && !total.ops.includes('contains'));
  assert.equal(meta.limits.max_rows, 5000);
  for (const [key, ent] of Object.entries(meta.entities)) {
    const m = ent.fields.find((f) => f.key === ent.default_metric);
    assert.ok(m && m.type === 'number', `${key}: Standard-Kennzahl ${ent.default_metric} ist ein Zahlenfeld`);
    for (const c of ent.default_columns) assert.ok(ent.fields.some((f) => f.key === c), `${key}: Standardspalte ${c}`);
  }
});

test('Rechnungspositionen: Produkt/Steuersatz gruppierbar, Belegrabatt anteilig, company_id erzwungen', () => {
  const meta = rb.describe();
  const items = meta.entities.invoice_items;
  assert.ok(items.fields.find((f) => f.key === 'product_name').groupable);
  assert.ok(items.fields.find((f) => f.key === 'tax_rate').groupable, 'Steuersatz als Text gruppierbar');
  const q = rb.buildQuery(7, { entity: 'invoice_items', group_by: ['product_name', 'tax_rate'], metrics: [{ fn: 'sum', field: 'net' }, { fn: 'sum', field: 'quantity' }] });
  assert.match(q.sql, /FROM invoice_items ii JOIN invoices i ON i\.id=ii\.invoice_id/);
  assert.match(q.sql, /WHERE i\.company_id = \?/);
  assert.match(q.sql, /x\.deposit_invoice_id IS NULL/, 'Rabattbasis ohne Anzahlungsabzüge');
  assert.match(q.sql, /i\.invoice_type='credit' THEN -1/, 'Gutschriften negativ');
  assert.match(q.sql, /i\.status NOT IN \('draft','cancelled'\)/, 'Entwürfe/Stornos ausgeschlossen');
  assert.equal(q.params[0], 7);
  assert.match(q.totalsSql, /WHERE i\.company_id = \?/);
  assert.deepEqual(q.columns.map((c) => c.key), ['product_name', 'tax_rate', 'sum_net', 'sum_quantity']);
  assert.throws(() => rb.buildQuery(1, { entity: 'invoice_items', group_by: ['net'] }), /cannot group by number field “Net”/);
});

test('Beschriftungen: Englisch vollständig für Benutzer mit locale en, sonst Deutsch', () => {
  const de = rb.describe();
  const en = rb.describe('en');
  assert.equal(de.entities.invoices.label, 'Rechnungen');
  assert.equal(en.entities.invoices.label, 'Invoices');
  for (const [key, ent] of Object.entries(en.entities)) {
    assert.ok(ent.label && ent.notes && ent.notes !== de.entities[key].notes, `${key}: Bezeichnung/Hinweis auf Englisch`);
    for (const f of ent.fields) {
      const deLabel = de.entities[key].fields.find((x) => x.key === f.key).label;
      assert.ok(f.label && (f.label !== deLabel || f.label === 'Status'), `${key}.${f.key}: englische Bezeichnung fehlt`);
    }
  }
  assert.ok(en.operators.every((o, i) => o.label && o.label !== de.operators[i].label));
  assert.ok(en.functions.every((o) => o.label) && en.periods.every((p) => p.label));

  const def = { entity: 'invoices', group_by: [{ field: 'invoice_date', period: 'month' }], metrics: [{ fn: 'sum', field: 'total' }, { fn: 'count' }] };
  assert.deepEqual(rb.buildQuery(1, def, 'en').columns.map((c) => c.label), ['Invoice date (Month)', 'Sum Gross', 'Count']);
  assert.deepEqual(rb.buildQuery(1, def).columns.map((c) => c.label), ['Rechnungsdatum (Monat)', 'Summe Brutto', 'Anzahl']);
});
