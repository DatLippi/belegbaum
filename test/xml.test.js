'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseXml, first, all, text, child, children } = require('../src/xml');

test('parseXml: Elemente, Attribute, Namensräume, Entitäten, CDATA, Kommentare', () => {
  const root = parseXml(`\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<!-- Kommentar vor der Wurzel -->
<rsm:Doc xmlns:rsm="urn:a" xmlns:ram="urn:b" xmlns="urn:default">
  <ram:Name lang='de' note="a &gt; b">Müller &amp; Söhne &#8364; &#x41;</ram:Name>
  <Plain/>
  <ram:Text><![CDATA[<kein> & Markup]]></ram:Text>
  <?pi ignoriert?>
  <ram:List><ram:Item>1</ram:Item><ram:Item>2</ram:Item></ram:List>
</rsm:Doc>`);
  assert.equal(root.name, 'rsm:Doc');
  assert.equal(root.local, 'Doc');
  assert.equal(root.ns, 'urn:a');
  const name = child(root, 'Name');
  assert.equal(name.ns, 'urn:b');
  assert.deepEqual(name.attrs, { lang: 'de', note: 'a > b' });
  assert.equal(name.text, 'Müller & Söhne € A');
  assert.equal(child(root, 'Plain').ns, 'urn:default', 'Standard-Namensraum');
  assert.equal(text(root, 'Text'), '<kein> & Markup');
  assert.deepEqual(all(root, 'List/Item').map((e) => e.text), ['1', '2']);
  assert.equal(first(root, 'List/Item').text, '1');
  assert.equal(children(root, 'Fehlt').length, 0);
  assert.equal(text(root, 'Gibt/Es/Nicht'), '');
  assert.equal(first(null, 'A'), null);
});

test('parseXml: DOCTYPE/ENTITY (XXE, Billion Laughs) und fehlerhaftes XML werden abgelehnt', () => {
  /** @type {Array<[string, RegExp]>} */
  const bad = [
    ['<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>', /DOCTYPE/],
    ['<!DOCTYPE x><x/>', /DOCTYPE/],
    ['<a><b></a>', /unerwartetes End-Tag/],
    ['<a>', /nicht geschlossen/],
    ['<a/><b/>', /mehr als ein Wurzelelement/],
    ['Text<a/>', /außerhalb/],
    ['<a>&unbekannt;</a>', /unbekannte Entität/],
    ['<a>A & B</a>', /ohne Zeichenreferenz/],
    ['<a b=c/>', /Anführungszeichen/],
    ['', /kein Wurzelelement/],
  ];
  for (const [xml, re] of bad) {
    assert.throws(() => parseXml(xml), (/** @type {any} */ e) => e.status === 400 && re.test(e.message), xml);
  }
  // Tiefe begrenzt (kein Stapelüberlauf bei bösartig tief verschachteltem XML)
  assert.throws(() => parseXml('<a>'.repeat(300) + '</a>'.repeat(300)), /zu tief/);
  assert.doesNotThrow(() => parseXml('<a>'.repeat(100) + '</a>'.repeat(100)));
});

test('parseXml: Elementzahl begrenzt', () => {
  assert.throws(() => parseXml(`<r>${'<a/>'.repeat(100001)}</r>`), /zu viele Elemente/);
  assert.throws(() => parseXml(`<r ${Array.from({ length: 101 }, (_, i) => `a${i}="1"`).join(' ')}/>`), /zu viele Attribute/);
});
