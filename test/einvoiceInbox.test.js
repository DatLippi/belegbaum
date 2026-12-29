'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findAttachmentParts, buildClient } = require('../src/einvoiceInbox');

test('findAttachmentParts: XML attachment recognised by its file name', () => {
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

test('findAttachmentParts: PDF attachment recognised by its content type (file name in parameters.name)', () => {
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

test('findAttachmentParts: nested multipart structure (text/HTML alternative + attachment)', () => {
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
      { part: '3', type: 'text/xml', disposition: 'attachment' }, // no file name, but content type text/xml
    ],
  };
  const parts = findAttachmentParts(node);
  assert.deepEqual(parts.map((p) => p.part), ['2', '3']);
  assert.equal(parts[1].filename, 'anhang.xml'); // no file name → generic fallback
});

test('findAttachmentParts: no attachments (plain text mail) → empty list', () => {
  const node = { type: 'text/plain', part: '1' };
  assert.deepEqual(findAttachmentParts(node), []);
});

test('findAttachmentParts: other attachments (e.g. JPEG) are not picked up', () => {
  const node = {
    type: 'multipart/mixed',
    childNodes: [
      { part: '1', type: 'text/plain' },
      { part: '2', type: 'image/jpeg', disposition: 'attachment', dispositionParameters: { filename: 'logo.jpg' } },
    ],
  };
  assert.deepEqual(findAttachmentParts(node), []);
});

test('findAttachmentParts: returns an empty list without bodyStructure', () => {
  assert.deepEqual(findAttachmentParts(null), []);
  assert.deepEqual(findAttachmentParts(undefined), []);
});

test('buildClient: an error event of the IMAP client does not end the process', async () => {
  const prev = process.env.BELEGBAUM_OUTBOUND_ALLOW;
  process.env.BELEGBAUM_OUTBOUND_ALLOW = '127.0.0.1';
  try {
    const client = await buildClient({ host: '127.0.0.1', port: 1, secure: false, username: 'x', password: 'y' });
    assert.ok(client.listenerCount('error') >= 1);
    const errors = new Error('Socket-Timeout');
    assert.doesNotThrow(() => client.emit('error', errors));
    assert.equal(/** @type {any} */ (client).lastError, errors);
  } finally {
    if (prev === undefined) delete process.env.BELEGBAUM_OUTBOUND_ALLOW;
    else process.env.BELEGBAUM_OUTBOUND_ALLOW = prev;
  }
});

test('findAttachmentParts: pictures only on request, without logos and pictures of the HTML text', () => {
  const picture = (part, extra = {}) => ({ part, type: 'image/jpeg', disposition: 'inline', dispositionParameters: { filename: `${part}.jpg` }, size: 900000, ...extra });
  const node = /** @type {any} */ ({
    type: 'multipart/mixed',
    childNodes: [
      { type: 'multipart/related', childNodes: [{ part: '1.1', type: 'text/html' }, picture('1.2'), picture('1.3', { disposition: 'attachment' })] },
      picture('2'),
      picture('3', { size: 4000 }),
      picture('4', { type: 'image/svg+xml' }),
      { part: '5', type: 'application/pdf' },
      picture('6', { type: 'application/octet-stream' }),
    ],
  });
  assert.deepEqual(findAttachmentParts(node, { pictures: true }).map((p) => p.part), ['1.3', '2', '5', '6']);
  assert.deepEqual(findAttachmentParts(node).map((p) => p.part), ['5']);
});
