'use strict';

/**
 * Feedback button of the interface.
 *
 * `BELEGBAUM_FEEDBACK` determines where feedback goes:
 * - empty or `internal` (default): into the table `feedback` of this instance; the operator reads it with
 *   `deploy/belegbaum-host feedback`. Also works in offline mode.
 * - an https address (e.g. the issue page of the repo on GitHub): the button opens this page.
 * - `off`: no button.
 * `BELEGBAUM_FEEDBACK_NAME`: who reads internal feedback, named in the dialog; without it the dialog says that whoever
 * runs this installation reads it.
 * The API keeps the values `intern` and `aus` in `mode`; clients rely on them.
 *
 * `BELEGBAUM_FEEDBACK_MAIL` (comma-separated list): with internal feedback, a notification also goes to these
 * addresses,
 * via the system mail server of the instance (`BELEGBAUM_SMTP_*`, see accountVerify.sendSystemMail). That is the
 * operator's server, not a target entered by a company; the offline block therefore does not apply to it. The mail runs
 * in the background after saving: if it fails, the feedback is stored all the same.
 */

const db = require('./db');
const { readEnv } = require('./envAliases');

const KINDS = ['bug', 'stoert', 'idee'];

/** Internal feedback, with the name of the reader if the operator has set one. @param {NodeJS.ProcessEnv} env */
function internal(env) {
  const recipient = String(env.BELEGBAUM_FEEDBACK_NAME || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return recipient ? { mode: 'intern', recipient } : { mode: 'intern' };
}

/** `{ mode: 'intern', recipient? }`, `{ mode: 'link', url }` or `{ mode: 'aus' }`. @param {NodeJS.ProcessEnv} [env] */
function target(env = process.env) {
  if (require('./demoMode').enabled(env)) return { mode: 'aus' };
  const v = readEnv('BELEGBAUM_FEEDBACK', env).trim();
  if (!v || v.toLowerCase() === 'internal') return internal(env);
  if (['off', '0', 'false'].includes(v.toLowerCase())) return { mode: 'aus' };
  if (/^https:\/\/[^\s"'<>]+$/i.test(v)) return { mode: 'link', url: v };
  return internal(env);
}

/** Stores a piece of feedback; throws 400 if the message is empty or too long. */
async function save({ companyId, userId, kind, message, page, userAgent, appVersion }) {
  const text = String(message || '').trim();
  if (!text) throw Object.assign(new Error('Please describe what happened.'), { status: 400 });
  if (text.length > 5000) throw Object.assign(new Error('Please use at most 5000 characters.'), { status: 400 });
  const k = KINDS.includes(kind) ? kind : 'bug';
  const row = await db.get(
    `INSERT INTO feedback (company_id, user_id, kind, message, page, user_agent, app_version)
     VALUES (?,?,?,?,?,?,?) RETURNING id, created_at`,
    companyId || null,
    userId || null,
    k,
    text,
    String(page || '').slice(0, 300),
    String(userAgent || '').slice(0, 300),
    String(appVersion || '').slice(0, 40)
  );
  notifyOperator({ ...row, companyId, userId, kind: k, message: text, page, userAgent, appVersion }).catch(() => {});
  return row;
}

const KIND_LABEL = { bug: 'Bug', stoert: 'Annoyance', idee: 'Idea' };

/** Recipients from BELEGBAUM_FEEDBACK_MAIL. @param {NodeJS.ProcessEnv} [env] */
function recipients(env = process.env) {
  return String(env.BELEGBAUM_FEEDBACK_MAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+$/.test(s));
}

/** Subject and text of the notification (without database access, so that it can be tested). */
function mailContent(f, { email = '', company = '', instance = '' } = {}) {
  const kind = KIND_LABEL[f.kind] || f.kind;
  const subject = `[Belegbaum feedback] ${kind}${company ? ` · ${company}` : ''}`;
  const text = [
    `New feedback (${kind}) in ${instance || 'Belegbaum'}`,
    '',
    `From: ${email || `User #${f.userId}`}${company ? ` (${company})` : ''}`,
    `Page: ${f.page || '–'}`,
    `Version: ${f.appVersion || '–'}`,
    `Browser: ${f.userAgent || '–'}`,
    `Time: ${f.created_at instanceof Date ? f.created_at.toISOString() : String(f.created_at || '')}`,
    `No.: ${f.id}`,
    '',
    f.message,
    '',
    'All feedback: belegbaum-host feedback',
  ].join('\n');
  return { subject, text };
}

/** Notification to BELEGBAUM_FEEDBACK_MAIL; returns the results per recipient. */
async function notifyOperator(f) {
  const addresses = recipients();
  if (!addresses.length) return [];
  const [user, company] = await Promise.all([
    db.get('SELECT email FROM users WHERE id=?', f.userId),
    f.companyId ? db.get('SELECT name FROM companies WHERE id=?', f.companyId) : null,
  ]);
  const { subject, text } = mailContent(f, {
    email: user ? user.email : '',
    company: company ? company.name : '',
    instance: process.env.BELEGBAUM_PUBLIC_URL || '',
  });
  const { sendSystemMail } = require('./accountVerify');
  const results = [];
  for (const to of addresses) {
    const r = await sendSystemMail({ to, subject, text });
    if (r.status === 'failed') {
      console.error(JSON.stringify({ level: 'warn', type: 'feedback-mail', feedback_id: f.id, to, error: r.error }));
    }
    results.push({ to, ...r });
  }
  return results;
}

module.exports = { target, save, KINDS, recipients, mailContent, notifyOperator };
