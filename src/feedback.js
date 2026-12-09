'use strict';

/**
 * Feedback-Knopf der Oberfläche.
 *
 * `BELEGBAUM_FEEDBACK` legt fest, wohin eine Rückmeldung geht:
 * - leer oder `intern` (Standard): in die Tabelle `feedback` dieser Instanz; der Betreiber liest sie mit
 *   `deploy/belegbaum-host feedback`. Funktioniert auch im Offline-Betrieb.
 * - eine https-Adresse (z. B. die Issue-Seite des Repos auf GitHub): der Knopf öffnet diese Seite.
 * - `aus`: kein Knopf.
 *
 * `BELEGBAUM_FEEDBACK_MAIL` (Komma-Liste): Bei internem Feedback geht zusätzlich eine Benachrichtigung an diese
 * Adressen, über den Systemmail-Server der Instanz (`BELEGBAUM_SMTP_*`, siehe accountVerify.sendSystemMail). Das ist
 * der Server des Betreibers, kein Ziel, das eine Firma einträgt; die Offline-Sperre gilt dafür deshalb nicht. Die
 * Mail läuft nach dem Speichern im Hintergrund: Scheitert sie, bleibt die Rückmeldung trotzdem gespeichert.
 */

const db = require('./db');

const KINDS = ['bug', 'stoert', 'idee'];

/** `{ mode: 'intern' }`, `{ mode: 'link', url }` oder `{ mode: 'aus' }`. @param {NodeJS.ProcessEnv} [env] */
function target(env = process.env) {
  const v = String(env.BELEGBAUM_FEEDBACK || '').trim();
  if (!v || v.toLowerCase() === 'intern') return { mode: 'intern' };
  if (['aus', 'off', '0', 'false'].includes(v.toLowerCase())) return { mode: 'aus' };
  if (/^https:\/\/[^\s"'<>]+$/i.test(v)) return { mode: 'link', url: v };
  return { mode: 'intern' };
}

/** Speichert eine Rückmeldung; wirft 400 bei leerer oder zu langer Nachricht. */
async function save({ companyId, userId, kind, message, page, userAgent, appVersion }) {
  const text = String(message || '').trim();
  if (!text) throw Object.assign(new Error('Bitte beschreiben, was passiert ist.'), { status: 400 });
  if (text.length > 5000) throw Object.assign(new Error('Bitte höchstens 5000 Zeichen.'), { status: 400 });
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
  benachrichtigen({ ...row, companyId, userId, kind: k, message: text, page, userAgent, appVersion }).catch(() => {});
  return row;
}

const ART = { bug: 'Fehler', stoert: 'Stört', idee: 'Idee' };

/** Empfänger aus BELEGBAUM_FEEDBACK_MAIL. @param {NodeJS.ProcessEnv} [env] */
function empfaenger(env = process.env) {
  return String(env.BELEGBAUM_FEEDBACK_MAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+$/.test(s));
}

/** Betreff und Text der Benachrichtigung (ohne Datenbankzugriff, damit testbar). */
function mailInhalt(f, { email = '', firma = '', instanz = '' } = {}) {
  const art = ART[f.kind] || f.kind;
  const subject = `[Belegbaum-Feedback] ${art}${firma ? ` · ${firma}` : ''}`;
  const text = [
    `Neue Rückmeldung (${art}) in ${instanz || 'Belegbaum'}`,
    '',
    `Von: ${email || `Benutzer #${f.userId}`}${firma ? ` (${firma})` : ''}`,
    `Seite: ${f.page || '–'}`,
    `Version: ${f.appVersion || '–'}`,
    `Browser: ${f.userAgent || '–'}`,
    `Zeit: ${f.created_at instanceof Date ? f.created_at.toISOString() : String(f.created_at || '')}`,
    `Nr.: ${f.id}`,
    '',
    f.message,
    '',
    'Alle Rückmeldungen: belegbaum-host feedback',
  ].join('\n');
  return { subject, text };
}

/** Benachrichtigung an BELEGBAUM_FEEDBACK_MAIL; liefert die Ergebnisse je Empfänger. */
async function benachrichtigen(f) {
  const an = empfaenger();
  if (!an.length) return [];
  const [user, company] = await Promise.all([
    db.get('SELECT email FROM users WHERE id=?', f.userId),
    f.companyId ? db.get('SELECT name FROM companies WHERE id=?', f.companyId) : null,
  ]);
  const { subject, text } = mailInhalt(f, {
    email: user ? user.email : '',
    firma: company ? company.name : '',
    instanz: process.env.BELEGBAUM_PUBLIC_URL || '',
  });
  const { sendSystemMail } = require('./accountVerify');
  const ergebnisse = [];
  for (const to of an) {
    const r = await sendSystemMail({ to, subject, text });
    if (r.status === 'failed') {
      console.error(JSON.stringify({ level: 'warn', type: 'feedback-mail', feedback_id: f.id, to, error: r.error }));
    }
    ergebnisse.push({ to, ...r });
  }
  return ergebnisse;
}

module.exports = { target, save, KINDS, empfaenger, mailInhalt, benachrichtigen };
