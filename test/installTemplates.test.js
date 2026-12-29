'use strict';

// Installation templates for Synology, Unraid and Coolify (deploy/): they agree with docker-compose.yml and with each
// other, start without a superuser and without open registration. install.yml starts them for real.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const files = ['deploy/synology/compose.yml', 'deploy/coolify/compose.yml', 'deploy/unraid/belegbaum.xml', 'deploy/unraid/belegbaum-db.xml'];
const unraid = (file, ...settings) =>
  spawnSync(process.execPath, [path.join(root, 'scripts/unraid-run.mjs'), '--print', path.join(root, file), ...settings], { encoding: 'utf8' });

test('templates use the published image and the database version of docker-compose.yml', () => {
  const postgres = read('docker-compose.yml').match(/postgres:[\w.-]+/)[0];
  for (const file of files) {
    const images = [...read(file).matchAll(/(?:image: |<Repository>)([^\s<]+)/g)].map((m) => m[1]);
    assert.ok(images.length, file);
    for (const image of images) {
      assert.ok(image === postgres || /^ghcr\.io\/datlippi\/belegbaum:(latest|\$\{BELEGBAUM_VERSION:-latest\})$/.test(image), `${file}: ${image}`);
    }
  }
});

test('compose templates: restricted role, setup code, closed registration, no port open to the network', () => {
  for (const file of files.slice(0, 2)) {
    const app = read(file).split(/^ {2}belegbaum:$/m)[1];
    assert.match(app, /PGUSER[=:] ?belegbaum_app/, file);
    assert.match(app, /BELEGBAUM_REGISTRATION[=:] ?closed/, file);
    assert.match(app, /BELEGBAUM_SANDBOX_ONLY(=1|: \$\{BELEGBAUM_SANDBOX_ONLY:-1\})$/m, file);
    assert.match(app, /BELEGBAUM_SETUP_CODE[=:] ?\$\{/, file);
    assert.doesNotMatch(app, /PGPASSWORD\b[=:] ?\$\{(PGPASSWORD:|SERVICE_PASSWORD_DBADMIN)/, `${file}: administrator password`);
  }
  assert.deepEqual(read(files[0]).match(/^ +- "[^"]*:3000"$/gm).map((l) => l.trim()), ['- "127.0.0.1:${BELEGBAUM_HOST_PORT:-3000}:3000"']);
  assert.doesNotMatch(read(files[1]), /^ +ports:/m);
});

test('Synology: example.env names every variable of compose.yml', () => {
  const used = new Set([...read('deploy/synology/compose.yml').matchAll(/\$\{(\w+)/g)].map((m) => m[1]));
  const named = new Set([...read('deploy/synology/example.env').matchAll(/^(\w+)=/gm)].map((m) => m[1]));
  assert.deepEqual([...named].sort(), [...used].sort());
});

test('Unraid: the templates give a complete docker run, and a missing value is reported', () => {
  const app = unraid('deploy/unraid/belegbaum.xml', 'BELEGBAUM_PUBLIC_URL=https://a.example.org', 'PGPASSWORD=p', 'BELEGBAUM_SECRET=s', 'BELEGBAUM_SETUP_CODE=c');
  assert.equal(app.status, 0, app.stderr);
  const run = JSON.parse(app.stdout);
  for (const part of ['--net=belegbaum', '3000:3000/tcp', 'PGHOST=belegbaum-db', 'PGUSER=belegbaum_app', 'BELEGBAUM_REGISTRATION=closed', 'BELEGBAUM_SANDBOX_ONLY=1', 'PGPASSWORD=p']) {
    assert.ok(run.includes(part), part);
  }
  const db = unraid('deploy/unraid/belegbaum-db.xml', 'POSTGRES_PASSWORD=a', 'PGPASSWORD_APP=p');
  assert.equal(db.status, 0, db.stderr);
  const dbRun = JSON.parse(db.stdout);
  assert.ok(dbRun.includes('--name=belegbaum-db') && !dbRun.includes('-p'), 'the database publishes no port');
  assert.match(unraid('deploy/unraid/belegbaum-db.xml', 'POSTGRES_PASSWORD=a').stderr, /PGPASSWORD_APP\) needs a value/);
});
