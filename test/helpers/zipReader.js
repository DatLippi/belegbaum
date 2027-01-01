'use strict';

/** Reads a ZIP file the way an unpacking program does: by its table of contents, with ZIP64. Independent of `src/zip.js`. */
const zlib = require('zlib');

/**
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>} name → content, in the order of the table of contents
 */
function readZip(buf) {
  let end = buf.length - 22;
  if (buf.readUInt32LE(end) !== 0x06054b50) throw new Error('No end of a ZIP file: it is incomplete');
  let count = buf.readUInt16LE(end + 10);
  let pos = buf.readUInt32LE(end + 16);
  if (buf.readUInt32LE(end - 20) === 0x07064b50) {
    end = Number(buf.readBigUInt64LE(end - 12));
    if (buf.readUInt32LE(end) !== 0x06064b50) throw new Error('ZIP64 end not found');
    count = Number(buf.readBigUInt64LE(end + 32));
    pos = Number(buf.readBigUInt64LE(end + 48));
  }
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error(`Entry ${i} is not where it should be`);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const packed = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLength = buf.readUInt16LE(pos + 28);
    const extraLength = buf.readUInt16LE(pos + 30);
    const offset = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLength);
    if (buf.readUInt32LE(offset) !== 0x04034b50) throw new Error(`${name}: no file at its position`);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const raw = buf.subarray(start, start + packed);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    if (data.length !== size || zlib.crc32(data) !== crc) throw new Error(`${name}: size or checksum does not match`);
    if (files.has(name)) throw new Error(`${name} is there twice`);
    files.set(name, data);
    pos += 46 + nameLength + extraLength;
  }
  return files;
}

module.exports = { readZip };
