'use strict';

/**
 * Writes a ZIP file piece by piece to a stream, so that its size does not depend on the memory. Only what the company export
 * (`src/companyExport.js`) needs: UTF-8 names, files stored as they are or compressed, ZIP64 for more than 65,535 files or 4 GB.
 * Format: APPNOTE.TXT by PKWARE, sections 4.3 to 4.5.
 */

const crypto = require('crypto');
const zlib = require('zlib');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const UTF8_NAMES = 0x0800;
const SIZES_FOLLOW = 0x0008;
const DIRECTORY_CHUNK = 64 * 1024;
const WRITE_CHUNK = 256 * 1024;

const gone = () => new Error('The receiver of the ZIP file has gone away.');

/** Date and time of MS-DOS as ZIP stores them (local time, steps of two seconds). */
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

class ZipWriter {
  /**
   * @param {import('stream').Writable} out
   * @param {{ now?: Date, stallMs?: number }} [opts] `stallMs`: how long a receiver may take for one piece
   */
  constructor(out, { now = new Date(), stallMs = 120000 } = {}) {
    this.out = out;
    this.stallMs = stallMs;
    this.offset = 0;
    this.stamp = dosTime(now);
    /** @type {{ name: string, sha256: string, crc: number, size: number, packed: number, offset: number, method: number, flags: number }[]} */
    this.entries = [];
  }

  /** Writes and waits until the receiver has taken the data; fails when it has gone away. @param {Buffer} data */
  async write(data) {
    for (let i = 0; i < data.length; i += WRITE_CHUNK) await this.writeChunk(data.subarray(i, i + WRITE_CHUNK));
  }

  /** @param {Buffer} chunk */
  async writeChunk(chunk) {
    const { out } = this;
    if (out.destroyed) throw gone();
    this.offset += chunk.length;
    if (out.write(chunk)) return;
    await new Promise((resolve, reject) => {
      const done = (err) => {
        clearTimeout(timer);
        out.off('drain', onDrain);
        out.off('close', onEnd);
        out.off('error', onEnd);
        if (err) reject(err);
        else resolve(undefined);
      };
      const onDrain = () => done();
      const onEnd = () => done(gone());
      // A receiver that takes nothing must not hold the export and its database connection for ever
      const timer = setTimeout(() => {
        out.destroy();
        onEnd();
      }, this.stallMs);
      out.on('drain', onDrain);
      out.on('close', onEnd);
      out.on('error', onEnd);
    });
  }

  /** Passes on a part of the file that was written elsewhere; its bytes are already counted. @param {import('stream').Readable} part */
  async pass(part) {
    for await (const data of part) {
      await this.write(data);
      this.offset -= data.length;
    }
  }

  /** Header in front of a file. Sizes that are not known yet are 0 and follow after the data. */
  localHeader(e) {
    const name = Buffer.from(e.name, 'utf8');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(e.flags, 6);
    h.writeUInt16LE(e.method, 8);
    h.writeUInt16LE(this.stamp.time, 10);
    h.writeUInt16LE(this.stamp.date, 12);
    h.writeUInt32LE(e.crc, 14);
    h.writeUInt32LE(e.packed, 18);
    h.writeUInt32LE(e.size, 22);
    h.writeUInt16LE(name.length, 26);
    return Buffer.concat([h, name]);
  }

  /** A file that is already in memory, stored byte by byte as it is. @param {string} name @param {Buffer} data */
  async addBuffer(name, data) {
    const e = {
      name, sha256: crypto.createHash('sha256').update(data).digest('hex'), crc: zlib.crc32(data), size: data.length, packed: data.length,
      offset: this.offset, method: 0, flags: UTF8_NAMES,
    };
    await this.write(this.localHeader(e));
    await this.write(data);
    this.entries.push(e);
    return e;
  }

