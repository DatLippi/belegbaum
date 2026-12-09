'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const db = require('../db');
const { hashPassword, verifyPassword, denyApiToken, isAdminEmail, bumpTokenVersion, renewSession, MIN_PASSWORD, weakPassword } = require('../auth');
const { throttle, accountThrottle } = require('../security');
const { normalizeEmail, log, planLockChange, businessToday, addDays } = require('../utils');
const { SECRET_FIELDS, withoutSecrets } = require('../redact');
const { sealText } = require('../secretBox');
const { isDesign, listDesigns, DEFAULT_DESIGN } = require('../pdf');
const { generatePdf, isValidLogo } = require('../pdfService');
const { requireModule } = require('../permissions');
const router = express.Router();
// Firmendaten ändern und Hintergrundjobs starten gehört zur Verwaltung (Owner/Admin);
// Lesen der Firmendaten sowie eigenes Profil/Passwort bleiben für jeden Benutzer offen.
const adminWrite = requireModule('admin', 'write');

// Oberflächensprachen je Benutzer (Admin-Übersetzung); Belege/Portal/Mails folgen companies.locale.
const USER_LOCALES = ['de', 'en'];
// Optik der Verwaltungsoberfläche je Benutzer (public/js/look.js, public/css/app.css)
const USER_LOOKS = ['leitsystem', 'klassisch'];

const COMPANY_FIELDS = [
  'name', 'email', 'phone', 'website', 'address1', 'address2', 'city', 'state', 'postal_code',
  'country', 'vat_number', 'tax_number', 'currency', 'locale', 'logo', 'invoice_prefix', 'invoice_next_number',
  'quote_prefix', 'quote_next_number', 'payment_prefix', 'payment_next_number', 'invoice_terms',
  'invoice_footer', 'payment_terms_days', 'tax_label', 'credit_prefix', 'credit_next_number',
  'proforma_prefix', 'proforma_next_number', 'datev_consultant_number', 'datev_client_number',
  'datev_account_revenue', 'datev_account_debit', 'invoice_number_pattern', 'quote_number_pattern',
  'credit_number_pattern', 'proforma_number_pattern', 'payment_number_pattern', 'bank_details',
  'default_tax_mode', 'stripe_secret', 'stripe_publishable', 'stripe_webhook_secret', 'portal_welcome',
  'brand_color', 'pdf_design', 'lock_date', 'lock_note', 'reminder_before_enabled', 'reminder_before_days', 'dunning_enabled',
  'dunning_interest_rate',
  'track_email_opens', 'zugferd', 'lock_prices',
];

router.get('/company', (req, res) =>
  res.json({ data: req.can('admin', 'read') ? withoutSecrets(req.company) : require('../redact').companyForMember(req.company) })
);

