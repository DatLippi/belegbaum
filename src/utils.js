'use strict';

const crypto = require('crypto');
const db = require('./db');

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** E-Mail-Adresse vereinheitlichen (getrimmt, kleingeschrieben) – Grundlage für Login, Dubletten und Admin-Abgleich. */
const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

/** Leere Datums-/Textwerte zu NULL machen (PostgreSQL mag kein '' in DATE). */
function emptyToNull(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  return v;
}

/** true, wenn die Position eine Anzahlungs-Abzugszeile einer Schlussrechnung ist. */
const isDepositDeduction = (it) => !!(it && it.deposit_invoice_id);

const DEFAULT_TIMEZONE = 'Europe/Berlin';

/** Gültige IANA-Zeitzone oder `null` (z. B. für einen Tippfehler in BELEGBAUM_TIMEZONE). */
function validTimeZone(name) {
  const tz = String(name || '').trim();
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch (_) {
    return null;
  }
}

/**
 * Zeitzone der Geschäftsdaten („heute“): Rechnungs-/Zahlungsdatum, Fälligkeit, Periodensperre, Scheduler, Nummern-Muster.
 * Server und Datenbank laufen oft in UTC – deren Datum wäre in Deutschland bis 1 bzw. 2 Uhr noch der Vortag.
 */
const BUSINESS_TZ = validTimeZone(process.env.BELEGBAUM_TIMEZONE) || DEFAULT_TIMEZONE;

/** Datum und Uhrzeit in der Geschäftszeitzone als Zahlen-Strings (`year`, `month`, `day`, `hour`, `minute`, `second`). */
function businessClock(now = new Date(), tz = BUSINESS_TZ) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Heutiges Kalenderdatum in der Geschäftszeitzone als 'YYYY-MM-DD' (nicht das UTC-Datum). */
function businessToday(now = new Date(), tz = BUSINESS_TZ) {
  const c = businessClock(now, tz);
  return `${c.year}-${c.month}-${c.day}`;
}

/** Kalenderdatum ('YYYY-MM-DD') plus `days` Tage – reine Datumsrechnung ohne Zeitzone. */
function addDays(isoDate, days) {
  const d = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  return d.toISOString().slice(0, 10);
}

/** Die letzten `count` Monate bis einschließlich `month` ('YYYY-MM'), aufsteigend. */
function lastMonths(month, count) {
  const [y, m] = String(month).split('-').map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1)).toISOString().slice(0, 7));
}

/**
 * Berechnet Summen einer Rechnung/Angebots-Positionenliste.
 *
 * Der Belegrabatt (Prozent oder Betrag) bezieht sich nur auf die regulären Positionen.
 * Anzahlungs-Abzugszeilen (`deposit_invoice_id` gesetzt, negative Menge) sind bereits
 * abgerechnete Nettobeträge und werden weder rabattiert noch in die Rabattbasis
 * einbezogen – sonst würde z. B. ein 10-%-Rabatt auch auf den Abzug wirken und die
 * Schlussrechnung ergäbe nicht „Angebot − Anzahlungen“. Ohne Abzugszeilen ist das
 * Ergebnis identisch zur bisherigen Berechnung (Rabattbasis = Zwischensumme).
 *
 * `tax_breakdown` liefert je Steuersatz die (rabattierte) Bemessungsgrundlage und die Steuer.
 */
