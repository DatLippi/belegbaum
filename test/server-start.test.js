'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const server = path.join(__dirname, '..', 'src', 'server.js');

for (const [name, secret] of [
  ['fehlend', ''],
  ['Demo-Wert', 'belegbaum-dev-secret-change-me'],
  ['Compose-Default', 'bitte-aendern'],
  ['zu kurz', '123456789'],
]) {
  test(`Produktionsstart verweigert BELEGBAUM_SECRET: ${name}`, () => {
    // Kein Datenbankzugriff: der Prozess muss vor db.init() mit Status 1 abbrechen.
    const result = spawnSync(process.execPath, [server], {
      env: { ...process.env, NODE_ENV: 'production', BELEGBAUM_SECRET: secret, PGHOST: '127.0.0.2' },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /BELEGBAUM_SECRET/);
    assert.doesNotMatch(result.stderr, /Start fehlgeschlagen: connect|PostgreSQL-Pool-Fehler/);
  });
}
