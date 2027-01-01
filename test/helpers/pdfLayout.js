'use strict';

/**
 * Texts of a PDF with their position, read from a file generated with `compress: false` and the standard fonts.
 * One array per page: `{ text, x, y, size, width }` in points, `y` is the baseline measured from the top of the page.
 */

const PDFDocument = require('pdfkit');

const PAGE_HEIGHT = 841.89;
const MM = 72 / 25.4;
const FONTS = { F1: 'Helvetica', F2: 'Helvetica-Bold' };

function pdfLayout(buf) {
  const source = buf.toString('latin1');
  const objects = new Map([...source.matchAll(/(?:^|\n)(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((m) => [m[1], m[2]]));
  const kids = [...objects.values()].find((o) => /\/Type \/Pages\b/.test(o)).match(/\/Kids \[([^\]]*)\]/)[1];
  const ruler = new PDFDocument();
  return [...kids.matchAll(/(\d+) 0 R/g)].map(([, id]) => {
    const page = objects.get(id);
    const stream = objects.get(page.match(/\/Contents (\d+) 0 R/)[1]);
    const names = resourceFonts(page, objects);
    return [...stream.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm\n\/(F\d+) ([\d.]+) Tf\n(?:[\d.-]+ T[a-z]\n)*\[([^\]]*)\] TJ/g)].map((m) => {
      const text = [...m[5].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join('');
      const size = Number(m[4]);
      const width = ruler.font(names[m[3]] || FONTS[m[3]]).fontSize(size).widthOfString(text);
      return { text, x: Number(m[1]), y: PAGE_HEIGHT - Number(m[2]), size, width };
    });
  });
}

/** Base font of every font name used on the page. */
function resourceFonts(page, objects) {
  const resources = objects.get(page.match(/\/Resources (\d+) 0 R/)[1]);
  return Object.fromEntries([...resources.matchAll(/\/(F\d+) (\d+) 0 R/g)].map(([, name, id]) => [name, objects.get(id).match(/\/BaseFont \/([\w-]+)/)[1]]));
}

/** Pairs of texts on a page whose boxes overlap. */
function overlaps(texts) {
  const box = (t) => ({ left: t.x, right: t.x + t.width, top: t.y - t.size * 0.7, bottom: t.y + t.size * 0.15 });
  const found = [];
  texts.forEach((a, i) => {
    for (const b of texts.slice(i + 1)) {
      const p = box(a), q = box(b);
      if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5) found.push([a.text, b.text]);
    }
  });
  return found;
}

module.exports = { pdfLayout, overlaps, MM };
