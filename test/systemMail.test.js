'use strict';

/**
 * System mails of the instance (`sendSystemMail`, BELEGBAUM_SMTP_*) also run in offline mode: `BELEGBAUM_OFFLINE=1`
 * blocks the companies' mail sending (netGuard) and `fetch`, not the operator's mail server. Feedback, mail
 * confirmation, invitations and "forgot password" on the beta instance build on that.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { smtpServer } = require('./helpers/smtpServer');

test('sendSystemMail delivers in offline mode, also with blocked fetch', async () => {
  const smtp = await smtpServer();
  const offline = require('../src/offline');
  const verify = require('../src/accountVerify');
  const keys = ['BELEGBAUM_OFFLINE', 'BELEGBAUM_SMTP_HOST', 'BELEGBAUM_SMTP_PORT', 'BELEGBAUM_SMTP_FROM'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const originalFetch = globalThis.fetch;
  Object.assign(process.env, {
    BELEGBAUM_OFFLINE: '1',
    BELEGBAUM_SMTP_HOST: '127.0.0.1',
    BELEGBAUM_SMTP_PORT: String(smtp.port),
    BELEGBAUM_SMTP_FROM: 'belegbaum@example.org',
  });
  try {
    offline.install();
    assert.throws(() => offline.assertOnline(), (/** @type {any} */ err) => err.offline === true, 'offline mode is active');
    assert.equal(verify.systemMailConfigured(), true);
    const res = await verify.sendSystemMail({ to: 'kunde@example.org', subject: 'Test', text: 'Hallo' });
    assert.equal(res.status, 'sent');
    assert.deepEqual(smtp.mails.map((m) => m.to), [['kunde@example.org']]);
    assert.match(smtp.mails[0].text, /Hallo/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    smtp.server.close();
    await require('../src/db').pool.end();
  }
});

test('systemMailConfigured: only with BELEGBAUM_SMTP_HOST', () => {
  const { systemMailConfigured } = require('../src/accountVerify');
  assert.equal(systemMailConfigured({}), false);
  assert.equal(systemMailConfigured({ BELEGBAUM_SMTP_HOST: '  ' }), false);
  assert.equal(systemMailConfigured({ BELEGBAUM_SMTP_HOST: 'mail.example.org' }), true);
});

test('systemMailSender: the sender set, otherwise the user if it is an address', () => {
  const { systemMailSender } = require('../src/accountVerify');
  assert.equal(systemMailSender({ BELEGBAUM_SMTP_FROM: 'a@example.org', BELEGBAUM_SMTP_USER: 'b@example.org' }), 'a@example.org');
  assert.equal(systemMailSender({ BELEGBAUM_SMTP_FROM: '', BELEGBAUM_SMTP_USER: 'b@example.org' }), 'b@example.org');
  assert.equal(systemMailSender({ BELEGBAUM_SMTP_USER: 'apikey' }), '');
});
