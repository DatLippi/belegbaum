'use strict';

const crypto = require('crypto');
const { openText } = require('./secretBox');
const http = require('http');
const https = require('https');
const net = require('net');
const db = require('./db');
const netGuard = require('./netGuard');

const TIMEOUT_MS = 8000;

/**
 * POST an eine Webhook-URL – nur an öffentliche (bzw. per Env freigegebene) Adressen, ohne Weiterleitungen
 * zu folgen. Die Verbindung geht an die von `netGuard.lookup` geprüfte IP.
 * @returns {Promise<number>} HTTP-Status der Antwort
 */
function postJson(target, body, headers) {
  return new Promise((resolve, reject) => {
    // Offline-Sperre vor jedem Versand: IP-Literale laufen nicht über `netGuard.lookup`, das sonst sperrt
    try {
      require('./offline').assertOnline();
    } catch (e) {
      return reject(e);
    }
    const url = new URL(target);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    // IP-Literale löst Node nicht über `lookup` auf – deshalb hier direkt prüfen
    if (net.isIP(host) && !netGuard.isAllowed(host, host)) {
      return reject(new Error(`Ziel ${host} verweist auf eine interne Adresse und ist gesperrt.`));
    }
    const mod = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
    if (!mod) return reject(new Error('Nur http(s)-Ziele sind erlaubt.'));
    const req = mod.request(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
        lookup: netGuard.lookup,
        timeout: TIMEOUT_MS,
      },
      (res) => {
        res.resume(); // Antwort verwerfen, nur der Status zählt
        resolve(res.statusCode);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', reject);
    req.end(body);
  });
}

/** Sendet ein Event an alle aktiven Webhooks der Firma (fire-and-forget). */
async function dispatch(companyId, event, payload) {
  let hooks;
  try {
    hooks = await db.all(
      `SELECT * FROM webhooks WHERE company_id=? AND active=true AND (event='*' OR event=?)`,
      companyId,
      event
    );
  } catch (_) {
    return;
  }
  // Zugangs-Token öffentlicher Beleglinks nicht an Dritte geben (wer sie kennt, sieht/bezahlt den Beleg)
  const data = payload && typeof payload === 'object' ? { ...payload, public_token: undefined } : payload;
  // Höchstens 20 Webhooks je Ereignis und parallel zugestellt (ein langsames Ziel hält die anderen nicht auf)
  await Promise.all(hooks.slice(0, 20).map((hook) => deliver(hook, event, data)));
}

async function deliver(hook, event, data) {
  const body = JSON.stringify({ event, data, timestamp: new Date().toISOString() });
  let status = null;
  let error = '';
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Belegbaum-Event': event };
    const secret = openText(hook.secret);
    if (secret) {
      headers['X-Belegbaum-Signature'] = crypto.createHmac('sha256', secret).update(body).digest('hex');
    }
    status = await postJson(hook.url, body, headers);
  } catch (e) {
    error = e.message;
  }
  try {
    await db.run(
      `INSERT INTO webhook_deliveries (webhook_id, event, payload, status, error) VALUES (?,?,?,?,?)`,
      hook.id,
      event,
      body.slice(0, 4000),
      status,
      error
    );
  } catch (_) {
    /* Protokollierung darf den Ablauf nicht stören */
  }
}

module.exports = { dispatch, postJson };
