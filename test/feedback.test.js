'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { target, recipients, mailContent } = require('../src/feedback');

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

test('target: the operator can name who reads the feedback', () => {
  assert.deepEqual(target({}), { mode: 'intern' });
  assert.deepEqual(target({ BELEGBAUM_FEEDBACK_NAME: '  Muster\n GmbH ' }), { mode: 'intern', recipient: 'Muster GmbH' });
  assert.equal(target({ BELEGBAUM_FEEDBACK_NAME: 'x'.repeat(200) }).recipient.length, 80);
  assert.deepEqual(target({ BELEGBAUM_FEEDBACK: 'off', BELEGBAUM_FEEDBACK_NAME: 'Muster' }), { mode: 'aus' });
});

const load = (file) => import(pathToFileURL(path.join(__dirname, '..', 'public/js', file)).href);

test('the dialog names the reader: the name set, or whoever runs the installation', async () => {
  const { recipientText } = await load('feedbackTarget.js');
  const { at, initAdminI18n } = await load('i18n/admin.js');
  await load('i18n/locales/instance.js');
  const say = (...args) => at(...recipientText(...args));
  for (const locale of ['de', 'en']) {
    initAdminI18n(locale);
    assert.match(say({ recipient: 'Muster GmbH' }, 'a.example.org'), /Muster GmbH/);
    assert.match(say({}, 'a.example.org'), /a\.example\.org/);
  }
  initAdminI18n('de');
});

test('the link to the project carries nothing from the installation, not even its address', async () => {
  const { PROJECT_ISSUES_URL } = await load('feedbackTarget.js');
  const url = new URL(PROJECT_ISSUES_URL);
  assert.equal(url.origin + url.pathname, 'https://github.com/DatLippi/belegbaum/issues/new/choose');
  assert.equal(url.search + url.hash, '');
  const dialog = fs.readFileSync(path.join(__dirname, '..', 'public/js/instance.js'), 'utf8');
  assert.match(dialog, /<a href="\$\{PROJECT_ISSUES_URL\}" target="_blank" rel="noopener noreferrer">/);
});
