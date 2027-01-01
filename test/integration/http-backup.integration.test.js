'use strict';

/**
 * E2E: backup & restore via the HTTP API
 * (real pg_dump/pg_restore against the test database).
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

/** Uploads an archive via /restore-upload. */
function uploadRestore(client, buf, password = PASSWORD) {
  const form = new FormData();
  form.append('file', new Blob([buf]), 'backup.tar.gz');
  form.append('password', password);
  return client.request('POST', '/api/backups/restore-upload', { form });
}

/** Unpacks a backup, lets `mutate(dir)` loose on it and packs it again. */
function repack(archive, mutate, tarArgs = ['manifest.json', 'db.dump', 'uploads']) {
  const dir = fs.mkdtempSync(path.join(app.tmpDir, 'repack-'));
  execFileSync('tar', ['-xzf', archive, '-C', dir]);
  mutate(dir);
  const out = path.join(dir, 'out.tar.gz');
  execFileSync('tar', ['-czPf', out, '-C', dir, ...tarArgs]);
  return fs.readFileSync(out);
}

test('backups are only visible to instance admins', opts, async () => {
  assert.equal((await owner.get('/api/backups')).status, 403);
  assert.equal((await owner.post('/api/backups')).status, 403);
  assert.equal((await owner.get('/api/auth/me')).data.user.instance_admin, false);
  assert.equal((await admin.get('/api/auth/me')).data.user.instance_admin, true);

  const res = await admin.get('/api/backups');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.data, []);
  assert.equal(res.data.tools.compatible, true, `pg_dump does not match the server: ${JSON.stringify(res.data.tools)}`);
});

test('create, list and download a backup', opts, async () => {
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

  // Effect of a restore: nothing has been created since → no losses; foreign names are rejected
  const impact = await admin.get(`/api/backups/${info.name}/impact`);
  assert.equal(impact.status, 200, JSON.stringify(impact.data));
  assert.deepEqual(impact.data.data.lost, { firmen: [], benutzer: [] });
  assert.equal((await admin.get('/api/backups/belegbaum-20000101-000000-manual.tar.gz/impact')).status, 404);

  const dl = await admin.get(`/api/backups/${info.name}/download`, { raw: true });
  assert.equal(dl.status, 200);
  assert.equal(dl.data[0], 0x1f);
  assert.equal(dl.data[1], 0x8b); // gzip
});

test('invalid or unknown backup names', opts, async () => {
  assert.equal((await admin.get('/api/backups/..%2F..%2Fetc%2Fpasswd/download')).status, 400);
  assert.equal((await admin.get('/api/backups/belegbaum-x.tar.gz/download')).status, 400);
  assert.equal((await admin.get('/api/backups/belegbaum-20000101-000000-manual.tar.gz/download')).status, 404);
  assert.equal((await admin.post('/api/backups/belegbaum-20000101-000000-manual.tar.gz/restore', { password: PASSWORD })).status, 404);
});

test('a restore brings back the saved state and logs it', opts, async () => {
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

  // The client created after the backup is gone, the session stays valid.
  const clients = (await admin.get('/api/clients')).data.data;
  assert.ok(!clients.some((c) => c.name === 'Nach dem Backup AG'));

  // The restore is in the GoBD chain, the chain is intact.
  const { db } = require('../helpers/testDb');
  const logged = await db.all("SELECT company_id FROM activity_log WHERE action='backup_restored' ORDER BY company_id");
  assert.equal(logged.length, 2);
  const verify = await admin.get('/api/audit/verify?deep=1');
  assert.equal(verify.data.data.ok, true);

  // The safety backup is listed and cannot be deleted; the history contains the restore.
  const list = (await admin.get('/api/backups')).data.data;
  const pre = list.find((b) => b.name === data.pre_restore_backup);
  assert.ok(pre, 'the pre-restore backup is missing from the list');
  assert.equal(pre.deletable, false);
  assert.equal((await admin.del(`/api/backups/${pre.name}`)).status, 409);
  const restores = (await admin.get('/api/backups/restores')).data.data;
  assert.equal(restores[0].ok, true);
  assert.equal(restores[0].backup, name);
  assert.equal(restores[0].pre_restore_backup, pre.name);
});

test('restore upload: a valid archive is restored', opts, async () => {
  const [{ name }] = (await admin.get('/api/backups')).data.data.filter((b) => b.kind === 'manual');
  const buf = fs.readFileSync(path.join(process.env.BELEGBAUM_BACKUP_DIR, name));
  const res = await uploadRestore(admin, buf);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.match(res.data.data.restored, /^Upload /);
  assert.equal((await uploadRestore(admin, buf, 'falsch')).status, 403);
});