function calculateTotals(items, discount = 0, isAmountDiscount = false) {
  const normItems = (items || []).map((it) => {
    const quantity = Number(it.quantity) || 0;
    const unit_price = Number(it.unit_price) || 0;
    const tax_rate = Number(it.tax_rate) || 0;
    const itemDiscount = Number(it.discount) || 0;
    const gross = quantity * unit_price;
    const net = round(gross - gross * (itemDiscount / 100));
    return { ...it, quantity, unit_price, tax_rate, discount: itemDiscount, line_total: net };
  });

  const subtotal = round(normItems.reduce((s, it) => s + it.line_total, 0));
  // Rabattbasis: nur reguläre Positionen (ohne Anzahlungsabzüge)
  const base = round(normItems.reduce((s, it) => s + (isDepositDeduction(it) ? 0 : it.line_total), 0));

  let discountTotal = 0;
  if (base > 0) {
    discountTotal = isAmountDiscount
      ? round(Math.max(0, Math.min(Number(discount) || 0, base)))
      : round(base * ((Number(discount) || 0) / 100));
  }

  const factor = base > 0 ? (base - discountTotal) / base : 1;

  let taxTotal = 0;
  const groups = new Map();
  for (const it of normItems) {
    const taxable = isDepositDeduction(it) ? it.line_total : it.line_total * factor;
    const tax = taxable * (it.tax_rate / 100);
    taxTotal += tax;
    const g = groups.get(it.tax_rate) || { rate: it.tax_rate, net: 0, tax: 0 };
    g.net += taxable;
    g.tax += tax;
    groups.set(it.tax_rate, g);
  }
  taxTotal = round(taxTotal);
  const tax_breakdown = [...groups.values()]
    .sort((a, b) => b.rate - a.rate)
    .map((g) => ({ rate: g.rate, net: round(g.net), tax: round(g.tax) }));

  const total = round(subtotal - discountTotal + taxTotal);

  return { items: normItems, subtotal, discount_total: discountTotal, tax_total: taxTotal, total, tax_breakdown };
}

/** Nummern-Muster auflösen: {prefix} {YYYY} {YY} {MM} {0000} {SEQ} */
function formatNumber(pattern, prefix, seq, now = new Date()) {
  const { year, month } = businessClock(now);
  return String(pattern || '{prefix}{YYYY}-{0000}')
    .replace(/\{prefix\}/g, prefix || '')
    .replace(/\{YYYY\}/g, year)
    .replace(/\{YY\}/g, year.slice(-2))
    .replace(/\{MM\}/g, month)
    .replace(/\{SEQ\}/g, String(seq))
    .replace(/\{(0+)\}/g, (_, zeros) => String(seq).padStart(zeros.length, '0'));
}

/** Nächste Rechnungs-/Angebots-/Zahlungs-/Gutschrift-/Proforma-Nummer erzeugen. */
async function nextNumber(companyOrId, kind, q = db) {
  const companyId = typeof companyOrId === 'object' ? companyOrId.id : companyOrId;
  const map = {
    invoice: ['invoice_prefix', 'invoice_next_number', 'invoice_number_pattern'],
    quote: ['quote_prefix', 'quote_next_number', 'quote_number_pattern'],
    payment: ['payment_prefix', 'payment_next_number', 'payment_number_pattern'],
    credit: ['credit_prefix', 'credit_next_number', 'credit_number_pattern'],
    proforma: ['proforma_prefix', 'proforma_next_number', 'proforma_number_pattern'],
  };
  const [prefixCol, nextCol, patternCol] = map[kind] || map.invoice;
  // Lesen und Hochzählen in EINER Anweisung (Zeilensperre bis zum Ende der Transaktion): parallele Belege bekommen
  // nie dieselbe Nummer
  const row = await q.get(
    `UPDATE companies SET ${nextCol} = COALESCE(${nextCol}, 1) + 1 WHERE id = ?
     RETURNING ${nextCol} - 1 AS seq, ${prefixCol} AS prefix, ${patternCol} AS pattern`,
    companyId
  );
  if (!row) throw new Error('Firma nicht gefunden');
  return formatNumber(row.pattern, row.prefix || '', row.seq);
}

