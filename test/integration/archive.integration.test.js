'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init, reset, seedCompany } = require('../helpers/testDb');
const archive = require('../../src/archive');
const docs = require('../../src/documents');

test.before(async () => {
  if (enabled) await init();
});

// Close the pool, otherwise the process waits 30 s for the idle timeout of the connections.
test.after(async () => {
  if (enabled) await db.pool.end();
});

test('Hash-Kette: Anhängen und Verifikation', { skip: !enabled }, async () => {
  await reset();
  const { company } = await seedCompany();
  await archive.appendAuditEntry(company.id, { entity: 'test', action: 'one', message: 'eins', payload: { a: 1 } });
  await archive.appendAuditEntry(company.id, { entity: 'test', action: 'two', message: 'zwei', payload: { b: 2 } });
  const v = await archive.verifyChain(company.id);
  assert.equal(v.ok, true);
  assert.equal(v.count, 2);
  assert.equal(v.last_seq, 2);
  assert.equal(v.chain_ok !== false, true);
  assert.ok(v.last_hash && v.last_hash.length === 64);
});

test('Hash-Kette: Manipulation wird erkannt', { skip: !enabled }, async () => {
  await reset();
  const { company } = await seedCompany();
  await archive.appendAuditEntry(company.id, { entity: 'test', action: 'one', message: 'eins', payload: { a: 1 } });
  await archive.appendAuditEntry(company.id, { entity: 'test', action: 'two', message: 'zwei', payload: { b: 2 } });

  await db.exec('ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain;');
  try {
    await db.exec("UPDATE audit_chain SET message='manipuliert' WHERE company_id=" + company.id + ' AND seq=1');
  } finally {
    await db.exec('ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain;');
  }
  const v = await archive.verifyChain(company.id);
  assert.equal(v.ok, false);
  assert.ok(String(v.reason).length > 0);
});

test('WORM: UPDATE/DELETE auf der Kette sind verboten', { skip: !enabled }, async () => {
  await reset();
  const { company } = await seedCompany();
  await archive.appendAuditEntry(company.id, { entity: 'test', action: 'one', message: 'eins', payload: {} });
  await assert.rejects(() => db.run("UPDATE audit_chain SET message='x' WHERE company_id=?", company.id), /WORM|nicht erlaubt/);
  await assert.rejects(() => db.run('DELETE FROM audit_chain WHERE company_id=?', company.id), /WORM|nicht erlaubt/);
});

test('Belegarchiv: Versionierung und Verifikation', { skip: !enabled }, async () => {
  await reset();
  const { company, client } = await seedCompany();
  const inv = await docs.createInvoice(company, {
    client_id: client.id,
    items: [{ description: 'A', quantity: 1, unit_price: 100, tax_rate: 19 }],
  });
  const v1 = await archive.archiveDocument(company, 'invoice', inv, null);
  assert.equal(v1.version, 1);
  const inv2 = await docs.updateInvoice(company, inv.id, {
    client_id: client.id,
    items: [{ description: 'A', quantity: 2, unit_price: 100, tax_rate: 19 }],
    invoice_date: inv.invoice_date,
  });
  const v2 = await archive.archiveDocument(company, 'invoice', inv2, null);
  assert.equal(v2.version, 2);
  assert.notEqual(v1.hash, v2.hash);

  const check = await archive.verifyArchive(company.id);
  assert.equal(check.ok, true);
  assert.equal(check.count, 2);
});

test('Belegarchiv: verändertes PDF/Inhalt wird bei Tiefenprüfung erkannt', { skip: !enabled }, async () => {
  await reset();
  const { company, client } = await seedCompany();
  const inv = await docs.createInvoice(company, {
    client_id: client.id,
    items: [{ description: 'A', quantity: 1, unit_price: 100, tax_rate: 19 }],
  });
  await archive.archiveDocument(company, 'invoice', inv, null);

  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec("UPDATE archive_documents SET content=jsonb_set(content,'{total}','9999') WHERE company_id=" + company.id);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  const check = await archive.verifyArchive(company.id, { deep: true });
  assert.equal(check.ok, false);
});
