'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const maintenance = require('../src/maintenance');

function fakeReqRes(path) {
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  });
  return { req: { path }, res };
}

function pass(path) {
  const { req, res } = fakeReqRes(path);
  let nexted = false;
  maintenance.middleware()(req, res, () => (nexted = true));
  return { res, nexted };
}

test('maintenance: inaktiv ⇒ Requests laufen durch und werden gezählt', () => {
  maintenance.leave();
  const { res, nexted } = pass('/invoices');
  assert.equal(nexted, true);
  assert.equal(maintenance.status().inflight, 1);
  res.emit('finish');
  res.emit('close'); // doppeltes Ende zählt nur einmal
  assert.equal(maintenance.status().inflight, 0);
});

test('maintenance: aktiv ⇒ 503, Health/Metriken bleiben erreichbar, Ready meldet Wartung', () => {
  maintenance.enter('restore');
  try {
    const blocked = pass('/invoices');
    assert.equal(blocked.nexted, false);
    assert.equal(blocked.res.statusCode, 503);
    assert.equal(blocked.res.body.maintenance, true);
    assert.equal(blocked.res.headers['Retry-After'], '30');

    const ready = pass('/ready');
    assert.equal(ready.res.statusCode, 503);
    assert.equal(ready.res.body.status, 'maintenance');

    const health = pass('/health');
    assert.equal(health.nexted, true);
    health.res.emit('finish');
    const metrics = pass('/metrics');
    assert.equal(metrics.nexted, true);
    metrics.res.emit('finish');
    assert.equal(maintenance.status().reason, 'restore');
  } finally {
    maintenance.leave();
  }
  assert.equal(maintenance.active(), false);
});

test('maintenance: waitForIdle wartet auf laufende Requests (eigener ausgenommen)', async () => {
  maintenance.leave();
  const self = pass('/backups/x/restore');
  const other = pass('/invoices');
  setTimeout(() => other.res.emit('finish'), 30);
  assert.equal(await maintenance.waitForIdle({ exclude: 1, timeoutMs: 1000, pollMs: 5 }), true);
  const stuck = pass('/clients');
  assert.equal(await maintenance.waitForIdle({ exclude: 1, timeoutMs: 30, pollMs: 5 }), false);
  stuck.res.emit('finish');
  self.res.emit('finish');
  assert.equal(maintenance.status().inflight, 0);
});
