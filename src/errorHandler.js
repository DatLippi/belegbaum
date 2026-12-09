'use strict';

/**
 * Ordnet einen Fehler einer HTTP-Antwort zu: bekannte PostgreSQL-Fehlercodes → verständliche 4xx, `err.status`
 * wird respektiert (z. B. 423 bei Periodensperre). `report` = echter Serverfehler (5xx) fürs Monitoring.
 *
 * Unerwartete Fehler (ohne bewusst gesetzten Status) geben keine Interna preis – etwa DB-Meldungen mit
 * Tabellen-/Spaltennamen. Details stehen im Monitoring unter der request_id.
 * Bewusst geworfene 5xx (httpError mit Status, z. B. „Stripe: …“, pg_dump-Fehler) behalten ihre Meldung.
 *
 * @param {any} err
 * @returns {{ status: number, message: string, report: boolean }}
 */
function classifyError(err) {
  const msg = String(err.message || '');
  if (err.code === '23505' || msg.includes('duplicate key value')) {
    const message = msg.includes('number')
      ? 'Diese Belegnummer ist bereits vergeben. Bitte eine andere Nummer wählen.'
      : 'Ein Datensatz mit diesen Werten existiert bereits.';
    return { status: 409, message, report: false };
  }
  if (err.code === '23503' || msg.includes('foreign key constraint')) {
    return { status: 409, message: 'Der Datensatz wird noch verwendet und kann nicht gelöscht werden.', report: false };
  }
  if (err.code === '22P02' || err.code === '23502') return { status: 400, message: 'Ungültige Eingabewerte.', report: false };
  // Ungültiges Datum (22007/22008) bzw. Zahl außerhalb des Wertebereichs (22003) sind Eingabefehler
  if (err.code === '22007' || err.code === '22008') return { status: 400, message: 'Ungültiges Datum.', report: false };
  if (err.code === '22003') return { status: 400, message: 'Zahl außerhalb des zulässigen Bereichs.', report: false };
  // body-parser: keine internen Parser-Meldungen ausliefern
  if (err.type === 'entity.parse.failed') return { status: 400, message: 'Ungültiger JSON-Körper.', report: false };
  if (err.type === 'entity.too.large') return { status: 413, message: 'Anfrage zu groß.', report: false };
  // multer: Grenzen (Dateigröße, Zahl und Größe der Felder) als 413, sonst Eingabefehler
  if (err.name === 'MulterError') {
    return String(err.code || '').startsWith('LIMIT_')
      ? { status: 413, message: 'Anfrage zu groß.', report: false }
      : { status: 400, message: 'Ungültige Eingabewerte.', report: false };
  }
  if (err.status && Number.isInteger(err.status) && err.status < 500) {
    return { status: err.status, message: err.message || 'Anfrage nicht erlaubt.', report: false };
  }
  const explicit = !!err.status && Number.isInteger(err.status);
  return {
    status: explicit ? err.status : 500,
    message: explicit && err.message ? err.message : 'Interner Serverfehler',
    report: true,
  };
}

/**
 * Zusatzfelder eines Konflikts (409 aus `src/concurrency.js`): `code` und `current` (der aktuelle Datensatz). Nur diese
 * beiden Felder und nur bei 409 – andere Fehler liefern nie Fremddaten aus.
 */
function conflictDetails(err, status) {
  if (status !== 409 || !err || !err.details || typeof err.details !== 'object') return {};
  const { code, current } = err.details;
  return code === 'conflict' ? { code, current } : {};
}

/**
 * Zentraler Express-Fehlerhandler. Nur echte Serverfehler (5xx) werden an `capture` gemeldet – 4xx sind
 * fachliche Antworten.
 *
 * @param {{ capture?: (err: any, ctx: { req: any, status: number, source: string }) => void }} [opts]
 */
function createErrorHandler({ capture = (err) => console.error(err) } = {}) {
  return function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);
    // Gesperrte Funktion (Offline-Betrieb): kein Serverfehler, die Oberfläche zeigt ein Pop-up
    if (err && err.offline) return res.status(503).json({ error: err.message, offline: true });
    const { status, message, report } = classifyError(err);
    if (!report) return res.status(status).json({ error: message, ...conflictDetails(err, status) });
    capture(err, { req, status, source: 'http' });
    res.status(status).json({ error: message, request_id: req.id });
  };
}

/**
 * Meldung für einen einzelnen Eintrag, dessen Fehler eine Route selbst sammelt (Sammelaktionen melden je Beleg).
 * Fachliche Fehler (`throw new Error('…')` ohne Code) bleiben im Klartext. Datenbank- und Systemfehler
 * (`err.code`) werden wie im zentralen Handler übersetzt bzw. nur generisch ausgegeben und echte Serverfehler
 * ans Monitoring gemeldet.
 *
 * @param {any} err
 * @param {{ req?: any, capture?: (err: any, ctx: any) => any }} [opts]
 */
function itemError(err, { req = null, capture = undefined } = {}) {
  if (!err || !err.code || (Number.isInteger(err.status) && err.status < 500)) return String((err && err.message) || 'Fehler');
  const { status, message, report } = classifyError(err);
  if (report) {
    const send = capture || require('./monitoring').captureError;
    Promise.resolve(send(err, { req, status, source: 'http' })).catch(() => {});
  }
  return message;
}

/**
 * Erzeugt einen Fehler mit HTTP-Status (4xx/5xx) – zentrale Stelle für alle Router und Dienste.
 * @param {number} status
 * @param {string} message
 * @returns {Error}
 */
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

module.exports = { createErrorHandler, classifyError, itemError, httpError };
