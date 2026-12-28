'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recipients, mailContent } = require('../src/feedback');

test('recipients: comma-separated list, invalid entries are dropped', () => {
  assert.deepEqual(recipients({ BELEGBAUM_FEEDBACK_MAIL: ' a@example.org, ,kaputt, b@example.org ' }), ['a@example.org', 'b@example.org']);
  assert.deepEqual(recipients({}), []);
});

test('mailContent: kind, sender, company, page and message', () => {
  const { subject, text } = mailContent(
    { id: 7, kind: 'idee', userId: 3, page: '#/x', appVersion: '1.0', userAgent: 'UA', created_at: new Date('2026-12-09T10:00:00Z'), message: 'Hallo' },
    { email: 'u@example.org', company: 'Muster GmbH', instance: 'https://beta.example.org' }
  );
  assert.equal(subject, '[Belegbaum feedback] Idea · Muster GmbH');
  for (const part of ['https://beta.example.org', 'u@example.org (Muster GmbH)', 'Page: #/x', 'No.: 7', 'Hallo', '2026-12-09T10:00:00.000Z']) {
    assert.ok(text.includes(part), part);
  }
});
