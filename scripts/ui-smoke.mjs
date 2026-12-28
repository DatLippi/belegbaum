// Frontend-Smoke-Test: lädt die SPA-Module in jsdom und navigiert durch alle Seiten.
// Voraussetzung: laufender Server (http://localhost:3000) mit Demo-Daten (`npm run seed`).
// Aufruf: npm run test:ui   (Oberflächensprache Englisch: BELEGBAUM_UI_LOCALE=en npm run test:ui)
import { JSDOM } from 'jsdom';

const BASE = process.env.BELEGBAUM_URL || 'http://localhost:3000';
// Oberflächensprache des Demo-Benutzers für diesen Lauf (am Ende wieder Deutsch)
const UI_LOCALE = process.env.BELEGBAUM_UI_LOCALE || 'de';
// Node-eigene Klassen für Datei-Uploads der Probe (die globalen werden unten durch die jsdom-Varianten ersetzt)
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
  // Der delegierte Klick-Listener in app.js prüft `e.target instanceof Element` (Klicks mit `bubbles: true`)
  Element: dom.window.Element,
  FormData: dom.window.FormData,
  Blob: dom.window.Blob,
  URL: dom.window.URL,
  URLSearchParams: dom.window.URLSearchParams,
  // app.js beschriftet Listen-Zellen für die Handy-Ansicht per MutationObserver (labelStackTables in ui.js)
  MutationObserver: dom.window.MutationObserver,
};
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(global, k, { value: v, configurable: true, writable: true });
}