test('restore upload: tampered or foreign archives are rejected', opts, async () => {
  const [{ name }] = (await admin.get('/api/backups')).data.data.filter((b) => b.kind === 'manual');
  const archive = path.join(process.env.BELEGBAUM_BACKUP_DIR, name);

  // not a tar.gz
  const junk = await uploadRestore(admin, Buffer.from('kein archiv'));
  assert.equal(junk.status, 400);

  // Symlink in uploads/
  const withLink = repack(archive, (dir) => fs.symlinkSync('/etc/passwd', path.join(dir, 'uploads', 'evil')));
  const link = await uploadRestore(admin, withLink);
  assert.equal(link.status, 400);
  assert.match(link.data.error, /Unzulässig/);

  // Path traversal (../) – with -P the path is kept in the archive
  const traversal = repack(archive, () => fs.writeFileSync(path.join(app.tmpDir, 'x.txt'), 'x'), ['manifest.json', 'db.dump', '../x.txt']);
  assert.equal((await uploadRestore(admin, traversal)).status, 400);

  // Changed dump ⇒ the checksum does not match
  const tampered = repack(archive, (dir) => fs.appendFileSync(path.join(dir, 'db.dump'), 'X'));
  const sum = await uploadRestore(admin, tampered);
  assert.equal(sum.status, 400);
  assert.match(sum.data.error, /Prüfsumme/);

  // Backup from a newer version ⇒ 409
  const newer = repack(archive, (dir) => {
    const file = path.join(dir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    m.migrations.push('9999_zukunft');
    fs.writeFileSync(file, JSON.stringify(m));
  });
  const future = await uploadRestore(admin, newer);
  assert.equal(future.status, 409);
  assert.match(future.data.error, /9999_zukunft/);

  // None of this left maintenance mode hanging
  assert.equal((await admin.get('/api/clients')).status, 200);
});

test('a restore ends one-time links and invitations that were open at the time of the backup', opts, async () => {
  const { db } = require('../helpers/testDb');
  await owner.login('owner@test.de'); // the restores before have ended the session
  const invite = await owner.post('/api/companies/users', { email: 'gast@test.de', role: 'viewer' });
  const token = invite.data.data.link.split('/invite/')[1];
  const user = await db.get("SELECT id FROM users WHERE email='owner@test.de'");
  const client = (await owner.post('/api/clients', { name: 'Portal AG', email: 'portal@test.de' })).data.data;
  const company = await db.get('SELECT company_id AS id FROM clients WHERE id=?', client.id);
  await db.run("INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, 'reset', 'offen', now() + interval '1 hour')", user.id);
  await require('../../src/portalLogin').issueToken({ companyId: company.id, clientId: client.id, purpose: 'invite' });
  await admin.login(ADMIN_EMAIL);
  const { name } = (await admin.post('/api/backups')).data.data;
  assert.equal((await owner.del(`/api/companies/invites/${invite.data.data.id}`)).status, 200);

  assert.equal((await admin.post(`/api/backups/${name}/restore`, { password: PASSWORD })).status, 200);
  assert.equal((await app.client().post('/api/auth/invite/preview', { token })).status, 404, 'revoked after the backup');
  for (const table of ['user_tokens', 'portal_login_tokens']) {
    const rows = await db.all(`SELECT used_at FROM ${table}`);
    assert.ok(rows.length && rows.every((r) => r.used_at), table);
  }
});

test('commands for psql hidden in a dump are not carried out', opts, async () => {
  const { db } = require('../helpers/testDb');
  const marker = path.join(app.tmpDir, 'psql-marker');
  const command = `1;\n\\! touch ${marker}\n--`;
  // The definition of a view stands unencrypted in the dump and comes out as SQL; its text is replaced in the same length
  const placeholder = `'${'Q'.repeat(command.length - 2)}'::text`;
  await db.run(`CREATE VIEW planted AS SELECT ${placeholder} AS x`);
  await admin.login(ADMIN_EMAIL);
  const { name } = (await admin.post('/api/backups')).data.data;
  await db.run('DROP VIEW planted');
  const evil = repack(path.join(process.env.BELEGBAUM_BACKUP_DIR, name), (dir) => {
    const file = path.join(dir, 'db.dump');
    const text = fs.readFileSync(file).toString('latin1');
    const quoted = `'${'Q'.repeat(command.length - 2)}'`;
    assert.ok(text.includes(quoted), 'the text of the view is in the dump');
    const changed = Buffer.from(text.replaceAll(quoted, command), 'latin1');
    fs.writeFileSync(file, changed);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    manifest.db_sha256 = require('crypto').createHash('sha256').update(changed).digest('hex');
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  });
  const res = await uploadRestore(admin, evil);
  assert.equal(fs.existsSync(marker), false, 'no command was run on the server');
  assert.equal(res.status, 500, JSON.stringify(res.data));
  assert.equal((await admin.get('/api/clients')).status, 200, 'the previous state is still there');
});

test('manual backups can be deleted', opts, async () => {
  const created = (await admin.post('/api/backups')).data.data;
  assert.equal((await admin.del(`/api/backups/${created.name}`)).status, 200);
  assert.ok(!(await admin.get('/api/backups')).data.data.some((b) => b.name === created.name));
});
