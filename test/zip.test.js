'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { ZipWriter } = require('../src/zip');
const { readZip } = require('./helpers/zipReader');

/** Collects what is written; `slow` makes every piece wait. */
function sink({ slow = false } = {}) {
  const chunks = [];
  const out = new Writable({
    highWaterMark: slow ? 1 : undefined,
    write(chunk, _enc, cb) {
      chunks.push(chunk);
      if (slow) setImmediate(cb);
      else cb();
    },
  });
  return { out, bytes: () => Buffer.concat(chunks) };
}

test('files come back unchanged, with umlauts in the name and an empty file', async () => {
  const { out, bytes } = sink({ slow: true });
  const zip = new ZipWriter(out);
  const binary = Buffer.from(Array.from({ length: 700000 }, (_, i) => (i * 7) % 256));
  const stored = await zip.addBuffer('belege/Müller & Söhne.pdf', binary);
  await zip.addText('daten/x.json', (async function* () { yield '[1,'; yield '"ä€"]'; })());
  await zip.addText('empty.txt', []);
  await zip.finish();
  const files = readZip(bytes());
  assert.deepEqual([...files.keys()], ['belege/Müller & Söhne.pdf', 'daten/x.json', 'empty.txt']);
  assert.ok(files.get('belege/Müller & Söhne.pdf').equals(binary));
  assert.equal(files.get('daten/x.json').toString(), '[1,"ä€"]');
  assert.equal(files.get('empty.txt').length, 0);
  assert.equal(stored.sha256, require('node:crypto').createHash('sha256').update(binary).digest('hex'));
});

test('more than 65,535 files', async () => {
  const { out, bytes } = sink();
  const zip = new ZipWriter(out);
  for (let i = 0; i < 66000; i++) await zip.addBuffer(`f/${i}`, Buffer.from(String(i)));
  await zip.finish();
  const files = readZip(bytes());
  assert.equal(files.size, 66000);
  assert.equal(files.get('f/65999').toString(), '65999');
});

test('positions beyond 4 GB are written as ZIP64', () => {
  const zip = new ZipWriter(sink().out);
  const offset = 5 * 2 ** 30;
  const entry = zip.directoryEntry({ name: 'a', crc: 1, size: 2, packed: 2, offset, method: 0, flags: 0 });
  assert.equal(entry.readUInt32LE(42), 0xffffffff);
  assert.equal(entry.readUInt16LE(30), 12);
  assert.equal(Number(entry.readBigUInt64LE(46 + 1 + 4)), offset);
});

test('a receiver that has gone away or takes nothing ends the export', async () => {
  const closed = sink();
  closed.out.destroy();
  await assert.rejects(new ZipWriter(closed.out).addBuffer('a', Buffer.from('a')), /gone away/);

  const stuck = new Writable({ highWaterMark: 1, write() { /* never done */ } });
  await assert.rejects(new ZipWriter(stuck, { stallMs: 20 }).addBuffer('a', Buffer.from('a')), /gone away/);
  assert.equal(stuck.destroyed, true);

  const leaving = new Writable({ highWaterMark: 1, write() { setImmediate(() => this.destroy()); } });
  await assert.rejects(new ZipWriter(leaving).addText('a', ['some text']), /gone away/);
});

test('an error while reading ends the export instead of closing the file neatly', async () => {
  const { out } = sink();
  await assert.rejects(new ZipWriter(out).addText('a', (async function* () { yield 'x'; throw new Error('database gone'); })()), /database gone/);
});
