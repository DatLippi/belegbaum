'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const utils = require('../src/utils');

const round2 = (n) => Math.round(n * 100) / 100;

test('calculateTotals: Positionen, Rabatt in Prozent', () => {
  const r = utils.calculateTotals([{ quantity: 2, unit_price: 100, tax_rate: 19 }], 10, false);
  assert.equal(r.subtotal, 200);
  assert.equal(r.discount_total, 20);
  assert.equal(r.tax_total, 34.2);
  assert.equal(r.total, 214.2);
  assert.equal(r.items[0].line_total, 200);
});

test('calculateTotals: Rabatt als Betrag, begrenzt auf Zwischensumme', () => {
  const r = utils.calculateTotals([{ quantity: 1, unit_price: 150, tax_rate: 19 }], 999, true);
  assert.equal(r.subtotal, 150);
  assert.equal(r.discount_total, 150);
  assert.equal(r.tax_total, 0);
  assert.equal(r.total, 0);
});

test('calculateTotals: negative Mengen und mehrere Steuersätze (ohne Belegrabatt)', () => {
  const r = utils.calculateTotals(
    [
      { quantity: 1, unit_price: 1000, tax_rate: 19 },
      { quantity: 2, unit_price: 100, tax_rate: 7 },
      { quantity: -1, unit_price: 300, tax_rate: 19 },
      { quantity: -1, unit_price: 60, tax_rate: 7 },
    ],
    0,
    false
  );
  assert.deepEqual(r.items.map((i) => i.line_total), [1000, 200, -300, -60]);
  assert.equal(r.subtotal, 840);
  assert.equal(r.discount_total, 0);
  assert.equal(r.tax_total, 133 + 9.8); // 700 × 19 % + 140 × 7 %
  assert.equal(r.total, 982.8);
  assert.deepEqual(r.tax_breakdown, [
    { rate: 19, net: 700, tax: 133 },
    { rate: 7, net: 140, tax: 9.8 },
  ]);
});

test('calculateTotals: Belegrabatt wirkt nicht auf Anzahlungs-Abzugszeilen', () => {
  const items = [
    { quantity: 1, unit_price: 1000, tax_rate: 19 },
    { quantity: -1, unit_price: 450, tax_rate: 19, deposit_invoice_id: 7 },
  ];
  // Prozent: 10 % nur auf 1000 → 100; netto 1000 − 100 − 450 = 450
  const pct = utils.calculateTotals(items, 10, false);
  assert.equal(pct.subtotal, 550);
  assert.equal(pct.discount_total, 100);
  assert.equal(pct.tax_total, 85.5);
  assert.equal(pct.total, 535.5);
  // Betrag: 100 bleibt 100 (Basis 1000, nicht 550)
  const abs = utils.calculateTotals(items, 100, true);
  assert.equal(abs.discount_total, 100);
  assert.equal(abs.total, 535.5);
  // Ohne Kennzeichnung (normale negative Zeile) gilt weiterhin die bisherige Rabattbasis = Zwischensumme
  const plain = utils.calculateTotals(items.map(({ deposit_invoice_id, ...it }) => it), 10, false);
  assert.equal(plain.discount_total, 55);
  assert.equal(plain.total, round2((550 - 55) * 1.19));
});

test('calculateTotals: gemischte Sätze mit Belegrabatt und Abzügen je Satz', () => {
  const r = utils.calculateTotals(
    [
      { quantity: 1, unit_price: 1000, tax_rate: 19 },
      { quantity: 1, unit_price: 200, tax_rate: 7 },
      { quantity: -1, unit_price: 450, tax_rate: 19, deposit_invoice_id: 1 },
      { quantity: -1, unit_price: 90, tax_rate: 7, deposit_invoice_id: 1 },
    ],
    10,
    false
  );
  assert.equal(r.discount_total, 120);
  assert.deepEqual(r.tax_breakdown, [
    { rate: 19, net: 450, tax: 85.5 },
    { rate: 7, net: 90, tax: 6.3 },
  ]);
  assert.equal(r.total, round2(1200 - 120 - 540 + 85.5 + 6.3));
});

