// Frontend smoke test: loads the SPA modules in jsdom and navigates through all pages.
// Requirement: a running server (http://localhost:3000) with demo data (`npm run seed`).
// Usage: npm run test:ui   (interface language English: BELEGBAUM_UI_LOCALE=en npm run test:ui)
import { JSDOM } from 'jsdom';

const BASE = process.env.BELEGBAUM_URL || 'http://localhost:3000';
// Interface language of the demo user for this run (German again at the end)
const UI_LOCALE = process.env.BELEGBAUM_UI_LOCALE || 'de';
// Node's own classes for the probe's file uploads (the global ones are replaced by the jsdom variants below)
const NodeFormData = globalThis.FormData;
const NodeBlob = globalThis.Blob;

const dom = new JSDOM(
  `<!DOCTYPE html><html><body>
     <div id="app"><div class="boot">Lade Belegbaum …</div></div>
     <div id="modal-root"></div><div id="toast-root"></div>
   </body></html>`,
  { url: BASE + '/', pretendToBeVisual: true }
);

const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  location: dom.window.location,
  CustomEvent: dom.window.CustomEvent,
  Event: dom.window.Event,
  HTMLElement: dom.window.HTMLElement,
  // The delegated click listener in app.js checks `e.target instanceof Element` (clicks with `bubbles: true`)
  Element: dom.window.Element,
  FormData: dom.window.FormData,
  Blob: dom.window.Blob,
  URL: dom.window.URL,
  URLSearchParams: dom.window.URLSearchParams,
  // app.js labels list cells for the phone view via a MutationObserver (labelStackTables in ui.js)
  MutationObserver: dom.window.MutationObserver,
};
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(global, k, { value: v, configurable: true, writable: true });
}

const errors = [];
process.on('unhandledRejection', (e) => errors.push('unhandledRejection: ' + (e?.message || e)));
dom.window.addEventListener('error', (e) => errors.push('windowError: ' + (e.error?.message || e.message)));
// `at()` (i18n/admin.js) reports missing dictionary keys or translations via console.warn – they count as errors
const i18nWarnings = [];
const realWarn = console.warn;
console.warn = (...args) => {
  if (String(args[0]).startsWith('[i18n]')) i18nWarnings.push(String(args[0]));
  else realWarn(...args);
};

