'use strict';

/**
 * Kleiner, abhängigkeitsfreier XML-Parser für eingehende E-Rechnungen (UBL, CII).
 *
 * Bewusst eingeschränkt: DOCTYPE- und ENTITY-Deklarationen werden abgelehnt (keine externen Entitäten, kein
 * „Billion Laughs“), nur die fünf vordefinierten und numerische Zeichenreferenzen werden aufgelöst. Kommentare und
 * Verarbeitungsanweisungen werden übersprungen, CDATA als Text übernommen. Der Parser arbeitet ohne Rekursion
 * (Stapel), die Verschachtelungstiefe ist begrenzt. Elemente behalten Präfix, lokalen Namen und Namensraum-URI.
 *
 * @typedef {{ name: string, local: string, ns: string, attrs: Record<string, string>, children: XmlElement[], text: string }} XmlElement
 */

const MAX_DEPTH = 256;
// Obergrenzen gegen Speicher-/CPU-Erschöpfung (eine E-Rechnung hat einige hundert bis wenige tausend Elemente)
const MAX_ELEMENTS = 100000;
const MAX_ATTRIBUTES = 100;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlError(message) {
  const err = /** @type {Error & { status?: number }} */ (new Error(`Ungültiges XML: ${message}`));
  err.status = 400;
  return err;
}

function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);|&/g, (m, ref) => {
    if (!ref) throw xmlError('„&“ ohne Zeichenreferenz');
    if (ref[0] === '#') {
      const cp = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      // Nur in XML erlaubte Zeichen (kein NUL/Steuerzeichen, keine einzelnen Surrogate) – sonst scheitern spätere Schritte
      const allowed = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
      if (!Number.isFinite(cp) || !allowed) throw xmlError(`ungültige Zeichenreferenz ${m}`);
      return String.fromCodePoint(cp);
    }
    if (!(ref in NAMED)) throw xmlError(`unbekannte Entität ${m}`);
    return NAMED[ref];
  });
}

const NAME_END = /[\s/>]/;

/**
 * XML-Text in einen Elementbaum umwandeln. Liefert das Wurzelelement.
 * @param {string} input
 * @returns {XmlElement}
 */
