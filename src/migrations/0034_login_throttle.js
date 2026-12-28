'use strict';

/**
 * Permanent login locks: failed attempts and locks survive restarts and crash loops and apply to
 * all instances. Keys only as SHA-256 (email hash + IP, or account), no addresses in plain text.
 */
module.exports = {
  id: '0034_login_throttle',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS login_throttle (
        key_hash TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS login_throttle_last_seen ON login_throttle (last_seen);
    `);
  },
};
