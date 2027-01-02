'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const db = require('../db');
const { hashPassword, verifyPassword, denyApiToken, isAdminEmail, bumpTokenVersion, renewSession, MIN_PASSWORD, weakPassword } = require('../auth');
const { throttle, accountThrottle } = require('../security');
const { revokeResets } = require('../passwordReset');
const { normalizeEmail, log, planLockChange, businessToday, addDays, isIsoDate } = require('../utils');
const { httpError } = require('../errorHandler');
const { SECRET_FIELDS, withoutSecrets } = require('../redact');
const { sealText } = require('../secretBox');
const { isDesign, listDesigns, DEFAULT_DESIGN } = require('../pdf');
const { generatePdf, isValidLogo } = require('../pdfService');
const { requireModule } = require('../permissions');
const { parseTerms } = require('../cashDiscount');
const { TAX_MODES, isSmallBusiness } = require('../taxMode');
const { ACCOUNTS: DATEV_ACCOUNTS, CHARTS: DATEV_CHARTS, isAccount: isDatevAccount } = require('../datev');
const assets = require('../assets');
const { isForeign } = require('../companyCurrency');
const router = express.Router();
// Changing company data and starting background jobs belongs to the administration (owner/admin);
// reading the company data and one's own profile/password stay open to every user.
const adminWrite = requireModule('admin', 'write');

// Interface languages per user (admin translation); documents/portal/mails follow companies.locale.
const USER_LOCALES = ['de', 'en'];
// Look of the administration interface per user (public/js/look.js, public/css/app.css)
const USER_LOOKS = ['leitsystem', 'klassisch'];

const COMPANY_FIELDS = [
  'name', 'email', 'phone', 'website', 'address1', 'address2', 'city', 'state', 'postal_code',
  'country', 'vat_number', 'tax_number', 'currency', 'locale', 'logo', 'invoice_prefix', 'invoice_next_number',
  'quote_prefix', 'quote_next_number', 'payment_prefix', 'payment_next_number', 'invoice_terms',
  'invoice_footer', 'payment_terms_days', 'tax_label', 'credit_prefix', 'credit_next_number',
  'proforma_prefix', 'proforma_next_number', 'order_confirmation_prefix', 'order_confirmation_next_number',
  'delivery_note_prefix', 'delivery_note_next_number', 'order_confirmation_number_pattern', 'delivery_note_number_pattern', 'datev_consultant_number', 'datev_client_number',
  'datev_chart', ...Object.keys(DATEV_ACCOUNTS), 'invoice_number_pattern', 'quote_number_pattern',
  'credit_number_pattern', 'proforma_number_pattern', 'payment_number_pattern', 'bank_details',
  'default_tax_mode', 'stripe_secret', 'stripe_publishable', 'stripe_webhook_secret', 'portal_welcome',
  'brand_color', 'pdf_design', 'lock_date', 'lock_note', 'reminder_before_enabled', 'reminder_before_days', 'dunning_enabled',
  'dunning_interest_rate',
  'track_email_opens', 'zugferd', 'lock_prices', 'small_business', 'small_business_from', 'small_business_until', 'small_business_watch', 'business_start',
  'cash_basis_report', 'vat_return_report', 'cash_book', 'asset_register', 'vat_on_receipts', 'vat_on_receipts_from', 'vat_on_receipts_until', 'cash_discount_enabled', 'cash_discount_percent', 'cash_discount_days', 'girocode',
];

/** Value of a switch from JSON or a form. */
const isOn = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';

router.get('/company', async (req, res) => {
  const company = req.can('admin', 'read') ? withoutSecrets(req.company) : require('../redact').companyForMember(req.company);
  res.json({ data: { ...company, online_payment: await require('../gatewayConfig').onlineWays(req.company) } });
});

