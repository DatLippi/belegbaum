'use strict';

/**
 * Maintenance mode (e.g. during a restore): the API answers with 503,
 * only `/api/health` and `/api/metrics` stay reachable. Running requests are counted, so that an
 * exclusive operation can wait until the application is quiet. The state applies –
 * like rate limits – per process.
 */

const state = { active: false, reason: '', since: null, inflight: 0 };

function enter(reason = 'maintenance') {
  state.active = true;
  state.reason = reason;
  state.since = new Date().toISOString();
}

function leave() {
  state.active = false;
  state.reason = '';
  state.since = null;
}

function active() {
  return state.active;
}

function status() {
  return { active: state.active, reason: state.reason, since: state.since, inflight: state.inflight };
}

/** Waits until at most `exclude` requests are running (the calling one counts). */
async function waitForIdle({ exclude = 1, timeoutMs = 10000, pollMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (state.inflight > exclude) {
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return true;
}

/** Middleware for the `/api` prefix (paths are relative to the mount point). */
function middleware() {
  return (req, res, next) => {
    if (state.active && req.path !== '/health' && req.path !== '/metrics') {
      res.setHeader('Retry-After', '30');
      if (req.path === '/ready') return res.status(503).json({ status: 'maintenance', db: 'unknown' });
      return res.status(503).json({
        error: 'Wartungsmodus: Eine Wiederherstellung läuft. Bitte in Kürze erneut versuchen.',
        maintenance: true,
      });
    }
    state.inflight += 1;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      state.inflight -= 1;
    };
    res.on('finish', finish);
    res.on('close', finish);
    next();
  };
}

module.exports = { enter, leave, active, status, waitForIdle, middleware };
