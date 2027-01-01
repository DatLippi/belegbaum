'use strict';

/**
 * Mails of the failure alerts (src/failureAlerts.js), in German and English. They go through foreign mail servers: no names of companies or
 * clients, no error texts, no paths and no credentials, only the number of a company.
 */

const { BUSINESS_TZ } = require('./utils');

const TEXTS = {
  de: {
    subject: { fault: (t) => `Belegbaum: ${t}`, more: (t) => `Belegbaum: ${t} (neuer Stand)`, reminder: (t) => `Belegbaum: ${t} (Erinnerung)`, clear: (t) => `Belegbaum: Entwarnung – ${t}` },
    title: {
      backup: 'Datensicherung fehlt',
      jobs: 'Hintergrundjobs stehen',
      disk: 'Speicherplatz wird knapp',
      chain: 'Hash-Kette fehlerhaft',
      mail: 'Mailversand gestört',
      company_mail: 'Mailversand einer Firma gestört',
    },
    what: {
      'backup.failed': () => 'Die letzte Datensicherung ist fehlgeschlagen.',
      'backup.too_old': () => 'Die letzte Datensicherung ist älter, als sie nach den Einstellungen sein dürfte.',
      'backup.missing': () => 'Es gibt keine Datensicherung, obwohl automatische Sicherungen eingeschaltet sind.',
      'jobs.stopped': () => 'Die Hintergrundjobs laufen nicht mehr. Wiederkehrende Rechnungen, Mahnungen und der Abruf des E-Rechnungs-Postfachs bleiben liegen.',
      'disk.full': (d) => `Der Speicherplatz für Anhänge und Sicherungen ist zu ${d.percent} % belegt. Ist er voll, scheitern Sicherungen und das Speichern von Belegen.`,
      'chain.broken': (d) => `Die Prüfung der Hash-Kette oder des Belegarchivs ist fehlgeschlagen (${companies(d, 'Firma Nr.', 'Firmen Nr.')}). Belegbaum hat nichts verändert und repariert nichts.`,
      'company_mail.refused': (d) => `Die letzten drei Mails sind am Mailserver gescheitert (${companies(d, 'Firma Nr.', 'Firmen Nr.')}). Rechnungen und Mahnungen kommen so nicht an.`,
    },
    advice: {
      backup: 'Den Grund findest du unter Einstellungen → System & Fehler. Leg danach unter Einstellungen → Datensicherung eine Sicherung an.',
      jobs: 'Starte Belegbaum neu. Bleibt die Meldung, sieh im Log des Servers nach.',
      disk: 'Schaff Platz oder vergrößere den Speicher. Alte Sicherungen kannst du unter Einstellungen → Datensicherung löschen.',
      chain: 'Lösche und ändere nichts. Bewahre die vorhandenen Sicherungen auf und lass die Prüfung mit „npm run db:check“ auf dem Server wiederholen; sie nennt die Stelle.',
      company_mail: 'Wer die Firma verwaltet, prüft die Zugangsdaten unter Einstellungen → E-Mail und schickt dort eine Testmail.',
    },
    last_backup: 'Letzte Sicherung',
    last_run: 'Letzter Lauf',
    none: 'keine',
    unknown: 'keiner seit dem Start',
    since: 'Festgestellt',
    instance: 'Installation',
    clear: 'Diese Störung besteht nicht mehr:',
    clear_mail: 'Der Mailserver der Installation nimmt wieder Mails an. In der Zwischenzeit können Mails für „Passwort vergessen“, Einladungen und Störungen ausgeblieben sein.',
    until: 'Vorbei seit',
    next: 'Solange die Störung besteht, erinnert Belegbaum nach einer Woche und danach alle 30 Tage. Ist sie vorbei, kommt eine Entwarnung.',
    why: 'Du bekommst diese Mail, weil du diese Installation verwaltest.',
  },
  en: {
    subject: { fault: (t) => `Belegbaum: ${t}`, more: (t) => `Belegbaum: ${t} (update)`, reminder: (t) => `Belegbaum: ${t} (reminder)`, clear: (t) => `Belegbaum: resolved – ${t}` },
    title: {
      backup: 'backup missing',
      jobs: 'background jobs have stopped',
      disk: 'disk space is running low',
      chain: 'hash chain does not verify',
      mail: 'sending mail does not work',
      company_mail: 'a company cannot send mail',
    },
    what: {
      'backup.failed': () => 'The last backup failed.',
      'backup.too_old': () => 'The last backup is older than the settings allow.',
      'backup.missing': () => 'There is no backup, although automatic backups are switched on.',
      'jobs.stopped': () => 'The background jobs have stopped. Recurring invoices, reminders and the e-invoice mailbox are not being processed.',
      'disk.full': (d) => `The disk space for attachments and backups is ${d.percent}% used. Once it is full, backups fail and documents cannot be saved.`,
      'chain.broken': (d) => `The check of the hash chain or the document archive failed (${companies(d, 'company no.', 'companies no.')}). Belegbaum has changed nothing and repairs nothing.`,
      'company_mail.refused': (d) => `The last three emails failed at the mail server (${companies(d, 'company no.', 'companies no.')}). Invoices and reminders do not arrive.`,
    },
    advice: {
      backup: 'The reason is under Settings → System & errors. Then create a backup under Settings → Backup.',
      jobs: 'Restart Belegbaum. If the message stays, look into the log of the server.',
      disk: 'Free some space or enlarge the disk. You can delete old backups under Settings → Backup.',
      chain: 'Delete and change nothing. Keep the existing backups and have the check repeated on the server with “npm run db:check”; it names the place.',
      company_mail: 'Whoever manages the company checks the sign-in details under Settings → Email and sends a test email there.',
    },
    last_backup: 'Last backup',
    last_run: 'Last run',
    none: 'none',
    unknown: 'none since the start',
    since: 'Detected',
    instance: 'Installation',
    clear: 'This fault no longer exists:',
    clear_mail: 'The mail server of the installation accepts mail again. In the meantime, emails for “forgot password”, invitations and faults may not have been sent.',
    until: 'Over since',
    next: 'While the fault lasts, Belegbaum reminds you after a week and then every 30 days. When it is over, you get an all-clear.',
    why: 'You receive this email because you manage this installation.',
  },
};