const realFetch = globalThis.fetch;
let authToken = null;
global.fetch = (url, opts = {}) => {
  const target = url.startsWith('http') ? url : BASE + url;
  opts.headers = Object.assign({}, opts.headers, authToken ? { Authorization: 'Bearer ' + authToken } : {});
  return realFetch(target, opts);
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const loginRes = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@example.org', password: 'demo1234' }),
  });
  if (!loginRes.ok) throw new Error('Sign-in failed – is the server running and was the demo data created? (' + loginRes.status + ')');
  authToken = (await loginRes.json()).token;
  const setUiLocale = (locale) =>
    fetch('/api/settings/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale }) });
  if (!(await setUiLocale(UI_LOCALE)).ok) throw new Error(`Could not set the interface language ${UI_LOCALE}`);

  // XSS probe: records whose text fields contain HTML – in text as well as attribute context.
  // After every page there must be no element with `data-xss` in the DOM (otherwise esc()/html`` is missing somewhere).
  const XSS = '<b data-xss="1">XSS</b>" data-xss="2';
  const api = async (method, url, body) => {
    const res = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`XSS probe: ${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
    return data.data;
  };
  const item = { description: XSS, quantity: 1, unit_price: 1, tax_rate: 19 };
  const probe = {};
  probe.client = await api('POST', '/clients', { name: 'XSS-Probe ' + XSS, contact_name: XSS, email: 'xss@probe.example', address1: XSS, city: XSS, notes: XSS });
  probe.product = await api('POST', '/products', { name: 'XSS-Produkt ' + XSS, description: XSS, price: 1 });
  probe.invoice = await api('POST', '/invoices', { client_id: probe.client.id, status: 'sent', items: [item], notes: XSS, terms: XSS });
  // Taken over from another program: the page has fewer buttons than that of an own invoice
  const quoted = (s) => `"${s.replaceAll('"', '""')}"`;
  // A client of its own: the import finds clients by name, and the name must be unique on a second run too
  const switched = await api('POST', '/clients', { name: `Legacy ${Date.now()} ${XSS}` });
  const takenOver = await api('POST', '/import/legacy_invoices', {
    csv: `Rechnungsnummer;Kunde;Datum;Brutto;Steuersatz;Bezahlt;Notiz\nLEGACY-${Date.now()};${quoted(switched.name)};2026-01-15;119;19;19;${quoted(XSS)}`,
  });
  if (!takenOver.created) throw new Error(`XSS probe: legacy invoice → ${JSON.stringify(takenOver)}`);
  probe.legacy = takenOver.documents[0];
  probe.quote = await api('POST', '/quotes', { client_id: probe.client.id, items: [item], notes: XSS });
  const accepted = await api('POST', '/quotes', { client_id: probe.client.id, items: [item], notes: XSS });
  await api('POST', `/quotes/${accepted.id}/status`, { status: 'approved' });
  probe.confirmation = await api('POST', '/order-confirmations', { quote_id: accepted.id });
  probe.accepted = accepted;
  probe.delivery = await api('POST', '/delivery-notes', { invoice_id: probe.invoice.id });
  await api('PUT', `/delivery-notes/${probe.delivery.id}`, { delivery_address: XSS, notes: XSS, po_number: XSS });
  probe.vendor = await api('POST', '/vendors', { name: 'XSS-Lieferant ' + XSS, contact_name: XSS, notes: XSS });
  probe.expense = await api('POST', '/expenses', { amount: 1, vendor: XSS, category: XSS, notes: XSS });
  probe.project = await api('POST', '/projects', { name: 'XSS-Projekt ' + XSS, description: XSS, client_id: probe.client.id });
  probe.task = await api('POST', '/tasks', { project_id: probe.project.id, description: XSS });
  // With a reference to an invoice: without it the API distributes only to open invoices – the draft does not count,
  // and no payment would be created
  probe.payment = await api('POST', '/payments', { client_id: probe.client.id, invoice_id: probe.invoice.id, amount: 1, notes: XSS, transaction_reference: XSS });
  // Received e-invoice: vendor name, invoice number and item come from foreign files
  const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const ubl = `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
    xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
    xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
    <cbc:ID>${xmlEsc('XSS-' + XSS)}</cbc:ID><cbc:IssueDate>2026-09-01</cbc:IssueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
    <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>${xmlEsc('XSS-E-Rechnung ' + XSS)}</cbc:Name></cac:PartyName></cac:Party></cac:AccountingSupplierParty>
    <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">0.19</cbc:TaxAmount></cac:TaxTotal>
    <cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">1.00</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">1.00</cbc:TaxExclusiveAmount>
      <cbc:TaxInclusiveAmount currencyID="EUR">1.19</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">1.19</cbc:PayableAmount></cac:LegalMonetaryTotal>
    <cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">1.00</cbc:LineExtensionAmount>
      <cac:Item><cbc:Name>${xmlEsc(XSS)}</cbc:Name></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">1.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine>
  </Invoice>`;
  const upload = new NodeFormData();
  upload.append('file', new NodeBlob([ubl], { type: 'application/xml' }), 'xss.xml');
  const imported = await fetch('/api/expenses/einvoice', { method: 'POST', body: upload }).then((r) => r.json());
  if (!imported.data) throw new Error(`XSS probe: e-invoice → ${JSON.stringify(imported)}`);
  probe.einvoice = imported.data.expense;
  // Report builder: name and filter value of a saved report end up in <option> or value attributes
  probe.snippet = await api('POST', '/text-snippets', { name: XSS, body: XSS });
  probe.template = await api('POST', '/email/templates', { kind: 'invoice', name: XSS, subject: XSS, body: XSS, is_default: false });
  await api('PUT', '/settings/company', { cash_basis_report: true, vat_return_report: true, cash_book: true, asset_register: true });
  await api('POST', '/assets', { name: XSS, kind: 'office', method: 'linear', useful_life: 3, acquired_on: '2026-01-15', cost: 1200, notes: XSS });
  // The start cannot be undone: on a second run against the same database the cash book is already there
  if (!(await api('GET', '/cash-book')).start) await api('POST', '/cash-book/start', { amount: 100, note: XSS });
  await api('POST', '/cash-book/entries', { kind: 'private_in', amount: 5, note: XSS });
  probe.report = await api('POST', '/reports/saved', {
    name: 'XSS-Auswertung ' + XSS,
    definition: { entity: 'expenses', filters: [{ field: 'category', op: 'eq', value: XSS }], group_by: ['category'], metrics: [{ fn: 'sum', field: 'amount' }] },
  });

  await import('../public/js/app.js');
  await wait(1500);

  const ROUTES = [
    '/dashboard', '/invoices', '/invoices/new', '/invoices/1', '/invoices/1/edit',
    '/quotes', '/quotes/new', '/quotes/1', '/order-confirmations', '/delivery-notes', '/clients', '/clients/1',
    '/products', '/payments', '/banks', '/cash-book', '/assets', '/expenses', '/reports', '/update-review', '/archive', '/search', '/settings',
    '/recurring', '/dunning', '/projects', '/tasks', '/time', '/vendors', '/tutorial',
    // Settings tabs that load data of their own (instance admin: demo user = first user)
    '/settings?tab=payments', '/settings?tab=snippets', '/settings?tab=email', '/settings?tab=inbox', '/settings?tab=account', '/settings?tab=team', '/settings?tab=api', '/settings?tab=backup', '/settings?tab=system',
    // Detail pages of the XSS probe
    `/clients/${probe.client.id}`, `/invoices/${probe.invoice.id}`, `/invoices/${probe.invoice.id}/edit`, `/invoices/${probe.legacy.id}`,
    `/quotes/${probe.quote.id}`, `/quotes/${probe.accepted.id}`, `/order-confirmations/${probe.confirmation.id}`, `/delivery-notes/${probe.delivery.id}`, `/projects/${probe.project.id}`, '/search?q=XSS-Probe',
    // Pages before the sign-in (they replace the app shell, hence at the end)
    '/password-forgot', '/password-reset/ungueltiger-token-fuer-den-smoke-test',
    '/portal',
  ];

  // Mandatory texts: prove that the tab content (not just the tab bar) was loaded
  const EXPECT = {
    '/settings?tab=payments': 'Zahlungsanbieter',
    '/settings?tab=snippets': 'Neuer Textbaustein',
    '/settings?tab=email': 'Automatisch verwendet',
    '/settings?tab=inbox': 'E-Rechnungs-Postfach',
    '/settings?tab=account': 'Zwei-Faktor-Authentifizierung',
    '/settings?tab=team': 'Benutzer',
    '/settings?tab=backup': 'Backup jetzt erstellen',
    '/settings?tab=system': 'Offene Fehler',
    '/password-forgot': 'Passwort vergessen',
    '/password-reset/ungueltiger-token-fuer-den-smoke-test': 'Neues Passwort festlegen',
  };

  let pass = 0;
  let fail = 0;
  console.log(`\n== Belegbaum UI smoke test (language: ${UI_LOCALE}) ==`);
  if (!document.querySelector('.layout')) {
    console.log('  ✗ The app shell was not rendered');
    fail++;
  } else {
    console.log('  ✓ App shell rendered');
    pass++;
  }

  /** Check the current view: error card, mandatory text, XSS and double escaping. `missing` reports missing content. */
  const judge = (route, missing = false) => {
    const view = document.querySelector('#view') || document.querySelector('#portal-view') || document.querySelector('#app');
    const text = (view?.textContent || '').replace(/\s+/g, ' ').trim();
    // Recognise the router's error card (app.js) – also for messages without a status code
    const errorCard = [...(view?.querySelectorAll('.card h2') || [])].some((h) => ['Fehler', 'Error', 'Diese Seite ließ sich nicht laden', 'This page could not be loaded'].includes(h.textContent.trim()));
    const bad =
      missing ||
      !view ||
      errorCard ||
      (UI_LOCALE === 'de' && EXPECT[route] && !text.includes(EXPECT[route])) ||
      /Fehler \d|Error \d|konnte nicht geladen|could not be loaded|is not a function|is not defined|Cannot (?:read|set) properties|TypeError/i.test(text);
    const injected = document.querySelector('[data-xss]');
    // Counter-check to the XSS probe: markup or entities as visible text mean double escaping (e.g. a
    // string with markup in an html`` template). The payload itself (`<b …>`) is exempt.
    // In attribute context double escaping shows up as an entity in the field value.
    const values = [...(view?.querySelectorAll('input, textarea') || [])].map((el) => el.value).join(' ');
    // Escaped attribute fragments (e.g. 'disabled title="…"' as a string) fall apart into attributes such as
    // `hinterlegt&quot;`.
    const brokenAttr = [...(view?.querySelectorAll('*') || [])]
      .flatMap((el) => [...el.attributes])
      .find((a) => /[&;"']/.test(a.name) || /^["']/.test(a.value));
    const leaked =
      text.match(
        /<\/?(?:a|br|button|code|div|em|form|h[1-6]|img|input|label|li|ol|option|p|select|small|span|strong|svg|table|tbody|td|th|thead|tr|ul)\b[^<>]*>|&(?:lt|gt|amp|quot|#39);/i
      ) ||
      values.match(/&(?:lt|gt|amp|quot|#39);/) ||
      (brokenAttr && [`Attribute ${brokenAttr.name}="${brokenAttr.value}"`]);
    if (injected) {
      console.log(`  ✗ ${route.padEnd(18)} XSS: unfiltered HTML in the DOM (${injected.outerHTML.slice(0, 80)})`);
      injected.removeAttribute('data-xss');
      fail++;
    } else if (leaked) {
      console.log(`  ✗ ${route.padEnd(18)} escaped twice – visible: "${leaked[0].slice(0, 60)}"`);
      fail++;
    } else if (bad) {
      console.log(`  ✗ ${route.padEnd(18)} ${text.slice(0, 100)}`);
      fail++;
    } else {
      console.log(`  ✓ ${route.padEnd(18)} ${text.slice(0, 50)}…`);
      pass++;
    }
  };

  // Cash basis report: a tab without a route of its own; without the switch it is missing
  dom.window.location.hash = '#/reports';
  dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  await wait(650);
  document.querySelector('#report-tabs [data-tab="cash-basis"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(650);
  judge('/reports#cash-basis', document.querySelectorAll('table.cash-basis').length !== 2);
  document.querySelector('#report-tabs [data-tab="vat-return"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(650);
  judge('/reports#vat-return', document.querySelectorAll('table.vat-return').length !== 1);

  // Report builder (tab without a route of its own, before "/portal", which replaces the app shell): load the saved XSS
  // report – that also runs it
  dom.window.location.hash = '#/reports';
  dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  await wait(650);
  document.querySelector('#report-tabs [data-tab="builder"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(650);
  const savedSelect = /** @type {any} */ (document.querySelector('#rb-saved'));
  if (savedSelect) savedSelect.value = String(probe.report.id);
  document.querySelector('#rb-load')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(900);
  judge('/reports#builder', !document.querySelector('#rb-result table') || !document.querySelector('#rb-filters [data-frow]'));

  for (const route of ROUTES) {
    dom.window.location.hash = '#' + route;
    dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    await wait(650);
    judge(route);
  }

  // Clean up the XSS probe (without influence on the result)
  await api('POST', `/invoices/${probe.legacy.id}/status`, { status: 'cancelled' }).catch(() => {});
  for (const [url, id] of [
    ['/delivery-notes', probe.delivery.id], ['/order-confirmations', probe.confirmation.id], ['/quotes', probe.accepted.id], ['/payments', probe.payment.payment_id], ['/invoices', probe.invoice.id], ['/quotes', probe.quote.id], ['/tasks', probe.task.id],
    ['/projects', probe.project.id], ['/expenses', probe.expense.id], ['/vendors', probe.vendor.id],
    ['/expenses', probe.einvoice.id], ['/vendors', probe.einvoice.vendor_id],
    ['/products', probe.product.id], ['/clients', probe.client.id],
    ['/reports/saved', probe.report.id], ['/text-snippets', probe.snippet.id], ['/email/templates', probe.template.id],
  ]) {
    await fetch(`/api${url}/${id}`, { method: 'DELETE' }).catch(() => {});
  }

  await setUiLocale('de').catch(() => {});

  if (i18nWarnings.length) {
    console.log('  ✗ Dictionary: ' + i18nWarnings.length + ' missing keys/translations\n    ' + [...new Set(i18nWarnings)].join('\n    '));
    fail++;
  }
  console.log('\nResult: ' + pass + ' passed, ' + fail + ' failed');
  if (errors.length) {
    console.log('JS errors:\n  ' + errors.join('\n  '));
    fail += errors.length;
  }
  process.exit(fail === 0 ? 0 : 1);
} catch (e) {
  console.error('UI test aborted:', e.message);
  process.exit(1);
}
