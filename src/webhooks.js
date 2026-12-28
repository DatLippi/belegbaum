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
 * POST to a webhook URL – only to public addresses (or those released by env), without following
 * redirects. The connection goes to the IP checked by `netGuard.lookup`.
 * @returns {Promise<number>} HTTP status of the response
 */
function postJson(target, body, headers) {
  return new Promise((resolve, reject) => {
    // Offline block before every delivery: IP literals do not go through `netGuard.lookup`, which otherwise blocks
    try {
      require('./offline').assertOnline();
    } catch (e) {
      return reject(e);
    }
    const url = new URL(target);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    // Node does not resolve IP literals through `lookup` – so check them directly here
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
        res.resume(); // discard the response, only the status counts
        resolve(res.statusCode);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', reject);
    req.end(body);
  });
}

/** Sends an event to all active webhooks of the company (fire-and-forget). */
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
  // Do not give access tokens of public document links to third parties (whoever knows them sees/pays the document)
  const data = payload && typeof payload === 'object' ? { ...payload, public_token: undefined } : payload;
  // At most 20 webhooks per event, delivered in parallel (a slow target does not hold up the others)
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
    /* logging must not disturb the flow */
  }
}

module.exports = { dispatch, postJson };