function parseXml(input) {
  let elementCount = 0;
  const s = String(input).replace(/^\uFEFF/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw xmlError('DOCTYPE- und ENTITY-Deklarationen sind nicht erlaubt');
  /** @type {XmlElement} */
  const doc = { name: '#document', local: '#document', ns: '', attrs: {}, children: [], text: '' };
  /** @type {Array<{ el: XmlElement, nsMap: Record<string, string> }>} */
  const stack = [{ el: doc, nsMap: { xml: 'http://www.w3.org/XML/1998/namespace' } }];
  let i = 0;
  const addText = (t) => {
    const top = stack[stack.length - 1];
    if (top.el === doc) {
      if (t.trim()) throw xmlError('Text außerhalb des Wurzelelements');
      return;
    }
    top.el.text += t;
  };

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) {
      addText(decodeEntities(s.slice(i)));
      break;
    }
    if (lt > i) addText(decodeEntities(s.slice(i, lt)));
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      if (end < 0) throw xmlError('Verarbeitungsanweisung nicht abgeschlossen');
      i = end + 2;
    } else if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end < 0) throw xmlError('Kommentar nicht abgeschlossen');
      i = end + 3;
    } else if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      if (end < 0) throw xmlError('CDATA nicht abgeschlossen');
      addText(s.slice(lt + 9, end));
      i = end + 3;
    } else if (s.startsWith('</', lt)) {
      const end = s.indexOf('>', lt + 2);
      if (end < 0) throw xmlError('End-Tag nicht abgeschlossen');
      const name = s.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top.el === doc || top.el.name !== name) throw xmlError(`unerwartetes End-Tag </${name}>`);
      i = end + 1;
    } else if (s[lt + 1] === '!') {
      throw xmlError('nicht unterstützte Deklaration');
    } else {
      // Start-Tag: Name, Attribute (Werte dürfen „>“ enthalten), optional selbstschließend
      let j = lt + 1;
      while (j < s.length && !NAME_END.test(s[j])) j++;
      const name = s.slice(lt + 1, j);
      if (!name) throw xmlError('leerer Elementname');
      /** @type {Record<string, string>} */
      const attrs = {};
      let selfClosing = false;
      for (;;) {
        while (j < s.length && /\s/.test(s[j])) j++;
        if (j >= s.length) throw xmlError(`Start-Tag <${name}> nicht abgeschlossen`);
        if (s[j] === '>') {
          j++;
          break;
        }
        if (s[j] === '/' && s[j + 1] === '>') {
          selfClosing = true;
          j += 2;
          break;
        }
        const eq = s.indexOf('=', j);
        if (eq < 0) throw xmlError(`Attribut ohne Wert in <${name}>`);
        const attrName = s.slice(j, eq).trim();
        let k = eq + 1;
        while (k < s.length && /\s/.test(s[k])) k++;
        const quote = s[k];
        if (quote !== '"' && quote !== "'") throw xmlError(`Attributwert ohne Anführungszeichen in <${name}>`);
        const close = s.indexOf(quote, k + 1);
        if (close < 0) throw xmlError(`Attributwert nicht abgeschlossen in <${name}>`);
        if (!attrName || /[\s<>]/.test(attrName)) throw xmlError(`ungültiger Attributname in <${name}>`);
        attrs[attrName] = decodeEntities(s.slice(k + 1, close));
        j = close + 1;
      }
      const parent = stack[stack.length - 1];
      if (parent.el === doc && doc.children.length) throw xmlError('mehr als ein Wurzelelement');
      if (++elementCount > MAX_ELEMENTS) throw xmlError('zu viele Elemente');
      if (Object.keys(attrs).length > MAX_ATTRIBUTES) throw xmlError(`zu viele Attribute in <${name}>`);
      // Namensräume: xmlns / xmlns:präfix gelten für das Element und seine Kinder
      let nsMap = parent.nsMap;
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'xmlns' || k.startsWith('xmlns:')) {
          if (nsMap === parent.nsMap) nsMap = { ...parent.nsMap };
          nsMap[k === 'xmlns' ? '' : k.slice(6)] = v;
        }
      }
      const colon = name.indexOf(':');
      const prefix = colon > 0 ? name.slice(0, colon) : '';
      /** @type {XmlElement} */
      const el = { name, local: colon > 0 ? name.slice(colon + 1) : name, ns: nsMap[prefix] || '', attrs, children: [], text: '' };
      parent.el.children.push(el);
      if (!selfClosing) {
        if (stack.length > MAX_DEPTH) throw xmlError('zu tief verschachtelt');
        stack.push({ el, nsMap });
      }
      i = j;
    }
  }
  if (stack.length !== 1) throw xmlError(`Element <${stack[stack.length - 1].el.name}> nicht geschlossen`);
  if (!doc.children.length) throw xmlError('kein Wurzelelement');
  return doc.children[0];
}

/** Erstes Kindelement mit diesem lokalen Namen. */
const child = (el, local) => (el ? el.children.find((c) => c.local === local) || null : null);
/** Alle Kindelemente mit diesem lokalen Namen. */
const children = (el, local) => (el ? el.children.filter((c) => c.local === local) : []);

/**
 * Elemente entlang eines Pfads lokaler Namen („A/B/C“, Präfixe egal). Liefert alle Treffer der letzten Stufe.
 * @param {XmlElement | null} el
 * @param {string} path
 */
function all(el, path) {
  let level = el ? [el] : [];
  for (const part of path.split('/')) level = level.flatMap((e) => children(e, part));
  return level;
}
/** Erster Treffer eines Pfads oder null. */
const first = (el, path) => all(el, path)[0] || null;
/** Getrimmter Text des ersten Treffers ('' wenn nicht vorhanden). */
const text = (el, path) => {
  const e = path ? first(el, path) : el;
  return e ? e.text.trim() : '';
};

module.exports = { parseXml, child, children, all, first, text };
