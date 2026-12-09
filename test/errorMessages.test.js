'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EN, translateError, errorLocale, localizeErrors } = require('../src/errorMessages');
const { scanMessages } = require('./helpers/errorScan');

const placeholders = (s) => [...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort().join(',');

test('Katalog: jede Fehlermeldung im Quellcode hat eine englische Übersetzung', () => {
  const missing = [...scanMessages()].filter(([de]) => !Object.prototype.hasOwnProperty.call(EN, de)).map(([de, where]) => `${where[0]}: ${de}`);
  assert.deepEqual(missing, [], `Fehlende Übersetzungen in src/errorMessages.js:\n${missing.join('\n')}`);
});

test('Katalog: gleiche Platzhalter in Deutsch und Englisch, keine leeren Übersetzungen', () => {
  for (const [de, en] of Object.entries(EN)) {
    assert.ok(en && en.trim(), `leer: ${de}`);
    assert.equal(placeholders(en), placeholders(de), `Platzhalter: ${de}`);
  }
});

test('translateError: exakt, mit Werten, eingesetzte Begriffe, Präfix, unbekannt bleibt Deutsch', () => {
  assert.equal(translateError('Rechnung nicht gefunden', 'en'), 'Invoice not found');
  assert.equal(translateError('Rechnung nicht gefunden', 'de'), 'Rechnung nicht gefunden');
  assert.equal(translateError('Kunde „Müller & Söhne“ nicht gefunden', 'en'), 'Client “Müller & Söhne” not found');
  assert.equal(translateError('Keine Berechtigung: Schreibrecht für „Rechnungen“ erforderlich.', 'en'), 'Not permitted: write access for “Invoices” required.');
  assert.equal(translateError('Kunde nicht gefunden.', 'en'), 'Client not found.', 'assertOwned: {0} nicht gefunden.');
  assert.equal(translateError('Menge „x“ ist keine gültige Zahl', 'en'), 'Quantity “x” is not a valid number');
  assert.equal(translateError('Rechnung „RE-1“ ist ein Entwurf – Zahlungen nur auf versendete Rechnungen', 'en'), 'Invoice “RE-1” is a draft – payments only on sent invoices');
  assert.equal(
    translateError('Filter 2: Operator „enthält“ ist für das Feld „Brutto“ nicht erlaubt.', 'en'),
    'Filter 2: operator “contains” is not allowed for the field “Gross”.'
  );
  assert.equal(translateError('Stripe: card_declined', 'en'), 'Stripe: card_declined');
  assert.equal(
    translateError('Ziel 10.0.0.1 verweist auf eine interne Adresse und ist gesperrt. Für bewusst interne Ziele BELEGBAUM_OUTBOUND_ALLOW setzen.', 'en'),
    'Target 10.0.0.1 points to an internal address and is blocked. For intentionally internal targets set BELEGBAUM_OUTBOUND_ALLOW.'
  );
  assert.equal(translateError('Etwas völlig Neues', 'en'), 'Etwas völlig Neues');
  assert.equal(translateError(undefined, 'en'), undefined);
});

test('errorLocale: Header vor Portal-Firma vor Benutzer, sonst Deutsch', () => {
  assert.equal(errorLocale({ headers: { 'x-ui-locale': 'en' }, user: { locale: 'de' } }), 'en');
  assert.equal(errorLocale({ headers: { 'x-ui-locale': 'xx' }, user: { locale: 'en' } }), 'en');
  assert.equal(errorLocale({ headers: {}, portalCompany: { locale: 'en' } }), 'en');
  assert.equal(errorLocale({ headers: {} }), 'de');
});

test('localizeErrors: übersetzt error und Zeilenmeldungen, lässt Arrays und Deutsch unverändert', () => {
  const run = (req, body) => {
    let sent;
    const res = { json: (b) => (sent = b) };
    localizeErrors(req, res, () => {});
    res.json(body);
    return sent;
  };
  const en = { headers: { 'x-ui-locale': 'en' } };
  assert.deepEqual(run(en, { error: 'Nicht angemeldet' }), { error: 'Not signed in' });
  const imp = run(en, { data: { created: 0, errors: [{ row: 1, message: 'Betrag fehlt' }], warnings: [], items: [{ id: 1, error: 'Kunde fehlt' }] } });
  assert.equal(imp.data.errors[0].message, 'Amount missing');
  assert.equal(imp.data.items[0].error, 'Client missing');
  const list = [{ error: 'Nicht angemeldet' }];
  assert.equal(run(en, list), list, 'Arrays unverändert');
  const de = { headers: {} };
  const body = { error: 'Nicht angemeldet' };
  assert.equal(run(de, body), body, 'Deutsch: gleiche Antwort');
});

test('translateError: lange Werte ohne Backtracking (ReDoS)', () => {
  const long = `Filter 2: Operator „${'„ist für das Feld „'.repeat(20000)}x`;
  const t = Date.now();
  translateError(long, 'en');
  for (let i = 0; i < 1000; i++) translateError(`Unbekannt ${'a: '.repeat(200)}${i}`, 'en');
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  assert.equal(translateError('Kunde „A: B“ nicht gefunden', 'en'), 'Client “A: B” not found');
});