router.put('/company', adminWrite, async (req, res) => {
  const b = req.body || {};
  // Im Sandbox-Modus Zugangsdaten ausschließlich verschlüsselt über /api/gateways speichern.
  if (require('../gatewayConfig').sandboxOnly() &&
      ['stripe_secret', 'stripe_publishable', 'stripe_webhook_secret'].some((field) => b[field] !== undefined && b[field] !== '')) {
    return res.status(400).json({ error: 'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) Stripe-Zugangsdaten nur unter Zahlungsanbieter eintragen.' });
  }
  // Nummernzähler positive ganze Zahlen; Muster/Präfixe kurz; DATEV-Konten nur Ziffern; Währung ISO-Code
  const isSet = (f) => b[f] !== undefined && b[f] !== null && b[f] !== '';
  const badField = [
    ...['invoice_next_number', 'quote_next_number', 'payment_next_number', 'credit_next_number', 'proforma_next_number']
      .filter((f) => isSet(f) && !(Number.isInteger(Number(b[f])) && Number(b[f]) >= 1 && Number(b[f]) < 1e9)),
    ...['invoice_prefix', 'quote_prefix', 'payment_prefix', 'credit_prefix', 'proforma_prefix', 'invoice_number_pattern', 'quote_number_pattern']
      .filter((f) => isSet(f) && String(b[f]).length > 50),
    ...['datev_consultant_number', 'datev_client_number', 'datev_account_revenue', 'datev_account_debit'].filter((f) => isSet(f) && !/^\d{1,9}$/.test(String(b[f]))),
    ...(isSet('currency') && !/^[A-Za-z]{3}$/.test(String(b.currency)) ? ['currency'] : []),
  ];
  if (badField.length) return res.status(400).json({ error: `Ungültige Einstellung: ${badField[0]}` });
  if (b.pdf_design !== undefined && !isDesign(b.pdf_design)) {
    return res.status(400).json({ error: 'Unbekanntes PDF-Design' });
  }
  // Logo nur als PNG/JPEG-Data-URL (keine URLs/Pfade). Nur geänderte Werte prüfen: Das
  // Formular schickt das gespeicherte Logo mit – Firmen mit Alt-Logo (URL/Pfad) sollen weiter speichern können.
  if (b.logo !== undefined && b.logo !== '' && b.logo !== req.company.logo && !isValidLogo(b.logo)) {
    return res.status(400).json({ error: 'Das Logo muss ein PNG- oder JPEG-Bild sein (höchstens 1 MB und 3000 × 3000 Pixel, bitte in den Einstellungen hochladen).' });
  }
  // Periodensperre nur vorwärts (GoBD-Festschreibung): vor jedem Schreiben prüfen, damit nichts halb gespeichert wird
  const lockPlan = b.lock_date === undefined
    ? { changed: false }
    : planLockChange(req.company, b.lock_date, {
      isOwner: req.companyRole === 'owner',
      viaApiToken: !!req.viaApiToken,
      reason: b.lock_reason,
    });
  // Leere Secret-Felder bedeuten „unverändert lassen“ (Secrets werden nie ausgeliefert)
  const cols = COMPANY_FIELDS.filter((f) => f !== 'lock_date' && b[f] !== undefined && !(SECRET_FIELDS.includes(f) && b[f] === ''));
  if (cols.length) {
    const values = cols.map((f) => {
      if (['invoice_next_number', 'quote_next_number', 'payment_next_number', 'payment_terms_days', 'reminder_before_days'].includes(f)) {
        return Number(b[f]) || 0;
      }
      if (f === 'reminder_before_enabled' || f === 'track_email_opens' || f === 'zugferd' || f === 'lock_prices' || f === 'dunning_enabled') {
        return b[f] === true || b[f] === 'true' || b[f] === 'on' || b[f] === 1 || b[f] === '1';
      }
      if (f === 'dunning_interest_rate') return Math.min(100, Math.max(0, Number(b[f]) || 0));
      if (SECRET_FIELDS.includes(f)) return sealText(b[f]); // nur verschlüsselt speichern
      return b[f];
    });
    await db.run(`UPDATE companies SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...values, req.company.id);
  }
  if (lockPlan.changed) {
    // Gegen den aktuellen, gesperrten Stand neu planen (zwei gleichzeitige Änderungen: kein Lost Update)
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
      // GoBD-relevant: jede Änderung (auch die Korrektur) mit alt → neu und Begründung in die Hash-Kette
      const before = fresh.lock_date ? String(fresh.lock_date).slice(0, 10) : null;
      const note = plan.correction ? ` – Korrektur binnen 24 h: ${String(b.lock_reason).trim()}` : b.lock_note ? ` (${b.lock_note})` : '';
      await log(req.company.id, req.user.id, 'company', req.company.id, 'lock_date', `Periodensperre geändert: ${before || 'keine'} → ${plan.lock_date || 'keine'}${note}`, t);
    });
  }
  const updated = await db.get('SELECT * FROM companies WHERE id=?', req.company.id);
  res.json({ data: withoutSecrets(updated) });
});

/** Beispiel-Beleg für die Design-Vorschau (nichts wird gespeichert). */
function previewRecord(company) {
  const en = company.locale === 'en';
  const day = (offset) => addDays(businessToday(), offset);
  const items = [
    { description: en ? 'Consulting' : 'Beratung', quantity: 8, unit_price: 95, tax_rate: 19 },
    { description: en ? 'Workshop on site (incl. preparation and follow-up)' : 'Workshop vor Ort (inkl. Vor- und Nachbereitung)', quantity: 1, unit_price: 640, tax_rate: 19 },
    { description: en ? 'Software licence, annual' : 'Software-Lizenz, jährlich', quantity: 3, unit_price: 129, tax_rate: 19 },
    { description: en ? 'Travel expenses' : 'Reisekosten', quantity: 1, unit_price: 84.5, tax_rate: 7 },
    { description: en ? 'Support package' : 'Support-Paket', quantity: 2, unit_price: 49, tax_rate: 19 },
  ].map((i) => ({ ...i, line_total: Math.round(i.quantity * i.unit_price * 100) / 100 }));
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

/** PDF-Vorschau eines Designs mit Beispieldaten der eigenen Firma (Logo, Markenfarbe); speichert nichts. */
router.get('/pdf-preview', async (req, res) => {
  const design = req.query.design === undefined ? (isDesign(req.company.pdf_design) ? req.company.pdf_design : DEFAULT_DESIGN) : req.query.design;
  if (!isDesign(design)) {
    return res.status(400).json({ error: 'Unbekanntes PDF-Design', designs: listDesigns().map((d) => d.id) });
  }
  const buffer = await generatePdf(previewRecord(req.company), { ...req.company, pdf_design: design }, 'invoice');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', `vorschau-${design}.pdf`));
  res.send(buffer);
});

/** Verfügbare PDF-Designs (für die Auswahl in den Einstellungen). */
router.get('/pdf-designs', (req, res) => res.json({ data: listDesigns() }));

/**
 * Eigenes Profil. Eine neue E-Mail-Adresse wird normalisiert, verlangt das aktuelle Passwort
 * (`current_password`), darf keine Admin-Adresse aus BELEGBAUM_ADMIN_EMAILS sein und beendet alle
 * anderen Sitzungen. Mit aktiver Mail-Bestätigung gilt sie erst nach dem Link an die neue Adresse
 * (`email_pending` in der Antwort, Einlösen über `POST /api/auth/email/confirm`). `locale` ist die Oberflächensprache, `look` die Optik (`leitsystem`/`klassisch`) des
 * Benutzers. Nie per API-Token.
 */
router.put('/profile', denyApiToken, async (req, res) => {
  const { name, email, locale, look, current_password: currentPassword } = req.body || {};
  if (locale != null && !USER_LOCALES.includes(locale)) {
    return res.status(400).json({ error: `Ungültige Sprache (erlaubt: ${USER_LOCALES.join(', ')})` });
  }
  if (look != null && !USER_LOOKS.includes(look)) {
    return res.status(400).json({ error: `Ungültige Optik (erlaubt: ${USER_LOOKS.join(', ')})` });
  }
  let nextEmail = null;
  if (email !== undefined && email !== null) {
    const addr = normalizeEmail(email);
    if (!/^[^\s@]+@[^\s@]+$/.test(addr)) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
    if (addr !== req.user.email) nextEmail = addr;
  }
  if (nextEmail) {
    const key = accountThrottle(req, res);
    if (!key) return;
    const user = await db.get('SELECT password_hash FROM users WHERE id=?', req.user.id);
    if (!(await verifyPassword(String(currentPassword || ''), user.password_hash))) {
      throttle.fail(key);
      return res.status(400).json({ error: 'Zum Ändern der E-Mail-Adresse bitte das aktuelle Passwort angeben.' });
    }
    throttle.reset(key);
    if (isAdminEmail(nextEmail)) {
      return res.status(403).json({ error: 'Diese E-Mail-Adresse ist für die Instanz-Administration reserviert.' });
    }
    const exists = await db.get('SELECT id FROM users WHERE lower(email)=? AND id<>?', nextEmail, req.user.id);
    if (exists) return res.status(400).json({ error: 'E-Mail ist bereits vergeben' });
  }
  // Mit Mail-Bestätigung gilt eine neue Adresse erst nach dem Link an diese Adresse (Security-Audit 2026-12-09, Befund 4)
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
    const updated = await bumpTokenVersion(req.user.id);
    renewSession(res, updated);
    await log(req.company.id, req.user.id, 'user', req.user.id, 'email_changed', `E-Mail-Adresse von ${req.user.email} auf ${nextEmail} geändert`);
  }
  const data = await db.get('SELECT id,email,name,locale,look FROM users WHERE id=?', req.user.id);
  res.json(emailPending ? { data, email_pending: emailPending } : { data });
});

/** Eigenes Passwort ändern: Fehlversuche werden gebremst, andere Sitzungen enden. Nie per API-Token. */
router.put('/password', denyApiToken, async (req, res) => {
  const key = accountThrottle(req, res);
  if (!key) return;
  const { current, next } = req.body || {};
  const user = await db.get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!(await verifyPassword(String(current || ''), user.password_hash))) {
    throttle.fail(key);
    return res.status(400).json({ error: 'Aktuelles Passwort ist falsch' });
  }
  throttle.reset(key);
  if (!next || String(next).length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Neues Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben` });
  }
  const weak = weakPassword(next, { email: req.user.email });
  if (weak) return res.status(400).json({ error: weak });
  await db.run('UPDATE users SET password_hash=? WHERE id=?', await hashPassword(String(next)), req.user.id);
  const updated = await bumpTokenVersion(req.user.id);
  renewSession(res, updated);
  await log(req.company.id, req.user.id, 'user', req.user.id, 'password_changed', 'Passwort geändert, andere Sitzungen beendet');
  res.json({ ok: true });
});

/**
 * Führt die geplanten Hintergrundjobs (wiederkehrende Belege/Ausgaben, Mahnwesen) für die eigene Firma manuell aus.
 * Fehlerdetails gehen ins Monitoring, an den Client nur die Anzahl.
 */
router.post('/run-jobs', adminWrite, async (req, res) => {
  const { runAllJobs } = require('../scheduler');
  const { errors = [], ...summary } = await runAllJobs({ companyId: req.company.id });
  res.json({ data: { ...summary, errors: errors.length } });
});

module.exports = router;
