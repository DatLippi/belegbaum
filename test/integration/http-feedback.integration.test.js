'use strict';

/**
 * Feedback-Knopf über die HTTP-API: Rückmeldung wird gespeichert und – mit BELEGBAUM_FEEDBACK_MAIL – als Mail an den
 * Betreiber geschickt. Ein kleiner SMTP-Server im Test nimmt die Mail an; fällt er aus, bleibt die Rückmeldung
 * gespeichert.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

/** Minimaler SMTP-Empfänger (ohne TLS); sammelt die Nachrichten. */
function smtpServer() {
  const mails = [];
  const server = net.createServer((sock) => {
    let daten = false;
    let puffer = '';
    let mail = { to: [], data: '' };
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      puffer += chunk.toString('utf8');
      let i;
      while ((i = daten ? puffer.indexOf('\r\n.\r\n') : puffer.indexOf('\r\n')) >= 0) {
        if (daten) {
          mail.data = puffer.slice(0, i);
          puffer = puffer.slice(i + 5);
          daten = false;
          mails.push(mail);
          mail = { to: [], data: '' };
          sock.write('250 OK\r\n');
          continue;
        }
        const zeile = puffer.slice(0, i);
        puffer = puffer.slice(i + 2);
        const cmd = zeile.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 test\r\n');
        else if (cmd === 'RCPT') {
          mail.to.push(zeile.replace(/^RCPT TO:\s*<?([^>]*)>?.*$/i, '$1'));
          sock.write('250 OK\r\n');
        } else if (cmd === 'DATA') {
          daten = true;
          sock.write('354 weiter\r\n');
        } else if (cmd === 'QUIT') sock.end('221 tschuess\r\n');
        else sock.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, mails, port: /** @type {net.AddressInfo} */ (server.address()).port })));
}

/** Wartet, bis die Bedingung gilt (die Mail läuft im Hintergrund). */
async function warten(fn, ms = 5000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

let app;
let smtp;
let client;

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer();
  const { startApp, seedUser } = require('../helpers/httpApp');
  app = await startApp({
    BELEGBAUM_FEEDBACK: 'intern',
    BELEGBAUM_FEEDBACK_MAIL: 'bugs@example.org, kein-mail-format',
    BELEGBAUM_SMTP_HOST: '127.0.0.1',
    BELEGBAUM_SMTP_PORT: String(smtp.port),
    BELEGBAUM_SMTP_FROM: 'belegbaum@example.org',
    BELEGBAUM_PUBLIC_URL: 'https://beta.example.org',
  });
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'tester@example.org', companyName: 'Muster GmbH' });
  client = app.client();
  await client.login('tester@example.org');
});

test.after(async () => {
  if (app) await app.close();
  if (smtp) smtp.server.close();
  delete process.env.BELEGBAUM_FEEDBACK_MAIL;
});

test('Feedback wird gespeichert und als Mail an den Betreiber geschickt', opts, async () => {
  const res = await client.post('/api/feedback', { kind: 'stoert', message: 'Der Knopf ist zu klein.\nZweite Zeile.', page: '#/invoices' });
  assert.equal(res.status, 201);
  const id = res.data.data.id;
  assert.ok(await warten(() => smtp.mails.length === 1), 'eine Mail kommt an');
  const [mail] = smtp.mails;
  assert.deepEqual(mail.to, ['bugs@example.org'], 'nur gültige Adressen aus BELEGBAUM_FEEDBACK_MAIL');
  assert.match(mail.data, /Subject: \[Belegbaum-Feedback\] St=C3=B6rt|Subject: =\?UTF-8\?/);
  assert.match(mail.data, /tester@example\.org/);
  assert.match(mail.data, /Muster GmbH/);
  assert.match(mail.data, /#\/invoices/);
  assert.match(mail.data, /https:\/\/beta\.example\.org/);
  assert.match(mail.data, new RegExp(`Nr\\.: ${id}`));
});

test('Ohne erreichbaren Mailserver bleibt die Rückmeldung gespeichert', opts, async () => {
  process.env.BELEGBAUM_SMTP_PORT = '1';
  try {
    const res = await client.post('/api/feedback', { kind: 'bug', message: 'Mailserver weg' });
    assert.equal(res.status, 201);
    const db = require('../../src/db');
    const row = await db.get('SELECT message FROM feedback WHERE id=?', res.data.data.id);
    assert.equal(row.message, 'Mailserver weg');
  } finally {
    process.env.BELEGBAUM_SMTP_PORT = String(smtp.port);
  }
});
