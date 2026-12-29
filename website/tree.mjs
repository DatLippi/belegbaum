// Drawing of the first screen: a tree whose leaves are documents. It stands on the picture of the program below it.
// Colours and motion are in site.css; names and amounts come from texts/, in the order of LEAVES.
import { escapeHtml } from './build.mjs';

/** Position, width and tilt of every document, the lengths of its text lines and whether it carries the accent colour. */
const LEAVES = [
  { x: 66, y: 330, w: 138, tilt: -9, lines: [0.6, 0.7, 0.45], accent: true },
  { x: 556, y: 330, w: 146, tilt: 8, lines: [0.7, 0.5] },
  { x: 118, y: 78, w: 150, tilt: -7, lines: [0.7, 0.55, 0.65] },
  { x: 530, y: 82, w: 144, tilt: 9, lines: [0.5, 0.7, 0.4], accent: true },
  { x: 312, y: 8, w: 158, tilt: 2, lines: [0.7, 0.6, 0.7] },
  { x: 268, y: 268, w: 116, tilt: -4, lines: [0.6, 0.4] },
  { x: 430, y: 262, w: 118, tilt: 5, lines: [0.65, 0.5] },
];

function leaf({ x, y, w, tilt, lines, accent }, [name, amount]) {
  const at = (share) => Math.round(w * share * 10) / 10;
  const height = at(1.3);
  const fold = at(0.2);
  const rows = lines
    .map((length, i) => `<rect class="line" x="${at(0.12)}" y="${at(0.42 + i * 0.13)}" width="${at(length)}" height="${at(0.035)}"/>`)
    .join('');
  return `<g transform="translate(${x} ${y}) rotate(${tilt})"><g class="leaf${accent ? ' accent' : ''}">
<path class="sheet" d="M0 0H${w - fold}L${w} ${fold}V${height}H0Z"/><path class="fold" d="M${w - fold} 0V${fold}H${w}"/>
<text x="${at(0.12)}" y="${at(0.29)}" font-size="${at(name.length > 9 ? 0.098 : 0.125)}">${escapeHtml(name)}</text>${rows}
<text x="${at(0.88)}" y="${Math.round(height - at(0.13))}" font-size="${at(0.13)}" text-anchor="end">${escapeHtml(amount)}</text>
</g></g>`;
}

/** `label` describes the drawing for screen readers, `leaves` holds a name and an amount for every document. */
export const tree = ({ label, leaves }) => `<svg class="receipt-tree" viewBox="40 0 690 752" role="img" aria-label="${escapeHtml(label)}">
<g class="wood"><path stroke-width="26" d="M392 770C388 640 398 560 386 440"/><path stroke-width="15" d="M390 610C330 560 230 560 170 500M391 560C470 520 560 520 622 470M386 450C330 380 260 350 210 270M386 450C400 340 390 240 400 150M388 480C450 400 540 360 590 260"/></g>
${LEAVES.map((place, i) => leaf(place, leaves[i])).join('\n')}
</svg>`;
