'use strict';

/**
 * Unit: German texts of the administration say "du" (AGENTS.md, rule 1a). Checks the translation files, the German
 * error messages and the mails to accounts and team members. Texts for the customers of a company are exceptions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LOCALES = 'public/js/i18n/locales';
const FILES = [
  ...fs.readdirSync(path.join(ROOT, LOCALES)).map((f) => `${LOCALES}/${f}`),
  'src/locales/errors.de.js',
  'src/accountVerify.js',
  'src/passwordReset.js',
  'src/teamInvites.js',
  'src/routes/email.js',
];

/** Texts that customers read: an example for a document, the portal answer and the terms of a credit note. */
const FOR_CUSTOMERS = [
  'Vielen Dank für Ihren Auftrag',
  'ein Portalzugang besteht, haben wir Ihnen einen Anmeldelink gesendet',
  'Der Betrag wird Ihnen überwiesen',
];

/** "Ihr…" and "Ihnen" anywhere, "Sie" only within a sentence: at its start it can also mean "she", "it" or "they". */
const FORMAL = /(?<![\p{L}])(?:Ihr(?:e[mnrs]?)?|Ihnen)(?![\p{L}])|[\p{L}\p{N},)] Sie(?![\p{L}])/u;

const formal = (line) => FORMAL.test(FOR_CUSTOMERS.reduce((text, ok) => text.replace(ok, ''), line));

test('the check recognises the formal address and leaves "sie" at the start of a sentence alone', () => {
  for (const s of ['Bitte wenden Sie sich an den Betreiber.', 'Ihr Passwort', 'Für Sie als Benutzer.', 'wenn Sie, wie']) {
    assert.ok(formal(s), s);
  }
  for (const s of ['Die Rechnung ist gültig: Sie steht im Archiv.', 'Sie bleiben erhalten.', 'wenn du sie erwartet hast']) {
    assert.ok(!formal(s), s);
  }
});

test('German texts of the administration use "du"', () => {
  const found = FILES.flatMap((file) =>
    fs
      .readFileSync(path.join(ROOT, file), 'utf8')
      .split('\n')
      .flatMap((line, i) => (formal(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []))
  );
  assert.deepEqual(found, []);
});
