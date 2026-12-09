'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findAttachmentParts, buildClient } = require('../src/einvoiceInbox');

test('findAttachmentParts: XML-Anhang per Dateiname erkannt', () => {
  const node = {
    type: 'multipart/mixed',
    childNodes: [
      { part: '1', type: 'text/plain', disposition: 'inline' },
      { part: '2', type: 'application/octet-stream', disposition: 'attachment', dispositionParameters: { filename: 'rechnung.xml' } },
    ],
  };
  const parts = findAttachmentParts(node);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].part, '2');
  assert.equal(parts[0].filename, 'rechnung.xml');
  assert.equal(parts[0].isPdf, false);
});

test('findAttachmentParts: PDF-Anhang per Content-Type erkannt (Dateiname im parameters.name)', () => {
  const node = {
    type: 'multipart/mixed',
    childNodes: [
      { part: '1', type: 'text/html', disposition: 'inline' },
      { part: '2', type: 'application/pdf', parameters: { name: 'ZUGFeRD-Rechnung' } },
    ],
  };
  const parts = findAttachmentParts(node);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].part, '2');
  assert.equal(parts[0].isPdf, true);
});

test('findAttachmentParts: verschachtelte Multipart-Struktur (Text/HTML-Alternative + Anhang)', () => {
  const node = {
    type: 'multipart/mixed',
    childNodes: [
      {
        type: 'multipart/alternative',
        childNodes: [
          { part: '1.1', type: 'text/plain' },
          { part: '1.2', type: 'text/html' },
        ],
      },
      { part: '2', type: 'application/xml', disposition: 'attachment', dispositionParameters: { filename: 'xrechnung.xml' } },
      { part: '3', type: 'text/xml', disposition: 'attachment' }, // kein Dateiname, aber Content-Type text/xml
    ],
  };
  const parts = findAttachmentParts(node);
  assert.deepEqual(parts.map((p) => p.part), ['2', '3']);
  assert.equal(parts[1].filename, 'anhang.xml'); // kein Dateiname → generischer Fallback
});

test('findAttachmentParts: keine Anhänge (reine Text-Mail) → leere Liste', () => {
  const node = { type: 'text/plain', part: '1' };
  assert.deepEqual(findAttachmentParts(node), []);
});

test('findAttachmentParts: sonstige Anhänge (z. B. JPEG) werden nicht erfasst', () => {
  const node = {
    type: 'multipart/mixed',
    childNodes: [
      { part: '1', type: 'text/plain' },
      { part: '2', type: 'image/jpeg', disposition: 'attachment', dispositionParameters: { filename: 'logo.jpg' } },
    ],
  };
  assert.deepEqual(findAttachmentParts(node), []);
});

test('findAttachmentParts: ohne bodyStructure liefert eine leere Liste', () => {
  assert.deepEqual(findAttachmentParts(null), []);
  assert.deepEqual(findAttachmentParts(undefined), []);
});

test('buildClient: ein error-Ereignis des IMAP-Clients beendet den Prozess nicht', async () => {
  const prev = process.env.BELEGBAUM_OUTBOUND_ALLOW;
  process.env.BELEGBAUM_OUTBOUND_ALLOW = '127.0.0.1';
  try {
    const client = await buildClient({ host: '127.0.0.1', port: 1, secure: false, username: 'x', password: 'y' });
    assert.ok(client.listenerCount('error') >= 1);
    const fehler = new Error('Socket-Timeout');
    assert.doesNotThrow(() => client.emit('error', fehler));
    assert.equal(/** @type {any} */ (client).lastError, fehler);
  } finally {
    if (prev === undefined) delete process.env.BELEGBAUM_OUTBOUND_ALLOW;
    else process.env.BELEGBAUM_OUTBOUND_ALLOW = prev;
  }
});
