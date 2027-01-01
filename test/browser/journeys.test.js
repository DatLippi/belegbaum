'use strict';

/**
 * The ten most important journeys in Firefox and WebKit, the engine of Safari: from creating the account to the client who opens the
 * invoice in the portal. Real keys, clicks and taps against the real server; the amounts are then read from the API and the page.
 * Runs only with BELEGBAUM_BROWSER=firefox|webkit|chromium (`npm run test:browsers`), because it needs the browsers of Playwright.
 *
 * The journeys of a run build on one another. After a failure the rest of this run is skipped, as it would only fail for the same reason.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const engine = process.env.BELEGBAUM_BROWSER || '';
const enabled = !!engine && process.env.BELEGBAUM_TEST_DB === '1';
const skip = enabled ? false : 'BELEGBAUM_BROWSER is not set (npm run test:browsers)';
/** Pictures of failures; the CI keeps them. */
const picturesDir = process.env.BELEGBAUM_BROWSER_PICTURES || '';

const DESKTOP = { viewport: { width: 1366, height: 850 } };
// Firefox has no `isMobile` in Playwright; width and touch are what the interface reacts to
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, ...(engine === 'firefox' ? {} : { isMobile: true, deviceScaleFactor: 2 }) };
const RUNS = [
  { name: 'desktop, browser in German', device: DESKTOP, locale: 'de-DE' },
  { name: 'phone, browser in German', device: PHONE, locale: 'de-DE' },
  { name: 'desktop, browser in English', device: DESKTOP, locale: 'en-US' },
  { name: 'phone, browser in English', device: PHONE, locale: 'en-US' },
];

const PASSWORD = 'geheim-2027';
const PORTAL_PASSWORD = 'portal-2027';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

/** An amount as the page writes it, in German or in English: the portal speaks the language of the company, not that of the browser. */
const written = (/** @type {number} */ amount) => ['de-DE', 'en-US'].map((l) => amount.toLocaleString(l, { minimumFractionDigits: 2 }));

/** @type {any} */
let browser;

before(async () => {
  if (!enabled) return;
  browser = await require('playwright')[engine].launch();
});
after(async () => {
  if (!enabled) return;
  await browser?.close();
  await require('../helpers/testDb').db.pool.end();
});

const device = process.env.BELEGBAUM_BROWSER_DEVICE || '';
const chosen = RUNS.filter((run) => run.name.startsWith(device));
if (!chosen.length) throw new Error(`BELEGBAUM_BROWSER_DEVICE is desktop or phone, not "${device}"`); // otherwise nothing would run and look green

for (const run of chosen) describe(`${engine}: ${run.name}`, { skip }, () => journeys(run));

