'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { empfaenger, mailInhalt } = require('../src/feedback');

test('empfaenger: Komma-Liste, ungültige Einträge fallen weg', () => {
  assert.deepEqual(empfaenger({ BELEGBAUM_FEEDBACK_MAIL: ' a@example.org, ,kaputt, b@example.org ' }), ['a@example.org', 'b@example.org']);
  assert.deepEqual(empfaenger({}), []);
});

test('mailInhalt: Art, Absender, Firma, Seite und Nachricht', () => {
  const { subject, text } = mailInhalt(
    { id: 7, kind: 'idee', userId: 3, page: '#/x', appVersion: '1.0', userAgent: 'UA', created_at: new Date('2026-12-09T10:00:00Z'), message: 'Hallo' },
    { email: 'u@example.org', firma: 'Muster GmbH', instanz: 'https://beta.example.org' }
  );
  assert.equal(subject, '[Belegbaum-Feedback] Idee · Muster GmbH');
  for (const teil of ['https://beta.example.org', 'u@example.org (Muster GmbH)', 'Seite: #/x', 'Nr.: 7', 'Hallo', '2026-12-09T10:00:00.000Z']) {
    assert.ok(text.includes(teil), teil);
  }
});