router.put('/company', adminWrite, async (req, res) => {
  const b = req.body || {};
  // In sandbox mode store credentials only encrypted, via /api/gateways.
  if (require('../gatewayConfig').sandboxOnly() &&
      ['stripe_secret', 'stripe_publishable', 'stripe_webhook_secret'].some((field) => b[field] !== undefined && b[field] !== '')) {
    return res.status(400).json({ error: 'In sandbox mode (BELEGBAUM_SANDBOX_ONLY), enter Stripe credentials only under payment providers.' });
  }
  // Number counters positive integers; patterns/prefixes short; DATEV accounts digits only; currency ISO code
  const isSet = (f) => b[f] !== undefined && b[f] !== null && b[f] !== '';
  const badField = [
    ...['invoice_next_number', 'quote_next_number', 'payment_next_number', 'credit_next_number', 'proforma_next_number', 'order_confirmation_next_number', 'delivery_note_next_number']
      .filter((f) => isSet(f) && !(Number.isInteger(Number(b[f])) && Number(b[f]) >= 1 && Number(b[f]) < 1e9)),
    ...['invoice_prefix', 'quote_prefix', 'payment_prefix', 'credit_prefix', 'proforma_prefix', 'order_confirmation_prefix', 'delivery_note_prefix',
      'invoice_number_pattern', 'quote_number_pattern', 'order_confirmation_number_pattern', 'delivery_note_number_pattern']
      .filter((f) => isSet(f) && String(b[f]).length > 50),
    ...['datev_consultant_number', 'datev_client_number'].filter((f) => isSet(f) && !/^\d{1,9}$/.test(String(b[f]))),
    ...Object.keys(DATEV_ACCOUNTS).filter((f) => isSet(f) && !isDatevAccount(f, b[f])),
    ...(b.datev_chart !== undefined && !DATEV_CHARTS.includes(b.datev_chart) ? ['datev_chart'] : []),
    ...['small_business_from', 'small_business_until', 'business_start', 'vat_on_receipts_from', 'vat_on_receipts_until'].filter((f) => isSet(f) && !isIsoDate(b[f])),
    ...(isSet('default_tax_mode') && !TAX_MODES.includes(b.default_tax_mode) ? ['default_tax_mode'] : []),
    ...(isSet('currency') && !/^[A-Za-z]{3}$/.test(String(b.currency)) ? ['currency'] : []),
  ];
  if (badField.length) return res.status(400).json({ error: `Invalid setting: ${badField[0]}` });
  if (b.pdf_design !== undefined && !isDesign(b.pdf_design)) {
    return res.status(400).json({ error: 'Unknown PDF design' });
  }
  // Logo only as a PNG/JPEG data URL (no URLs/paths). Check only changed values: the form sends the
  // stored logo along – companies with an old logo (URL/path) should still be able to save.
  if (b.logo !== undefined && b.logo !== '' && b.logo !== req.company.logo && !isValidLogo(b.logo)) {
    return res.status(400).json({ error: 'The logo must be a PNG or JPEG image (at most 1 MB and 3000 × 3000 pixels, please upload it in the settings).' });
  }
  const limit = (f) => (b[f] === undefined ? req.company[f] : b[f]) || '';
  if (limit('small_business_from') && limit('small_business_until') && limit('small_business_from') > limit('small_business_until')) {
    return res.status(400).json({ error: 'The exemption for small businesses must not end before it starts.' });
  }
  if (limit('vat_on_receipts_from') && limit('vat_on_receipts_until') && limit('vat_on_receipts_from') > limit('vat_on_receipts_until')) {
    return res.status(400).json({ error: 'VAT on payments received must not end before it starts.' });
  }
  // Usual terms of the cash discount: both values or none
  if (b.cash_discount_percent !== undefined || b.cash_discount_days !== undefined) {
    const value = (f) => (b[f] === undefined ? req.company[f] : b[f]);
    const terms = parseTerms(value('cash_discount_percent'), value('cash_discount_days'));
    b.cash_discount_percent = terms && terms.percent;
    b.cash_discount_days = terms && terms.days;
  }
  // Period lock only forwards (GoBD finalisation): check before any writing, so that nothing is half saved
  const lockPlan = b.lock_date === undefined
    ? { changed: false }
    : planLockChange(req.company, b.lock_date, {
      isOwner: req.companyRole === 'owner',
      viaApiToken: !!req.viaApiToken,
      reason: b.lock_reason,
    });
  // Empty secret fields mean "leave unchanged" (secrets are never delivered)
  const cols = COMPANY_FIELDS.filter((f) => f !== 'lock_date' && b[f] !== undefined && !(SECRET_FIELDS.includes(f) && b[f] === ''));
  if (cols.length) {
    const values = cols.map((f) => {
      if (['invoice_next_number', 'quote_next_number', 'payment_next_number', 'payment_terms_days', 'reminder_before_days'].includes(f)) {
        return Number(b[f]) || 0;
      }
      if (f === 'reminder_before_enabled' || f === 'track_email_opens' || f === 'zugferd' || f === 'lock_prices' || f === 'dunning_enabled' || f === 'small_business' || f === 'small_business_watch' || f === 'cash_basis_report' || f === 'vat_return_report' || f === 'cash_book' || f === 'asset_register' || f === 'vat_on_receipts' || f === 'cash_discount_enabled' || f === 'girocode') {
        return isOn(b[f]);
      }
      if (['small_business_from', 'small_business_until', 'business_start', 'vat_on_receipts_from', 'vat_on_receipts_until'].includes(f)) return b[f] || null;
      if (f === 'dunning_interest_rate') return Math.min(100, Math.max(0, Number(b[f]) || 0));
      if (SECRET_FIELDS.includes(f)) return sealText(b[f]); // store only encrypted
      return b[f];
    });
    // Decides about VAT on new documents: setting and entry in the hash chain are written together or not at all
    const span = (on, from, until) => (on ? `an (ab ${from || 'unbegrenzt'}, bis ${until || 'unbegrenzt'})` : 'aus');
    const scheme = (c) => span(c.small_business, c.small_business_from, c.small_business_until);
    const receipts = (c) => span(c.vat_on_receipts, c.vat_on_receipts_from, c.vat_on_receipts_until);
    await db.tx(async (t) => {
      const before = await t.get('SELECT * FROM companies WHERE id=? FOR UPDATE', req.company.id);
      // A started cash book must be complete: it stays on and keeps its currency
      if (before.cash_book_start) {
        if (b.cash_book !== undefined && !isOn(b.cash_book)) throw httpError(409, 'A cash book that has been started cannot be switched off.');
        if (b.currency !== undefined && String(b.currency ?? '').toUpperCase() !== String(before.currency).toUpperCase()) {
          throw httpError(409, 'The currency cannot be changed, because the cash book is kept in it.');
        }
      }
      if (b.currency !== undefined && isForeign(before.currency, b.currency) && await t.get('SELECT 1 AS x FROM expenses WHERE company_id=? AND base_amount IS NOT NULL LIMIT 1', req.company.id)) {
        throw httpError(409, 'The currency cannot be changed, because foreign expenses have been converted into it.');
      }
      await t.run(`UPDATE companies SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...values, req.company.id);
      const after = await t.get('SELECT * FROM companies WHERE id=?', req.company.id);
      if (receipts(after) !== receipts(before)) {
        await log(req.company.id, req.user.id, 'company', req.company.id, 'vat_on_receipts', `Umsatzsteuer nach vereinnahmten Entgelten (§ 20 UStG): ${receipts(before)} → ${receipts(after)}`, t);
      }
      if (after.asset_register !== before.asset_register) {
        const state = (c) => (c.asset_register ? 'an' : 'aus');
        await log(req.company.id, req.user.id, 'company', req.company.id, 'asset_register', `Anlagenverzeichnis: ${state(before)} → ${state(after)}`, t);
      }
      if (scheme(after) !== scheme(before) || after.currency !== before.currency) await assets.assertAllCovered(t, after);
      if (scheme(after) === scheme(before)) return;
      await log(req.company.id, req.user.id, 'company', req.company.id, 'small_business', `Kleinunternehmer-Regelung (§ 19 UStG): ${scheme(before)} → ${scheme(after)}`, t);
    });
  }
  if (lockPlan.changed) {
    // Plan again against the current, locked state (two simultaneous changes: no lost update)
    await db.tx(async (t) => {
      const fresh = await t.get('SELECT * FROM companies WHERE id=? FOR UPDATE', req.company.id);
      const plan = planLockChange(fresh, b.lock_date, { isOwner: req.companyRole === 'owner', viaApiToken: !!req.viaApiToken, reason: b.lock_reason });
      if (!plan.changed) return;
      await t.run(
        'UPDATE companies SET lock_date=?, lock_date_set_at=?, lock_date_prev=? WHERE id=?',
        plan.lock_date,
        plan.lock_date_set_at,
        plan.lock_date_prev,
        req.company.id
      );
      // GoBD-relevant: every change (including the correction) with old → new and reason into the hash chain
      const before = fresh.lock_date ? String(fresh.lock_date).slice(0, 10) : null;
      const note = plan.correction ? ` – Korrektur binnen 24 h: ${String(b.lock_reason).trim()}` : b.lock_note ? ` (${b.lock_note})` : '';
      await log(req.company.id, req.user.id, 'company', req.company.id, 'lock_date', `Periodensperre geändert: ${before || 'keine'} → ${plan.lock_date || 'keine'}${note}`, t);
    });
  }
  const updated = await db.get('SELECT * FROM companies WHERE id=?', req.company.id);
  res.json({ data: withoutSecrets(updated) });
});

/** Sample document for the design preview (nothing is stored). */
function previewRecord(company) {
  const en = company.locale === 'en';
  const day = (offset) => addDays(businessToday(), offset);
  const small = isSmallBusiness(company, day(0));
  const items = [
    { description: en ? 'Consulting' : 'Beratung', quantity: 8, unit_price: 95, tax_rate: 19 },
    { description: en ? 'Workshop on site (incl. preparation and follow-up)' : 'Workshop vor Ort (inkl. Vor- und Nachbereitung)', quantity: 1, unit_price: 640, tax_rate: 19 },
    { description: en ? 'Software licence, annual' : 'Software-Lizenz, jährlich', quantity: 3, unit_price: 129, tax_rate: 19 },
    { description: en ? 'Travel expenses' : 'Reisekosten', quantity: 1, unit_price: 84.5, tax_rate: 7 },
    { description: en ? 'Support package' : 'Support-Paket', quantity: 2, unit_price: 49, tax_rate: 19 },
  ].map((i) => ({ ...i, tax_rate: small ? 0 : i.tax_rate, line_total: Math.round(i.quantity * i.unit_price * 100) / 100 }));
  const subtotal = items.reduce((a, i) => a + i.line_total, 0);
  const tax_total = Math.round(items.reduce((a, i) => a + (i.line_total * i.tax_rate) / 100, 0) * 100) / 100;
  const total = Math.round((subtotal + tax_total) * 100) / 100;
  return {
    number: en ? 'PREVIEW-0001' : 'VORSCHAU-0001',
    status: 'sent',
    invoice_type: 'invoice',
    invoice_date: day(0),
    due_date: day(14),
    subtotal,
    discount_total: 0,
    tax_total,
    total,
    amount_paid: 0,
    balance: total,
    tax_mode: small ? 'small_business' : 'standard',
    terms: company.invoice_terms || (en ? 'Payable within 14 days without deduction.' : 'Zahlbar innerhalb von 14 Tagen ohne Abzug.'),
    notes: en ? 'This is a sample document to preview the PDF design.' : 'Dies ist ein Beispielbeleg zur Vorschau des PDF-Designs.',
    client: {
      name: en ? 'Sample Customer Ltd.' : 'Musterkunde GmbH',
      address1: en ? '1 Sample Street' : 'Musterstraße 1',
      postal_code: '12345',
      city: en ? 'Sample City' : 'Musterstadt',
      country: 'DE',
    },
    items,
  };
}

/** PDF preview of a design with sample data of the own company (logo, brand colour); stores nothing. */
router.get('/pdf-preview', async (req, res) => {
  const design = req.query.design === undefined ? (isDesign(req.company.pdf_design) ? req.company.pdf_design : DEFAULT_DESIGN) : req.query.design;
  if (!isDesign(design)) {
    return res.status(400).json({ error: 'Unknown PDF design', designs: listDesigns().map((d) => d.id) });
  }
  const buffer = await generatePdf(previewRecord(req.company), { ...req.company, pdf_design: design }, 'invoice');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `vorschau-${design}.pdf`));
  res.send(buffer);
});

/** Available PDF designs (for the selection in the settings). */
router.get('/pdf-designs', (req, res) => res.json({ data: listDesigns() }));

/**
 * Own profile. A new email address is normalised, requires the current password
 * (`current_password`), must not be an admin address from BELEGBAUM_ADMIN_EMAILS and ends all
 * other sessions. With active mail confirmation it applies only after the link to the new address
 * (`email_pending` in the response, redeem via `POST /api/auth/email/confirm`). `locale` is the interface language,
 * `look` the look (`leitsystem`/`klassisch`) of the user. Never via an API token.
 */
router.put('/profile', denyApiToken, async (req, res) => {
  const { name, email, locale, look, current_password: currentPassword } = req.body || {};
  if (locale != null && !USER_LOCALES.includes(locale)) {
    return res.status(400).json({ error: `Invalid language (allowed: ${USER_LOCALES.join(', ')})` });
  }
  if (look != null && !USER_LOOKS.includes(look)) {
    return res.status(400).json({ error: `Invalid interface style (allowed: ${USER_LOOKS.join(', ')})` });
  }
  let nextEmail = null;
  if (email !== undefined && email !== null) {
    const addr = normalizeEmail(email);
    if (!/^[^\s@]+@[^\s@]+$/.test(addr)) return res.status(400).json({ error: 'Invalid email address' });
    if (addr !== req.user.email) nextEmail = addr;
  }
  if (nextEmail) {
    const key = accountThrottle(req, res);
    if (!key) return;
    const user = await db.get('SELECT password_hash FROM users WHERE id=?', req.user.id);
    if (!(await verifyPassword(String(currentPassword || ''), user.password_hash))) {
      throttle.fail(key);
      return res.status(400).json({ error: 'Please enter the current password to change the email address.' });
    }
    throttle.reset(key);
    if (isAdminEmail(nextEmail)) {
      return res.status(403).json({ error: 'This email address is reserved for instance administration.' });
    }
    const exists = await db.get('SELECT id FROM users WHERE lower(email)=? AND id<>?', nextEmail, req.user.id);
    if (exists) return res.status(400).json({ error: 'Email is already in use' });
  }
  // With mail confirmation a new address applies only after the link to this address (security audit 2026-12-09,
  // finding 4)
  let emailPending = null;
  const accountVerify = require('../accountVerify');
  if (nextEmail && accountVerify.verificationRequired()) {
    await accountVerify.sendEmailChange(req.user, nextEmail, require('../portalLogin').portalBaseUrl(req), require('../errorMessages').errorLocale(req));
    await log(req.company.id, req.user.id, 'user', req.user.id, 'email_change_requested', `Wechsel der E-Mail-Adresse auf ${nextEmail} angefordert`);
    emailPending = nextEmail;
    nextEmail = null;
  }
  await db.run(
    'UPDATE users SET name=COALESCE(?,name), email=COALESCE(?,email), locale=COALESCE(?,locale), look=COALESCE(?,look) WHERE id=?',
    name ?? null,
    nextEmail,
    locale ?? null,
    look ?? null,
    req.user.id
  );
  if (nextEmail) {
    await revokeResets(req.user.id); // such a link is in the previous mailbox
    const updated = await bumpTokenVersion(req.user.id);
    renewSession(res, updated);
    await log(req.company.id, req.user.id, 'user', req.user.id, 'email_changed', `E-Mail-Adresse von ${req.user.email} auf ${nextEmail} geändert`);
  }
  const data = await db.get('SELECT id,email,name,locale,look FROM users WHERE id=?', req.user.id);
  res.json(emailPending ? { data, email_pending: emailPending } : { data });
});

/** Change one's own password: failed attempts are slowed down, other sessions end. Never via an API token. */
router.put('/password', denyApiToken, async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const { current, next } = req.body || {};
  const user = await db.get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!(await verifyPassword(String(current || ''), user.password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  throttle.reset(key);
  if (!next || String(next).length < MIN_PASSWORD) {
    return res.status(400).json({ error: `New password must have at least ${MIN_PASSWORD} characters` });
  }
  const weak = weakPassword(next, { email: req.user.email });
  if (weak) return res.status(400).json({ error: weak });
  await db.run('UPDATE users SET password_hash=? WHERE id=?', await hashPassword(String(next)), req.user.id);
  await revokeResets(req.user.id);
  const updated = await bumpTokenVersion(req.user.id);
  renewSession(res, updated);
  await log(req.company.id, req.user.id, 'user', req.user.id, 'password_changed', 'Passwort geändert, andere Sitzungen beendet');
  res.json({ ok: true });
});

/**
 * Manually runs the scheduled background jobs (recurring documents/expenses, dunning) for the own company.
 * Error details go to monitoring, the client gets only the number.
 */
router.post('/run-jobs', adminWrite, async (req, res) => {
  const { runAllJobs } = require('../scheduler');
  const { errors = [], ...summary } = await runAllJobs({ companyId: req.company.id });
  res.json({ data: { ...summary, errors: errors.length } });
});

module.exports = router;
