'use strict';

/**
 * E2E: Datensicherung & Wiederherstellung über die HTTP-API
 * (echter pg_dump/pg_restore gegen die Test-Datenbank).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startApp, seedUser, ADMIN_EMAIL, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let admin;
let owner;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: ADMIN_EMAIL, companyName: 'Admin GmbH' });
  await seedUser({ email: 'owner@test.de', companyName: 'Andere GmbH' });
  admin = app.client();
  await admin.login(ADMIN_EMAIL);
  owner = app.client();
  await owner.login('owner@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

/** Lädt ein Archiv über /restore-upload hoch. */
function uploadRestore(client, buf, password = PASSWORD) {
  const form = new FormData();
  form.append('file', new Blob([buf]), 'backup.tar.gz');
  form.append('password', password);
  return client.request('POST', '/api/backups/restore-upload', { form });
}

/** Entpackt ein Backup, lässt `mutate(dir)` darauf los und packt es neu. */
function repack(archive, mutate, tarArgs = ['manifest.json', 'db.dump', 'uploads']) {
  const dir = fs.mkdtempSync(path.join(app.tmpDir, 'repack-'));
  execFileSync('tar', ['-xzf', archive, '-C', dir]);
  mutate(dir);
  const out = path.join(dir, 'out.tar.gz');
  execFileSync('tar', ['-czPf', out, '-C', dir, ...tarArgs]);
  return fs.readFileSync(out);
}

test('Backups sind nur für Instanz-Admins sichtbar', opts, async () => {
  assert.equal((await owner.get('/api/backups')).status, 403);
  assert.equal((await owner.post('/api/backups')).status, 403);
  assert.equal((await owner.get('/api/auth/me')).data.user.instance_admin, false);
  assert.equal((await admin.get('/api/auth/me')).data.user.instance_admin, true);

  const res = await admin.get('/api/backups');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.data, []);
  assert.equal(res.data.tools.compatible, true, `pg_dump passt nicht zum Server: ${JSON.stringify(res.data.tools)}`);
});

test('Backup erstellen, auflisten und herunterladen', opts, async () => {
  const created = await admin.post('/api/backups');
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const info = created.data.data;
  assert.match(info.name, /^belegbaum-\d{8}-\d{6}-manual\.tar\.gz$/);
  assert.equal(info.companies_count, 2);
  assert.ok(info.migrations.includes('0001_baseline'));
  assert.match(info.db_sha256, /^[0-9a-f]{64}$/);

  const list = (await admin.get('/api/backups')).data.data;
  assert.equal(list.length, 1);
  assert.equal(list[0].name, info.name);
  assert.equal(list[0].deletable, true);

  // Auswirkung eines Zurückspielens: nichts ist seitdem entstanden → keine Verluste; fremde Namen werden abgewiesen
  const impact = await admin.get(`/api/backups/${info.name}/impact`);
  assert.equal(impact.status, 200, JSON.stringify(impact.data));
  assert.deepEqual(impact.data.data.lost, { firmen: [], benutzer: [] });
  assert.equal((await admin.get('/api/backups/belegbaum-20000101-000000-manual.tar.gz/impact')).status, 404);

  const dl = await admin.get(`/api/backups/${info.name}/download`, { raw: true });
  assert.equal(dl.status, 200);
  assert.equal(dl.data[0], 0x1f);
  assert.equal(dl.data[1], 0x8b); // gzip
});

test('Ungültige oder unbekannte Backup-Namen', opts, async () => {
  assert.equal((await admin.get('/api/backups/..%2F..%2Fetc%2Fpasswd/download')).status, 400);
  assert.equal((await admin.get('/api/backups/belegbaum-x.tar.gz/download')).status, 400);
  assert.equal((await admin.get('/api/backups/belegbaum-20000101-000000-manual.tar.gz/download')).status, 404);
  assert.equal((await admin.post('/api/backups/belegbaum-20000101-000000-manual.tar.gz/restore', { password: PASSWORD })).status, 404);
});

