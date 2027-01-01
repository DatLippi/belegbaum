'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { translateError, errorLocale, localizeErrors } = require('../src/errorMessages');
const { MESSAGES, ENGLISH } = require('../src/locales/errors.de');
const { scanMessages, allTexts } = require('./helpers/errorScan');

const placeholders = (s) => [...s.matchAll(/\{(\d+)[tdn]?\}/g)].map((m) => m[1]).sort().join(',');

/** Texts that the scan finds but users of the interface never see as a message: file → why. */
const NOT_IN_CATALOGUE = {
  'src/exports.js': { texts: [/^Steuer/], why: 'official tax notes in the XRechnung' },
  'src/backup.js': { texts: ['too large'], why: 'caught inside the module' },
  'src/integrations/index.js': { texts: ['Gateway needs an id'], why: 'programming error of a payment plugin' },
  'src/integrations/paypal.js': { texts: ['PayPal: {0}'], why: 'status code of the provider' },
  'src/integrations/stripe.js': { texts: ['Stripe: HTTP {0}'], why: 'status code of the provider' },
  'src/demoMode.js': { texts: [/^BELEGBAUM_DEMO_MODE makes /, /^The sample data of the demo /], why: 'operator, at start' },
  'src/migrations.js': { texts: [/^Invalid migration/], why: 'operator, at start' },
  'src/ownership.js': { texts: [/^Unknown reference type/], why: 'programming error' },
  'src/portalAuth.js': { texts: ['wrong scope', 'no portal access', 'session revoked', 'session signed out'], why: 'caught, the answer is 401' },
  'src/portalLogin.js': { texts: [/^Unknown token purpose/], why: 'programming error' },
  'src/push.js': { texts: [/^Push: /], why: 'error log of the operator' },
  'src/utils.js': { texts: [/^BELEGBAUM_SECRET is /], why: 'operator, at start' },
  'src/routes/portal.js': { texts: [/^Angebot /], why: 'entry of the hash chain' },
  'src/routes/public.js': { texts: [/^Angebot /], why: 'entry of the hash chain' },
  'src/routes/quotes.js': { texts: [/^Angebot /], why: 'entry of the hash chain' },
};
const exempt = (text, where) => {
  const entry = NOT_IN_CATALOGUE[where.split(':')[0]];
  return !!entry && entry.texts.some((t) => (t instanceof RegExp ? t.test(text) : t === text));
};

test('catalogue: every message in the source code has a German text', () => {
  const missing = [...scanMessages()]
    .filter(([en, where]) => !Object.hasOwn(MESSAGES, en) && !where.every((w) => exempt(en, w)))
    .map(([en, where]) => `${where[0]}: ${en}`);
  assert.deepEqual(missing, [], `Missing in src/locales/errors.de.js:\n${missing.join('\n')}`);
});

test('catalogue: no entries that the source code does not use', () => {
  const used = allTexts();
  assert.deepEqual(Object.keys(MESSAGES).filter((en) => !used.has(en)), []);
  assert.deepEqual(Object.keys(ENGLISH).filter((en) => !Object.hasOwn(MESSAGES, en)), []);
});

test('catalogue: same placeholders in English and German, no empty texts', () => {
  for (const [en, de] of Object.entries(MESSAGES)) {
    assert.ok(de && de.trim(), `empty: ${en}`);
    assert.equal(placeholders(de), placeholders(en), `placeholders: ${en}`);
  }
});

test('translateError: exact, with values, inserted terms, prefix; unknown messages stay', () => {
  assert.equal(translateError('Invoice not found', 'de'), 'Rechnung nicht gefunden');
  assert.equal(translateError('Invoice not found'), 'Rechnung nicht gefunden', 'German is the default');
  assert.equal(translateError('Invoice not found', 'en'), 'Invoice not found');
  assert.equal(translateError('Client “Müller & Söhne” not found', 'de'), 'Kunde „Müller & Söhne“ nicht gefunden');
  assert.equal(translateError('Not permitted: write access for “Invoices” required.', 'de'), 'Keine Berechtigung: Schreibrecht für „Rechnungen“ erforderlich.');
  assert.equal(translateError('Client not found.', 'de'), 'Kunde nicht gefunden.', 'assertOwned: {0} not found.');
  assert.equal(translateError('Quantity “x” is not a valid number', 'de'), 'Menge „x“ ist keine gültige Zahl');
  assert.equal(translateError('Invoice “RE-1” is a draft – payments only on sent invoices', 'de'), 'Rechnung „RE-1“ ist ein Entwurf – Zahlungen nur auf versendete Rechnungen');
  assert.equal(
    translateError('Filter 2: operator “contains” is not allowed for the field “Gross”.', 'de'),
    'Filter 2: Operator „enthält“ ist für das Feld „Brutto“ nicht erlaubt.'
  );
  assert.equal(translateError('Stripe: card_declined', 'de'), 'Stripe: card_declined');
  assert.equal(
    translateError('Target 10.0.0.1 points to an internal address and is blocked. For intentionally internal targets set BELEGBAUM_OUTBOUND_ALLOW.', 'de'),
    'Ziel 10.0.0.1 verweist auf eine interne Adresse und ist gesperrt. Für bewusst interne Ziele BELEGBAUM_OUTBOUND_ALLOW setzen.'
  );
  assert.equal(
    translateError('Not a complete e-invoice – missing: invoice number, currency.', 'de'),
    'Keine vollständige E-Rechnung – es fehlt: Rechnungsnummer, Währung.'
  );
  assert.equal(translateError('Invalid XML: too many elements', 'de'), 'Ungültiges XML: zu viele Elemente', 'message inside a message');
  assert.equal(translateError('Something entirely new', 'de'), 'Something entirely new');
  assert.equal(translateError(undefined, 'de'), undefined);
});

