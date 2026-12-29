'use strict';

/** Bank statements in the format CAMT (src/camt.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCamt } = require('../src/camt');

const v02 = fs.readFileSync(path.join(__dirname, 'fixtures', 'bank', 'camt053-v02.xml'), 'utf8');
const doc = (entries, { version = '053.001.08', message = 'BkToCstmrStmt', statement = 'Stmt', prefix = '' } = {}) => {
  const tag = (name) => `${prefix}${name}`;
  const ns = prefix ? `xmlns:${prefix.slice(0, -1)}` : 'xmlns';
  return `<${tag('Document')} ${ns}="urn:iso:std:iso:20022:tech:xsd:camt.${version}"><${tag(message)}><${tag(statement)}>${entries}</${tag(statement)}></${tag(message)}></${tag('Document')}>`;
};
const entry = ({ amount = '1.00', ccy = 'EUR', ind = 'CRDT', sts = '<Sts><Cd>BOOK</Cd></Sts>', date = '<BookgDt><Dt>2026-01-05</Dt></BookgDt>', details = '' } = {}) =>
  `<Ntry><Amt Ccy="${ccy}">${amount}</Amt><CdtDbtInd>${ind}</CdtDbtInd>${sts}${date}<NtryDtls>${details}</NtryDtls></Ntry>`;
const status = (code) => (e) => e.status === code;

test('camt.053.001.02: signs, names, purpose, split collective credit, pending bookings', () => {
  const { rows, errors, warnings, accounts } = readCamt(v02);
  assert.deepEqual(rows.map((r) => [r.booking_date, r.amount, r.counterparty, r.reference]), [
    ['2026-01-05', 119, 'Müller & Söhne GmbH', 'Rechnung RE-2026- 0001 vielen Dank'],
    ['2026-01-07', -49.9, 'Hosting Nord', 'K-4711'],
    ['2026-01-08', 100, 'Alpha', 'A-1'],
    ['2026-01-08', 200, 'Beta', 'RF18539007547034'],
    ['2026-01-09', -75, 'Gamma', 'RUECKLASTSCHRIFT'],
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, [{ row: 5, message: 'Not booked yet, skipped' }]);
  assert.deepEqual(accounts, ['DE02120300000000202051']);
  assert.ok(rows.every((r) => r.account === accounts[0]));
  assert.equal(JSON.parse(rows[0].raw).bank_reference, 'REF-1');
});

test('version 8 with prefix-free names: party in Pty, amount in the details', () => {
  const details = (n, name) => `<TxDtls><Amt Ccy="EUR">${n}</Amt><CdtDbtInd>CRDT</CdtDbtInd><RltdPties><Dbtr><Pty><Nm>${name}</Nm></Pty></Dbtr></RltdPties></TxDtls>`;
  const { rows } = readCamt(doc(entry({ amount: '3.50', details: details('1.00', 'A') + details('2.50', 'B') })));
  assert.deepEqual(rows.map((r) => [r.amount, r.counterparty]), [[1, 'A'], [2.5, 'B']]);
});

test('camt.052 and names with a prefix', () => {
  const report = readCamt(doc(entry(), { version: '052.001.02', message: 'BkToCstmrAcctRpt', statement: 'Rpt' }));
  assert.equal(report.rows.length, 1);
  const prefixed = doc('<c:Ntry><c:Amt Ccy="EUR">2.00</c:Amt><c:CdtDbtInd>DBIT</c:CdtDbtInd><c:BookgDt><c:Dt>2026-01-05</c:Dt></c:BookgDt></c:Ntry>', { prefix: 'c:' });
  assert.equal(readCamt(prefixed).rows[0].amount, -2);
});

test('a collective credit that does not add up stays one booking', () => {
  const part = (n) => `<TxDtls><Amt Ccy="EUR">${n}</Amt><RltdPties><Dbtr><Nm>A</Nm></Dbtr></RltdPties></TxDtls>`;
  const { rows } = readCamt(doc(entry({ amount: '10.00', details: part('4.00') + part('5.00') })));
  assert.deepEqual(rows.map((r) => [r.amount, r.counterparty]), [[10, '']]);
  assert.equal(readCamt(doc(entry({ amount: '9.00', ind: 'DBIT', details: part('4.00') + part('5.00') }))).rows.length, 1, 'money out is not split');
});

test('the holder of the account is never the other side', () => {
  const own = 'DE02120300000000202051';
  const details = `<TxDtls><RltdPties><Dbtr><Nm>Own Company</Nm></Dbtr><DbtrAcct><Id><IBAN>${own}</IBAN></Id></DbtrAcct><Cdtr><Nm>Client</Nm></Cdtr></RltdPties></TxDtls>`;
  const xml = doc(`<Acct><Id><IBAN>${own}</IBAN></Id></Acct>${entry({ details })}`);
  assert.equal(readCamt(xml).rows[0].counterparty, 'Client');
  const unnamed = `<Acct><Id><IBAN>${own}</IBAN></Id></Acct>${entry({ details: '<TxDtls><RltdPties><Cdtr><Nm>Own Company</Nm></Cdtr></RltdPties></TxDtls>' })}`;
  assert.equal(readCamt(doc(unnamed)).rows[0].counterparty, '', 'the payer is not named, so nobody is');
});

test('unreadable bookings are reported, the others are read', () => {
  const { rows, errors, warnings } = readCamt(doc([
    entry({ amount: '1,00' }),
    entry({ ind: '' }),
    entry({ ccy: 'USD' }),
    entry({ date: '' }),
    entry({ date: '<BookgDt><Dt>2026-02-30</Dt></BookgDt>' }),
    entry({ amount: '0.00' }),
    entry({ date: '<BookgDt><Dt>2026-01-05+01:00</Dt></BookgDt>', sts: '' }),
  ].join('')));
  assert.deepEqual(errors.map((e) => e.row), [1, 2, 3, 4, 5]);
  assert.equal(errors[2].message, 'Booking in USD, but the company keeps its books in EUR');
  assert.deepEqual(warnings.map((w) => w.row), [6]);
  assert.deepEqual(rows.map((r) => r.booking_date), ['2026-01-05']);
  assert.equal(readCamt(doc(entry({ ccy: 'CHF' })), { currency: 'CHF' }).rows.length, 1);
});

test('a status of the bank itself is not taken for booked', () => {
  const { rows, warnings } = readCamt(doc(entry({ sts: '<Sts><Prtry>PENDING</Prtry></Sts>' }) + entry({ sts: '<Sts>INFO</Sts>' })));
  assert.deepEqual([rows.length, warnings.length], [0, 2]);
});

test('other files are refused: camt.054, other XML, DOCTYPE, empty, too many bookings', () => {
  assert.throws(() => readCamt(doc(entry(), { version: '054.001.02', message: 'BkToCstmrDbtCdtNtfctn', statement: 'Ntfctn' })), status(400));
  assert.throws(() => readCamt('<Invoice/>'), status(400));
  assert.throws(() => readCamt(`<!DOCTYPE a [<!ENTITY x "y">]>${doc(entry())}`), status(400));
  assert.throws(() => readCamt('  '), status(400));
  assert.throws(() => readCamt(/** @type {any} */ ({})), status(400));
  assert.throws(() => readCamt(doc(entry().repeat(5001))), status(400));
});