const errors = [];
process.on('unhandledRejection', (e) => errors.push('unhandledRejection: ' + (e?.message || e)));
dom.window.addEventListener('error', (e) => errors.push('windowError: ' + (e.error?.message || e.message)));
// Fehlende Wörterbuch-Schlüssel bzw. Übersetzungen meldet `at()` (i18n/admin.js) per console.warn – sie zählen als Fehler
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
  if (!loginRes.ok) throw new Error('Login fehlgeschlagen – läuft der Server und wurden Demo-Daten angelegt? (' + loginRes.status + ')');
  authToken = (await loginRes.json()).token;
  const setUiLocale = (locale) =>
    fetch('/api/settings/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale }) });
  if (!(await setUiLocale(UI_LOCALE)).ok) throw new Error(`Oberflächensprache ${UI_LOCALE} ließ sich nicht setzen`);

  // XSS-Probe: Datensätze, deren Textfelder HTML enthalten – im Text- wie im Attribut-Kontext.
  // Nach jeder Seite darf kein Element mit `data-xss` im DOM stehen (sonst fehlt irgendwo esc()/html``).
  const XSS = '<b data-xss="1">XSS</b>" data-xss="2';
  const api = async (method, url, body) => {
    const res = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`XSS-Probe: ${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
    return data.data;
  };
  const item = { description: XSS, quantity: 1, unit_price: 1, tax_rate: 19 };
  const probe = {};
  probe.client = await api('POST', '/clients', { name: 'XSS-Probe ' + XSS, contact_name: XSS, email: 'xss@probe.example', address1: XSS, city: XSS, notes: XSS });
  probe.product = await api('POST', '/products', { name: 'XSS-Produkt ' + XSS, description: XSS, price: 1 });
  probe.invoice = await api('POST', '/invoices', { client_id: probe.client.id, status: 'sent', items: [item], notes: XSS, terms: XSS });
  probe.quote = await api('POST', '/quotes', { client_id: probe.client.id, items: [item], notes: XSS });
  probe.vendor = await api('POST', '/vendors', { name: 'XSS-Lieferant ' + XSS, contact_name: XSS, notes: XSS });
  probe.expense = await api('POST', '/expenses', { amount: 1, vendor: XSS, category: XSS, notes: XSS });
  probe.project = await api('POST', '/projects', { name: 'XSS-Projekt ' + XSS, description: XSS, client_id: probe.client.id });
  probe.task = await api('POST', '/tasks', { project_id: probe.project.id, description: XSS });
  // Mit Rechnungsbezug: Ohne ihn verteilt die API nur auf offene Rechnungen – der Entwurf zählt nicht, es entstünde keine Zahlung
  probe.payment = await api('POST', '/payments', { client_id: probe.client.id, invoice_id: probe.invoice.id, amount: 1, notes: XSS, transaction_reference: XSS });
  // Empfangene E-Rechnung: Lieferantenname, Rechnungsnummer und Position stammen aus fremden Dateien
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
  if (!imported.data) throw new Error(`XSS-Probe: E-Rechnung → ${JSON.stringify(imported)}`);
  probe.einvoice = imported.data.expense;
  // Report-Builder: Name und Filterwert einer gespeicherten Auswertung landen in <option> bzw. value-Attributen
  probe.report = await api('POST', '/reports/saved', {
    name: 'XSS-Auswertung ' + XSS,
    definition: { entity: 'expenses', filters: [{ field: 'category', op: 'eq', value: XSS }], group_by: ['category'], metrics: [{ fn: 'sum', field: 'amount' }] },
  });

  await import('../public/js/app.js');
  await wait(1500);

  const ROUTES = [
    '/dashboard', '/invoices', '/invoices/new', '/invoices/1', '/invoices/1/edit',
    '/quotes', '/quotes/new', '/quotes/1', '/clients', '/clients/1',
    '/products', '/payments', '/banks', '/expenses', '/reports', '/archive', '/search', '/settings',
    '/recurring', '/dunning', '/projects', '/tasks', '/time', '/vendors', '/tutorial',
    // Einstellungs-Tabs mit eigener Datenladung (Instanz-Admin: Demo-Benutzer = erster Benutzer)
    '/settings?tab=payments', '/settings?tab=inbox', '/settings?tab=account', '/settings?tab=team', '/settings?tab=api', '/settings?tab=backup', '/settings?tab=system',
    // Detailseiten der XSS-Probe
    `/clients/${probe.client.id}`, `/invoices/${probe.invoice.id}`, `/invoices/${probe.invoice.id}/edit`,
    `/quotes/${probe.quote.id}`, `/projects/${probe.project.id}`, '/search?q=XSS-Probe',
    // Seiten vor der Anmeldung (ersetzen die App-Shell, deshalb am Ende)
    '/password-forgot', '/password-reset/ungueltiger-token-fuer-den-smoke-test',
    '/portal',
  ];

  // Pflichttexte: beweisen, dass der Tab-Inhalt (nicht nur die Tab-Leiste) geladen wurde
  const EXPECT = {
    '/settings?tab=payments': 'Zahlungsanbieter',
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
  console.log(`\n== Belegbaum UI-Smoke-Test (Sprache: ${UI_LOCALE}) ==`);
  if (!document.querySelector('.layout')) {
    console.log('  ✗ App-Shell wurde nicht gerendert');
    fail++;
  } else {
    console.log('  ✓ App-Shell gerendert');
    pass++;
  }

  /** Aktuelle Ansicht prüfen: Fehlerkarte, Pflichttext, XSS und doppelte Maskierung. `missing` meldet fehlende Inhalte. */
  const judge = (route, missing = false) => {
    const view = document.querySelector('#view') || document.querySelector('#portal-view') || document.querySelector('#app');
    const text = (view?.textContent || '').replace(/\s+/g, ' ').trim();
    // Fehlerkarte des Routers (app.js) erkennen – auch bei Meldungen ohne Statuscode
    const errorCard = [...(view?.querySelectorAll('.card h2') || [])].some((h) => ['Fehler', 'Error'].includes(h.textContent.trim()));
    const bad =
      missing ||
      !view ||
      errorCard ||
      (UI_LOCALE === 'de' && EXPECT[route] && !text.includes(EXPECT[route])) ||
      /Fehler \d|Error \d|konnte nicht geladen|could not be loaded|is not a function|is not defined|Cannot read properties|TypeError/i.test(text);
    const injected = document.querySelector('[data-xss]');
    // Gegenprobe zur XSS-Probe: Markup oder Entities als sichtbarer Text heißen doppelt maskiert (z. B. ein
    // String mit Markup in einem html``-Template). Die Nutzlast selbst (`<b …>`) ist ausgenommen.
    // Im Attribut-Kontext zeigt sich doppelte Maskierung als Entity im Feldwert.
    const values = [...(view?.querySelectorAll('input, textarea') || [])].map((el) => el.value).join(' ');
    // Maskierte Attribut-Fragmente (z. B. 'disabled title="…"' als String) zerfallen in Attribute wie `hinterlegt&quot;`.
    const brokenAttr = [...(view?.querySelectorAll('*') || [])]
      .flatMap((el) => [...el.attributes])
      .find((a) => /[&;"']/.test(a.name) || /^["']/.test(a.value));
    const leaked =
      text.match(
        /<\/?(?:a|br|button|code|div|em|form|h[1-6]|img|input|label|li|ol|option|p|select|small|span|strong|svg|table|tbody|td|th|thead|tr|ul)\b[^<>]*>|&(?:lt|gt|amp|quot|#39);/i
      ) ||
      values.match(/&(?:lt|gt|amp|quot|#39);/) ||
      (brokenAttr && [`Attribut ${brokenAttr.name}="${brokenAttr.value}"`]);
    if (injected) {
      console.log(`  ✗ ${route.padEnd(18)} XSS: ungefiltertes HTML im DOM (${injected.outerHTML.slice(0, 80)})`);
      injected.removeAttribute('data-xss');
      fail++;
    } else if (leaked) {
      console.log(`  ✗ ${route.padEnd(18)} doppelt maskiert – sichtbar: „${leaked[0].slice(0, 60)}“`);
      fail++;
    } else if (bad) {
      console.log(`  ✗ ${route.padEnd(18)} ${text.slice(0, 100)}`);
      fail++;
    } else {
      console.log(`  ✓ ${route.padEnd(18)} ${text.slice(0, 50)}…`);
      pass++;
    }
  };

  // Report-Builder (Tab ohne eigene Route, vor „/portal“, das die App-Shell ersetzt): gespeicherte XSS-Auswertung laden – das führt sie auch aus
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

  // XSS-Probe aufräumen (ohne Einfluss auf das Ergebnis)
  for (const [url, id] of [
    ['/payments', probe.payment.payment_id], ['/invoices', probe.invoice.id], ['/quotes', probe.quote.id], ['/tasks', probe.task.id],
    ['/projects', probe.project.id], ['/expenses', probe.expense.id], ['/vendors', probe.vendor.id],
    ['/expenses', probe.einvoice.id], ['/vendors', probe.einvoice.vendor_id],
    ['/products', probe.product.id], ['/clients', probe.client.id],
    ['/reports/saved', probe.report.id],
  ]) {
    await fetch(`/api${url}/${id}`, { method: 'DELETE' }).catch(() => {});
  }

  await setUiLocale('de').catch(() => {});

  if (i18nWarnings.length) {
    console.log('  ✗ Wörterbuch: ' + i18nWarnings.length + ' fehlende Schlüssel/Übersetzungen\n    ' + [...new Set(i18nWarnings)].join('\n    '));
    fail++;
  }
  console.log('\nErgebnis: ' + pass + ' bestanden, ' + fail + ' fehlgeschlagen');
  if (errors.length) {
    console.log('JS-Fehler:\n  ' + errors.join('\n  '));
    fail += errors.length;
  }
  process.exit(fail === 0 ? 0 : 1);
} catch (e) {
  console.error('UI-Test abgebrochen:', e.message);
  process.exit(1);
}
