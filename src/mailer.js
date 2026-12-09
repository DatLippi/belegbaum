'use strict';

const crypto = require('crypto');
const net = require('net');

/** Gesamtlimit je versendeter Mail (Verbindung, Anmeldung, Übertragung). */
const MAIL_TIMEOUT_MS = 45000;
const nodemailer = require('nodemailer');
const db = require('./db');
const netGuard = require('./netGuard');
const { openText } = require('./secretBox');
const { clientWithoutSecrets } = require('./redact');

const DEFAULT_TEMPLATES = {
  invoice: {
    subject: 'Rechnung {{invoice.number}} von {{company.name}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'anbei erhalten Sie die Rechnung {{invoice.number}} über {{invoice.total}} (fällig am {{invoice.due_date}}).\n\n' +
      '{{invoice.terms}}\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  quote: {
    subject: 'Angebot {{quote.number}} von {{company.name}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'anbei erhalten Sie das Angebot {{quote.number}} über {{quote.total}} (gültig bis {{quote.valid_until}}).\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  reminder1: {
    subject: 'Zahlungserinnerung zu Rechnung {{invoice.number}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'sicher haben Sie die Rechnung {{invoice.number}} über {{invoice.balance}} nur übersehen. Wir bitten um Ausgleich bis zum {{new_due_date}}.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  reminder2: {
    subject: '1. Mahnung zu Rechnung {{invoice.number}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'trotz Zahlungserinnerung ist die Rechnung {{invoice.number}} über {{invoice.balance}} noch offen.{{reminder.interest_text}} Wir bitten um Zahlung bis zum {{new_due_date}}.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  reminder3: {
    subject: '2. Mahnung zu Rechnung {{invoice.number}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'die Rechnung {{invoice.number}} über {{invoice.balance}} ist weiterhin offen. Es fällt eine Mahngebühr von {{reminder.fee}} an.{{reminder.interest_text}} Bitte zahlen Sie bis zum {{new_due_date}}.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  reminder_before: {
    subject: 'Erinnerung: Rechnung {{invoice.number}} wird am {{invoice.due_date}} fällig',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'dies ist eine freundliche Erinnerung: Die Rechnung {{invoice.number}} über {{invoice.balance}} ist am {{invoice.due_date}} zur Zahlung fällig.\n\n' +
      'Sollten Sie bereits gezahlt haben, betrachten Sie diese Nachricht als gegenstandslos.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  portal_invite: {
    subject: 'Ihr Zugang zum Kundenportal von {{company.name}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      '{{company.name}} lädt Sie in das Kundenportal ein. Dort sehen Sie Ihre Rechnungen und Angebote und können online bezahlen.\n\n' +
      'Bitte legen Sie über folgenden Link Ihr Passwort fest. Der Link ist {{portal.valid_days}} Tage gültig und kann nur einmal verwendet werden:\n' +
      '{{portal.link}}\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  portal_magic_link: {
    subject: 'Ihr Anmeldelink für das Kundenportal von {{company.name}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'mit folgendem Link melden Sie sich im Kundenportal von {{company.name}} an. Der Link ist {{portal.valid_minutes}} Minuten gültig und kann nur einmal verwendet werden:\n' +
      '{{portal.link}}\n\n' +
      'Falls Sie keinen Anmeldelink angefordert haben, können Sie diese E-Mail ignorieren.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
};

/** Englische Standardvorlagen für alle Kunden-Mails; gewählt, wenn `companies.locale` Englisch ist (wie das PDF). */
const DEFAULT_TEMPLATES_EN = {
  invoice: {
    subject: 'Invoice {{invoice.number}} from {{company.name}}',
    body:
      'Hello {{client.name}},\n\n' +
      'please find attached invoice {{invoice.number}} for {{invoice.total}} (due on {{invoice.due_date}}).\n\n' +
      '{{invoice.terms}}\n\n' +
      'Kind regards\n{{company.name}}',
  },
  quote: {
    subject: 'Quote {{quote.number}} from {{company.name}}',
    body:
      'Hello {{client.name}},\n\n' +
      'please find attached quote {{quote.number}} for {{quote.total}} (valid until {{quote.valid_until}}).\n\n' +
      'Kind regards\n{{company.name}}',
  },
  reminder1: {
    subject: 'Payment reminder for invoice {{invoice.number}}',
    body:
      'Hello {{client.name}},\n\n' +
      'invoice {{invoice.number}} for {{invoice.balance}} may simply have slipped through. Please settle it by {{new_due_date}}.\n\n' +
      'Kind regards\n{{company.name}}',
  },
  reminder2: {
    subject: 'First dunning notice for invoice {{invoice.number}}',
    body:
      'Hello {{client.name}},\n\n' +
      'despite our payment reminder, invoice {{invoice.number}} for {{invoice.balance}} is still unpaid.{{reminder.interest_text}} Please pay by {{new_due_date}}.\n\n' +
      'Kind regards\n{{company.name}}',
  },
  reminder3: {
    subject: 'Second dunning notice for invoice {{invoice.number}}',
    body:
      'Hello {{client.name}},\n\n' +
      'invoice {{invoice.number}} for {{invoice.balance}} is still unpaid. A dunning fee of {{reminder.fee}} applies.{{reminder.interest_text}} Please pay by {{new_due_date}}.\n\n' +
      'Kind regards\n{{company.name}}',
  },
  reminder_before: {
    subject: 'Reminder: invoice {{invoice.number}} is due on {{invoice.due_date}}',
    body:
      'Hello {{client.name}},\n\n' +
      'this is a friendly reminder: invoice {{invoice.number}} for {{invoice.balance}} is due for payment on {{invoice.due_date}}.\n\n' +
      'If you have already paid, please disregard this message.\n\n' +
      'Kind regards\n{{company.name}}',
  },
  portal_invite: {
    subject: 'Your access to the customer portal of {{company.name}}',
    body:
      'Hello {{client.name}},\n\n' +
      '{{company.name}} invites you to its customer portal, where you can view your invoices and quotes and pay online.\n\n' +
      'Please set your password using the following link. It is valid for {{portal.valid_days}} days and can only be used once:\n' +
      '{{portal.link}}\n\n' +
      'Kind regards\n{{company.name}}',
  },
  portal_magic_link: {
    subject: 'Your sign-in link for the customer portal of {{company.name}}',
    body:
      'Hello {{client.name}},\n\n' +
      'use the following link to sign in to the customer portal of {{company.name}}. It is valid for {{portal.valid_minutes}} minutes and can only be used once:\n' +
      '{{portal.link}}\n\n' +
      'If you did not request a sign-in link, you can ignore this e-mail.\n\n' +
      'Kind regards\n{{company.name}}',
  },
};

/** Ersetzt {{pfad.zum.wert}} durch Werte aus dem Kontext. */
function render(template, ctx) {
  return String(template || '').replace(/{{\s*([\w.]+)\s*}}/g, (_, path) => {
    const val = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
    return val == null ? '' : String(val);
  });
}

/**
 * Vorlage der Firma oder Standardvorlage. `locale` wählt – ohne eigene Vorlage der Firma – die
 * englische Standardfassung (Firmensprache Englisch, wie das PDF).
 */
async function getTemplate(companyId, kind, locale = 'de') {
  const row = await db.get(
    'SELECT * FROM email_templates WHERE company_id=? AND kind=? ORDER BY id LIMIT 1',
    companyId,
    kind
  );
  if (row) return row;
  const en = String(locale || '').slice(0, 2) === 'en' ? DEFAULT_TEMPLATES_EN[kind] : null;
  return { ...(en || DEFAULT_TEMPLATES[kind] || DEFAULT_TEMPLATES.invoice), kind };
}

/** Sprache einer Mail aus `companies.locale`: alles außer Englisch bleibt Deutsch. */
const mailLocale = (locale) => (String(locale || '').slice(0, 2) === 'en' ? 'en' : 'de');

/** Betrag wie im PDF der Firmensprache: `1.428,00 EUR` (de) oder `1,428.00 EUR` (en). */
function fmtMoney(n, currency = 'EUR', locale = 'de') {
  const tag = mailLocale(locale) === 'en' ? 'en-US' : 'de-DE';
  return (Number(n) || 0).toLocaleString(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + currency;
}

/** Datum wie im PDF der Firmensprache: `23.12.2026` (de) oder `12/23/2026` (en). */
function fmtDate(d, locale = 'de') {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  if (!y || !m || !day) return d;
  return mailLocale(locale) === 'en' ? `${m}/${day}/${y}` : `${day}.${m}.${y}`;
}

/** Kontext für Templates aus Firma + Kunde + Beleg bauen. */
function buildContext(company, client, entity, extra = {}) {
  const kindKey = extra.kind || 'invoice';
  return {
    company: {
      name: company.name,
      email: company.email,
      phone: company.phone,
      website: company.website,
      currency: company.currency,
    },
    // Vorlagen lösen beliebige Pfade auf – Kunden-Geheimfelder (Portal-Hash, TOTP-Secret) gar nicht erst anbieten
    client: clientWithoutSecrets(client) || {},
    ...extra,
    [kindKey]: entity || {},
    new_due_date: extra.new_due_date ? fmtDate(extra.new_due_date, company.locale) : '',
    reminder: extra.reminder || {},
  };
}

/** Maskiert Text für die Einbettung in HTML. */
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Basis-URL für das Zähl-Pixel – ausschließlich aus BELEGBAUM_PUBLIC_URL (nie aus Host/Origin). */
function trackingBaseUrl() {
  const url = String(process.env.BELEGBAUM_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? url : '';
}

/** Zufallstoken (128 Bit, hex) für das Zähl-Pixel. */
function newTrackingToken() {
  return crypto.randomBytes(16).toString('hex');
}

/** Token nur, wenn die Firma Tracking aktiviert hat UND eine öffentliche URL konfiguriert ist. */
function trackingTokenFor(company) {
  return company && company.track_email_opens && trackingBaseUrl() ? newTrackingToken() : '';
}

/** HTML-Teil der Mail: Text wird escaped, Zeilenumbrüche werden zu <br>; optional mit Zähl-Pixel. */
function buildHtml(text, html = '', token = '') {
  let out = html || escapeHtml(text).replace(/\r?\n/g, '<br>');
  if (token) {
    out += `<img src="${trackingBaseUrl()}/api/public/track/${token}.gif" width="1" height="1" alt="" style="display:none">`;
  }
  return out;
}

async function sendMail(company, { to, subject, text, html = '', replyTo = '', attachments = [], entity = '', entityId = null }) {
  const from = company.mail_from || company.email || 'belegbaum@localhost';
  const fromName = company.mail_from_name || company.name || 'Belegbaum';
  let status = 'sent';
  let error = '';
  const token = trackingTokenFor(company);

  if (!company.smtp_host) {
    status = 'simulated';
  } else {
    try {
      // Nur öffentliche bzw. per BELEGBAUM_OUTBOUND_ALLOW freigegebene SMTP-Server.
      // Verbunden wird mit der geprüften IP; `servername` hält SNI und Zertifikatsprüfung auf dem Hostnamen.
      const host = String(company.smtp_host).trim();
      const target = await netGuard.resolvePublic(host);
      const transport = nodemailer.createTransport({
        host: target.address,
        servername: net.isIP(host) ? undefined : host,
        port: Number(company.smtp_port) || 587,
        secure: !!company.smtp_secure,
        auth: company.smtp_user ? { user: company.smtp_user, pass: openText(company.smtp_pass) } : undefined,
        // Ein langsamer oder böswilliger SMTP-Server (Tarpit) darf weder Anfragen noch den Scheduler aller Firmen
        // aufhalten: kurze Zeitlimits je Phase plus Gesamtlimit je Mail (unten)
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000,
        dnsTimeout: 10000,
      });
      const sending = transport.sendMail({
        // Objektform: nodemailer kodiert Namen/Adresse selbst (keine Header-Tricks über Anführungszeichen)
        from: { name: String(fromName).replace(/[\r\n]/g, ' '), address: String(from).trim() },
        to,
        replyTo: replyTo || company.email || undefined,
        subject,
        text,
        html: buildHtml(text, html, token),
        attachments,
      });
      let timer;
      const overall = new Promise((_, reject) => {
        timer = setTimeout(() => {
          transport.close();
          reject(new Error('SMTP-Zeitlimit überschritten'));
        }, MAIL_TIMEOUT_MS);
      });
      await Promise.race([sending, overall]).finally(() => clearTimeout(timer));
    } catch (e) {
      status = 'failed';
      error = e.message;
    }
  }

  const info = await db.run(
    `INSERT INTO email_log (company_id, entity, entity_id, to_email, subject, status, error, tracking_token)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id,
    entity,
    entityId,
    to,
    subject,
    status,
    error,
    token || null
  );
  return { status, error, id: info.lastInsertRowid };
}

module.exports = { render, getTemplate, buildContext, sendMail, escapeHtml, buildHtml, trackingBaseUrl, newTrackingToken, trackingTokenFor, DEFAULT_TEMPLATES, DEFAULT_TEMPLATES_EN, fmtMoney, fmtDate, mailLocale };
