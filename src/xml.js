'use strict';

/**
 * Small XML parser without dependencies for incoming e-invoices (UBL, CII).
 *
 * Limited on purpose: DOCTYPE and ENTITY declarations are rejected (no external entities, no
 * "billion laughs"), only the five predefined and numeric character references are resolved. Comments and
 * processing instructions are skipped, CDATA is taken over as text. The parser works without recursion
 * (stack), the nesting depth is limited. Elements keep prefix, local name and namespace URI.
 *
 * @typedef {{ name: string, local: string, ns: string, attrs: Record<string, string>, children: XmlElement[], text:
 *   string }} XmlElement
 */

const MAX_DEPTH = 256;
// Upper limits against memory/CPU exhaustion (an e-invoice has a few hundred to a few thousand elements)
const MAX_ELEMENTS = 100000;
const MAX_ATTRIBUTES = 100;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlError(message) {
  const err = /** @type {Error & { status?: number }} */ (new Error(`Invalid XML: ${message}`));
  err.status = 400;
  return err;
}

function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);|&/g, (m, ref) => {
    if (!ref) throw xmlError('“&” without a character reference');
    if (ref[0] === '#') {
      const cp = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      // Only characters allowed in XML (no NUL/control characters, no single surrogates) – otherwise later steps fail
      const allowed = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
      if (!Number.isFinite(cp) || !allowed) throw xmlError(`invalid character reference ${m}`);
      return String.fromCodePoint(cp);
    }
    if (!(ref in NAMED)) throw xmlError(`unknown entity ${m}`);
    return NAMED[ref];
  });
}

const NAME_END = /[\s/>]/;

/**
 * Turn XML text into a tree of elements. Returns the root element.
 * @param {string} input
 * @param {{ maxElements?: number }} [opts]
 * @returns {XmlElement}
 */
function parseXml(input, { maxElements = MAX_ELEMENTS } = {}) {
  let elementCount = 0;
  const s = String(input).replace(/^\uFEFF/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw xmlError('DOCTYPE and ENTITY declarations are not allowed');
  /** @type {XmlElement} */
  const doc = { name: '#document', local: '#document', ns: '', attrs: {}, children: [], text: '' };
  /** @type {Array<{ el: XmlElement, nsMap: Record<string, string> }>} */
  const stack = [{ el: doc, nsMap: { xml: 'http://www.w3.org/XML/1998/namespace' } }];
  let i = 0;
  const addText = (t) => {
    const top = stack[stack.length - 1];
    if (top.el === doc) {
      if (t.trim()) throw xmlError('text outside the root element');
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
      if (end < 0) throw xmlError('processing instruction not closed');
      i = end + 2;
    } else if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end < 0) throw xmlError('comment not closed');
      i = end + 3;
    } else if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      if (end < 0) throw xmlError('CDATA not closed');
      addText(s.slice(lt + 9, end));
      i = end + 3;
    } else if (s.startsWith('</', lt)) {
      const end = s.indexOf('>', lt + 2);
      if (end < 0) throw xmlError('end tag not closed');
      const name = s.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top.el === doc || top.el.name !== name) throw xmlError(`unexpected end tag </${name}>`);
      i = end + 1;
    } else if (s[lt + 1] === '!') {
      throw xmlError('unsupported declaration');
    } else {
      // Start tag: name, attributes (values may contain ">"), optionally self-closing
      let j = lt + 1;
      while (j < s.length && !NAME_END.test(s[j])) j++;
      const name = s.slice(lt + 1, j);
      if (!name) throw xmlError('empty element name');
      /** @type {Record<string, string>} */
      const attrs = {};
      let selfClosing = false;
      for (;;) {
        while (j < s.length && /\s/.test(s[j])) j++;
        if (j >= s.length) throw xmlError(`start tag <${name}> not closed`);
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
        if (eq < 0) throw xmlError(`attribute without a value in <${name}>`);
        const attrName = s.slice(j, eq).trim();
        let k = eq + 1;
        while (k < s.length && /\s/.test(s[k])) k++;
        const quote = s[k];
        if (quote !== '"' && quote !== "'") throw xmlError(`attribute value without quotation marks in <${name}>`);
        const close = s.indexOf(quote, k + 1);
        if (close < 0) throw xmlError(`attribute value not closed in <${name}>`);
        if (!attrName || /[\s<>]/.test(attrName)) throw xmlError(`invalid attribute name in <${name}>`);
        attrs[attrName] = decodeEntities(s.slice(k + 1, close));
        j = close + 1;
      }
      const parent = stack[stack.length - 1];
      if (parent.el === doc && doc.children.length) throw xmlError('more than one root element');
      if (++elementCount > maxElements) throw xmlError('too many elements');
      if (Object.keys(attrs).length > MAX_ATTRIBUTES) throw xmlError(`too many attributes in <${name}>`);
      // Namespaces: xmlns / xmlns:prefix apply to the element and its children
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
        if (stack.length > MAX_DEPTH) throw xmlError('nested too deeply');
        stack.push({ el, nsMap });
      }
      i = j;
    }
  }
  if (stack.length !== 1) throw xmlError(`element <${stack[stack.length - 1].el.name}> not closed`);
  if (!doc.children.length) throw xmlError('no root element');
  return doc.children[0];
}

/** First child element with this local name. */
const child = (el, local) => (el ? el.children.find((c) => c.local === local) || null : null);
/** All child elements with this local name. */
const children = (el, local) => (el ? el.children.filter((c) => c.local === local) : []);

/**
 * Elements along a path of local names ("A/B/C", prefixes do not matter). Returns all matches of the last level.
 * @param {XmlElement | null} el
 * @param {string} path
 */
function all(el, path) {
  let level = el ? [el] : [];
  for (const part of path.split('/')) level = level.flatMap((e) => children(e, part));
  return level;
}
/** First match of a path or null. */
const first = (el, path) => all(el, path)[0] || null;
/** Trimmed text of the first match ('' if there is none). */
const text = (el, path) => {
  const e = path ? first(el, path) : el;
  return e ? e.text.trim() : '';
};

module.exports = { parseXml, child, children, all, first, text };
