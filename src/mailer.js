'use strict';

const crypto = require('crypto');
const net = require('net');

/** Total limit per mail sent (connection, sign-in, transfer). */
const MAIL_TIMEOUT_MS = 45000;
const nodemailer = require('nodemailer');
const db = require('./db');
const netGuard = require('./netGuard');
const { openText } = require('./secretBox');
const { clientWithoutSecrets } = require('./redact');
const { causeOf, causeText, rejectionCause } = require('./mailCauses');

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
      'sicher haben Sie die Rechnung {{invoice.number}} über {{invoice.balance}} nur übersehen.{{reminder.fee_text}} Wir bitten um Ausgleich bis zum {{new_due_date}}.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  reminder2: {
    subject: '1. Mahnung zu Rechnung {{invoice.number}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'trotz Zahlungserinnerung ist die Rechnung {{invoice.number}} über {{invoice.balance}} noch offen.{{reminder.fee_text}}{{reminder.interest_text}} Wir bitten um Zahlung bis zum {{new_due_date}}.\n\n' +
      'Mit freundlichen Grüßen\n{{company.name}}',
  },
  reminder3: {
    subject: '2. Mahnung zu Rechnung {{invoice.number}}',
    body:
      'Guten Tag {{client.name}},\n\n' +
      'die Rechnung {{invoice.number}} über {{invoice.balance}} ist weiterhin offen.{{reminder.fee_text}}{{reminder.interest_text}} Bitte zahlen Sie bis zum {{new_due_date}}.\n\n' +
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

/** English default templates for all client mails; chosen if `companies.locale` is English (like the PDF). */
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
      'invoice {{invoice.number}} for {{invoice.balance}} may simply have slipped through.{{reminder.fee_text}} Please settle it by {{new_due_date}}.\n\n' +
      'Kind regards\n{{company.name}}',
  },
  reminder2: {
    subject: 'First dunning notice for invoice {{invoice.number}}',
    body:
      'Hello {{client.name}},\n\n' +
      'despite our payment reminder, invoice {{invoice.number}} for {{invoice.balance}} is still unpaid.{{reminder.fee_text}}{{reminder.interest_text}} Please pay by {{new_due_date}}.\n\n' +
      'Kind regards\n{{company.name}}',
  },
  reminder3: {
    subject: 'Second dunning notice for invoice {{invoice.number}}',
    body:
      'Hello {{client.name}},\n\n' +
      'invoice {{invoice.number}} for {{invoice.balance}} is still unpaid.{{reminder.fee_text}}{{reminder.interest_text}} Please pay by {{new_due_date}}.\n\n' +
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

/** Replaces {{path.to.value}} with values from the context. */
function render(template, ctx) {
  return String(template || '').replace(/{{\s*([\w.]+)\s*}}/g, (_, path) => {
    const val = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
    return val == null ? '' : String(val);
  });
}

/** Choice of the built-in text instead of a template of the company. */
const BUILTIN = 'builtin';

/**
 * Template for a mail: without `choice` the company's default for this kind, otherwise the chosen one (ID or `builtin`).
 * Where the company has none, the built-in text applies; `locale` selects its English version (company language English,
 * like the PDF).
 * @param {number} companyId
 * @param {string} kind
 * @param {string} [locale]
 * @param {string|number|null} [choice]
 */
async function getTemplate(companyId, kind, locale = 'de', choice = null) {
  const chosen = choice !== null && choice !== '' && choice !== BUILTIN;
  if (chosen) {
    const row = /^[1-9]\d{0,8}$/.test(String(choice))
      && (await db.get('SELECT * FROM email_templates WHERE company_id=? AND kind=? AND id=?', companyId, kind, Number(choice)));
    if (!row) throw Object.assign(new Error('Template not found'), { status: 404 });
    return row;
  }
  const row = choice === BUILTIN ? null : await db.get('SELECT * FROM email_templates WHERE company_id=? AND kind=? AND is_default', companyId, kind);
  if (row) return row;
  const en = String(locale || '').slice(0, 2) === 'en' ? DEFAULT_TEMPLATES_EN[kind] : null;
  return { ...(en || DEFAULT_TEMPLATES[kind] || DEFAULT_TEMPLATES.invoice), kind };
}

/** Language of a mail from `companies.locale`: everything except English stays German. */
const mailLocale = (locale) => (String(locale || '').slice(0, 2) === 'en' ? 'en' : 'de');

/** Amount as in the PDF of the company language: `1.428,00 EUR` (de) or `1,428.00 EUR` (en). */
function fmtMoney(n, currency = 'EUR', locale = 'de') {
  const tag = mailLocale(locale) === 'en' ? 'en-US' : 'de-DE';
  return (Number(n) || 0).toLocaleString(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + currency;
}

/** Date as in the PDF of the company language: `23.12.2026` (de) or `12/23/2026` (en). */
function fmtDate(d, locale = 'de') {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  if (!y || !m || !day) return d;
  return mailLocale(locale) === 'en' ? `${m}/${day}/${y}` : `${day}.${m}.${y}`;
}

/** Build the context for templates from company + client + document. */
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
    // Templates resolve arbitrary paths – do not even offer the client's secret fields (portal hash, TOTP secret)
    client: clientWithoutSecrets(client) || {},
    ...extra,
    [kindKey]: entity || {},
    new_due_date: extra.new_due_date ? fmtDate(extra.new_due_date, company.locale) : '',
    reminder: extra.reminder || {},
  };
}

