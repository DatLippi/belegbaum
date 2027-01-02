/**
 * Checks a fresh installation from the outside: first account, client, invoice, PDF, backup, chain.
 * CI runs it against an empty system (.github/workflows/install.yml) and against the image before it is published
 * (.github/workflows/image.yml). It creates an account, so never run it against an instance in use.
 *
 * Usage: node scripts/install-check.mjs first <url> [setup-code]   on an empty instance; prints the sign-in as JSON
 *        node scripts/install-check.mjs again <url> <json>         after a restart: the data is still there
 *        node scripts/install-check.mjs restored <url> <json>      on a new server: as `again`, without the app's own backups
 *        node scripts/install-check.mjs mail <url> <json> <server>        sends the invoice over this mail server (port 25)
 *        node scripts/install-check.mjs blocked <url> <json> <host>…      each of these mail servers is refused as internal
 *        node scripts/install-check.mjs offline <url> <json>              sending is refused because the instance is offline
 */
const [mode, base, extra = '', ...hosts] = process.argv.slice(2);
const MAIL_MODES = ['mail', 'blocked', 'offline'];
if (!['first', 'again', 'restored', ...MAIL_MODES].includes(mode) || !base || (['mail', 'blocked'].includes(mode) && !hosts.length)) {
  console.error('Usage: install-check.mjs first <url> [setup-code] | again|restored|offline <url> <json> | mail|blocked <url> <json> <host>…');
  process.exit(2);
}
const api = `${base.replace(/\/+$/, '')}/api`;
let token = '';
const ATTACHMENT = 'Signed contract';

/** Request with the expected status; anything else ends the check with the answer of the server. */
async function call(method, path, { body, form, status = 200, raw = false } = {}) {
  const res = await fetch(api + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (res.status !== status) throw new Error(`${method} ${path}: expected ${status}, got ${res.status} ${bytes.toString('utf8').slice(0, 300)}`);
  return raw ? bytes : JSON.parse(bytes.toString('utf8'));
}

/** Waits until the server answers and the database is reachable. */
async function ready(seconds = 90) {
  for (let i = 0; i < seconds; i++) {
    const ok = await fetch(`${api}/ready`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${base} is not ready after ${seconds} s`);
}

const done = (text) => console.error(`  ok  ${text}`);

async function pdfAndChain(invoiceId) {
  const pdf = await call('GET', `/invoices/${invoiceId}/pdf`, { raw: true });
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('The invoice is not a PDF');
  done('invoice PDF');
  const chain = (await call('GET', '/audit/verify?deep=1')).data;
  if (!chain.ok) throw new Error(`The chain has a finding: ${JSON.stringify(chain).slice(0, 300)}`);
  done('hash chain and archive');
}

/** Sends the invoice over the given mail server and returns the answer. */
async function sendInvoice(invoice, server, status = 200) {
  await call('PUT', '/email/settings', { body: { mail_from: 'owner@example.org', smtp_host: server, smtp_port: 25 } });
  return call('POST', `/invoices/${invoice}/email`, { body: { to: 'client@example.org' }, status });
}

async function checkMail({ email, password, invoice }) {
  token = (await call('POST', '/auth/login', { body: { email, password } })).token;
  if (mode === 'offline') {
    const answer = await sendInvoice(invoice, 'mail.example.org', 503);
    if (!answer.offline) throw new Error(`Refused, but not because of offline mode: ${JSON.stringify(answer)}`);
    return done('no mail from an offline instance');
  }
  for (const host of hosts) {
    const { status, cause, error } = await sendInvoice(invoice, host);
    const expected = mode === 'mail' ? status === 'sent' : status === 'failed' && cause === 'blocked';
    if (!expected) throw new Error(`Mail server ${host}: ${status} ${cause} ${error}`);
    done(mode === 'mail' ? `invoice sent over ${host}` : `${host} is refused`);
  }
}

await ready();
done('server and database');
if (mode === 'first') {
  const email = 'owner@example.org';
  const password = `Install-${crypto.randomUUID()}`;
  const account = { email, password, name: 'Owner', company_name: 'Example GmbH', ...(extra ? { setup_code: extra } : {}) };
  if (extra) await call('POST', '/auth/register', { body: { ...account, setup_code: 'wrong' }, status: 403 });
  token = (await call('POST', '/auth/register', { body: account })).token;
  done('first account');
  const client = (await call('POST', '/clients', { body: { name: 'Client GmbH' }, status: 201 })).data;
  const invoice = (await call('POST', '/invoices', {
    body: { client_id: client.id, status: 'sent', items: [{ description: 'Consulting', quantity: 1, unit_price: 100, tax_rate: 19 }] },
    status: 201,
  })).data;
  if (Number(invoice.total) !== 119) throw new Error(`Invoice total ${invoice.total} instead of 119`);
  done('client and invoice');
  await pdfAndChain(invoice.id);
  const form = new FormData();
  form.set('entity', 'client');
  form.set('entity_id', String(client.id));
  form.set('file', new Blob([ATTACHMENT], { type: 'text/plain' }), 'contract.txt');
  const attachment = (await call('POST', '/attachments', { form, status: 201 })).data;
  done('attachment');
  // Needs pg_dump in the image that matches the database, and a data folder the application may write to
  await call('POST', '/backups', { body: {}, status: 201 });
  if (!(await call('GET', '/backups')).data.length) throw new Error('The backup is not in the list');
  done('backup by the instance admin');
  console.log(JSON.stringify({ email, password, invoice: invoice.id, attachment: attachment.id }));
} else if (MAIL_MODES.includes(mode)) {
  await checkMail(JSON.parse(extra));
} else {
  const { email, password, invoice, attachment } = JSON.parse(extra);
  token = (await call('POST', '/auth/login', { body: { email, password } })).token;
  done('sign-in with the account from before');
  await pdfAndChain(invoice);
  const file = await call('GET', `/attachments/${attachment}/download`, { raw: true });
  if (file.toString('utf8') !== ATTACHMENT) throw new Error('The attachment has changed');
  done('attachment still there');
  if (mode === 'again') {
    if (!(await call('GET', '/backups')).data.length) throw new Error('The backup is gone');
    done('backup still there');
  }
}
