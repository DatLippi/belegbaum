'use strict';

/**
 * E-Rechnungs-Postfach: eingehende XRechnung-XML/ZUGFeRD-PDF-Anhänge aus einem IMAP-Postfach je Firma abrufen und wie
 * beim Upload (`POST /api/expenses/einvoice`) als Ausgabe erfassen (`src/expenseEinvoice.js`). Ein Postfach je Firma
 * (`einvoice_inboxes`), Zugangsdaten verschlüsselt (`sealText()`/`openText()`). Die Verbindung läuft ausschließlich
 * über `netGuard.lookup()` (keine internen Ziele außer per `BELEGBAUM_OUTBOUND_ALLOW`), wie beim SMTP-Versand in
 * `src/mailer.js`.
 *
 * Nachrichten ohne erkennbaren XML-/PDF-Anhang werden stillschweigend übersprungen (der Posteingang kann auch andere
 * Mail enthalten). Nachrichten MIT einem Anhang, der sich aber nicht als E-Rechnung einlesen oder nicht buchen lässt
 * (Periodensperre, defekte Datei), zählen als Fehlschlag: Der Cursor rückt trotzdem vor (kein Dauer-Retry bei jedem
 * Lauf), die letzten Fehlschläge stehen zur Durchsicht in `recent_failures` (Einstellungen). Dubletten (bereits
 * erfasst) sind kein Fehler.
 */
const net = require('net');
const { ImapFlow } = require('imapflow');
const db = require('./db');
const netGuard = require('./netGuard');
const { openText } = require('./secretBox');
const { parseEinvoice } = require('./einvoiceImport');
const expenseEinvoice = require('./expenseEinvoice');
const push = require('./push');

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // wie beim Upload (multer-Limit in routes/expenses.js)
const MAX_MESSAGES_PER_RUN = 200; // Rückstand wird über mehrere Läufe abgearbeitet, kein Dauerblockieren
const MAX_RECENT_FAILURES = 20;
const OVERALL_TIMEOUT_MS = 2 * 60 * 1000;

/** Aktuelles Postfach einer Firma (oder `null`, wenn keins eingerichtet ist). */
async function loadConfig(companyId) {
  return db.get('SELECT * FROM einvoice_inboxes WHERE company_id=?', companyId);
}

/**
 * Anhänge erkennen, die eine E-Rechnung sein könnten: Dateiname endet auf `.xml`/`.pdf` oder der Content-Type ist
 * XML bzw. PDF. Durchsucht multipart-Knoten rekursiv; reine Text-/HTML-Teile des Mail-Textes fallen nie hinein.
 * @param {import('imapflow').MessageStructureObject} node
 * @returns {{ part: string, filename: string, isPdf: boolean }[]}
 */
function findAttachmentParts(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.childNodes) && node.childNodes.length) {
    for (const child of node.childNodes) findAttachmentParts(child, out);
    return out;
  }
  const filename = (node.dispositionParameters && node.dispositionParameters.filename) || (node.parameters && node.parameters.name) || '';
  const type = String(node.type || '').toLowerCase();
  const isPdf = /\.pdf$/i.test(filename) || type === 'application/pdf';
  const isXml = /\.xml$/i.test(filename) || type === 'application/xml' || type === 'text/xml';
  if (isPdf || isXml) out.push({ part: node.part || '1', filename: filename || `anhang.${isPdf ? 'pdf' : 'xml'}`, isPdf });
  return out;
}