test('calculateTotals: kein (negativer) Rabatt bei Summe ≤ 0', () => {
  const r = utils.calculateTotals([{ quantity: -1, unit_price: 100, tax_rate: 19 }], 50, true);
  assert.equal(r.discount_total, 0);
  assert.equal(r.total, -119);
});

test('calculateTotals: Positionsrabatt wird berücksichtigt', () => {
  const r = utils.calculateTotals([{ quantity: 1, unit_price: 100, tax_rate: 0, discount: 25 }], 0, false);
  assert.equal(r.subtotal, 75);
  assert.equal(r.total, 75);
});

test('round: kaufmännisch auf 2 Nachkommastellen', () => {
  assert.equal(utils.round(2.3456), 2.35);
  assert.equal(utils.round('1.239'), 1.24);
  assert.equal(utils.round(null), 0);
  assert.equal(utils.round(undefined), 0);
});

test('emptyToNull: leere Strings werden NULL', () => {
  assert.equal(utils.emptyToNull(''), null);
  assert.equal(utils.emptyToNull('   '), null);
  assert.equal(utils.emptyToNull(null), null);
  assert.equal(utils.emptyToNull(undefined), null);
  assert.equal(utils.emptyToNull('x'), 'x');
  assert.equal(utils.emptyToNull(0), 0);
});

test('formatNumber: Vorlage mit Präfix, Jahr und Padding', () => {
  const year = utils.businessToday().slice(0, 4);
  assert.equal(utils.formatNumber('{prefix}{YYYY}-{0000}', 'RE-', 5), `RE-${year}-0005`);
  assert.equal(utils.formatNumber('{prefix}{YY}/{SEQ}', 'A', 7), `A${year.slice(-2)}/7`);
});

test('formatNumber: Jahr und Monat nach Geschäftsdatum, nicht UTC (Silvester 00:30 MEZ)', () => {
  const newYear = new Date('2026-12-31T23:30:00Z'); // 01.01.2027, 00:30 in Berlin
  assert.equal(utils.formatNumber('{prefix}{YYYY}-{MM}-{0000}', 'RE-', 7, newYear), 'RE-2027-01-0007');
  assert.equal(utils.formatNumber('{YY}{MM}', '', 1, new Date('2026-12-31T22:59:00Z')), '2612');
});

test('businessToday/businessClock: Kalenderdatum in der Geschäftszeitzone (Europe/Berlin)', () => {
  assert.equal(utils.BUSINESS_TZ, 'Europe/Berlin');
  assert.equal(utils.businessToday(new Date('2026-12-31T23:30:00Z')), '2027-01-01', 'Winterzeit: UTC+1');
  assert.equal(utils.businessToday(new Date('2026-06-30T22:30:00Z')), '2026-07-01', 'Sommerzeit: UTC+2');
  assert.equal(utils.businessToday(new Date('2026-06-30T21:30:00Z')), '2026-06-30');
  assert.equal(utils.businessToday(new Date('2026-06-30T22:30:00Z'), 'UTC'), '2026-06-30', 'andere Zeitzone');
  const c = utils.businessClock(new Date('2026-06-30T22:05:09Z'));
  assert.deepEqual(c, { year: '2026', month: '07', day: '01', hour: '00', minute: '05', second: '09' }, 'Mitternacht als 00, nicht 24');
});

test('validTimeZone: nur gültige IANA-Namen, sonst null', () => {
  assert.equal(utils.validTimeZone('America/New_York'), 'America/New_York');
  assert.equal(utils.validTimeZone(' Europe/Vienna '), 'Europe/Vienna');
  assert.equal(utils.validTimeZone('Mars/Olympus_Mons'), null);
  assert.equal(utils.validTimeZone(''), null);
  assert.equal(utils.validTimeZone(undefined), null);
});

