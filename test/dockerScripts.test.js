'use strict';

// Compose role of the application: scripts/docker-db-init.sh creates the restricted role only with valid input,
// scripts/docker-start.sh then connects the application as this role. psql and the application are dummies here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const initScript = path.join(root, 'scripts', 'docker-db-init.sh');
const startScript = path.join(root, 'scripts', 'docker-start.sh');
const roleSql = path.join(root, 'scripts', 'db-app-role.sql');

function runInit(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-init-'));
  const log = path.join(dir, 'psql.log');
  // Dummy: records arguments and stdin, so that the test sees whether and with what psql was called
  fs.writeFileSync(path.join(dir, 'psql'), `#!/bin/sh\n{ echo "ARGS $*"; cat; } > "${log}"\n`, { mode: 0o755 });
  const result = spawnSync('sh', [initScript], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      POSTGRES_USER: 'belegbaum',
      POSTGRES_DB: 'belegbaum',
      BELEGBAUM_APP_ROLE_SQL: roleSql,
      ...env,
    },
    encoding: 'utf8',
  });
  const called = fs.existsSync(log);
  const psql = called ? fs.readFileSync(log, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, called, psql };
}

test('docker-db-init: ohne PGPASSWORD_APP bleibt die Datenbank unberührt', () => {
  const r = runInit({ PGPASSWORD_APP: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.called, false);
  assert.match(r.stdout, /superuser/);
});

for (const rolle of ['Belegbaum', '1rolle', 'a;drop', 'a b', 'rolle-x', "a'b"]) {
  test(`docker-db-init: ungültige Rolle „${rolle}“ bricht ab, bevor psql läuft`, () => {
    const r = runInit({ PGPASSWORD_APP: 'abc123', PGUSER_APP: rolle });
    assert.equal(r.status, 1);
    assert.equal(r.called, false);
    assert.match(r.stderr, /PGUSER_APP/);
  });
}

for (const pw of ["ab'c", 'a b', 'a\\b', 'a;b', 'x\ny']) {
  test(`docker-db-init: Passwort mit Sonderzeichen ${JSON.stringify(pw)} bricht ab, bevor psql läuft`, () => {
    const r = runInit({ PGPASSWORD_APP: pw });
    assert.equal(r.status, 1);
    assert.equal(r.called, false);
    assert.match(r.stderr, /PGPASSWORD_APP/);
  });
}

test('docker-db-init: gültige Eingaben gehen über stdin an psql, das Passwort nie als Argument', () => {
  const r = runInit({ PGPASSWORD_APP: 'Abc123def', PGUSER_APP: 'bb_app2' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.called, true);
  const [args, ...stdin] = r.psql.split('\n');
  assert.match(args, /ON_ERROR_STOP=1/);
  assert.doesNotMatch(args, /Abc123def/);
  assert.equal(stdin[0], '\\set app_role bb_app2');
  assert.equal(stdin[1], '\\set app_password Abc123def');
  assert.ok(stdin.join('\n').includes(fs.readFileSync(roleSql, 'utf8').trim()));
});

test('docker-db-init: Standardrolle belegbaum_app', () => {
  const r = runInit({ PGPASSWORD_APP: 'abc123' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.psql, /^\\set app_role belegbaum_app$/m);
});

function runStart(env) {
  // Not as root: the script calls the command directly, here `env`, and the test reads the environment
  const r = spawnSync('sh', [startScript, 'env'], {
    env: { PATH: process.env.PATH, BELEGBAUM_DATA_DIR: os.tmpdir(), ...env },
    encoding: 'utf8',
  });
  const vars = Object.fromEntries(r.stdout.split('\n').filter(Boolean).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]));
  return { ...r, vars };
}

test('docker-start: mit PGPASSWORD_APP verbindet sich die Anwendung als eingeschränkte Rolle', { skip: process.getuid?.() === 0 }, () => {
  const r = runStart({ PGUSER: 'belegbaum', PGPASSWORD: 'verwalter', PGPASSWORD_APP: 'apppw' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.vars.PGUSER, 'belegbaum_app');
  assert.equal(r.vars.PGPASSWORD, 'apppw');
  assert.equal('PGPASSWORD_APP' in r.vars, false);
});

test('docker-start: eigener PGUSER_APP wird übernommen', { skip: process.getuid?.() === 0 }, () => {
  const r = runStart({ PGUSER: 'belegbaum', PGPASSWORD: 'verwalter', PGPASSWORD_APP: 'apppw', PGUSER_APP: 'bb_app2' });
  assert.equal(r.vars.PGUSER, 'bb_app2');
});

test('docker-start: ohne PGPASSWORD_APP bleibt die Verwalter-Verbindung', { skip: process.getuid?.() === 0 }, () => {
  const r = runStart({ PGUSER: 'belegbaum', PGPASSWORD: 'verwalter', PGPASSWORD_APP: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.vars.PGUSER, 'belegbaum');
  assert.equal(r.vars.PGPASSWORD, 'verwalter');
  assert.equal('PGPASSWORD_APP' in r.vars, false);
});

test('belegbaum-host knows the commands that the maintenance output names', () => {
  const host = fs.readFileSync(path.join(root, 'deploy', 'belegbaum-host'), 'utf8');
  const known = [...host.matchAll(/^ {2}([a-z|-]+)\) /gm)].flatMap((m) => m[1].split('|'));
  const files = ['scripts/maintenance.js', 'scripts/create-account.js', 'src/updateProcedure.js', 'src/feedback.js'];
  const named = files.flatMap((f) => [...fs.readFileSync(path.join(root, f), 'utf8').matchAll(/belegbaum-host ([a-z-]+)/g)].map((m) => m[1]));
  assert.ok(named.includes('rollback'));
  for (const command of new Set(named)) assert.ok(known.includes(command), `belegbaum-host ${command}`);
});