/** Stream mit Größenlimit in einen Buffer lesen (Anhänge kommen aus einer fremden Quelle). */
function bufferStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        stream.destroy(new Error('Anhang überschreitet das Größenlimit.'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/**
 * Neuen ImapFlow-Client für die gespeicherte Konfiguration erzeugen (noch nicht verbunden). SSRF-Schutz wie beim
 * SMTP-Versand in `src/mailer.js`: Hostnamen werden vorab über `netGuard.resolvePublic()` aufgelöst und geprüft (nur
 * öffentliche bzw. per `BELEGBAUM_OUTBOUND_ALLOW` freigegebene Adressen – auch als Literal, z. B. eine interne
 * IP-Adresse direkt als Host). Verbunden wird mit der geprüften Adresse; `servername` hält SNI/Zertifikatsprüfung
 * auf dem ursprünglichen Hostnamen (ein `lookup`-Hook würde bei einer IP als Host nie aufgerufen, da Node dafür
 * keine Namensauflösung braucht – das wäre sonst eine Lücke).
 */
async function buildClient(row) {
  const host = String(row.host).trim();
  const target = await netGuard.resolvePublic(host);
  const client = new ImapFlow({
    host: target.address,
    port: row.port,
    secure: row.secure,
    servername: net.isIP(host) ? undefined : host,
    auth: { user: row.username, pass: openText(row.password) },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    tls: { minVersion: 'TLSv1.2' },
  });
  // Ohne Listener beendet ein 'error'-Ereignis (Socket-Timeout, abgebrochene Verbindung) den ganzen Prozess.
  // Der laufende Aufruf scheitert ohnehin mit eigenem Fehler; hier wird nur festgehalten, was passiert ist.
  client.on('error', (err) => {
    /** @type {any} */ (client).lastError = err;
  });
  return client;
}

/** Verbindung + Postfach testen, ohne Mails abzurufen (für den „Verbindung testen“-Knopf). */
async function testConnection(row) {
  const client = await buildClient(row);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(row.folder || 'INBOX');
    lock.release();
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/**
 * Eine Nachricht verarbeiten: ersten Anhang, der sich als E-Rechnung einlesen und buchen lässt, erfassen. Gibt
 * `'imported'`, `'duplicate'` oder `'failed'` zurück; `'skipped'`, wenn kein tauglicher Anhang gefunden wurde.
 */
async function processMessage(client, company, msg, parts) {
  let lastError = null;
  for (const part of parts) {
    let buf;
    try {
      const { content } = await client.download(msg.uid, part.part, { uid: true });
      buf = await bufferStream(content, MAX_ATTACHMENT_BYTES);
      const inv = parseEinvoice(buf, company);
      const vendor = await expenseEinvoice.findVendor(company.id, inv);
      const recorded = await expenseEinvoice.record(company, null, inv, {}, { buffer: buf, originalname: part.filename }, { vendor, source: 'email' });
      push.notifyAsync(company.id, 'einvoice_received', { entity: 'expense', id: Number(recorded.expense.id) });
      return { outcome: 'imported' };
    } catch (e) {
      if (e && e.status === 409) return { outcome: 'duplicate' };
      lastError = e;
    }
  }
  return { outcome: 'failed', error: lastError };
}

/** Postfach einer Firma abrufen, sofern eingerichtet und aktiviert; aktualisiert Cursor/Fehlerprotokoll. */
async function checkInbox(company) {
  const row = await loadConfig(company.id);
  if (!row || !row.enabled) return { skipped: true };
  if (!row.host || !row.username) return { skipped: true, reason: 'Postfach unvollständig konfiguriert' };

  const summary = { imported: 0, duplicates: 0, skipped: 0, failed: 0 };
  const newFailures = [];
  let lastUid = Number(row.last_uid) || 0;
  let uidValidity = Number(row.uid_validity) || 0;
  let connectError = '';
  let client = null;
  let deadline = null;
  try {
    client = await buildClient(row);
    deadline = setTimeout(() => client.close(), OVERALL_TIMEOUT_MS);
    await client.connect();
    const lock = await client.getMailboxLock(row.folder || 'INBOX');
    try {
      // Innerhalb der Sperre ist immer ein Postfach ausgewählt (sonst hätte getMailboxLock() geworfen)
      const mailbox = /** @type {import('imapflow').MailboxObject} */ (client.mailbox);
      const mailboxUidValidity = Number(mailbox.uidValidity) || 0;
      // Server hat die UIDs neu vergeben (UIDVALIDITY geändert): von vorn beginnen; bereits erfasste Rechnungen
      // werden über die Dublettenprüfung (Rechnungsnummer/Hash) trotzdem nicht doppelt gebucht.
      if (uidValidity && mailboxUidValidity !== uidValidity) lastUid = 0;
      uidValidity = mailboxUidValidity;

      let maxUid = lastUid;
      // Erst die Kopfdaten aller neuen Nachrichten einsammeln, dann die Anhänge laden: Solange `fetch()` läuft,
      // verträgt die Verbindung keinen zweiten Befehl (`download()` darin bricht am echten Server mit „Connection not
      // available“ ab; die Bibliothek arbeitet Befehle nacheinander ab).
      /** @type {{ uid: number, envelope: any, bodyStructure: any }[]} */
      const pending = [];
      if (mailbox.exists > 0) {
        for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, envelope: true, bodyStructure: true }, { uid: true })) {
          if (msg.uid <= lastUid) continue; // IMAP liefert bei offenem Bereich auch die letzte bekannte UID erneut
          pending.push({ uid: msg.uid, envelope: msg.envelope, bodyStructure: msg.bodyStructure });
        }
      }
      // Grenze je Lauf: die ältesten zuerst; was darüber liegt, zählt nicht als verarbeitet (maxUid unverändert), damit
      // der nächste Lauf genau dort fortsetzt statt es zu überspringen
      pending.sort((a, b) => a.uid - b.uid);
      for (const msg of pending.slice(0, MAX_MESSAGES_PER_RUN)) {
        maxUid = Math.max(maxUid, msg.uid);
        const parts = findAttachmentParts(msg.bodyStructure);
        if (!parts.length) {
          summary.skipped += 1;
          continue;
        }
        const result = await processMessage(client, company, msg, parts);
        if (result.outcome === 'imported') summary.imported += 1;
        else if (result.outcome === 'duplicate') summary.duplicates += 1;
        else {
          summary.failed += 1;
          newFailures.push({
            subject: String((msg.envelope && msg.envelope.subject) || '').slice(0, 300),
            from: String((msg.envelope && msg.envelope.from && msg.envelope.from[0] && msg.envelope.from[0].address) || '').slice(0, 300),
            received_at: msg.envelope && msg.envelope.date ? new Date(msg.envelope.date).toISOString() : null,
            error: String((result.error && result.error.message) || 'Unbekannter Fehler').slice(0, 500),
            at: new Date().toISOString(),
          });
        }
      }
      lastUid = maxUid;
    } finally {
      lock.release();
    }
  } catch (e) {
    connectError = e.message || String(e);
  } finally {
    if (deadline) clearTimeout(deadline);
    if (client) await client.logout().catch(() => client.close());
  }

  const existingFailures = row.recent_failures || [];
  const failures = connectError ? existingFailures : [...existingFailures, ...newFailures].slice(-MAX_RECENT_FAILURES);
  await db.run(
    `UPDATE einvoice_inboxes SET last_uid=?, uid_validity=?, last_checked_at=now(), last_error=?, last_error_at=?,
       recent_failures=?::jsonb, imported_count=imported_count+?, updated_at=now() WHERE company_id=?`,
    connectError ? row.last_uid : lastUid,
    connectError ? row.uid_validity : uidValidity,
    connectError,
    connectError ? new Date().toISOString() : row.last_error_at,
    JSON.stringify(failures),
    summary.imported,
    company.id
  );
  if (connectError) return { error: connectError };
  return summary;
}

/** Fällige Jobs des Scheduler: nur, wenn ein aktiviertes Postfach existiert (sonst günstiger No-op ohne Verbindung). */
async function checkDue(company) {
  const row = await db.get('SELECT enabled FROM einvoice_inboxes WHERE company_id=? AND enabled=true', company.id);
  if (!row) return { skipped: true };
  return checkInbox(company);
}

module.exports = { loadConfig, testConnection, checkInbox, checkDue, findAttachmentParts, buildClient };
