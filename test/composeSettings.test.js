'use strict';

// docker-compose.yml passes settings on one by one. A setting of .env.example without a line there never reaches the
// application, and nobody notices: that is how "forgot password" stayed off for everyone who installed with Docker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

/** Settings that the container must not take from .env, each with its reason. */
const LEFT_OUT = {
  NODE_ENV: 'the image sets production; an empty value would switch off the protection',
  BELEGBAUM_BIND: 'used for the published port',
  BELEGBAUM_HOST_PORT: 'used for the published port',
  BELEGBAUM_UPLOAD_DIR: 'fixed in the volume; another folder would be lost with the container',
  BELEGBAUM_BACKUP_DIR: 'fixed in the volume; another folder would be lost with the container',
  BELEGBAUM_BUILD: 'build argument; an empty value would hide the one in the image',
  BELEGBAUM_PG_DUMP: 'the image contains the tools and picks the version itself',
  BELEGBAUM_PG_RESTORE: 'the image contains the tools and picks the version itself',
  BELEGBAUM_TEST_DB_NAME: 'only for tests',
  BELEGBAUM_ADMIN_PSQL: 'only for tests',
};

const named = new Set([...read('.env.example').matchAll(/^(?:# ?)?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
const app = read('docker-compose.yml').split(/^ {2}belegbaum:$/m)[1].split(/^ {4}volumes:$/m)[0];
const lines = [...app.matchAll(/^ {6}- ([A-Z][A-Z0-9_]+)=(.*)$/gm)].map((m) => ({ name: m[1], value: m[2] }));
const passed = new Set(lines.map((l) => l.name));

test('docker-compose.yml passes on every setting of .env.example or the exception has a reason', () => {
  assert.ok(named.size > 50, 'settings found');
  assert.deepEqual([...named].filter((n) => !passed.has(n) && !LEFT_OUT[n]), []);
  assert.deepEqual(Object.keys(LEFT_OUT).filter((n) => passed.has(n) || !named.has(n)), [], 'exceptions that no longer apply');
});

test('docker-compose.yml: each setting is passed on once, under its own name', () => {
  assert.equal(passed.size, lines.length, 'no duplicates');
  const fixed = { PGHOST: 'db', PGPORT: '5432', PORT: '3000' };
  for (const { name, value } of lines) {
    if (fixed[name]) assert.equal(value, fixed[name]);
    else assert.ok(value.startsWith(`\${${name}:`), `${name}=${value}`);
  }
});