  /** A text file that is produced piece by piece and compressed. @param {string} name @param {Iterable<string>|AsyncIterable<string>} chunks */
  async addText(name, chunks) {
    const e = { name, sha256: '', crc: 0, size: 0, packed: 0, offset: this.offset, method: 8, flags: UTF8_NAMES | SIZES_FOLLOW };
    await this.write(this.localHeader(e));
    const hash = crypto.createHash('sha256');
    const measured = async function* () {
      for await (const chunk of chunks) {
        const data = Buffer.from(chunk, 'utf8');
        hash.update(data);
        e.crc = zlib.crc32(data, e.crc);
        e.size += data.length;
        yield data;
      }
    };
    await pipeline(Readable.from(measured(), { objectMode: false }), zlib.createDeflateRaw(), async (source) => {
      for await (const data of source) {
        e.packed += data.length;
        await this.write(data);
      }
    });
    // The sizes after the data have 32 bits. Text of 4 GB in one file would need millions of documents
    if (e.size >= MAX32 || e.packed >= MAX32) throw new Error(`${name} is too large for the ZIP file.`);
    const d = Buffer.alloc(16);
    d.writeUInt32LE(0x08074b50, 0);
    d.writeUInt32LE(e.crc, 4);
    d.writeUInt32LE(e.packed, 8);
    d.writeUInt32LE(e.size, 12);
    await this.write(d);
    e.sha256 = hash.digest('hex');
    this.entries.push(e);
    return e;
  }

  directoryEntry(e) {
    const name = Buffer.from(e.name, 'utf8');
    // Only the position can exceed 4 GB, see addText(); files in memory are far smaller
    const far = e.offset >= MAX32;
    const extra = Buffer.alloc(far ? 12 : 0);
    if (far) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(e.offset), 4);
    }
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(far ? 45 : 20, 4);
    h.writeUInt16LE(far ? 45 : 20, 6);
    h.writeUInt16LE(e.flags, 8);
    h.writeUInt16LE(e.method, 10);
    h.writeUInt16LE(this.stamp.time, 12);
    h.writeUInt16LE(this.stamp.date, 14);
    h.writeUInt32LE(e.crc, 16);
    h.writeUInt32LE(e.packed, 20);
    h.writeUInt32LE(e.size, 24);
    h.writeUInt16LE(name.length, 28);
    h.writeUInt16LE(extra.length, 30);
    h.writeUInt32LE(far ? MAX32 : e.offset, 42);
    return Buffer.concat([h, name, extra]);
  }

  /** Table of contents. The caller ends the stream. */
  async finish() {
    const start = this.offset;
    let chunk = [];
    let length = 0;
    for (const e of this.entries) {
      const entry = this.directoryEntry(e);
      chunk.push(entry);
      length += entry.length;
      if (length < DIRECTORY_CHUNK) continue;
      await this.write(Buffer.concat(chunk));
      chunk = [];
      length = 0;
    }
    if (length) await this.write(Buffer.concat(chunk));
    const end = this.offset;
    const count = this.entries.length;
    const size = end - start;
    if (count >= MAX16 || start >= MAX32 || size >= MAX32) {
      const z = Buffer.alloc(76);
      z.writeUInt32LE(0x06064b50, 0);
      z.writeBigUInt64LE(44n, 4);
      z.writeUInt16LE(45, 12);
      z.writeUInt16LE(45, 14);
      z.writeBigUInt64LE(BigInt(count), 24);
      z.writeBigUInt64LE(BigInt(count), 32);
      z.writeBigUInt64LE(BigInt(size), 40);
      z.writeBigUInt64LE(BigInt(start), 48);
      z.writeUInt32LE(0x07064b50, 56);
      z.writeBigUInt64LE(BigInt(end), 64);
      z.writeUInt32LE(1, 72);
      await this.write(z);
    }
    const e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0);
    e.writeUInt16LE(Math.min(count, MAX16), 8);
    e.writeUInt16LE(Math.min(count, MAX16), 10);
    e.writeUInt32LE(Math.min(size, MAX32), 12);
    e.writeUInt32LE(Math.min(start, MAX32), 16);
    await this.write(e);
  }
}

module.exports = { ZipWriter };
