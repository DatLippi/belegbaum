'use strict';

/**
 * Comparison of data counts in the update procedure (src/updateProcedure.js): pure functions, without database access.
 * An update must not lose any user, any company or any row of the core tables.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('./helpers/testDb');
const procedure = require('../src/updateProcedure');

test.after(() => db.pool.end());

const state = (counts, users = [1, 2], companies = [1]) => ({ zahlen: counts, benutzer: users, firmen: companies });

test('recordDeviations: the same or more records are in order', () => {
  const before = state({ users: 2, companies: 1, invoices: 5 });
  assert.deepEqual(procedure.recordDeviations(before, state({ users: 2, companies: 1, invoices: 5 })), []);
  assert.deepEqual(procedure.recordDeviations(before, state({ users: 3, companies: 1, invoices: 9 }, [1, 2, 3])), []);
});

test('recordDeviations: a dropped row count is named per table with its label', () => {
  const differing = procedure.recordDeviations(state({ users: 2, clients: 4, invoices: 5 }), state({ users: 2, clients: 3, invoices: 2 }));
  assert.equal(differing.length, 2);
  assert.match(differing[0], /^Clients: 4 → 3 \(1 fewer after the update\)$/);
  assert.match(differing[1], /^Invoices: 5 → 2 \(3 fewer after the update\)$/);
});

test('recordDeviations: missing users and companies are named with their ID, even with the same row count', () => {
  // same number but a different user: only the comparison of IDs sees that
  const differing = procedure.recordDeviations(state({ users: 2, companies: 1 }, [1, 2], [1]), state({ users: 2, companies: 1 }, [1, 3], [7]));
  assert.deepEqual(differing, ['Users with ID 2 no longer exist after the update', 'Companies with ID 1 no longer exist after the update']);
  // long lists are shortened
  const many = procedure.recordDeviations(state({ users: 8 }, [1, 2, 3, 4, 5, 6, 7, 8], []), state({ users: 8 }, [], []));
  assert.equal(many[0], 'Users with ID 1, 2, 3, 4, 5 … no longer exist after the update');
});

test('recordDeviations: tables that were missing before and new tables do not count', () => {
  assert.deepEqual(procedure.recordDeviations(state({ users: 1 }, [1], []), state({ users: 1, quotes: 0 }, [1], [])), []);
  // a table that is missing afterwards counts as 0
  assert.match(procedure.recordDeviations(state({ users: 1, quotes: 2 }, [1], []), state({ users: 1 }, [1], []))[0], /^Quotes: 2 → 0/);
});

test('recordCountText: users, companies, clients and invoices with the right singular and plural', () => {
  assert.equal(procedure.recordCountText(state({ users: 1, companies: 2, clients: 1, invoices: 0, quotes: 9 })), '1 user, 2 companies, 1 client, 0 invoices');
  assert.equal(procedure.recordCountText(state({ users: 3 })), '3 users');
});

test('recordDeviations: a migration can explicitly declare rows of a table; everything else still counts', () => {
  const before = state({ users: 2, clients: 4, invoices: 5 });
  const after = state({ users: 2, clients: 1, invoices: 3 });
  const differing = procedure.recordDeviations(before, after, ['clients']);
  assert.equal(differing.length, 1);
  assert.match(differing[0], /^Invoices: 5 → 3/);
  // declared users and companies: the ID check is dropped too
  assert.deepEqual(procedure.recordDeviations(state({ users: 2, companies: 1 }, [1, 2], [1]), state({ users: 1, companies: 0 }, [1], []), ['users', 'companies']), []);
});
