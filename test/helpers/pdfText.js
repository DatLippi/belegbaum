'use strict';

/**
 * All text of a generated PDF, also of a compressed one, without positions: page contents, document information and embedded files. Only the
 * standard fonts can be read; embedded ones (PDF/A) store glyph numbers.
 */
const zlib = require('zlib');

/** @param {Buffer} buf */
function pdfText(buf) {
  const source = buf.toString('latin1');
  const parts = [source];
  for (const m of source.matchAll(/stream\r?\n/g)) {
    try {
      parts.push(zlib.inflateSync(buf.subarray(m.index + m[0].length), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('latin1'));
    } catch {
      /* not compressed, e.g. a picture: it is in `source` */
    }
  }
  // A line is written as [<hex> kerning <hex> …] TJ
  const lines = parts.flatMap((p) => [...p.matchAll(/\[([^\]]*)\] TJ/g)].map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/gi)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join('')));
  return [...parts, lines.join('\n')].join('\n');
}

module.exports = { pdfText };
