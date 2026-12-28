'use strict';

/**
 * Feedback button via the HTTP API: feedback is stored and – with BELEGBAUM_FEEDBACK_MAIL – sent to the operator as a
 * mail. A small SMTP server in the test accepts the mail; if it fails, the feedback stays
 * stored.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

/** Minimal SMTP receiver (without TLS); collects the messages. */
function smtpServer() {
  const mails = [];
  const server = net.createServer((sock) => {
    let data = false;
    let buffer = '';
    let mail = { to: [], data: '' };
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let i;
      while ((i = data ? buffer.indexOf('\r\n.\r\n') : buffer.indexOf('\r\n')) >= 0) {
        if (data) {
          mail.data = buffer.slice(0, i);
          buffer = buffer.slice(i + 5);
          data = false;
          mails.push(mail);
          mail = { to: [], data: '' };
          sock.write('250 OK\r\n');
          continue;
        }
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 test\r\n');
        else if (cmd === 'RCPT') {
          mail.to.push(line.replace(/^RCPT TO:\s*<?([^>]*)>?.*$/i, '$1'));
          sock.write('250 OK\r\n');
        } else if (cmd === 'DATA') {
          data = true;
          sock.write('354 go ahead\r\n');
        } else if (cmd === 'QUIT') sock.end('221 tschuess\r\n');
        else sock.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, mails, port: /** @type {net.AddressInfo} */ (server.address()).port })));
}

/** Waits until the condition holds (the mail runs in the background). */
async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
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
    BELEGBAUM_FEEDBACK: 'internal',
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

test('feedback is stored and sent to the operator as a mail', opts, async () => {
  const res = await client.post('/api/feedback', { kind: 'stoert', message: 'Der Knopf ist zu klein.\nZweite Zeile.', page: '#/invoices' });
  assert.equal(res.status, 201);
  const id = res.data.data.id;
  assert.ok(await waitFor(() => smtp.mails.length === 1), 'one mail arrives');
  const [mail] = smtp.mails;
  assert.deepEqual(mail.to, ['bugs@example.org'], 'only valid addresses from BELEGBAUM_FEEDBACK_MAIL');
  assert.match(mail.data, /Subject: \[Belegbaum feedback\] Annoyance|Subject: =\?UTF-8\?/);
  assert.match(mail.data, /tester@example\.org/);
  assert.match(mail.data, /Muster GmbH/);
  assert.match(mail.data, /#\/invoices/);
  assert.match(mail.data, /https:\/\/beta\.example\.org/);
  assert.match(mail.data, new RegExp(`No\\.: ${id}`));
});

test('without a reachable mail server the feedback stays stored', opts, async () => {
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