/** Escapes text for embedding in HTML. */
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Base URL for the tracking pixel – only from BELEGBAUM_PUBLIC_URL (never from Host/Origin). */
function trackingBaseUrl() {
  const url = String(process.env.BELEGBAUM_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? url : '';
}

/** Random token (128 bit, hex) for the tracking pixel. */
function newTrackingToken() {
  return crypto.randomBytes(16).toString('hex');
}

/** Token only if the company has enabled tracking AND a public URL is configured. */
function trackingTokenFor(company) {
  return company && company.track_email_opens && trackingBaseUrl() ? newTrackingToken() : '';
}

/** HTML part of the mail: text is escaped, line breaks become <br>; optionally with a tracking pixel. */
function buildHtml(text, html = '', token = '') {
  let out = html || escapeHtml(text).replace(/\r?\n/g, '<br>');
  if (token) {
    out += `<img src="${trackingBaseUrl()}/api/public/track/${token}.gif" width="1" height="1" alt="" style="display:none">`;
  }
  return out;
}

/**
 * Sends a mail over the mail server of the company and logs it. `kind` and `level` mark invoices and reminders, whose failures the
 * dashboard shows (src/mailFailures.js).
 * @returns {Promise<{ status: 'sent' | 'partial' | 'failed' | 'simulated', error: string, cause: string, message: string, rejected: string[], id: number }>}
 *   `error`: words of the mail server, `message`: the cause in plain words
 */
async function sendMail(company, { to, subject, text, html = '', replyTo = '', attachments = [], entity = '', entityId = null, kind = '', level = null }) {
  const from = company.mail_from || company.email || 'belegbaum@localhost';
  const fromName = company.mail_from_name || company.name || 'Belegbaum';
  /** @type {'sent' | 'partial' | 'failed' | 'simulated'} */
  let status = 'sent';
  let error = '';
  let cause = '';
  /** @type {string[]} */
  let rejected = [];
  const token = trackingTokenFor(company);

  if (!String(to || '').trim()) {
    status = 'failed';
    cause = 'no_address';
  } else if (!company.smtp_host) {
    status = 'simulated';
    cause = 'no_server';
  } else {
    try {
      // Only SMTP servers that are public or allowed by BELEGBAUM_OUTBOUND_ALLOW.
      // The connection goes to the checked IP; `servername` keeps SNI and certificate checks on the host name.
      const host = String(company.smtp_host).trim();
      const target = await netGuard.resolvePublic(host);
      const transport = nodemailer.createTransport({
        host: target.address,
        servername: net.isIP(host) ? undefined : host,
        port: Number(company.smtp_port) || 587,
        secure: !!company.smtp_secure,
        auth: company.smtp_user ? { user: company.smtp_user, pass: openText(company.smtp_pass) } : undefined,
        // A slow or malicious SMTP server (tarpit) must hold up neither requests nor the scheduler of all companies:
        // short time limits per phase plus a total limit per mail (below)
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000,
        dnsTimeout: 10000,
      });
      const sending = transport.sendMail({
        // Object form: nodemailer encodes name/address itself (no header tricks via quotation marks)
        from: { name: String(fromName).replace(/[\r\n]/g, ' '), address: String(from).trim() },
        to,
        replyTo: replyTo || company.email || undefined,
        // Always plain text: nodemailer also takes objects that name a file or an address as the source of a text
        subject: String(subject ?? ''),
        text: String(text ?? ''),
        html: buildHtml(text, html, token),
        attachments,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      let timer;
      const overall = new Promise((_, reject) => {
        timer = setTimeout(() => {
          transport.close();
          reject(Object.assign(new Error('SMTP timeout exceeded'), { code: 'ETIMEDOUT' }));
        }, MAIL_TIMEOUT_MS);
      });
      const info = await Promise.race([sending, overall]).finally(() => clearTimeout(timer));
      // nodemailer only fails when every address is refused
      if (info.rejected?.length) {
        status = 'partial';
        rejected = info.rejected.map((a) => (typeof a === 'string' ? a : a.address));
        cause = rejectionCause(info.rejectedErrors || []);
        error = (info.rejectedErrors || []).map((e) => e.message).join(' | ');
      }
    } catch (e) {
      status = 'failed';
      error = e.message;
      cause = causeOf(e);
    }
  }

  const info = await db.run(
    `INSERT INTO email_log (company_id, entity, entity_id, to_email, subject, status, error, tracking_token, kind, level, cause, rejected)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    company.id,
    entity,
    entityId,
    String(to || ''),
    subject,
    status,
    error,
    token || null,
    kind,
    level,
    cause,
    rejected.join(', ')
  );
  return { status, error, cause, message: cause ? causeText(cause) : '', rejected, id: info.lastInsertRowid };
}

module.exports = { BUILTIN, render, getTemplate, buildContext, sendMail, escapeHtml, buildHtml, trackingBaseUrl, newTrackingToken, trackingTokenFor, DEFAULT_TEMPLATES, DEFAULT_TEMPLATES_EN, fmtMoney, fmtDate, mailLocale };
