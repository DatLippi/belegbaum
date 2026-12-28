'use strict';

/**
 * Creates an account with its own company – for instances with registration closed (BELEGBAUM_REGISTRATION=closed).
 * Without a password argument a random password is generated and printed once; the person changes it after the
 * first sign-in under "Profile".
 *
 *   node scripts/create-account.js <email> [name] [password]
 *
 * In Docker operation: `deploy/belegbaum-host account <instance> <email> [name]`.
 */
const crypto = require('crypto');
const db = require('../src/db');
const { register } = require('../src/auth');
const { normalizeEmail } = require('../src/utils');

async function main() {
  const email = normalizeEmail(process.argv[2] || '');
  const name = process.argv[3] || '';
  const password = process.argv[4] || crypto.randomBytes(15).toString('base64url');
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    console.error('Usage: node scripts/create-account.js <email> [name] [password]');
    return 2;
  }
  await db.init();
  await register(email, password, name);
  console.log(`Account created: ${email}`);
  if (!process.argv[4]) console.log(`Password:        ${password}`);
  return 0;
}

main()
  .then(async (code) => {
    await db.pool.end();
    process.exit(code);
  })
  .catch(async (e) => {
    console.error('Account could not be created:', e.message);
    await db.pool.end().catch(() => {});
    process.exit(1);
  });
