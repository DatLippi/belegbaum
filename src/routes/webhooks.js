'use strict';

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const netGuard = require('../netGuard');
const { sealText, openText } = require('../secretBox');
const router = express.Router();

const EVENTS = [
  'invoice.created', 'invoice.sent', 'invoice.paid', 'invoice.updated', 'invoice.deleted',
  'quote.created', 'quote.approved', 'quote.converted',
  'payment.created', 'payment.deleted',
  'client.created', 'client.updated', 'client.deleted',
  'expense.created',
];

router.get('/events', (req, res) => res.json({ data: EVENTS }));

/** Signatur-Secret nie ausliefern (nur beim Anlegen einmal), gespeichert verschlüsselt. */
const view = (w) => {
  const { secret, ...rest } = w;
  const plain = openText(secret);
  return { ...rest, secret_set: !!plain, secret_hint: plain ? `••••${String(plain).slice(-4)}` : '' };
};

/** Typen/Werte prüfen; liefert Fehlertext oder null. */
function invalid(b, partial) {
  if ((!partial || b.url !== undefined) && typeof b.url !== 'string') return 'Ungültige URL';
  if (b.event !== undefined && !(b.event === '*' || EVENTS.includes(b.event))) return 'Unbekanntes Ereignis';
  if (b.active !== undefined && typeof b.active !== 'boolean') return 'Ungültige Angaben';
  if (b.secret !== undefined && (typeof b.secret !== 'string' || b.secret.length < 16 || b.secret.length > 200)) {
    return 'Das Secret muss 16 bis 200 Zeichen lang sein.';
  }
  return null;
}

router.get('/', async (req, res) => {
  res.json({ data: (await db.all('SELECT * FROM webhooks WHERE company_id=? ORDER BY id DESC', req.company.id)).map(view) });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  const bad = invalid(b, false);
  if (bad) return res.status(400).json({ error: bad });
  // Nur öffentliche http(s)-Ziele; die aufgelöste IP prüft die Zustellung erneut.
  const urlError = netGuard.checkUrl(b.url);
  if (urlError) return res.status(400).json({ error: urlError });
  const secret = b.secret || crypto.randomBytes(24).toString('hex');
  const info = await db.run(
    'INSERT INTO webhooks (company_id, url, event, secret, active) VALUES (?,?,?,?,?)',
    req.company.id,
    b.url,
    b.event || '*',
    sealText(secret),
    b.active !== false
  );
  const row = await db.get('SELECT * FROM webhooks WHERE id=?', info.lastInsertRowid);
  res.status(201).json({ data: { ...view(row), secret }, message: 'Secret wird nur einmal angezeigt – bitte jetzt kopieren.' });
});

router.put('/:id', async (req, res) => {
  const w = await db.get('SELECT * FROM webhooks WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!w) return res.status(404).json({ error: 'Webhook nicht gefunden' });
  const b = req.body || {};
  const bad = invalid(b, true);
  if (bad) return res.status(400).json({ error: bad });
  if (b.url !== undefined) {
    const urlError = netGuard.checkUrl(b.url);
    if (urlError) return res.status(400).json({ error: urlError });
  }
  const cols = ['url', 'event', 'secret', 'active'].filter((k) => b[k] !== undefined);
  const val = (c) => (c === 'secret' ? sealText(b.secret) : b[c]);
  if (cols.length) await db.run(`UPDATE webhooks SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map(val), w.id);
  res.json({ data: view(await db.get('SELECT * FROM webhooks WHERE id=?', w.id)) });
});

router.delete('/:id', async (req, res) => {
  const w = await db.get('SELECT * FROM webhooks WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!w) return res.status(404).json({ error: 'Webhook nicht gefunden' });
  await db.run('DELETE FROM webhooks WHERE id=?', w.id);
  res.json({ ok: true });
});

router.get('/:id/deliveries', async (req, res) => {
  const w = await db.get('SELECT * FROM webhooks WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!w) return res.status(404).json({ error: 'Webhook nicht gefunden' });
  res.json({ data: await db.all('SELECT * FROM webhook_deliveries WHERE webhook_id=? ORDER BY id DESC LIMIT 50', w.id) });
});

module.exports = router;
