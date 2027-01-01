'use strict';

/**
 * From an empty database to the e-invoice that arrived: a newcomer creates the account, follows the track "Deine erste Rechnung",
 * sets up the mail server and sends the invoice. Clicks through the real interface in jsdom against the real server; the mail server is
 * a receiver on this computer. The script for people goes the same way (see AGENTS.md).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');
const { pathToFileURL } = require('url');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: enabled ? false : 'BELEGBAUM_TEST_DB is not set (integration test)' };

/** @type {any} */
let app;
/** @type {any} */
let smtp;
/** @type {any} */
let browser;
/** @type {any} */
let document;
/** @type {any} */
let window;
/** @type {any} */
let location;
const saved = [];
/** Requests of the interface still on their way. */
let pending = 0;

/** Waits until `fn` returns something; a missing element would otherwise only show as a wrong result later. */
async function until(what, fn, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const hit = await fn();
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`Not reached: ${what}\n${document.body.textContent.replace(/\s+/g, ' ').slice(-600)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
/** The page loads figures in the background: let that finish before the session or the server ends. */
async function settled() {
  for (let quiet = 0; quiet < 10; quiet = pending ? 0 : quiet + 1) await new Promise((r) => setTimeout(r, 30));
}
const $ = (sel) => document.querySelector(sel);
const see = (sel) => until(sel, () => $(sel));
const click = async (sel) => (await see(sel)).click();
const modal = (sel) => `#modal-root ${sel}`;
async function fill(form, values) {
  await see(form);
  for (const [name, value] of Object.entries(values)) $(`${form} [name="${name}"]`).value = value;
}
const submit = (form) => $(form).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
/** The bar at the bottom names the next step and leads there. */
const nextStep = (title) => until(`next step: ${title}`, () => [...document.querySelectorAll('#guide-pill [data-next]')].find((b) => b.textContent.includes(title)));

/** The server as a process of its own: with the browser globals of jsdom around it, PDFKit would look for its files on the web. */
async function startServer() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = /** @type {net.AddressInfo} */ (probe.address());
  await new Promise((resolve) => probe.close(resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-first-'));
  let log = '';
  const child = spawn(process.execPath, [path.join(__dirname, '../../src/server.js')], {
    env: {
      ...process.env, PORT: String(port), NODE_ENV: 'test', BELEGBAUM_SCHEDULER: '0', BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1', BELEGBAUM_ADMIN_EMAILS: '',
      BELEGBAUM_BACKUP_DIR: path.join(dir, 'backups'), BELEGBAUM_UPLOAD_DIR: path.join(dir, 'uploads'),
    },
  });
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { log = (log + d).slice(-4000); });
  const base = `http://127.0.0.1:${port}`;
  for (const end = Date.now() + 15000; ; ) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
    if (child.exitCode !== null || Date.now() > end) throw new Error(`The server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    base,
    async close() {
      const gone = once(child, 'exit');
      child.kill();
      await gone;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

before(async () => {
  if (!enabled) return;
  const { HttpClient } = require('../helpers/httpApp');
  const { smtpServer } = require('../helpers/smtpServer');
  const testDb = require('../helpers/testDb');
  await testDb.init();
  await testDb.reset(); // the copy may still hold what another test file left
  smtp = await smtpServer();
  app = await startServer();
  browser = new HttpClient(app.base); // holds the session cookie that jsdom does not pass on

  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div><div id="modal-root"></div><div id="toast-root"></div></body></html>', { url: `${app.base}/`, pretendToBeVisual: true });
  ({ document, location } = dom.window);
  window = dom.window;
  Object.defineProperty(dom.window.navigator, 'language', { value: 'de-DE', configurable: true });
  Object.defineProperty(dom.window.navigator, 'languages', { value: ['de-DE'], configurable: true });
  for (const k of ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'CustomEvent', 'Event', 'HTMLElement', 'Element', 'FormData', 'MutationObserver']) {
    Object.defineProperty(global, k, { value: k === 'window' ? dom.window : dom.window[k], configurable: true, writable: true });
  }
  // A downloaded file: keep it instead of opening the save dialog
  dom.window.URL.createObjectURL = (/** @type {any} */ blob) => { saved.push(blob); return 'blob:test'; };
  dom.window.URL.revokeObjectURL = () => {};
  Object.defineProperty(global, 'URL', { value: dom.window.URL, configurable: true, writable: true });
  dom.window.HTMLAnchorElement.prototype.click = function click() {
    if (this.download) return; // jsdom would try to open the file
    this.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  };
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const realFetch = globalThis.fetch;
  global.fetch = async (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (browser.cookies.size) headers.set('Cookie', [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    pending++;
    const res = await realFetch(new globalThis.URL(String(url), app.base).href, { ...options, headers }).finally(() => { pending--; });
    for (const c of res.headers.getSetCookie()) {
      const [, name, value] = c.split(';')[0].match(/^([^=]+)=(.*)$/);
      browser.cookies.set(name.trim(), value);
    }
    return res;
  };
  await import(pathToFileURL(path.join(__dirname, '../../public/js/app.js')).href);
});

after(async () => {
  if (!enabled) return;
  await settled();
  window.close();
  smtp.server.close();
  await app.close();
  await require('../helpers/testDb').db.pool.end();
});

test('an empty installation starts with creating the account', opts, async () => {
  await see('#auth-form [name=company_name]');
  await fill('#auth-form', { name: 'Erika Beispiel', company_name: 'Tischlerei Beispiel', email: 'erika@example.org', password: 'geheim-2027' });
  submit('#auth-form');
  await click('[data-start]');
});

test('company details, client and draft, each step leading to the next', opts, async () => {
  await click('.tut-track-step.is-next [data-show=company_profile]');
  await fill('#company-form', { address1: 'Beispielweg 1', postal_code: '12345', city: 'Musterstadt', tax_number: '12/345/67890' });
  submit('#company-form');
  (await nextStep('Ersten Kunden anlegen')).click();

  await click('#new-client');
  await fill(modal('form'), { name: 'Muster GmbH', address1: 'Musterstr. 2', postal_code: '54321', city: 'Beispielhausen' });
  await click(modal('[data-save]'));
  (await nextStep('Rechnung als Entwurf anlegen')).click();

  await until('invoice list', () => location.hash === '#/invoices' && $('#view a[href="#/invoices/new"]'));
  location.hash = '#/invoices/new';
  await see('#save-doc-end');
  $('.item-row [data-f=description]').value = 'Regal nach Maß';
  $('.item-row [data-f=unit_price]').value = '450,50';
  await click('#save-doc-end');
});

test('before issuing it asks for the bank details and leads there and back', opts, async () => {
  await nextStep('Rechnung ausstellen');
  await click('#btn-issue');
  await see('#missing-details');
  assert.equal($('#missing-details').children.length, 1, 'only the bank details are missing');
  const fix = $(modal('a.btn.primary')).getAttribute('href');
  assert.match(fix, /tab=payments&need=bank_details/);
  location.hash = fix;
  $(modal('a.btn.primary')).onclick();
  await see('#bank-form .need');
  await fill('#bank-form', { bank_details: 'IBAN DE89 3704 0044 0532 0130 00' });
  submit('#bank-form');
  await click('#btn-issue');
  await until('confirmation without gaps', () => $(modal('.btn.primary')) && !$('#missing-details'));
  await click(modal('.btn.primary'));
  await nextStep('PDF ansehen');
});

test('without a mail server the dialog offers the PDF, which is the e-invoice', opts, async () => {
  await click('#btn-send');
  await see(modal('.need-note')); // the client has no address yet: the form says why it is open
  await fill('#client-form', { email: 'einkauf@example.org' });
  await click(modal('[data-save]'));
  await click(modal('[data-pdf]')); // and goes on to the mail by itself
  await until('download', () => saved.length);
  assert.equal(smtp.mails.length, 0);
  const { extractXmlFromPdf } = require('../../src/einvoiceImport');
  assert.match(String(extractXmlFromPdf(Buffer.from(await saved[0].arrayBuffer()))), /CrossIndustryInvoice/);
});

test('the test mail uses what stands in the form, then the e-invoice arrives', opts, async () => {
  const invoice = location.hash;
  location.hash = '#/settings?tab=email';
  await fill('#smtp-form', { smtp_host: '127.0.0.1', smtp_port: String(smtp.port) });
  await click('#test-mail');
  await until('test mail', () => smtp.mails.length === 1);

  location.hash = invoice;
  await click('#btn-send');
  await see('#mail-form');
  submit('#mail-form');
  await until('mail with the invoice', () => smtp.mails.length === 2);

  const mail = smtp.mails[1];
  assert.deepEqual(mail.to, ['einkauf@example.org']);
  const pdf = mail.data.split(/\r\n--/).find((p) => /^Content-Type: application\/pdf/im.test(p));
  assert.ok(pdf, 'the mail carries a PDF');
  const { parseEinvoice } = require('../../src/einvoiceImport');
  const parsed = parseEinvoice(Buffer.from(pdf.slice(pdf.indexOf('\r\n\r\n')).replace(/\s+/g, ''), 'base64'));
  const text = JSON.stringify(parsed);
  assert.match(text, /Tischlerei Beispiel/);
  assert.match(text, /536\.1/, '450.50 plus 19 % VAT');
  assert.match(text, /DE89370400440532013000/);
});

test('signing out leads to the sign-in, no longer to the first account', opts, async () => {
  await settled();
  await click('#logout');
  await see('#auth-form');
  await settled();
  assert.equal($('#auth-form [name=company_name]'), null);
});
