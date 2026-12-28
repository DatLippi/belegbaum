// Kapitel und Schritte des Tutorials (#/tutorial). Texte stehen in public/js/i18n/locales/tutorial.js unter
// `tutorial.ch.<kapitel>.*` und `tutorial.step.<schritt>.*`.
//
// Je Schritt: `fact` (+ `min`) = Datenregel aus `GET /api/onboard/progress` (erledigt, sobald der Server es bestätigt);
// ohne `fact` hakt der Nutzer ab. `module` + `level` (Standard `read`) nennen das Recht, das der Schritt braucht;
// ohne es ist er gesperrt. `route` und `target` braucht
// „Zeig es mir“: Seite öffnen, Element hervorheben. Das Ziel ist eine Liste von Selektoren, der erste Treffer gilt.
// Ändert sich ein Ziel in einer Ansicht, „Zeig es mir“ dieses Schritts im Browser prüfen (docs/tutorial.md, Pflege).

// `then`: Knopf im geöffneten Eintrag, auf den die Hervorhebung danach übergeht (Text `step.<id>.then`); `fallback`:
// Ziel, wenn die Liste keinen passenden Beleg hat (Text `step.<id>.missing`).

// `field`: Ziel ist ein Eingabefeld; hervorgehoben wird das erste leere der Liste samt Beschriftung. `needs`: Fakt, ohne
// den der Schritt nicht geht (Zahl 0), und wo man ihn schafft (Text `step.<id>.missing`).

// `onUse`: ohne Datenregel, aber die Seite selbst hakt ab, sobald man die Aktion benutzt (stepDone in views/tutorial.js).

const NEW_INVOICE = '#view a[href="#/invoices/new"]';
const NEW_QUOTE = '#view a[href="#/quotes/new"]';

