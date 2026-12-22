// Kapitel und Schritte des Tutorials (#/tutorial). Texte stehen in public/js/i18n/locales/tutorial.js unter
// `tutorial.ch.<kapitel>.*` und `tutorial.step.<schritt>.*`.
//
// Je Schritt: `fact` (+ `min`) = Datenregel aus `GET /api/onboard/progress` (erledigt, sobald der Server es bestätigt);
// ohne `fact` hakt der Nutzer ab. `module` sperrt den Schritt ohne Leserecht. `route` und `target` braucht
// „Zeig es mir“: Seite öffnen, Element hervorheben. Das Ziel ist eine Liste von Selektoren, der erste Treffer gilt.
// Die Ziele prüft der Browserlauf `.100x/tools/tutorial-targets.mjs` bzw. docs/tutorial.md (Abschnitt Pflege).

/** @type {import('./progress.js').TutorialChapter[]} */
export const CHAPTERS = [
  {
    id: 'firma',
    bereich: 'system',
    steps: [
      { id: 'company_profile', fact: 'company_profile', route: '/settings?tab=company', target: '#company-form' },
      { id: 'company_logo', fact: 'company_logo', route: '/settings?tab=company', target: '#logo-file' },
      { id: 'numbers', route: '/settings?tab=company', target: '#numbers-form' },
      { id: 'mail', module: 'admin', route: '/settings?tab=email', target: '#smtp-form' },
    ],
  },
  {
    id: 'stammdaten',
    bereich: 'verkauf',
    steps: [
      { id: 'client', fact: 'clients', module: 'clients', route: '/clients', target: '#new-client, #new-client-empty' },
      { id: 'product', fact: 'products', module: 'products', route: '/products', target: '#new-prod, #new-prod-empty' },
      { id: 'client_groups', module: 'clients', route: '/clients', target: '#manage-groups' },
    ],
  },
  {
    id: 'rechnung',
    bereich: 'verkauf',
    steps: [
      { id: 'invoice_draft', fact: 'invoices', module: 'invoices', route: '/invoices', target: '#view a[href="#/invoices/new"]' },
      { id: 'invoice_issue', fact: 'invoices_issued', module: 'invoices', route: '/invoices', target: '#view [data-status="draft"]' },
      { id: 'invoice_pdf', module: 'invoices', route: '/invoices', target: '#view table tbody tr' },
      { id: 'invoice_send', fact: 'invoices_emailed', module: 'invoices', route: '/invoices', target: '#view table tbody tr' },
    ],
  },
  {
    id: 'angebot',
    bereich: 'verkauf',
    steps: [
      { id: 'quote_create', fact: 'quotes', module: 'quotes', route: '/quotes', target: '#view a[href="#/quotes/new"]' },
      { id: 'quote_accept', fact: 'quotes_accepted', module: 'quotes', route: '/quotes', target: '#view [data-status="approved"]' },
      { id: 'quote_convert', module: 'quotes', route: '/quotes', target: '#view table tbody tr' },
    ],
  },
  {
    id: 'zahlung',
    bereich: 'finanzen',
    steps: [
      { id: 'payment', fact: 'payments', module: 'payments', route: '/payments', target: '#new-payment' },
      { id: 'bank_import', fact: 'bank_transactions', module: 'payments', route: '/banks', target: '#import-bank' },
      { id: 'bank_match', module: 'payments', route: '/banks', target: '#auto-match' },
    ],
  },
  {
    id: 'mahnung',
    bereich: 'finanzen',
    steps: [
      { id: 'dunning_overview', module: 'invoices', route: '/dunning', target: '#dunning-body' },
      { id: 'dunning_levels', module: 'invoices', route: '/dunning', target: '#view [data-tab="levels"]' },
      { id: 'dunning_run', fact: 'reminders', module: 'invoices', route: '/dunning', target: '#run-dunning' },
    ],
  },
  {
    id: 'ausgaben',
    bereich: 'finanzen',
    steps: [
      { id: 'expense', fact: 'expenses', module: 'expenses', route: '/expenses', target: '#new-exp, #new-exp-empty' },
      { id: 'einvoice_in', fact: 'einvoices_received', module: 'expenses', route: '/expenses', target: '#import-einvoice' },
      { id: 'vendor', fact: 'vendors', module: 'expenses', route: '/vendors', target: '#new-vendor, #new-vendor-empty' },
    ],
  },
  {
    id: 'automatik',
    bereich: 'verkauf',
    steps: [
      { id: 'recurring', fact: 'recurring_invoices', module: 'invoices', route: '/recurring', target: '#new-rec' },
      { id: 'reminder_before', module: 'admin', route: '/settings?tab=company', target: '#reminder-form' },
    ],
  },
  {
    id: 'projekte',
    bereich: 'arbeit',
    steps: [
      { id: 'project', fact: 'projects', module: 'projects', route: '/projects', target: '#new-proj, #new-proj-empty' },
      { id: 'time', fact: 'time_entries', module: 'projects', route: '/time', target: '#timer-box, #new-time' },
      { id: 'time_invoice', module: 'projects', route: '/time', target: '#invoice-selected' },
    ],
  },
  {
    id: 'abschluss',
    bereich: 'system',
    steps: [
      { id: 'reports', module: 'reports', route: '/reports', target: '#report-tabs' },
      { id: 'export', module: 'exports', route: '/settings?tab=export', target: '#datev-form, [data-ex="datev"]' },
      { id: 'archive', module: 'audit', route: '/archive', target: '#go-verify' },
      { id: 'lock', fact: 'lock_date', route: '/settings?tab=company', target: '#lock-form' },
    ],
  },
  {
    id: 'team',
    bereich: 'system',
    steps: [
      { id: 'team_invite', fact: 'team_members', min: 2, route: '/settings?tab=team', target: '#add-user, #view .card' },
      { id: 'twofa', route: '/settings?tab=account', target: '#tfa-box' },
      { id: 'api', module: 'admin', route: '/settings?tab=api', target: '#new-token' },
    ],
  },
];

/** Alle Schritte mit ihrem Kapitel, in Reihenfolge. */
export function allSteps() {
  return CHAPTERS.flatMap((ch) => ch.steps.map((step) => ({ chapter: ch, step })));
}