test('translateError: values of users stay as they are, even if they look like a term or a placeholder', () => {
  assert.equal(translateError('Project “Invoices” not found', 'de'), 'Projekt „Invoices“ nicht gefunden');
  assert.equal(translateError('Amount 5 exceeds the open amount 3 of invoice “{0}”', 'de'), 'Betrag 5 übersteigt den offenen Betrag 3 der Rechnung „{0}“');
});

test('translateError: two German messages with the same English wording keep both texts', () => {
  assert.equal(translateError('Name is required', 'de'), 'Name ist erforderlich');
  assert.equal(translateError('Label is required', 'de'), 'Bezeichnung ist erforderlich');
  assert.equal(translateError('Label is required', 'en'), 'Name is required');
});

test('errorLocale: header before portal company before user, otherwise German', () => {
  assert.equal(errorLocale({ headers: { 'x-ui-locale': 'en' }, user: { locale: 'de' } }), 'en');
  assert.equal(errorLocale({ headers: { 'x-ui-locale': 'xx' }, user: { locale: 'en' } }), 'en');
  assert.equal(errorLocale({ headers: {}, portalCompany: { locale: 'en' } }), 'en');
  assert.equal(errorLocale({ headers: {} }), 'de');
});

test('localizeErrors: error, messages per row and stored errors in both languages; everything else unchanged', () => {
  const run = (locale, body) => {
    let sent;
    const res = { json: (b) => (sent = b) };
    localizeErrors(/** @type {any} */ ({ headers: locale ? { 'x-ui-locale': locale } : {} }), res, () => {});
    res.json(body);
    return sent;
  };
  assert.deepEqual(run('', { error: 'Not signed in' }), { error: 'Nicht angemeldet' }, 'without a language: German');
  assert.deepEqual(run('en', { error: 'Not signed in' }), { error: 'Not signed in' });
  const body = {
    data: {
      created: 0,
      errors: [{ row: 1, message: 'Amount missing' }],
      warnings: ['Empty file.'],
      items: [{ id: 1, error: 'Client missing' }, { id: 2, ok: true }],
      chain: { ok: false, reason: 'Payload was changed' },
      invoice: { number: 'A-1', warnings: ['Net plus tax does not add up to the gross amount.'] },
    },
  };
  const before = structuredClone(body);
  const de = run('de', body);
  assert.equal(de.data.errors[0].message, 'Betrag fehlt');
  assert.equal(de.data.warnings[0], 'Leere Datei.');
  assert.equal(de.data.items[0].error, 'Kunde fehlt');
  assert.deepEqual(de.data.items[1], { id: 2, ok: true });
  assert.equal(de.data.chain.reason, 'Nutzdaten wurden verändert');
  assert.equal(de.data.invoice.warnings[0], 'Netto plus Steuer ergibt nicht den Bruttobetrag.');
  assert.deepEqual(body, before, 'the original object is not changed');
  assert.deepEqual(run('en', body), before);
  // Fields with names of their own: failed invitation mail, last backup error
  assert.equal(run('de', { mail_error: 'SMTP timeout exceeded' }).mail_error, translateError('SMTP timeout exceeded', 'de'));
  assert.notEqual(translateError('SMTP timeout exceeded', 'de'), 'SMTP timeout exceeded');
  assert.equal(run('de', { data: { backup: { last_error: 'A backup or restore is already running.' } } }).data.backup.last_error, translateError('A backup or restore is already running.', 'de'));
  assert.notEqual(translateError('A backup or restore is already running.', 'de'), 'A backup or restore is already running.');
  // Log and chain entries are data, not messages
  const log = { data: [{ message: 'Not signed in', number: 'Error' }] };
  assert.deepEqual(run('de', log), log);
  const list = [{ error: 'Not signed in' }];
  assert.equal(run('de', list), list, 'arrays unchanged');
});

test('translateError: empty values and terms with two German names', () => {
  assert.equal(translateError('Client “” not found', 'de'), 'Kunde „“ nicht gefunden');
  assert.match(String(translateError('Unknown module: ', 'de')), /^Unbekannt/);
  const { normalizeDefinition } = require('../src/reportBuilder');
  for (const [entity, label] of [['expenses', 'Weiterberechenbar'], ['time_entries', 'Abrechenbar']]) {
    const definition = { entity, columns: ['billable'], filters: [{ field: 'billable', op: 'contains', value: 'x' }] };
    assert.throws(() => normalizeDefinition(definition), (/** @type {any} */ e) => String(translateError(e.message, 'de')).includes(`„${label}“`));
  }
});

test('translateError: dates and amounts the German way', () => {
  const message = 'Not enough cash: on 2026-12-29 the cash book would show -99903.50 EUR. Is a deposit missing, or was it not paid in cash?';
  assert.match(String(translateError(message, 'de')), /^Zu wenig Bargeld: Am 29\.12\.2026 stünden im Kassenbuch -99\.903,50 EUR\./);
  assert.equal(translateError(message, 'en'), message);
  assert.match(String(translateError('The cash book starts on soon. Earlier days are not possible.', 'de')), /beginnt am soon\./, 'anything else unchanged');
});

test('translateError: long values without backtracking (ReDoS)', () => {
  const long = `Filter 2: operator “${'” is not allowed for the field “'.repeat(20000)}x`;
  const t = Date.now();
  translateError(long, 'de');
  for (let i = 0; i < 1000; i++) translateError(`Unknown ${'a: '.repeat(200)}${i}`, 'de');
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  assert.equal(translateError('Client “A: B” not found', 'de'), 'Kunde „A: B“ nicht gefunden');
});