function token(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

async function log(companyId, userId, entity, entityId, action, rawMessage = '', q = db) {
  const archive = require('./archive');
  // Texte aus Importen, Dateien usw. erreichen log() auch ohne Anfragekörper → hier ebenfalls bereinigen
  const message = require('./http').wellFormed(rawMessage == null ? '' : rawMessage);
  const insertActivity = (exec) =>
    exec.run(
      `INSERT INTO activity_log (company_id, user_id, entity, entity_id, action, message) VALUES (?,?,?,?,?,?)`,
      companyId,
      userId || null,
      entity,
      entityId || null,
      action,
      message
    );
  const chainEntry = {
    event_type: `${entity}.${action}`,
    entity,
    entity_id: entityId || null,
    user_id: userId || null,
    message,
    payload: { action, entity, entity_id: entityId || null, message },
  };
  // Protokoll und Hash-Kette atomar in derselben Transaktion schreiben.
  if (q === db) {
    await db.tx(async (t) => {
      await insertActivity(t);
      await archive.appendAuditEntry(companyId, chainEntry, t);
    });
  } else {
    await insertActivity(q);
    await archive.appendAuditEntry(companyId, chainEntry, q);
  }
}

/* ------------------------------------------------------------------ *
 * Periodensperre (GoBD): Datensätze bis einschließlich lock_date sind
 * unveränderlich. Verstöße lösen einen Fehler mit HTTP-Status 423 aus.
 * ------------------------------------------------------------------ */
class PeriodLockedError extends Error {
  constructor(message) {
    super(message || 'Diese Periode ist gesperrt (GoBD). Änderungen sind nicht möglich.');
    this.name = 'PeriodLockedError';
    this.status = 423;
  }
}

/**
 * Datum für die Periodensperre als JJJJ-MM-TT (leer = heute). Andere Schreibweisen, die PostgreSQL ebenfalls annimmt
 * (`20250105`, `Jan 5 2025`), würden den Textvergleich umgehen → 400 statt still „offen“ (fail closed).
 */
function periodDate(dateStr) {
  const s = String(dateStr == null ? '' : dateStr).trim();
  if (!s) return businessToday();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!d || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    throw Object.assign(new Error('Ungültiges Datum.'), { status: 400 });
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** true, wenn ein Datum innerhalb der gesperrten Periode liegt (wirft 400 bei ungültigem Datum). */
function periodLocked(company, dateStr) {
  const d = periodDate(dateStr);
  if (!company || !company.lock_date) return false;
  return d <= String(company.lock_date).slice(0, 10);
}

/** Wirft, wenn das Datum in der gesperrten Periode liegt. */
function assertPeriodOpen(company, dateStr) {
  if (periodLocked(company, dateStr)) {
    throw new PeriodLockedError(
      `Die Periode bis einschließlich ${String(company.lock_date).slice(0, 10)} ist gesperrt (GoBD). ` +
        'Buchungen in diesem Zeitraum sind nicht erlaubt.'
    );
  }
}

/** Korrekturfenster nach dem Setzen einer Periodensperre (Tippfehler). */
const LOCK_CORRECTION_MS = 24 * 60 * 60 * 1000;

const lockError = (status, message) => Object.assign(new Error(message), { status });
const isoDay = (v) => (v ? String(v).slice(0, 10) : null);

/**
 * Prüft eine Änderung der Periodensperre (GoBD-Festschreibung) und liefert die zu speichernden Werte.
 *
 * - Vorwärts (später oder erstmals setzen) ist immer erlaubt; die bis dahin endgültige Sperre wird gemerkt.
 * - Zurück (früher oder aufheben) nur der Eigentümer – nicht per API-Token –, binnen 24 Stunden nach dem letzten
 *   Vorwärts-Schritt, mit Begründung und nie hinter die davor endgültige Sperre (`lock_date_prev`).
 * - Sperren ohne `lock_date_set_at` (vor dieser Regel gesetzt) sind sofort endgültig.
 *
 * @param {any} company Firmenzeile mit lock_date, lock_date_set_at, lock_date_prev
 * @param {any} requested neues Sperrdatum (YYYY-MM-DD) oder leer zum Aufheben
 * @param {{ isOwner?: boolean, viaApiToken?: boolean, reason?: string, now?: Date }} [opts]
 * @returns {{ changed: boolean, correction?: boolean, lock_date?: string|null, lock_date_set_at?: Date|null, lock_date_prev?: string|null }}
 */
function planLockChange(company, requested, { isOwner = false, viaApiToken = false, reason = '', now = new Date() } = {}) {
  const current = isoDay(company.lock_date);
  const next = isoDay(requested);
  if (next && !(/^\d{4}-\d{2}-\d{2}$/.test(next) && new Date(`${next}T00:00:00Z`).toISOString().slice(0, 10) === next)) {
    throw lockError(400, 'Ungültiges Datum.');
  }
  if (next === current) return { changed: false };
  // Festgeschrieben werden nur vergangene Zeiträume; eine Sperre in der Zukunft würde nach 24 h alle Buchungen
  // bis dahin unwiderruflich blockieren.
  if (next && next > businessToday(now)) {
    throw lockError(400, 'Die Periodensperre darf höchstens bis heute reichen.');
  }

  const setAt = company.lock_date_set_at ? new Date(company.lock_date_set_at) : null;
  const windowOpen = !!setAt && now.getTime() - setAt.getTime() < LOCK_CORRECTION_MS;
  const prev = isoDay(company.lock_date_prev);

  if (current === null || (next !== null && next > current)) {
    // Vorwärts: Innerhalb des Korrekturfensters bleibt die ältere endgültige Sperre maßgeblich – und das Fenster läuft
    // ab dem ersten Setzen weiter (kein gleitendes Fenster, sonst bliebe die Sperre durch tägliches Vorschieben ewig korrigierbar)
    return {
      changed: true,
      correction: false,
      lock_date: next,
      lock_date_set_at: windowOpen ? setAt : now,
      lock_date_prev: windowOpen ? prev : current,
    };
  }
  if (!isOwner || viaApiToken) {
    throw lockError(403, 'Eine Periodensperre vorverlegen oder aufheben darf nur der Eigentümer (nicht per API-Token).');
  }
  if (!windowOpen) {
    throw lockError(
      423,
      `Die Periodensperre bis ${current} ist festgeschrieben (GoBD) und lässt sich nur noch vorwärts verschieben. ` +
        'Korrekturen sind nur binnen 24 Stunden nach dem Setzen möglich.'
    );
  }
  if (prev && (next === null || next < prev)) {
    throw lockError(423, `Die Sperre bis ${prev} ist bereits festgeschrieben – eine Korrektur darf nicht davor zurückgehen.`);
  }
  if (!String(reason || '').trim()) {
    throw lockError(400, 'Bitte einen Grund für die Korrektur der Periodensperre angeben.');
  }
  return { changed: true, correction: true, lock_date: next, lock_date_set_at: setAt, lock_date_prev: prev };
}

/** Leitet den effektiven Rechnungsstatus aus Zahlungen/Fälligkeit ab. */
function deriveInvoiceStatus(invoice) {
  if (invoice.status === 'draft') return 'draft';
  if (invoice.status === 'cancelled') return 'cancelled';
  if (invoice.amount_paid >= invoice.total - 0.005 && invoice.total > 0) return 'paid';
  if (invoice.amount_paid > 0) return 'partial';
  if (invoice.status === 'viewed') return 'viewed';
  if (invoice.due_date && String(invoice.due_date).slice(0, 10) < businessToday()) return 'overdue';
  return invoice.status === 'sent' ? 'sent' : invoice.status;
}

/** Dokumentierte Beispielwerte für BELEGBAUM_SECRET – im Produktivbetrieb verboten. */
const DEV_SECRETS = ['belegbaum-dev-secret-change-me', 'bitte-aendern'];

/**
 * Start-Blocker: In Produktion (`NODE_ENV=production`) ohne ausreichendes BELEGBAUM_SECRET
 * gar nicht starten – der Demo-Wert oder ein fehlendes Secret würde JWTs fälschbar machen.
 * Wirft einen Fehler; der Aufrufer beendet den Prozess mit einer lesbaren Meldung.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 */
function assertProductionSecret(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const secret = env.BELEGBAUM_SECRET;
  if (!secret) throw new Error('BELEGBAUM_SECRET ist nicht gesetzt – in Produktion erforderlich.');
  if (DEV_SECRETS.includes(String(secret))) {
    throw new Error('BELEGBAUM_SECRET ist ein dokumentierter Beispielwert – bitte einen langen Zufallswert setzen.');
  }
  if (String(secret).length < 32) {
    throw new Error('BELEGBAUM_SECRET ist zu kurz – mindestens 32 Zeichen (langer Zufallswert) verwenden.');
  }
}

module.exports = {
  round,
  normalizeEmail,
  emptyToNull,
  calculateTotals,
  isDepositDeduction,
  BUSINESS_TZ,
  DEFAULT_TIMEZONE,
  validTimeZone,
  businessClock,
  businessToday,
  addDays,
  lastMonths,
  nextNumber,
  formatNumber,
  token,
  log,
  deriveInvoiceStatus,
  periodLocked,
  planLockChange,
  LOCK_CORRECTION_MS,
  assertPeriodOpen,
  PeriodLockedError,
  assertProductionSecret,
  DEV_SECRETS,
};
