'use strict';

/** The real server on a free port, in a process of its own, against the database of `testDb` (load that one first). */
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');

/** The server as a process of its own, for tests with a browser: with the globals of jsdom around it, PDFKit would look for its files on the web. */
async function startServer() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = /** @type {net.AddressInfo} */ (probe.address());
  await new Promise((resolve) => probe.close(resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-server-'));
  let log = '';
  const child = spawn(process.execPath, [path.join(__dirname, '../../src/server.js')], {
    env: {
      ...process.env, PORT: String(port), NODE_ENV: 'test', BELEGBAUM_SCHEDULER: '0', BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1', BELEGBAUM_ADMIN_EMAILS: '',
      BELEGBAUM_BACKUP_DIR: path.join(dir, 'backups'), BELEGBAUM_UPLOAD_DIR: path.join(dir, 'uploads'),
    },
  });
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { log = (log + d).slice(-4000); });
  const base = `http://127.0.0.1:${port}`;
  for (const end = Date.now() + 15000; ; ) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
    if (child.exitCode !== null || Date.now() > end) throw new Error(`The server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    base,
    async close() {
      const gone = once(child, 'exit');
      child.kill();
      await gone;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { startServer };