/* global document */ // used in functions that run in the page
function journeys(/** @type {typeof RUNS[number]} */ run) {
  const touch = run.device === PHONE;
  /** @type {any} */
  let app;
  /** @type {any} */
  let context;
  /** @type {any} */
  let page;
  /** @type {string[]} */
  const problems = [];
  let broken = false;
  /** What a later journey needs from an earlier one. */
  const known = { client: 0, invoice: 0, invoiceNumber: '' };

  before(async () => {
    const testDb = require('../helpers/testDb');
    const { startServer } = require('../helpers/serverProcess');
    await testDb.init();
    await testDb.reset();
    app = await startServer();
    ({ context, page } = await visitor());
  });
  after(async () => {
    await context?.close();
    await app?.close();
  });

  /** A person with a browser of their own: no cookies and nothing stored. */
  async function visitor() {
    const own = await browser.newContext({ ...run.device, locale: run.locale, timezoneId: 'Europe/Berlin', acceptDownloads: true });
    own.setDefaultTimeout(10000);
    const tab = await own.newPage();
    tab.on('pageerror', (/** @type {Error} */ e) => problems.push(`script error: ${e.message}`));
    tab.on('console', (/** @type {any} */ m) => {
      // A refused sign-in and the question whether someone is signed in answer with 401, and the browser reports that
      if (m.type() === 'error' && !/\b401\b/.test(m.text())) problems.push(`console: ${m.text()}`);
    });
    return { context: own, page: tab };
  }

  /** One journey: no errors in the console and no page wider than the screen; on failure a picture. */
  function journey(/** @type {string} */ name, /** @type {() => Promise<void>} */ steps) {
    test(name, async (t) => {
      if (broken) return t.skip('an earlier journey of this run failed');
      problems.length = 0;
      try {
        await steps();
        await fits(page);
        assert.deepEqual(problems, []);
      } catch (e) {
        broken = true;
        if (picturesDir) {
          fs.mkdirSync(picturesDir, { recursive: true });
          await page.screenshot({ path: path.join(picturesDir, `${`${engine} ${run.name} ${name}`.replace(/\W+/g, '-')}.png`) }).catch(() => {});
        }
        throw e;
      }
    });
  }

  async function fits(/** @type {any} */ tab) {
    // Not `innerWidth`: a browser on a phone may zoom out for a page that is too wide, and then it grows along
    const extra = (await tab.evaluate(() => document.documentElement.scrollWidth)) - run.device.viewport.width;
    assert.ok(extra <= 1, `the page ${tab.url()} is ${extra}px wider than the screen`);
  }
  const press = (/** @type {string} */ selector, tab = page) => (touch ? tab.locator(selector).first().tap() : tab.locator(selector).first().click());
  /** Replaces what stands in a field, key by key as a person does. */
  async function type(/** @type {string} */ selector, /** @type {string} */ text, tab = page) {
    const field = tab.locator(selector).first();
    await field.fill('');
    await field.pressSequentially(text);
  }
  /** Saving where the page stays as it is. The success message is no sign: the one of an earlier save may still be there. */
  async function saved(/** @type {string} */ url, /** @type {() => Promise<void>} */ save) {
    const [res] = await Promise.all([
      page.waitForResponse((/** @type {any} */ r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === url),
      save(),
    ]);
    assert.equal(res.status(), 200, url);
  }
  const modal = (/** @type {string} */ selector) => `#modal-root ${selector}`;
  const modalGone = () => page.locator('#modal-root > *').first().waitFor({ state: 'detached' });
  /** Through the menu, which is a drawer on narrow screens. */
  async function menu(/** @type {string} */ hash) {
    await fits(page);
    if (await page.locator('#menu-toggle').isVisible()) await press('#menu-toggle');
    await press(`#sidebar .nav a[href="${hash}"]`);
    await page.waitForURL(`**/${hash}`);
  }
  async function get(/** @type {string} */ url) {
    const res = await context.request.get(`${app.base}/api${url}`);
    assert.equal(res.status(), 200, url);
    return (await res.json()).data;
  }
  async function shows(/** @type {string} */ selector, /** @type {number} */ amount, tab = page) {
    const end = Date.now() + 10000;
    for (;;) {
      const text = await tab.locator(selector).first().innerText();
      // Not as a part of a larger amount
      if (written(amount).some((w) => text.split(/[^\d.,]+/).includes(w))) return;
      if (Date.now() > end) assert.fail(`${selector} does not show ${amount}: ${text.slice(0, 800)}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  /** The ID of the document on the page, once its detail view is there. */
  async function documentId(/** @type {string} */ kind, except = 0) {
    await page.waitForURL((/** @type {URL} */ url) => new RegExp(`^#/${kind}/\\d+$`).test(url.hash) && !url.hash.endsWith(`/${except}`));
    return Number(new URL(page.url()).hash.split('/').pop());
  }
  async function download(/** @type {string} */ selector, tab = page) {
    const [file] = await Promise.all([tab.waitForEvent('download'), press(selector, tab)]);
    return fs.readFileSync(await file.path());
  }
  const einvoiceIn = (/** @type {Buffer} */ pdf) => String(require('../../src/einvoiceImport').extractXmlFromPdf(pdf));

  journey('1 create the account and enter the company details', async () => {
    await page.goto(app.base);
    await page.locator('#auth-form [name=company_name]').waitFor();
    assert.equal(await page.locator('#auth-lang').inputValue(), run.locale.slice(0, 2), 'the language of the browser is suggested');
    await type('#auth-form [name=name]', 'Erika Beispiel');
    await type('#auth-form [name=company_name]', 'Tischlerei Beispiel');
    await type('#auth-form [name=email]', 'erika@example.org');
    await type('#auth-form [name=password]', PASSWORD);
    await press('#auth-form [type=submit]');
    await press('[data-start]');
    await press('.tut-track-step.is-next [data-show=company_profile]');
    await press('.driver-popover-close-btn'); // the tutorial points at the form
    for (const [name, value] of Object.entries({ address1: 'Beispielweg 1', postal_code: '12345', city: 'Musterstadt', tax_number: '12/345/67890' })) {
      await type(`#company-form [name=${name}]`, value);
    }
    await saved('/api/settings/company', () => press('#company-form [type=submit]'));
    await page.goto(`${app.base}/#/settings?tab=payments`);
    await type('#bank-form [name=bank_details]', 'IBAN DE89 3704 0044 0532 0130 00');
    await saved('/api/settings/company', () => press('#bank-form [type=submit]'));
    const company = await get('/settings/company');
    assert.equal(company.city, 'Musterstadt');
    assert.match(company.bank_details, /DE89/);
  });

  journey('2 sign out and sign in again', async () => {
    await press('#user-btn');
    await press('#logout');
    await type('#auth-form [name=email]', 'erika@example.org');
    await type('#auth-form [name=password]', 'wrong-password');
    await press('#auth-form [type=submit]');
    await page.locator('.toast.error').first().waitFor();
    await type('#auth-form [name=password]', PASSWORD);
    await press('#auth-form [type=submit]');
    await page.locator('#user-btn').waitFor();
    await page.reload();
    await page.locator('#user-btn').waitFor(); // the session survives loading the page again
  });

  journey('3 create a client', async () => {
    await menu('#/clients');
    await press('#new-client');
    for (const [name, value] of Object.entries({ name: 'Müller & Söhne GmbH', email: 'einkauf@example.org', address1: 'Musterstr. 2', postal_code: '54321', city: 'Beispielhausen' })) {
      await type(modal(`#client-form [name=${name}]`), value);
    }
    await press(modal('[data-save]'));
    await modalGone();
    await page.getByText('Müller & Söhne GmbH').first().waitFor();
    const [client] = await get('/clients');
    assert.equal(client.name, 'Müller & Söhne GmbH');
    known.client = client.id;
  });

  journey('4 write an invoice with amounts in German notation and issue it', async () => {
    await menu('#/invoices');
    await press('#view a[href="#/invoices/new"]');
    await type('.item-row [data-f=description]', 'Regal nach Maß');
    await type('.item-row [data-f=quantity]', '2,5');
    await type('.item-row [data-f=unit_price]', '1.234,56');
    await press('#add-item');
    await type('.item-row:nth-child(2) [data-f=description]', 'Montage');
    await type('.item-row:nth-child(2) [data-f=unit_price]', '450,50');
    // 2.5 × 1,234.56 + 450.50 = 3,536.90 net; 19 % VAT = 672.01
    await shows('#t-total', 4208.91);
    await press('#save-doc-end');
    known.invoice = await documentId('invoices');
    await press('#btn-issue');
    await press(modal('.btn.primary'));
    await page.locator('#btn-pay').waitFor();
    const invoice = await get(`/invoices/${known.invoice}`);
    assert.deepEqual([invoice.status, Number(invoice.subtotal), Number(invoice.tax_total), Number(invoice.total)], ['sent', 3536.9, 672.01, 4208.91]);
    await shows('#view', 4208.91);
    known.invoiceNumber = invoice.number;
  });

  journey('5 open the PDF, which is the e-invoice', async () => {
    const pdf = await download('#btn-pdf');
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const xml = einvoiceIn(pdf);
    assert.match(xml, /CrossIndustryInvoice/);
    assert.match(xml, /4208\.91/);
  });

  journey('6 record a part payment and the rest', async () => {
    await press('#btn-pay');
    await type(modal('#pay-form [name=amount]'), '1.000,50');
    await press(modal('[data-save]'));
    await modalGone();
    await shows('#view', 3208.41);
    await press('#btn-pay');
    await page.locator(modal('#pay-form')).waitFor(); // the open amount is filled in already
    await press(modal('[data-save]'));
    await modalGone();
    await page.locator('#btn-pay').waitFor({ state: 'detached' });
    const invoice = await get(`/invoices/${known.invoice}`);
    assert.deepEqual([invoice.status, Number(invoice.balance)], ['paid', 0]);
    assert.deepEqual((await get('/payments')).map((/** @type {any} */ p) => Number(p.amount)).sort(), [1000.5, 3208.41]);
  });

  journey('7 record an expense with its receipt', async () => {
    await menu('#/expenses');
    await press('#new-exp');
    await type(modal('[name=amount]'), '119,00');
    await type(modal('[name=tax_amount]'), '19,00');
    await type(modal('[name=vendor]'), 'Holzhandel Beispiel');
    // On the phone a photo, which the browser makes smaller and turns into a JPEG; on the desktop a file
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(modal(`[data-pick=${touch ? 'camera' : 'file'}]`))]);
    await chooser.setFiles(touch
      ? { name: 'photo.png', mimeType: 'image/png', buffer: await page.screenshot() }
      : { name: 'receipt.pdf', mimeType: 'application/pdf', buffer: PDF });
    await page.locator(modal('.receipt-tile')).waitFor();
    await press(modal('[data-save]'));
    await modalGone();
    const [expense] = await get('/expenses');
    assert.deepEqual([Number(expense.amount), Number(expense.tax_amount), expense.vendor], [119, 19, 'Holzhandel Beispiel']);
    const [receipt] = await get(`/expenses/${expense.id}/receipts`);
    assert.deepEqual([receipt.filename, receipt.mime], touch ? ['photo.jpg', 'image/jpeg'] : ['receipt.pdf', 'application/pdf']);
    const stored = await (await context.request.get(`${app.base}/api/expenses/${expense.id}/receipts/${receipt.id}`)).body();
    if (touch) assert.equal(stored.subarray(0, 3).toString('hex'), 'ffd8ff');
    else assert.deepEqual(stored, PDF);
    await shows('#exp-list', 119);
  });

  journey('8 turn a quote into an invoice', async () => {
    await menu('#/quotes');
    await press('#view a[href="#/quotes/new"]');
    await type('.item-row [data-f=description]', 'Tisch aus Eiche');
    await type('.item-row [data-f=quantity]', '3');
    await type('.item-row [data-f=unit_price]', '80,40');
    await press('#save-doc-end');
    await documentId('quotes');
    await press('#btn-convert');
    await press(modal('.btn.primary'));
    const invoice = await get(`/invoices/${await documentId('invoices')}`);
    // 3 × 80.40 = 241.20 net; 19 % VAT = 45.83
    assert.deepEqual([invoice.status, Number(invoice.total), invoice.client_id], ['draft', 287.03, known.client]);
    await shows('#view', 287.03);
  });

  journey('9 look at the tax report', async () => {
    await menu('#/reports');
    await press('#report-tabs [data-tab=tax-summary]');
    // Only the issued invoice counts, not the draft; input tax from the expense
    await shows('#report-body', 3536.9);
    await shows('#report-body', 672.01);
    await shows('#report-body', 653.01);
  });

  journey('10 the client opens the invoice in the portal', async () => {
    await page.goto(`${app.base}/#/clients/${known.client}`);
    await press('#portal-btn');
    await page.locator(modal('#portal-enabled')).check();
    await type(modal('#portal-pass'), PORTAL_PASSWORD);
    await press(modal('[data-save]'));
    await modalGone();

    const guest = await visitor();
    try {
      await guest.page.goto(`${app.base}/#/portal`);
      await type('#portal-login [name=email]', 'einkauf@example.org', guest.page);
      await type('#portal-login [name=password]', PORTAL_PASSWORD, guest.page);
      await press('#portal-login [type=submit]', guest.page);
      await guest.page.locator('#portal-view .kpi').first().waitFor();
      if (await guest.page.locator('.menu-toggle').isVisible()) await press('.menu-toggle', guest.page);
      await press('#portal-sidebar [data-tab=invoices]', guest.page);
      await guest.page.locator('#portal-view').getByText(known.invoiceNumber).waitFor();
      await shows('#portal-view', 4208.91, guest.page);
      await fits(guest.page);
      assert.match(einvoiceIn(await download(`#portal-view [data-pdf="${known.invoice}"]`, guest.page)), /4208\.91/);
    } finally {
      await guest.context.close();
    }
  });
}