/** @type {import('./progress.js').TutorialChapter[]} */
export const CHAPTERS = [
  {
    id: 'firma',
    bereich: 'system',
    steps: [
      { id: 'company_profile', fact: 'company_profile', module: 'admin', level: 'write', route: '/settings?tab=company', field: true, target: '#company-form [name="name"], #company-form [name="address1"], #company-form [name="postal_code"], #company-form [name="city"], #company-form [name="vat_number"]' },
      { id: 'company_logo', fact: 'company_logo', module: 'admin', level: 'write', route: '/settings?tab=company', field: true, target: '#logo-file' },
      { id: 'numbers', module: 'admin', level: 'write', route: '/settings?tab=company', field: true, target: '#numbers-form [name="invoice_prefix"]' },
      { id: 'mail', module: 'admin', level: 'write', route: '/settings?tab=email', field: true, target: '#smtp-form [name="smtp_host"]' },
    ],
  },
  {
    id: 'stammdaten',
    bereich: 'verkauf',
    steps: [
      { id: 'client', fact: 'clients', module: 'clients', level: 'write', route: '/clients', target: '#new-client, #new-client-empty' },
      { id: 'product', fact: 'products', module: 'products', level: 'write', route: '/products', target: '#new-prod, #new-prod-empty' },
      { id: 'client_groups', module: 'clients', level: 'write', route: '/clients', target: '#manage-groups' },
    ],
  },
  {
    id: 'rechnung',
    bereich: 'verkauf',
    steps: [
      { id: 'invoice_draft', fact: 'invoices', module: 'invoices', level: 'write', route: '/invoices', target: '#view a[href="#/invoices/new"]' },
      { id: 'invoice_issue', fact: 'invoices_issued', module: 'invoices', level: 'write', route: '/invoices', target: '#view tr[data-row-status="draft"]', then: '#btn-issue', fallback: NEW_INVOICE },
      { id: 'invoice_pdf', onUse: true, module: 'invoices', route: '/invoices', target: '#view tr[data-row-status]', then: '#btn-pdf', fallback: NEW_INVOICE },
      { id: 'invoice_send', fact: 'invoices_emailed', module: 'invoices', level: 'write', route: '/invoices', target: '#view tr[data-row-status]:not([data-row-status="draft"]):not([data-row-status="cancelled"])', then: '#btn-send', fallback: NEW_INVOICE },
    ],
  },
  {
    id: 'angebot',
    bereich: 'verkauf',
    steps: [
      { id: 'quote_create', fact: 'quotes', module: 'quotes', level: 'write', route: '/quotes', target: '#view a[href="#/quotes/new"]' },
      { id: 'quote_accept', fact: 'quotes_accepted', module: 'quotes', level: 'write', route: '/quotes', target: '#view tr[data-row-status="sent"], #view tr[data-row-status="draft"]', then: '#btn-more', fallback: NEW_QUOTE },
      { id: 'quote_convert', module: 'quotes', level: 'write', route: '/quotes', target: '#view tr[data-row-status="approved"], #view tr[data-row-status="sent"], #view tr[data-row-status="draft"]', then: '#btn-convert', fallback: NEW_QUOTE },
    ],
  },
  {
    id: 'zahlung',
    bereich: 'finanzen',
    steps: [
      { id: 'payment', fact: 'payments', module: 'payments', level: 'write', route: '/payments', target: '#new-payment',
        needs: { fact: 'invoices_issued', route: '/invoices', target: `#view tr[data-row-status="draft"], ${NEW_INVOICE}` } },
      { id: 'bank_import', fact: 'bank_transactions', module: 'payments', level: 'write', route: '/banks', target: '#import-bank' },
      { id: 'bank_match', module: 'payments', level: 'write', route: '/banks', target: '#view:has(tr[data-txn]) #auto-match', fallback: '#import-bank' },
    ],
  },
  {
    id: 'mahnung',
    bereich: 'finanzen',
    steps: [
      { id: 'dunning_overview', module: 'invoices', route: '/dunning', target: '#dunning-body' },
      { id: 'dunning_levels', module: 'invoices', level: 'write', route: '/dunning', target: '#view [data-tab="levels"]' },
      { id: 'dunning_run', fact: 'reminders', module: 'invoices', level: 'write', route: '/dunning', target: '#run-dunning:not(:disabled)', fallback: '#run-dunning' },
    ],
  },
  {
    id: 'ausgaben',
    bereich: 'finanzen',
    steps: [
      { id: 'expense', fact: 'expenses', module: 'expenses', level: 'write', route: '/expenses', target: '#new-exp, #new-exp-empty' },
      { id: 'einvoice_in', fact: 'einvoices_received', module: 'expenses', level: 'write', route: '/expenses', target: '#import-einvoice' },
      { id: 'vendor', fact: 'vendors', module: 'expenses', level: 'write', route: '/vendors', target: '#new-vendor, #new-vendor-empty' },
    ],
  },
  {
    id: 'automatik',
    bereich: 'verkauf',
    steps: [
      { id: 'recurring', fact: 'recurring_invoices', module: 'invoices', level: 'write', route: '/recurring', target: '#new-rec' },
      { id: 'reminder_before', module: 'admin', level: 'write', route: '/settings?tab=company', field: true, target: '#reminder-form [name="reminder_before_enabled"]' },
    ],
  },
  {
    id: 'projekte',
    bereich: 'arbeit',
    steps: [
      { id: 'project', fact: 'projects', module: 'projects', level: 'write', route: '/projects', target: '#new-proj, #new-proj-empty' },
      { id: 'time', fact: 'time_entries', module: 'projects', level: 'write', route: '/time', target: '#timer-box, #new-time' },
      { id: 'time_invoice', module: 'projects', level: 'write', route: '/time', target: '#view .check-hit', fallback: '#new-time' },
    ],
  },
  {
    id: 'abschluss',
    bereich: 'system',
    steps: [
      { id: 'reports', module: 'reports', route: '/reports', target: '#report-tabs' },
      { id: 'export', module: 'exports', route: '/settings?tab=export', field: true, target: '#datev-form [name="datev_consultant_number"], #datev-form [name="datev_client_number"], [data-ex="datev"]' },
      { id: 'archive', module: 'audit', route: '/archive', target: '#go-verify' },
      { id: 'lock', fact: 'lock_date', module: 'admin', level: 'write', route: '/settings?tab=company', field: true, target: '#lock-form [name="lock_date"]' },
    ],
  },
  {
    id: 'team',
    bereich: 'system',
    steps: [
      { id: 'team_invite', fact: 'team_members', min: 2, module: 'admin', level: 'write', route: '/settings?tab=team', target: '#add-user' },
      { id: 'twofa', route: '/settings?tab=account', target: '#tfa-box' },
      { id: 'api', module: 'admin', level: 'write', route: '/settings?tab=api', target: '#new-token' },
    ],
  },
];

/** Der Einstieg für neue Firmen: „Deine erste Rechnung“ als kurze Strecke (Regel: missionState in progress.js). */
export const MISSION = ['company_profile', 'client', 'invoice_draft', 'invoice_issue', 'invoice_pdf'];

/** Alle Schritte mit ihrem Kapitel, in Reihenfolge. */
export function allSteps() {
  return CHAPTERS.flatMap((ch) => ch.steps.map((step) => ({ chapter: ch, step })));
}