test('Restore stellt den gesicherten Stand wieder her und protokolliert ihn', opts, async () => {
  const [{ name }] = (await admin.get('/api/backups')).data.data;
  const client = await admin.post('/api/clients', { name: 'Nach dem Backup AG' });
  assert.ok(client.status < 300, JSON.stringify(client.data));

  const wrong = await admin.post(`/api/backups/${name}/restore`, { password: 'falsch' });
  assert.equal(wrong.status, 403);
  assert.equal((await owner.post(`/api/backups/${name}/restore`, { password: PASSWORD })).status, 403);

  const res = await admin.post(`/api/backups/${name}/restore`, { password: PASSWORD });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const data = res.data.data;
  assert.equal(data.restored, name);
  assert.equal(data.relogin, true);
  assert.equal(data.verify.length, 2);
  assert.ok(data.verify.every((v) => v.ok), JSON.stringify(data.verify));
  assert.match(data.pre_restore_backup, /-pre-restore\.tar\.gz$/);

  // Der nach dem Backup angelegte Kunde ist weg, die Sitzung bleibt gültig.
  const clients = (await admin.get('/api/clients')).data.data;
  assert.ok(!clients.some((c) => c.name === 'Nach dem Backup AG'));

  // Restore steht in der GoBD-Kette, die Kette ist intakt.
  const { db } = require('../helpers/testDb');
  const logged = await db.all("SELECT company_id FROM activity_log WHERE action='backup_restored' ORDER BY company_id");
  assert.equal(logged.length, 2);
  const verify = await admin.get('/api/audit/verify?deep=1');
  assert.equal(verify.data.data.ok, true);

  // Sicherheits-Backup ist gelistet und nicht löschbar; Verlauf enthält den Restore.
  const list = (await admin.get('/api/backups')).data.data;
  const pre = list.find((b) => b.name === data.pre_restore_backup);
  assert.ok(pre, 'Pre-Restore-Backup fehlt in der Liste');
  assert.equal(pre.deletable, false);
  assert.equal((await admin.del(`/api/backups/${pre.name}`)).status, 409);
  const restores = (await admin.get('/api/backups/restores')).data.data;
  assert.equal(restores[0].ok, true);
  assert.equal(restores[0].backup, name);
  assert.equal(restores[0].pre_restore_backup, pre.name);
});

test('Restore-Upload: gültiges Archiv wird eingespielt', opts, async () => {
  const [{ name }] = (await admin.get('/api/backups')).data.data.filter((b) => b.kind === 'manual');
  const buf = fs.readFileSync(path.join(process.env.BELEGBAUM_BACKUP_DIR, name));
  const res = await uploadRestore(admin, buf);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.match(res.data.data.restored, /^Upload /);
  assert.equal((await uploadRestore(admin, buf, 'falsch')).status, 403);
});

test('Restore-Upload: manipulierte oder fremde Archive werden abgewiesen', opts, async () => {
  const [{ name }] = (await admin.get('/api/backups')).data.data.filter((b) => b.kind === 'manual');
  const archive = path.join(process.env.BELEGBAUM_BACKUP_DIR, name);

  // Kein tar.gz
  const junk = await uploadRestore(admin, Buffer.from('kein archiv'));
  assert.equal(junk.status, 400);

  // Symlink in uploads/
  const withLink = repack(archive, (dir) => fs.symlinkSync('/etc/passwd', path.join(dir, 'uploads', 'evil')));
  const link = await uploadRestore(admin, withLink);
  assert.equal(link.status, 400);
  assert.match(link.data.error, /Unzulässig/);

  // Pfad-Traversal (../) – mit -P bleibt der Pfad im Archiv erhalten
  const traversal = repack(archive, () => fs.writeFileSync(path.join(app.tmpDir, 'x.txt'), 'x'), ['manifest.json', 'db.dump', '../x.txt']);
  assert.equal((await uploadRestore(admin, traversal)).status, 400);

  // Veränderter Dump ⇒ Prüfsumme stimmt nicht
  const tampered = repack(archive, (dir) => fs.appendFileSync(path.join(dir, 'db.dump'), 'X'));
  const sum = await uploadRestore(admin, tampered);
  assert.equal(sum.status, 400);
  assert.match(sum.data.error, /Prüfsumme/);

  // Backup aus einer neueren Version ⇒ 409
  const newer = repack(archive, (dir) => {
    const file = path.join(dir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    m.migrations.push('9999_zukunft');
    fs.writeFileSync(file, JSON.stringify(m));
  });
  const future = await uploadRestore(admin, newer);
  assert.equal(future.status, 409);
  assert.match(future.data.error, /9999_zukunft/);

  // Nichts davon hat den Wartungsmodus hängen lassen
  assert.equal((await admin.get('/api/clients')).status, 200);
});

test('Manuelle Backups sind löschbar', opts, async () => {
  const created = (await admin.post('/api/backups')).data.data;
  assert.equal((await admin.del(`/api/backups/${created.name}`)).status, 200);
  assert.ok(!(await admin.get('/api/backups')).data.data.some((b) => b.name === created.name));
});
