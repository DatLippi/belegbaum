'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { render, buildContext, fmtMoney, fmtDate, DEFAULT_TEMPLATES, DEFAULT_TEMPLATES_EN } = require('../src/mailer');

test('render: ersetzt verschachtelte Platzhalter', () => {
  const out = render('Hallo {{client.name}}, Rechnung {{invoice.number}} über {{invoice.total}}.', {
    client: { name: 'Acme' },
    invoice: { number: 'RE-1', total: '119,00 EUR' },
  });
  assert.equal(out, 'Hallo Acme, Rechnung RE-1 über 119,00 EUR.');
});

test('render: fehlende Pfade werden leer, Whitespace toleriert', () => {
  assert.equal(render('X{{ a.b }}Y', {}), 'XY');
  assert.equal(render(null, {}), '');
});

test('fmtMoney / fmtDate: deutsche Formatierung', () => {
  assert.equal(fmtMoney(1234.5, 'EUR'), '1.234,50 EUR');
  assert.equal(fmtMoney(null), '0,00 EUR');
  assert.equal(fmtDate('2026-01-05'), '05.01.2026');
  assert.equal(fmtDate(''), '');
});

test('buildContext: Firma, Kunde, Beleg und Fälligkeit', () => {
  const ctx = /** @type {any} */ (
    buildContext(
      { name: 'Firma', email: 'a@b.de', currency: 'EUR' },
      { name: 'Kunde' },
      { number: 'RE-1' },
      { new_due_date: '2026-02-01' }
    )
  );
  assert.equal(ctx.company.name, 'Firma');
  assert.equal(ctx.client.name, 'Kunde');
  assert.equal(ctx.invoice.number, 'RE-1');
  assert.equal(ctx.new_due_date, '01.02.2026');
});

test('buildContext/render: Vorlagen können keine Kunden-Geheimfelder einsetzen', () => {
  const client = { name: 'Kunde', portal_password_hash: '$2a$10$geheimerhash', portal_totp_secret: 'v1:geheim' };
  const ctx = buildContext({ name: 'Firma' }, client, { number: 'RE-1' });
  const out = render('{{client.name}}|{{client.portal_password_hash}}|{{client.portal_totp_secret}}', ctx);
  assert.equal(out, 'Kunde||');
  assert.equal(client.portal_password_hash, '$2a$10$geheimerhash', 'Original bleibt unverändert');
});

test('escapeHtml/buildHtml: Text wird maskiert, Zeilenumbrüche werden <br>', () => {
  const { escapeHtml, buildHtml } = require('../src/mailer');
  assert.equal(escapeHtml(`<b>"A" & 'B'</b>`), '&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/b&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(buildHtml('Zeile <1>\nZeile 2'), 'Zeile &lt;1&gt;<br>Zeile 2');
  assert.equal(buildHtml('egal', '<p>eigenes HTML</p>'), '<p>eigenes HTML</p>');
  assert.ok(!buildHtml('<script>alert(1)</script>').includes('<script>'));
});

test('Tracking: Token/Pixel nur bei Schalter UND BELEGBAUM_PUBLIC_URL', () => {
  const { trackingTokenFor, trackingBaseUrl, buildHtml } = require('../src/mailer');
  const saved = process.env.BELEGBAUM_PUBLIC_URL;
  try {
    process.env.BELEGBAUM_PUBLIC_URL = 'https://belege.example.test/';
    assert.equal(trackingBaseUrl(), 'https://belege.example.test');
    assert.equal(trackingTokenFor({ track_email_opens: false }), '', 'Schalter aus');
    assert.equal(trackingTokenFor({}), '', 'Standard aus');
    const token = trackingTokenFor({ track_email_opens: true });
    assert.match(token, /^[a-f0-9]{32}$/);
    assert.notEqual(token, trackingTokenFor({ track_email_opens: true }), 'Token ist zufällig');

    const html = buildHtml('Hallo', '', token);
    assert.ok(html.startsWith('Hallo'));
    assert.ok(html.includes(`<img src="https://belege.example.test/api/public/track/${token}.gif" width="1" height="1" alt="" style="display:none">`));
    assert.ok(!buildHtml('Hallo').includes('<img'), 'ohne Token kein Pixel');

    delete process.env.BELEGBAUM_PUBLIC_URL;
    assert.equal(trackingBaseUrl(), '');
    assert.equal(trackingTokenFor({ track_email_opens: true }), '', 'ohne öffentliche URL kein Token');
    process.env.BELEGBAUM_PUBLIC_URL = 'javascript:alert(1)';
    assert.equal(trackingBaseUrl(), '', 'nur http(s)');
  } finally {
    if (saved === undefined) delete process.env.BELEGBAUM_PUBLIC_URL;
    else process.env.BELEGBAUM_PUBLIC_URL = saved;
  }
});

test('DEFAULT_TEMPLATES: alle Typen mit Betreff und Text', () => {
  for (const kind of ['invoice', 'quote', 'reminder1', 'reminder2', 'reminder3', 'reminder_before']) {
    assert.ok(DEFAULT_TEMPLATES[kind], `${kind} fehlt`);
    assert.ok(DEFAULT_TEMPLATES[kind].subject.length > 0);
    assert.ok(DEFAULT_TEMPLATES[kind].body.length > 0);
  }
});

test('fmtMoney / fmtDate: englische Formatierung wie im englischen PDF', () => {
  assert.equal(fmtMoney(1234.5, 'EUR', 'en'), '1,234.50 EUR');
  assert.equal(fmtDate('2026-01-05', 'en'), '01/05/2026');
  assert.equal(fmtDate('2026-01-05', 'fr'), '05.01.2026');
});

test('Standardvorlagen: jede deutsche hat eine englische mit denselben Platzhaltern', () => {
  const holes = (t) => [...String(t).matchAll(/{{\s*([\w.]+)\s*}}/g)].map((m) => m[1]).sort();
  assert.deepEqual(Object.keys(DEFAULT_TEMPLATES_EN).sort(), Object.keys(DEFAULT_TEMPLATES).sort());
  for (const [kind, de] of Object.entries(DEFAULT_TEMPLATES)) {
    const en = /** @type {any} */ (DEFAULT_TEMPLATES_EN)[kind];
    assert.deepEqual(holes(en.subject), holes(de.subject), `${kind}: Betreff`);
    assert.deepEqual(holes(en.body), holes(de.body), `${kind}: Text`);
  }
});

test('Konto-Mails: Deutsch und Englisch haben dieselben Texte', () => {
  const { TEXTS } = require('../src/accountVerify');
  assert.deepEqual(Object.keys(TEXTS.en).sort(), Object.keys(TEXTS.de).sort());
  assert.match(TEXTS.en.verify_text(24, 'https://x/#/verify/t'), /valid for 24 hours/);
  assert.doesNotMatch(Object.values(TEXTS.en).map((v) => (typeof v === 'function' ? v('a', 'b', 'c') : v)).join(' '), /[äöüß]|Sie /);
});
