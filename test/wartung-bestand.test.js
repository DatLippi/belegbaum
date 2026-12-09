'use strict';

/**
 * Bestandsvergleich der Update-Prozedur (src/wartung.js): reine Funktionen, ohne Datenbankzugriff.
 * Ein Update darf keinen Benutzer, keine Firma und keine Zeile der Kerntabellen verlieren.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('./helpers/testDb');
const wartung = require('../src/wartung');

test.after(() => db.pool.end());

const stand = (zahlen, benutzer = [1, 2], firmen = [1]) => ({ zahlen, benutzer, firmen });

test('bestandAbweichungen: gleicher oder größerer Bestand ist in Ordnung', () => {
  const vorher = stand({ users: 2, companies: 1, invoices: 5 });
  assert.deepEqual(wartung.bestandAbweichungen(vorher, stand({ users: 2, companies: 1, invoices: 5 })), []);
  assert.deepEqual(wartung.bestandAbweichungen(vorher, stand({ users: 3, companies: 1, invoices: 9 }, [1, 2, 3])), []);
});

test('bestandAbweichungen: gesunkene Zeilenzahl wird je Tabelle mit Bezeichnung genannt', () => {
  const abw = wartung.bestandAbweichungen(stand({ users: 2, clients: 4, invoices: 5 }), stand({ users: 2, clients: 3, invoices: 2 }));
  assert.equal(abw.length, 2);
  assert.match(abw[0], /^Kunden: 4 → 3 \(1 weniger nach dem Update\)$/);
  assert.match(abw[1], /^Rechnungen: 5 → 2 \(3 weniger nach dem Update\)$/);
});

test('bestandAbweichungen: verschwundene Benutzer und Firmen werden mit ID genannt, auch bei gleicher Zeilenzahl', () => {
  // gleiche Anzahl, aber ein anderer Benutzer: nur der ID-Vergleich sieht das
  const abw = wartung.bestandAbweichungen(stand({ users: 2, companies: 1 }, [1, 2], [1]), stand({ users: 2, companies: 1 }, [1, 3], [7]));
  assert.deepEqual(abw, ['Benutzer mit ID 2 gibt es nach dem Update nicht mehr', 'Firma mit ID 1 gibt es nach dem Update nicht mehr']);
  // lange Listen werden gekürzt
  const viele = wartung.bestandAbweichungen(stand({ users: 8 }, [1, 2, 3, 4, 5, 6, 7, 8], []), stand({ users: 8 }, [], []));
  assert.equal(viele[0], 'Benutzer mit ID 1, 2, 3, 4, 5 … gibt es nach dem Update nicht mehr');
});

test('bestandAbweichungen: Tabellen, die vorher fehlten, und neue Tabellen zählen nicht', () => {
  assert.deepEqual(wartung.bestandAbweichungen(stand({ users: 1 }, [1], []), stand({ users: 1, quotes: 0 }, [1], [])), []);
  // eine Tabelle, die nachher fehlt, zählt als 0
  assert.match(wartung.bestandAbweichungen(stand({ users: 1, quotes: 2 }, [1], []), stand({ users: 1 }, [1], []))[0], /^Angebote: 2 → 0/);
});

test('bestandText: Benutzer, Firmen, Kunden und Rechnungen mit richtiger Einzahl und Mehrzahl', () => {
  assert.equal(wartung.bestandText(stand({ users: 1, companies: 2, clients: 1, invoices: 0, quotes: 9 })), '1 Benutzer, 2 Firmen, 1 Kunde, 0 Rechnungen');
  assert.equal(wartung.bestandText(stand({ users: 3 })), '3 Benutzer');
});

test('bestandAbweichungen: eine Migration kann Zeilen einer Tabelle ausdrücklich erklären; alles andere zählt weiter', () => {
  const vorher = stand({ users: 2, clients: 4, invoices: 5 });
  const nachher = stand({ users: 2, clients: 1, invoices: 3 });
  const abw = wartung.bestandAbweichungen(vorher, nachher, ['clients']);
  assert.equal(abw.length, 1);
  assert.match(abw[0], /^Rechnungen: 5 → 3/);
  // erklärte Benutzer und Firmen: auch die ID-Prüfung entfällt
  assert.deepEqual(wartung.bestandAbweichungen(stand({ users: 2, companies: 1 }, [1, 2], [1]), stand({ users: 1, companies: 0 }, [1], []), ['users', 'companies']), []);
});
