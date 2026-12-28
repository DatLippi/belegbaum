'use strict';

/**
 * The former German names of commands, options, npm scripts, script files and environment variables keep working:
 * running installations use them in cron jobs, .env files and instanz.env. Every old name has a test here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { db } = require('./helpers/testDb');
const { parseArguments } = require('../scripts/maintenance');
const { readEnv } = require('../src/envAliases');
const offline = require('../src/offline');
const feedback = require('../src/feedback');
const { logIp } = require('../src/http');
const { sameReason } = require('../src/updateProcedure');

const root = path.join(__dirname, '..');
const node = (args, opts = {}) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', ...opts });

test.after(() => db.pool.end());

for (const [old, current] of [
  ['pruefen', 'check'],
  ['zurueck', 'rollback'],
  ['protokoll', 'log'],
  ['siegel', 'seal'],
  ['rueckweg-vermerken', 'record-rollback'],
  ['hilfe', 'help'],
]) {
  test(`maintenance.js: the command ${old} is ${current}`, () => {
    assert.equal(parseArguments([old]).command, current);
    assert.deepEqual(parseArguments([old]), parseArguments([current]));
  });
}

test('maintenance.js: zurueck and rueckweg-vermerken take the backup as an argument', () => {
  assert.equal(parseArguments(['zurueck', 'a.tar.gz', '--ja']).file, 'a.tar.gz');
  assert.equal(parseArguments(['rueckweg-vermerken', 'a.tar.gz']).file, 'a.tar.gz');
});

for (const [old, current] of [
  ['schnell', 'fast'],
  ['immer-sichern', 'always-backup'],
  ['trotz-verbindungen', 'ignore-connections'],
  ['trotz-werkzeug', 'ignore-tools'],
  ['vergleiche', 'compare'],
  ['ja', 'yes'],
  ['verluste-ok', 'accept-losses'],
]) {
  test(`maintenance.js: the option --${old} is --${current}`, () => {
    assert.deepEqual(parseArguments(['update', `--${old}`]).opts, { [current]: true });
    assert.deepEqual(parseArguments(['update', `--${current}`]).opts, { [current]: true });
  });
}

test('maintenance.js: the option --kette-bekannt is --known-chain-fault, with the value in both notations', () => {
  const expected = { 'known-chain-fault': 'link two is known' };
  assert.deepEqual(parseArguments(['update', '--kette-bekannt', 'link two is known']).opts, expected);
  assert.deepEqual(parseArguments(['update', '--kette-bekannt=link two is known']).opts, expected);
  assert.match(String(parseArguments(['update', '--kette-bekannt']).error), /--kette-bekannt needs a value/);
});

test('maintenance.js: names of object properties are neither commands nor options', () => {
  assert.equal(parseArguments(['constructor']).command, 'constructor');
  assert.match(String(parseArguments(['update', '--constructor']).error), /Unknown option/);
  assert.equal(node(['scripts/maintenance.js', 'constructor']).status, 64);
});

test('scripts/wartung.js runs scripts/maintenance.js', () => {
  const r = node(['scripts/wartung.js', 'hilfe']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, node(['scripts/maintenance.js', 'help']).stdout);
  assert.match(r.stdout, /Belegbaum maintenance/);
});

test('npm run db:pruefen runs db:check and passes on options', () => {
  const r = spawnSync('npm', ['run', '--silent', 'db:pruefen', '--', '--no-such-option'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 64, r.stdout + r.stderr);
  assert.match(r.stderr, /Unknown option: --no-such-option/);
});

test('scripts/konto-anlegen.js runs scripts/create-account.js', () => {
  const r = node(['scripts/konto-anlegen.js']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /Usage: node scripts\/create-account\.js/);
});

test('scripts/karte-saeubern.mjs runs scripts/clean-map.mjs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-map-'));
  try {
    const map = { meta: { generatedAt: '2026-12-01T10:00:00Z', root: '/some/where', agent: 'x', repos: [] }, recent: ['work'] };
    fs.mkdirSync(path.join(dir, 'floorplan'));
    fs.writeFileSync(path.join(dir, 'floorplan', 'graph.json'), JSON.stringify(map));
    fs.writeFileSync(path.join(dir, 'floorplan', 'index.html'), `<script>window.FLOORPLAN = ${JSON.stringify(map)};</script>\n`);
    const r = node(['scripts/karte-saeubern.mjs', dir]);
    assert.equal(r.status, 0, r.stderr);
    const cleaned = JSON.parse(fs.readFileSync(path.join(dir, 'floorplan', 'graph.json'), 'utf8'));
    assert.deepEqual(cleaned, { meta: { generatedAt: '2026-12-01', root: '.', repos: [] }, recent: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const [old, current] of [
  ['BELEGBAUM_HINWEIS', 'BELEGBAUM_NOTICE'],
  ['BELEGBAUM_SPERRHINWEIS', 'BELEGBAUM_BLOCKED_TEXT'],
  ['BELEGBAUM_MAHNLAUF_MAX', 'BELEGBAUM_DUNNING_MAX'],
  ['BELEGBAUM_MAHNLAUF_SEKUNDEN', 'BELEGBAUM_DUNNING_SECONDS'],
  ['BELEGBAUM_UPDATE_BEIM_START', 'BELEGBAUM_UPDATE_ON_START'],
]) {
  test(`environment: ${old} still sets ${current}; the new name wins, an empty one does not count`, () => {
    assert.equal(readEnv(current, { [old]: '7' }), '7');
    assert.equal(readEnv(current, { [old]: '7', [current]: '' }), '7');
    assert.equal(readEnv(current, { [old]: '7', [current]: '0' }), '0');
    assert.equal(readEnv(current, {}), '');
  });
}

test('environment: the dunning budget reads the old and the new names', () => {
  const budget = (env) => {
    const code = "const s = require('./src/scheduler'); console.log(JSON.stringify(s.MAIL_BUDGET)); process.exit(0)";
    return JSON.parse(node(['-e', code], { env: { ...process.env, ...env } }).stdout);
  };
  assert.deepEqual(budget({ BELEGBAUM_MAHNLAUF_MAX: '7', BELEGBAUM_MAHNLAUF_SEKUNDEN: '9' }), { maxPerRun: 7, deadlineMs: 9000 });
  assert.deepEqual(budget({ BELEGBAUM_DUNNING_MAX: '8', BELEGBAUM_DUNNING_SECONDS: '10' }), { maxPerRun: 8, deadlineMs: 10000 });
});

test('environment: notice line and blocked text under the old names', () => {
  assert.equal(offline.notice({ BELEGBAUM_HINWEIS: 'Beta' }), 'Beta');
  assert.equal(offline.blockedText({ BELEGBAUM_SPERRHINWEIS: 'Not here' }), 'Not here');
});

test('environment: old values of BELEGBAUM_LOG_IP and BELEGBAUM_FEEDBACK', () => {
  const req = /** @type {any} */ ({ ip: '203.0.113.57', headers: {}, socket: {} });
  for (const [old, current] of [['gekuerzt', 'short'], ['voll', 'full'], ['aus', 'off'], ['VOLL', 'full']]) {
    assert.equal(logIp(req, { BELEGBAUM_LOG_IP: old }), logIp(req, { BELEGBAUM_LOG_IP: current }), old);
  }
  assert.equal(logIp(req, { BELEGBAUM_LOG_IP: 'voll' }), '203.0.113.57');
  assert.equal(logIp(req, { BELEGBAUM_LOG_IP: 'aus' }), undefined);
  assert.deepEqual(feedback.target({ BELEGBAUM_FEEDBACK: 'intern' }), feedback.target({ BELEGBAUM_FEEDBACK: 'internal' }));
  assert.deepEqual(feedback.target({ BELEGBAUM_FEEDBACK: 'aus' }), { mode: 'aus' });
  assert.deepEqual(feedback.target({ BELEGBAUM_FEEDBACK: 'off' }), { mode: 'aus' });
});

test('update log: a finding noted in German by an older version is the same finding', () => {
  const pairs = [
    ['Kette unvollständig (Protokolleinträge ohne Kettenglied)', 'Chain incomplete (log entries without a chain link)'],
    ['Lücke in der Kette (erwartet seq 3) (Glied Nr. 5)', 'Gap in the chain (expected seq 3) (link no. 5)'],
    ['Nutzdaten wurden verändert (Glied Nr. 2)', 'Payload was changed (link no. 2)'],
    ['Archiviertes PDF fehlt (invoice 7, Version 2)', 'Archived PDF is missing (invoice 7, version 2)'],
  ];
  for (const [noted, now] of pairs) assert.equal(sameReason(noted, now), true, noted);
  assert.equal(sameReason('Kette unvollständig (Protokolleinträge ohne Kettenglied)', 'Payload was changed (link no. 2)'), false);
  assert.equal(sameReason('Nutzdaten wurden verändert (Glied Nr. 2)', 'Payload was changed (link no. 3)'), false);
});
