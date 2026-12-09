'use strict';

/**
 * Minimaler SMTP-Empfänger für Tests (ohne TLS und ohne Anmeldung): sammelt die Nachrichten mit Empfängern, Rohdaten
 * und dekodiertem Text. Beim Laden passiert nichts (`node --test` führt auch Dateien unter `test/helpers` aus).
 */
const net = require('net');

/** Text einer einteiligen Mail aus den Rohdaten (quoted-printable oder base64, wie nodemailer kodiert). */
function decodeBody(raw) {
  const split = raw.indexOf('\r\n\r\n');
  const head = split >= 0 ? raw.slice(0, split) : '';
  const body = split >= 0 ? raw.slice(split + 4) : raw;
  if (/Content-Transfer-Encoding:\s*base64/i.test(head)) return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(head)) {
    const bytes = body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    return Buffer.from(bytes, 'latin1').toString('utf8');
  }
  return body;
}

/** Startet den Empfänger auf einem freien Port; `mails` füllt sich mit `{ to, data, text }`. */
function smtpServer() {
  const mails = [];
  const server = net.createServer((sock) => {
    let daten = false;
    let puffer = '';
    let mail = { to: [], data: '', text: '' };
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      puffer += chunk.toString('latin1');
      let i;
      while ((i = daten ? puffer.indexOf('\r\n.\r\n') : puffer.indexOf('\r\n')) >= 0) {
        if (daten) {
          mail.data = puffer.slice(0, i);
          mail.text = decodeBody(mail.data);
          puffer = puffer.slice(i + 5);
          daten = false;
          mails.push(mail);
          mail = { to: [], data: '', text: '' };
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
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, mails, port: /** @type {net.AddressInfo} */ (server.address()).port }))
  );
}

/** Wartet, bis die Bedingung gilt (Mails laufen im Hintergrund). */
async function warten(fn, ms = 5000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

module.exports = { smtpServer, warten, decodeBody };