test('addDays: reine Kalenderrechnung (Monatsende, Schaltjahr, Zeitumstellung, negativ)', () => {
  assert.equal(utils.addDays('2026-10-25', 1), '2026-10-26', 'Tag der Zeitumstellung');
  assert.equal(utils.addDays('2026-03-29', 1), '2026-03-30');
  assert.equal(utils.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(utils.addDays('2026-12-25', 14), '2027-01-08');
  assert.equal(utils.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(utils.addDays('2026-05-05T00:00:00.000Z', 0), '2026-05-05', 'Zeitanteil wird ignoriert');
});

test('lastMonths (Dashboard): 12 Monate bis einschließlich des aktuellen, über den Jahreswechsel', () => {
  assert.deepEqual(utils.lastMonths('2026-01', 3), ['2025-11', '2025-12', '2026-01']);
  const year = utils.lastMonths('2026-09', 12);
  assert.equal(year.length, 12);
  assert.equal(year[0], '2025-10');
  assert.equal(year[11], '2026-09');
});

test('Periodensperre: Tage bis einschließlich lock_date sind gesperrt', () => {
  const company = { lock_date: '2025-12-31' };
  assert.equal(utils.periodLocked(company, '2025-06-01'), true);
  assert.equal(utils.periodLocked(company, '2025-12-31'), true);
  assert.equal(utils.periodLocked(company, '2026-01-01'), false);
  assert.equal(utils.periodLocked({ lock_date: null }, '2020-01-01'), false);
});

test('assertPeriodOpen: wirft mit Status 423 in gesperrter Periode', () => {
  const company = { lock_date: '2025-12-31' };
  assert.throws(() => utils.assertPeriodOpen(company, '2025-01-01'), (/** @type {any} */ e) => e.status === 423);
  assert.doesNotThrow(() => utils.assertPeriodOpen(company, '2026-01-01'));
});

test('planLockChange: Periodensperre nur vorwärts, Korrektur nur Eigentümer binnen 24 h mit Grund', () => {
  const now = new Date('2026-09-29T12:00:00Z');
  const hoursAgo = (h) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
  const status = (fn) => {
    try {
      fn();
      return 200;
    } catch (e) {
      return /** @type {any} */ (e).status;
    }
  };
  const owner = { isOwner: true, now };
  // erstmals setzen und vorwärts: immer erlaubt, alte endgültige Sperre wird gemerkt
  assert.deepEqual(utils.planLockChange({ lock_date: null }, '2025-12-31', { now }), {
    changed: true, correction: false, lock_date: '2025-12-31', lock_date_set_at: now, lock_date_prev: null,
  });
  // Sperre in der Zukunft: für niemanden (auch nicht den Eigentümer); bis heute ist erlaubt
  assert.equal(status(() => utils.planLockChange({ lock_date: null }, '2026-09-30', owner)), 400);
  assert.equal(status(() => utils.planLockChange({ lock_date: null }, '9999-12-31', { now })), 400);
  assert.equal(utils.planLockChange({ lock_date: null }, '2026-09-29', { now }).changed, true);
  const final = { lock_date: '2024-12-31', lock_date_set_at: hoursAgo(100), lock_date_prev: null };
  assert.equal(utils.planLockChange(final, '2025-12-31', { now }).lock_date_prev, '2024-12-31');
  assert.equal(utils.planLockChange(final, '2024-12-31', { now }).changed, false, 'unverändert');
  // Altbestand ohne Zeitpunkt und abgelaufenes Fenster: endgültig
  assert.equal(status(() => utils.planLockChange({ lock_date: '2024-12-31' }, '', { ...owner, reason: 'x' })), 423);
  assert.equal(status(() => utils.planLockChange(final, '2024-06-30', { ...owner, reason: 'x' })), 423);
  // binnen 24 h: nur Eigentümer, nicht per API-Token, nur mit Grund
  const fresh = { lock_date: '2025-12-31', lock_date_set_at: hoursAgo(2), lock_date_prev: null };
  assert.equal(status(() => utils.planLockChange(fresh, '', { now, reason: 'x' })), 403, 'Administrator');
  assert.equal(status(() => utils.planLockChange(fresh, '', { ...owner, viaApiToken: true, reason: 'x' })), 403);
  assert.equal(status(() => utils.planLockChange(fresh, '', owner)), 400, 'ohne Grund');
  const undo = utils.planLockChange(fresh, '', { ...owner, reason: 'Tippfehler' });
  assert.deepEqual([undo.correction, undo.lock_date, undo.lock_date_prev], [true, null, null]);
  assert.equal(status(() => utils.planLockChange({ ...fresh, lock_date_set_at: hoursAgo(25) }, '', { ...owner, reason: 'x' })), 423);
  // nie hinter die davor endgültige Sperre zurück – auch nicht durch erneutes Vorwärtssetzen im Fenster
  const moved = { lock_date: '2025-12-31', lock_date_set_at: hoursAgo(1), lock_date_prev: '2024-12-31' };
  assert.equal(utils.planLockChange(moved, '2025-06-30', { ...owner, reason: 'x' }).lock_date, '2025-06-30');
  assert.equal(utils.planLockChange(moved, '2024-12-31', { ...owner, reason: 'x' }).lock_date, '2024-12-31');
  assert.equal(status(() => utils.planLockChange(moved, '2024-06-30', { ...owner, reason: 'x' })), 423);
  assert.equal(status(() => utils.planLockChange(moved, '', { ...owner, reason: 'x' })), 423);
  assert.equal(utils.planLockChange(moved, '2026-03-31', { now }).lock_date_prev, '2024-12-31', 'Fenster offen: alte Grenze bleibt');
  // ungültige Daten
  assert.equal(status(() => utils.planLockChange(final, 'abc', { now })), 400);
  assert.equal(status(() => utils.planLockChange(final, '2026-02-31', { now })), 400);
});

test('Produktionsstart: ohne oder mit bekanntem Demo-Secret blockiert', () => {
  for (const secret of [undefined, '', ...utils.DEV_SECRETS, 'kurz']) {
    assert.throws(
      () => utils.assertProductionSecret({ NODE_ENV: 'production', BELEGBAUM_SECRET: secret }),
      /BELEGBAUM_SECRET/
    );
  }
});

test('Produktionsstart: ausreichend langer Zufallswert wird akzeptiert', () => {
  assert.doesNotThrow(() => utils.assertProductionSecret({
    NODE_ENV: 'production', BELEGBAUM_SECRET: 'eb4e28479dce48c89698786f142de45b',
  }));
});

test('Entwicklungs- und Testmodus brauchen kein produktives Secret', () => {
  for (const mode of ['development', 'test', undefined]) {
    assert.doesNotThrow(() => utils.assertProductionSecret({ NODE_ENV: mode, BELEGBAUM_SECRET: undefined }));
  }
});

test('deriveInvoiceStatus: leitet Status aus Zahlungen/Fälligkeit ab', () => {
  assert.equal(utils.deriveInvoiceStatus({ status: 'draft', total: 100, amount_paid: 0 }), 'draft');
  assert.equal(utils.deriveInvoiceStatus({ status: 'sent', total: 100, amount_paid: 100 }), 'paid');
  assert.equal(utils.deriveInvoiceStatus({ status: 'sent', total: 100, amount_paid: 40 }), 'partial');
  assert.equal(utils.deriveInvoiceStatus({ status: 'sent', total: 100, amount_paid: 0, due_date: '2000-01-01' }), 'overdue');
  assert.equal(utils.deriveInvoiceStatus({ status: 'cancelled', total: 100, amount_paid: 0 }), 'cancelled');
});

test('planLockChange: Vorschieben verlängert das Korrekturfenster nicht', () => {
  const setAt = new Date('2026-01-01T10:00:00Z');
  const later = new Date('2026-01-01T20:00:00Z');
  const plan = utils.planLockChange({ lock_date: '2025-06-30', lock_date_set_at: setAt, lock_date_prev: null }, '2025-07-31', { now: later });
  assert.equal(plan.lock_date_set_at.toISOString(), setAt.toISOString(), 'Fenster läuft ab dem ersten Setzen');
  const afterWindow = new Date('2026-01-02T11:00:00Z');
  assert.throws(
    () => utils.planLockChange({ lock_date: '2025-07-31', lock_date_set_at: plan.lock_date_set_at, lock_date_prev: null }, null, { isOwner: true, reason: 'x', now: afterWindow }),
    (e) => /** @type {any} */ (e).status === 423
  );
});