/** Instead of `what` if a check itself fails every time. */
const UNCHECKED = {
  de: 'Belegbaum kann das gerade nicht prüfen: Die Prüfung selbst scheitert jedes Mal. Der Grund steht unter Einstellungen → System & Fehler.',
  en: 'Belegbaum cannot check this at the moment: the check itself fails every time. The reason is under Settings → System & errors.',
};

const companies = ({ companies: ids }, one, many) => `${ids.length === 1 ? one : many} ${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ' …' : ''}`;

const time = (value, locale) =>
  new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: BUSINESS_TZ }).format(new Date(value));

/**
 * Subject and text of a mail.
 * @param {'fault' | 'more' | 'reminder' | 'clear'} type
 * @param {{ kind: string, reason: string, detail: any, opened_at: number }} row
 * @param {{ locale?: string, now: number, publicUrl?: string }} ctx
 */
function mail(type, row, { locale = 'de', now, publicUrl = '' }) {
  const lang = locale === 'en' ? 'en' : 'de';
  const t = TEXTS[lang];
  const facts = [`${t.since}: ${time(row.opened_at, lang)}`];
  if (type === 'clear') facts.push(`${t.until}: ${time(now, lang)}`);
  else if (row.reason === 'unchecked') { /* nothing is known */ } else if (row.kind === 'backup') facts.push(`${t.last_backup}: ${row.detail.last_backup_at ? time(row.detail.last_backup_at, lang) : t.none}`);
  else if (row.kind === 'jobs') facts.push(`${t.last_run}: ${row.detail.last_run_at ? time(row.detail.last_run_at, lang) : t.unknown}`);
  if (publicUrl) facts.push(`${t.instance}: ${publicUrl}`);
  const body = type === 'clear'
    ? [row.kind === 'mail' ? t.clear_mail : `${t.clear} ${t.title[row.kind]}.`]
    : row.reason === 'unchecked' ? [UNCHECKED[lang]] : [t.what[`${row.kind}.${row.reason}`](row.detail), t.advice[row.kind]];
  return {
    subject: t.subject[type](t.title[row.kind]),
    text: [...body, facts.join('\n'), ...(type === 'clear' ? [] : [t.next]), t.why].join('\n\n'),
  };
}

module.exports = { mail, TEXTS };
