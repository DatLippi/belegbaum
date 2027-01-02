// What may stay German although language-check reports it. Every entry needs a reason that still holds when somebody reads
// it in a year. "Easier not to translate" is none.
//
//   files    patterns: `*` within a folder, `**` across folders
//   kinds    only these kinds of finding (name, comment, identifier, string, output, log entry, text); without: all
//   words    only these words, in lower case; without: all
//
// Without kinds and words, the file is not checked at all.

/** Technical terms, law and names without an English equivalent, exactly as they are written. */
export const terms = [
  'GoBD', 'XRechnung', 'ZUGFeRD', 'DATEV', 'ELSTER', 'Kleinunternehmer', 'Verfahrensdokumentation',
  'UStG', 'AO', 'HGB', 'EÜR', 'Leitsystem', 'Klassisch',
  // Not German: the licence and PEPPOL BIS
  'MIT', 'BIS',
];

export const exceptions = [
  // --- Not checked at all ---
  {
    files: ['docs/**', 'DESIGN.md', 'PRODUCT.md', 'ROADMAP.md', '.impeccable/**', 'floorplan/**', 'README.*.md'],
    reason: 'documentation for users and maintainers is German (rule 1); the translated READMEs belong to README.md',
  },
  {
    files: ['src/i18n.js', 'src/locales/**', 'public/js/i18n.js', 'public/js/i18n/**'],
    reason: 'translation files: this is where the German texts for users belong',
  },
  {
    files: ['website/texts/**'],
    reason: 'texts of the project page in German and English; the English file names the German guides it links to',
  },
  {
    files: ['website/**', 'test/website.test.js'],
    kinds: ['string'],
    words: ['datenschutz', 'erkunden', 'für', 'kleinunternehmer', 'mit', 'mitwirkende', 'ohne', 'rechnung', 'rechnungen', 'rechnungsprogramm', 'schnellstart', 'selbst', 'später', 'vergleich', 'wechseln'],
    reason: 'addresses of German pages, file names and headings in docs/, the example address and a button of the app',
  },
  {
    files: ['src/updateReview.js', 'src/openapi.js', 'public/js/views/updateReview.js', 'test/updateReview.test.js'],
    kinds: ['string'],
    words: ['nach', 'dem'],
    reason: 'point to the German guide docs/nach-dem-update.md',
  },
  {
    files: ['public/js/views/turnover.js'],
    kinds: ['string'],
    words: ['kleinunternehmer'],
    reason: 'points to the German guide docs/anleitungen/kleinunternehmer-umsatzgrenze.md',
  },
  {
    files: ['src/updateReview.js'],
    kinds: ['string'],
    words: ['mahngebühr', 'automatischer', 'bankabgleich', 'zahlung', 'über'],
    reason: 'stored texts of earlier versions (fee line, note of a payment, log entry), by which the affected documents are recognised',
  },
  {
    files: ['scripts/old-version-fixtures.js'],
    kinds: ['string'],
    words: ['kunde'],
    reason: 'invented client in the data of the old versions',
  },
  {
    files: ['test/integration/http-update-review.integration.test.js', 'test/integration/http-failure-alerts.integration.test.js'],
    kinds: ['identifier'],
    words: ['befunde', 'fehler', 'kette', 'migrationen', 'schritt'],
    reason: 'field names in the result and the log of the update procedure, which outside scripts read',
  },
  {
    files: ['scripts/readme_sprachen.py', 'scripts/readme_bereiche.py', 'scripts/readme-bereiche', '.github/workflows/readme-*.yml'],
    reason: 'comes from a template outside this repository and is replaced from there',
  },
  {
    files: ['public/vendor/**', 'package-lock.json'],
    reason: 'third-party code',
  },
  {
    files: ['verify/**'],
    reason: 'records of past verification runs; they stay as they were written',
  },
  {
    files: ['scripts/language-check/**', 'test/languageCheck.test.js'],
    reason: 'the check itself: its word list and its examples are German',
  },

  // --- Stored data (GoBD): existing entries must stay comparable and valid ---
  {
    files: ['src/**', 'scripts/reset-2fa.js'],
    kinds: ['log entry'],
    reason: 'texts in the log and the hash chain are stored bookkeeping data; one language for old and new entries',
  },
  {
    files: ['src/migrations/**'],
    kinds: ['name', 'string'],
    reason: 'names and statements of migrations that have run stay unchanged',
  },
  {
    files: ['src/db.js'],
    words: ['auf', 'ist', 'nicht', 'erlaubt'],
    reason: 'text of the WORM trigger in the baseline schema; installed databases contain it',
  },
  {
    files: ['src/updateProcedure.js', 'scripts/maintenance.js', 'src/backup.js', 'src/openapi.js', 'public/js/views/settings.js'],
    kinds: ['comment', 'identifier', 'string', 'output'],
    words: [
      'abgeschaltet', 'abweichend', 'abweichungen', 'aktiv', 'angewendet', 'anzahl', 'ausstehend', 'befunde', 'begonnen',
      'bekannt', 'bekannte', 'benutzer', 'bestand', 'bis', 'datenbank', 'dauer', 'eintraege', 'ereignis', 'erstellt', 'erster',
      'fehler', 'fehlt', 'fingerabdruck', 'firma', 'firmen', 'fortsetzung', 'kaputt', 'kette', 'migrationen', 'nachpruefung',
      'offener', 'protokoll', 'quelle', 'schritt', 'sicherung', 'siegel', 'sperre', 'tabelle', 'tief', 'unbekannt',
      'unerreichbar', 'unvollstaendig', 'veraendert', 'verbindungen', 'vom', 'von', 'vorheriger', 'vorpruefung', 'werkzeug',
      'zeit', 'zurueck',
    ],
    reason: 'field names and values of the update log, the seals, `--json` and API responses: written on servers and read by clients',
  },
  {
    files: ['src/updateProcedure.js', 'src/backup.js', 'src/orderDocuments.js'],
    kinds: ['string'],
    reason: 'texts for the hash chain that are put together before `log`, the German version of what a restore loses, and findings of older versions to compare with',
  },

  // --- Texts for users that do not come from a translation file ---
  {
    files: [
      'src/accountVerify.js', 'src/failureAlertTexts.js', 'src/mailer.js', 'src/passkeys.js', 'src/passwordReset.js', 'src/push.js', 'src/teamInvites.js', 'src/routes/email.js',
      'src/dunning.js', 'src/statements.js',
    ],
    kinds: ['string'],
    reason: 'texts of emails, notifications and letters, next to their English version',
  },
  {
    files: ['src/pdf.js', 'src/permissions.js', 'src/recurring.js', 'src/reportBuilder.js', 'src/payments.js', 'src/integrations/*.js'],
    kinds: ['string'],
    reason: 'labels that the API returns and the interface translates',
  },
  {
    files: ['src/seed.js', 'src/demoMode.js', 'src/routes/onboard.js', 'src/routes/settings.js', 'src/routes/companies.js', 'src/auth.js', 'src/commonPasswords.js'],
    kinds: ['string'],
    reason: 'demo data, default texts of a new company, the sample document, and German passwords to reject',
  },
  {
    files: ['src/invoiceDetails.js', 'public/js/invoiceCheck.js'],
    words: ['lastschrift', 'kreditkarte', 'firma', 'im', 'ustg', 'architektur', 'österreich', 'rumänien', 'dänemark', 'nicht', 'kein', 'mehr', 'mit', 'über', 'auf', 'oder', 'noch', 'ist', 'sind', 'wird', 'werden', 'erhalten', 'bezahlt', 'gezahlt'],
    reason: 'country names, reasons for an exemption and ways to pay (or not to pay) as users write them, the default name of a new company, addresses of the sources',
  },
  {
    files: ['src/importer.js', 'src/importFields.js', 'src/legacyImport.js', 'src/csvTable.js', 'src/exports.js', 'src/routes/banks.js', 'src/csv.js'],
    kinds: ['string', 'identifier'],
    reason: 'column names, country names and values that German CSV files contain; exported files keep their columns',
  },
  {
    files: ['src/bankMatching.js', 'test/fixtures/bank/*.xml'],
    words: ['ä', 'ö', 'ü', 'ß', 'und', 'müller', 'söhne', 'rechnung', 'vielen', 'gutschrift'],
    reason: 'umlauts and words in names and purposes on German bank statements',
  },
  {
    files: ['src/girocode.js'],
    words: ['konto'],
    reason: 'label after the account holder in German bank details',
  },
  {
    files: ['src/datev.js'],
    kinds: ['string'],
    reason: 'column names, format name and file name of the DATEV format, default posting text for the German tax adviser',
  },
  {
    files: ['src/routes/import.js', 'src/routes/exports.js', 'src/routes/expenses.js', 'src/routes/clients.js', 'src/einvoiceInbox.js', 'public/js/api.js', 'public/js/views/clients.js', 'public/js/views/portal.js', 'public/js/views/settings.js'],
    kinds: ['string'],
    words: [
      'angebot', 'angebote', 'anhang', 'aufgaben', 'ausgaben', 'buchungsstapel', 'dokument', 'kontoauszug', 'kunden', 'kundenportal', 'lieferanten', 'produkte',
      'projekte', 'rechnung', 'rechnungen', 'vorlage', 'vorschau', 'zahlungen', 'zeiten',
    ],
    reason: 'names of downloaded files, and the title of the customer portal',
  },
  {
    files: ['src/redact.js'],
    kinds: ['string'],
    words: ['kundennummer'],
    reason: 'column name of the client number',
  },
  {
    files: ['src/routes/invoices.js', 'src/routes/quotes.js', 'src/routes/vendors.js', 'src/routes/portal.js', 'src/routes/public.js', 'src/onlinePayments.js', 'src/expenseEinvoice.js', 'src/expensePayment.js', 'src/cashBasis.js', 'src/einvoiceImport.js', 'src/routes/reports.js', 'src/routes/audit.js', 'src/routes/projects.js', 'src/zugferd.js', 'public/js/views/expenses.js'],
    kinds: ['string'],
    reason: 'notes, references, line items and categories stored with documents, archive reasons, and the official GoBD document',
  },
  {
    files: ['public/index.html'],
    kinds: ['text'],
    words: ['belege', 'buchhaltung', 'lädt', 'rechnungen'],
    reason: 'start page before the script has loaded the language of the user',
  },

  // --- Names that others rely on ---
  {
    files: ['public/js/tutorial/chapters.js', 'public/js/views/tutorial.js'],
    kinds: ['string'],
    words: ['abschluss', 'angebot', 'ausgaben', 'firma', 'mahnung', 'projekte', 'rechnung', 'stammdaten', 'zahlung'],
    reason: 'IDs of the tutorial chapters; the progress of every user is stored under them',
  },
  {
    files: ['public/js/look.js', 'public/js/views/settings.js', 'src/routes/settings.js', 'src/openapi.js'],
    words: ['klassisch', 'leitsystem'],
    reason: 'values of `users.look`, stored in the database',
  },
  {
    files: ['src/errorMessages.js'],
    kinds: ['string'],
    words: ['gruppierung', 'kennzahl'],
    reason: 'German terms that an English message inserts',
  },
  {
    files: ['src/envAliases.js', 'src/feedback.js', 'public/js/instance.js'],
    words: ['aus', 'beim', 'hinweis', 'idee', 'mahnlauf', 'sekunden', 'sperrhinweis'],
    reason: 'former German names of settings, which keep working, the API value `aus` of `feedback.mode` and the stored kinds of feedback',
  },
  {
    files: ['scripts/wartung.js', 'scripts/konto-anlegen.js', 'scripts/karte-saeubern.mjs', 'scripts/maintenance.js', 'package.json', 'docker-compose.yml'],
    words: [
      'anlegen', 'bekannt', 'fertig', 'hilfe', 'hinweis', 'immer', 'karte', 'kette', 'konto', 'pruefen', 'protokoll',
      'rueckweg', 'saeubern', 'schnell', 'sichern', 'sicherung', 'siegel', 'trotz', 'verbindungen', 'vergleiche', 'verluste',
      'vermerken', 'wartung', 'werkzeug', 'zurueck',
    ],
    reason: 'former German names of scripts, commands, options and settings, which keep working (test/oldNames.test.js)',
  },
  {
    files: ['deploy/belegbaum-host', 'deploy/offsite.sh', 'deploy/instance*.compose.yml', 'scripts/maintenance.js'],
    words: [
      'angehalten', 'anlegen', 'bauen', 'einrichten', 'einrichtungscode', 'hilfe', 'hinweis', 'instanz', 'instanzen', 'konto',
      'letzter', 'liste', 'loeschen', 'lokal', 'protokoll', 'pruefen', 'rueckweg', 'sicherung', 'sicherungen', 'siegel',
      'sperrhinweis', 'veraendert', 'vergleiche', 'vermerken', 'vorher', 'wartung', 'zurueck',
    ],
    reason: 'folders, files and image tags on existing servers, and the former German commands, options and settings',
  },
  {
    files: ['deploy/offsite.sh'],
    words: ['selbst'],
    reason: 'the German guide docs/selbst-hosten.md',
  },
  {
    files: ['src/restoreDrill.js', 'test/integration/restoreDrill.integration.test.js', '.github/workflows/install.yml'],
    words: ['anzahl', 'archiv', 'ausstehend', 'befunde', 'firmen', 'grund', 'instanzen', 'kette', 'migrationen', 'neu', 'schritt', 'tabelle', 'unbekannt', 'unvollstaendig'],
    reason: 'fields of the update log and of the result of src/updateProcedure.js, as stored on existing installations',
  },
  {
    files: ['deploy/belegbaum-host'],
    words: ['diese', 'funktion', 'hier', 'ist', 'keine', 'möglich', 'nicht', 'rechnungen', 'selbst', 'kunde', 'testlauf', 'transaktionen'],
    reason: 'default notice for the users of a beta instance, sample host names, and the German guide docs/selbst-hosten.md',
  },
  {
    files: ['deploy/proxy.compose.yml'],
    words: ['extern'],
    reason: 'name of the Docker network on existing servers',
  },
  {
    files: ['docker-compose.yml', 'scripts/docker-db-init.sh'],
    words: ['datenbank', 'selbst'],
    reason: 'point to the German guides docs/selbst-hosten.md and docs/betrieb.md',
  },
  {
    files: ['public/js/instance.js'],
    words: ['schnellstart', 'mit'],
    reason: 'address of a heading in README.de.md',
  },
  {
    files: ['public/js/views/archive.js', 'scripts/smoke.sh', 'src/openapi.js'],
    words: ['verfahrensdokumentation'],
    reason: 'name in the path of an API endpoint',
  },
  {
    files: ['src/importer.js', 'src/importValues.js', 'src/openapi.js'],
    kinds: ['string', 'output'],
    words: ['betrag', 'dauer', 'kunden', 'minuten'],
    reason: 'names of columns in the CSV templates',
  },
  {
    files: ['src/utils.js'],
    words: ['bitte', 'aendern'],
    reason: 'published example secret that production must reject',
  },
  {
    files: ['package.json'],
    words: ['buchhaltung', 'rechnung'],
    reason: 'search terms for German users',
  },

  {
    files: ['src/dunning.js'],
    words: ['im'],
    reason: 'web address of the official source for § 367 BGB',
  },
  {
    files: ['src/taxMode.js', 'src/turnover.js', 'src/cashBasis.js', 'src/vatReturn.js', 'public/js/views/settings.js', 'public/js/views/reports.js'],
    words: ['im', 'ustg', 'schreiben', 'umsatzsteuer', 'kleinunternehmer'],
    reason: 'web addresses of the official sources for § 19 UStG',
  },
  {
    files: ['src/vatReturn.js', 'src/migrations/0058_vat_return.js', 'src/openapi.js', 'README.md', 'CHANGELOG.md'],
    words: ['umsatzsteuer', 'voranmeldung', 'kennzahl'],
    reason: 'official name of the advance VAT return and of its field codes, and web addresses of the forms',
  },
  {
    files: ['src/cashBook.js'],
    kinds: ['string'],
    reason: 'names of the entries in the hash chain, and columns and values of the CSV file for the German tax adviser',
  },
  {
    files: ['src/cashBook.js', 'public/js/views/cashBook.js'],
    words: ['im', 'teil', 'zweiter', 'abschnitt', 'erster', 'inhalt'],
    reason: 'web addresses of the official sources for the cash book',
  },
  {
    files: ['src/companyExport.js', 'src/openapi.js', 'test/integration/http-company-export.integration.test.js', 'test/integration/http-sample-year.integration.test.js'],
    kinds: ['string'],
    words: ['rechnungen', 'angebote', 'belege', 'beleg', 'datei', 'weitere', 'ohne', 'datum', 'noch', 'nicht', 'gebucht', 'daten', 'ausgaben', 'zahlungen', 'kunden', 'produkte', 'protokoll', 'kette'],
    reason: 'folders and files in the company export, which German users and their tax advisers open',
  },
  {
    files: ['src/assets.js', 'src/routes/assets.js'],
    kinds: ['string'],
    reason: 'values in the hash chain, and columns and values of the asset register as a CSV file for the German tax adviser',
  },
  {
    files: ['src/depreciation.js', 'src/assets.js', 'public/js/views/assets.js'],
    words: ['im', 'gewinn', 'steuern', 'weitere', 'tabellen', 'tabelle'],
    reason: 'web addresses of the official sources for depreciation',
  },
  {
    files: ['src/openapi.js', 'test/assets.test.js', 'CHANGELOG.md'],
    words: ['aveür'],
    reason: 'official name of the form for the asset register',
  },
  {
    files: ['src/cashDiscount.js'],
    words: ['im', 'ustg', 'schreiben', 'umsatzsteuer', 'aktuell', 'tage', 'prozent'],
    reason: 'web addresses of the official sources and the official notation of a cash discount in the XRechnung (BR-DE-18)',
  },
  {
    files: ['public/js/cashDiscount.js', 'src/cashDiscount.js'],
    words: ['ohne', 'jeden', 'netto'],
    reason: 'finds payment terms written by the user that rule out a cash discount',
  },
  {
    files: ['src/webauthn.js', 'test/passkeys.test.js', 'test/helpers/authenticator.js'],
    kinds: ['string'],
    words: ['der'],
    reason: 'name of the key format DER in node:crypto',
  },
  // --- Scripts for checks ---
  {
    files: ['scripts/einvoice-samples.js', 'scripts/perf-seed.js', 'scripts/ui-smoke.mjs', 'scripts/loadtest.mjs'],
    kinds: ['string', 'identifier'],
    reason: 'sample data, and the German interface texts that the UI test expects',
  },
  {
    files: ['scripts/i18n-check.mjs'],
    kinds: ['string'],
    reason: 'patterns that recognise German letters',
  },

  // --- Tests ---
  {
    files: ['test/fixtures/einvoice/*.xml'],
    reason: 'invoice generated by another program from German sample data',
  },
  {
    files: ['test/oldNames.test.js', 'test/hostScript.test.js'],
    words: [
      'anlegen', 'bekannt', 'hinweis', 'instanz', 'karte', 'kette', 'konto', 'mahnlauf', 'pruefen', 'saeubern', 'sekunden',
      'rueckweg', 'sperrhinweis', 'vermerken', 'vorher', 'wartung', 'zurueck',
    ],
    reason: 'test the former German names',
  },
  {
    files: ['test/updateProcedure.test.js', 'test/integration/updateProcedure.integration.test.js', 'test/integration/http-backup.integration.test.js'],
    words: [
      'angewendet', 'anzahl', 'ausstehend', 'befunde', 'begonnen', 'bekannt', 'benutzer', 'bestand', 'eintraege', 'ereignis',
      'erster', 'fehler', 'fingerabdruck', 'firmen', 'fortsetzung', 'kette', 'migrationen', 'offener', 'quelle', 'schritt',
      'sicherung', 'siegel', 'tabelle', 'unbekannt', 'unerreichbar', 'unvollstaendig', 'veraendert', 'vorheriger',
    ],
    reason: 'field names of the update log, the seals and `--json`, see src/updateProcedure.js',
  },
  {
    files: ['test/csv.test.js', 'test/integration/http-report-items.integration.test.js', 'test/helpers/testDb.js'],
    words: ['beratung', 'kunde', 'netto', 'ort'],
    reason: 'column, product and client names from the German test data and reports',
  },
];
