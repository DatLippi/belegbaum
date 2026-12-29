'use strict';

/**
 * E2E: receipts of an expense (original in the archive, removal, period lock, tenants, rights), the overview of missing
 * receipts, and drafts from the mailbox.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let viewer;
let stranger;
let company;

const pdf = (text = 'receipt') => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);
const jpeg = (text = 'photo') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(text)]);

function attach(client, id, buffer, name = 'beleg.pdf') {
  const form = new FormData();
  form.append('file', new Blob([buffer]), name);
  return client.request('POST', `/api/expenses/${id}/receipts`, { form });
}
const record = async (fields = {}) => (await owner.post('/api/expenses', { amount: 11.9, tax_amount: 1.9, expense_date: '2026-10-05', vendor: 'Papierladen', ...fields })).data.data;
const missing = async () => (await owner.get('/api/expenses?receipt=missing')).data;
const archiveIntact = async () => assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  ({ db } = require('../helpers/testDb'));
  await require('../helpers/testDb').reset();
  ({ company } = await seedUser({ email: 'receipts@test.de', companyName: 'Quittung GmbH' }));
  await seedUser({ email: 'receipts-viewer@test.de', companyId: company.id, role: 'viewer' });
  await seedUser({ email: 'receipts-other@test.de', companyName: 'Fremde GmbH' });
  [owner, viewer, stranger] = [app.client(), app.client(), app.client()];
  await owner.login('receipts@test.de');
  await viewer.login('receipts-viewer@test.de');
  await stranger.login('receipts-other@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('a receipt is archived unchanged, shown by its content type and stays in the archive after its removal', opts, async () => {
  const e = await record();
  assert.equal(e.receipt_missing, true);
  const file = jpeg('lunch');
  const added = await attach(owner, e.id, file, 'IMG 1.html');
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal(added.data.data.mime, 'image/jpeg', 'type by content, not by name');

  const url = `/api/expenses/${e.id}/receipts/${added.data.data.id}`;
  const shown = await owner.get(url, { raw: true });
  assert.ok(shown.data.equals(file));
  assert.equal(shown.headers.get('content-type'), 'image/jpeg');
  assert.equal(shown.headers.get('x-content-type-options'), 'nosniff');

  const row = (await owner.get('/api/expenses')).data.data.find((x) => x.id === e.id);
  assert.equal(row.receipt_count, 1);
  assert.equal(row.receipt_missing, false);
  assert.ok(row.updated_at > e.updated_at, 'apps that sync see the change');

  assert.equal((await attach(owner, e.id, file)).status, 409, 'the same file twice');
  assert.equal((await owner.del(url)).status, 200);
  assert.equal((await owner.del(url)).status, 404);
  assert.equal((await owner.get(url)).status, 404);
  assert.equal((await owner.get(`/api/expenses/${e.id}/receipts`)).data.data.length, 0);
  const archived = await owner.get(`/api/audit/archive/expense/${e.id}/1/pdf`, { raw: true });
  assert.ok(archived.data.equals(file), 'the original is still in the archive');
  assert.equal(archived.headers.get('content-type'), 'image/jpeg');
  assert.equal((await attach(owner, e.id, file)).status, 201, 'can be attached again after the removal');
  await archiveIntact();
});

test('long file names with an emoji, and uploads while a draft is taken over', opts, async () => {
  const e = await record();
  const name = `\u{1F600}${'a'.repeat(195)}.pdf`;
  assert.equal((await attach(owner, e.id, pdf('emoji'), name)).status, 201);

  // Both write archive and log; the locks must be taken in the same order
  for (let i = 0; i < 5; i++) await mail(`parallel-${i}`, [pdf(`parallel ${i}`)]);
  const open = await drafts();
  const results = await Promise.all(open.flatMap((d, i) => [
    owner.post(`/api/expenses/drafts/${d.id}/accept`, { amount: 5, expense_date: '2026-10-08' }),
    attach(owner, e.id, pdf(`upload ${i}`)),
  ]));
  assert.deepEqual([...new Set(results.map((r) => r.status))], [201]);
  await archiveIntact();
});

test('only PDF and pictures are accepted', opts, async () => {
  const e = await record();
  for (const bad of ['<html><script>alert(1)</script></html>', '<svg xmlns="http://www.w3.org/2000/svg"/>', '']) {
    assert.equal((await attach(owner, e.id, Buffer.from(bad), 'beleg.pdf')).status, 400);
  }
  assert.equal((await owner.request('POST', `/api/expenses/${e.id}/receipts`, { form: new FormData() })).status, 400);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM archive_documents WHERE company_id=? AND entity_id=?', company.id, e.id)).n, 0);
});

test('deleting an expense with a receipt leaves a deletion note in the archive', opts, async () => {
  const e = await record();
  await attach(owner, e.id, pdf('deleted'));
  assert.equal((await owner.del(`/api/expenses/${e.id}`)).status, 200);
  const versions = (await owner.get(`/api/audit/archive/expense/${e.id}`)).data.data;
  assert.deepEqual(versions.map((v) => v.status), ['deleted', '']);
  await archiveIntact();
});

test('missing receipts: e-invoice, attachment and "no receipt" count as settled', opts, async () => {
  await db.run('DELETE FROM expenses WHERE company_id=?', company.id);
  const open = await record({ vendor: 'Offen', amount: 10 });
  const rent = await record({ vendor: 'Miete', no_receipt: true });
  assert.equal(rent.receipt_missing, false);
  const viaApi = await record({ vendor: 'API' });
  const form = new FormData();
  form.append('file', new Blob([pdf('api')]), 'api.pdf');
  form.append('entity', 'expense');
  form.append('entity_id', String(viaApi.id));
  assert.equal((await owner.request('POST', '/api/attachments', { form })).status, 201);
  const einvoice = await record({ vendor: 'E-Rechnung' });
  await db.run(`UPDATE expenses SET einvoice='{}'::jsonb WHERE id=?`, einvoice.id);

  let list = await missing();
  assert.deepEqual(list.data.map((x) => x.id), [open.id]);
  assert.equal(list.count, 1);
  assert.equal(list.total, 10);
  assert.equal((await owner.get(`/api/expenses/${viaApi.id}/receipts`)).data.data[0].source, 'attachment');
  assert.ok(list.data[0].id === open.id && (await db.get('SELECT updated_at FROM expenses WHERE id=?', viaApi.id)).updated_at > viaApi.updated_at, 'apps that sync see the attachment');

  await owner.put(`/api/expenses/${rent.id}`, { no_receipt: false });
  list = await missing();
  assert.equal(list.count, 2);
});

test('period lock, rights and tenants', opts, async () => {
  const e = await record({ expense_date: '2026-03-10' });
  const { id: receiptId } = (await attach(owner, e.id, pdf('march'))).data.data;
  const url = `/api/expenses/${e.id}/receipts/${receiptId}`;

  assert.equal((await viewer.get(url)).status, 200);
  assert.equal((await attach(viewer, e.id, pdf('viewer'))).status, 403);
  assert.equal((await viewer.del(url)).status, 403);
  assert.equal((await stranger.get(url)).status, 404);
  assert.equal((await attach(stranger, e.id, pdf('stranger'))).status, 404);
  assert.equal((await stranger.del(url)).status, 404);
  assert.equal((await stranger.get(`/api/expenses/${e.id}/receipts`)).status, 400);

  await db.run(`UPDATE companies SET lock_date='2026-03-31' WHERE id=?`, company.id);
  assert.equal((await attach(owner, e.id, pdf('late'))).status, 423);
  assert.equal((await owner.del(url)).status, 423);
  assert.equal((await owner.get(url)).status, 200);
});

const mail = (n, files) => require('../../src/expenseDrafts').createFromMail(
  company.id,
  { messageId: `<${n}@shop.example>`, name: 'Shop', address: 'rechnung@shop.example', subject: `Rechnung ${n}`, date: new Date('2026-10-07T10:00:00Z') },
  files.map((buffer, i) => ({ buffer, originalname: `datei-${i}.pdf` }))
);
const drafts = async (client = owner) => (await client.get('/api/expenses/drafts')).data.data;

test('draft: nothing is booked before it is taken over; then the chosen files are receipts', opts, async () => {
  const before = (await owner.get('/api/expenses')).data.count;
  assert.equal(await mail('a', [pdf('invoice'), pdf('terms')]), 'draft');
  assert.equal(await mail('a', [pdf('invoice')]), 'duplicate', 'the same mail');
  assert.equal(await mail('b', [pdf('invoice')]), 'duplicate', 'the same file in another mail');
  assert.equal((await owner.get('/api/expenses')).data.count, before);

  const [draft] = await drafts();
  assert.equal(draft.sender_name, 'Shop');
  assert.equal(draft.files.length, 2);
  assert.equal((await drafts(stranger)).length, 0);
  const fileUrl = `/api/expenses/drafts/${draft.id}/files/${draft.files[0].id}`;
  assert.ok((await owner.get(fileUrl, { raw: true })).data.equals(pdf('invoice')));
  assert.equal((await stranger.get(fileUrl)).status, 404);

  const accept = `/api/expenses/drafts/${draft.id}/accept`;
  const body = { amount: 50, expense_date: '2026-10-07', vendor: 'Shop', file_ids: [draft.files[0].id] };
  assert.equal((await stranger.post(accept, body)).status, 404);
  assert.equal((await viewer.post(accept, body)).status, 403);
  assert.equal((await owner.post(accept, { ...body, amount: '' })).status, 400);
  assert.equal((await owner.post(accept, { ...body, file_ids: [] })).status, 400);
  assert.equal((await owner.post(accept, { ...body, expense_date: '2026-02-01' })).status, 423);
  assert.equal((await drafts()).length, 1, 'a failed attempt leaves the draft as it was');

  const done = await owner.post(accept, body);
  assert.equal(done.status, 201, JSON.stringify(done.data));
  assert.equal(done.data.data.receipt_count, 1);
  assert.equal((await owner.post(accept, body)).status, 404, 'only once');
  assert.equal((await owner.get(fileUrl)).status, 404);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM expense_draft_files WHERE company_id=? AND content IS NOT NULL', company.id)).n, 0);
  await archiveIntact();
});

test('draft: dismissing deletes the files, and the same mail does not come back', opts, async () => {
  assert.equal(await mail('c', [jpeg('advert')]), 'draft');
  const [draft] = await drafts();
  assert.equal((await viewer.del(`/api/expenses/drafts/${draft.id}`)).status, 403);
  assert.equal((await stranger.del(`/api/expenses/drafts/${draft.id}`)).status, 404);
  assert.equal((await owner.del(`/api/expenses/drafts/${draft.id}`)).status, 200);
  assert.equal((await drafts()).length, 0);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM expense_draft_files WHERE company_id=? AND content IS NOT NULL', company.id)).n, 0);
  assert.equal(await mail('c', [jpeg('advert')]), 'duplicate');
  assert.equal(await mail('d', [jpeg('advert')]), 'draft', 'sent once more on purpose');
});

test('draft: the number of open drafts is limited', opts, async () => {
  const { MAX_OPEN_DRAFTS } = require('../../src/expenseDrafts');
  await db.run(`INSERT INTO expense_drafts (company_id, message_id) SELECT ?::int, 'flood-' || n FROM generate_series(1, ?::int) n`, company.id, MAX_OPEN_DRAFTS);
  await assert.rejects(mail('e', [pdf('one too many')]), { status: 409 });
  await db.run('DELETE FROM expense_drafts WHERE company_id=?', company.id);
});
