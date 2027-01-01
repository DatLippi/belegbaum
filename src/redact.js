'use strict';

/**
 * Output views of companies and clients.
 * Credentials (SMTP, payment providers, portal password hashes) never leave the server – neither
 * to signed-in users (not even viewers/API tokens) nor via public document links.
 */

const SECRET_FIELDS = ['smtp_pass', 'stripe_secret', 'stripe_webhook_secret'];

/** Company for signed-in users: everything except secrets, with `<field>_set` flags instead. */
/**
 * Internals of the administration (mail server, DATEV accounts, lock reason) – only for users with the administration
 * right.
 */
const ADMIN_ONLY_FIELDS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_secure', 'lock_note', 'lock_reason', 'datev_consultant_number', 'datev_client_number'];

/** Company for users without the administration right: without secrets and administration internals. */
function companyForMember(company) {
  const out = withoutSecrets(company);
  if (out) for (const f of ADMIN_ONLY_FIELDS) delete out[f];
  return out;
}

function withoutSecrets(company) {
  if (!company) return company;
  const out = { ...company };
  for (const f of SECRET_FIELDS) {
    out[`${f}_set`] = !!out[f];
    delete out[f];
  }
  return out;
}

const pick = (row, fields) => {
  if (!row) return row;
  const out = {};
  for (const f of fields) if (row[f] !== undefined) out[f] = row[f];
  return out;
};

/** Company fields that may be visible on public document links (they are on the document anyway). */
const PUBLIC_COMPANY_FIELDS = [
  'name', 'address1', 'address2', 'postal_code', 'city', 'state', 'country', 'email', 'phone',
  'website', 'vat_number', 'currency', 'locale', 'logo', 'brand_color', 'bank_details', 'invoice_footer',
];
const PUBLIC_CLIENT_FIELDS = [
  'name', 'contact_name', 'email', 'address1', 'address2', 'postal_code', 'city', 'state', 'country', 'vat_number',
];

/** Company for anonymous access (public links): only the whitelist. */
const publicCompany = (company) => pick(company, PUBLIC_COMPANY_FIELDS);

/** Client for anonymous access (public links): only the whitelist. */
const publicClient = (client) => pick(client, PUBLIC_CLIENT_FIELDS);

/** Internal document columns (tenant, links, custom fields) – do not deliver via public links/portal. */
const INTERNAL_DOC_FIELDS = [
  'company_id', 'client_id', 'custom', 'credit_for_invoice_id', 'cash_discount_exempt', 'deposit_quote_id', 'deposit_applied_to', 'legacy_since',
  'converted_invoice_id', 'exchange_rate', 'public_token',
];
const INTERNAL_ITEM_FIELDS = ['invoice_id', 'quote_id', 'product_id', 'deposit_invoice_id', 'discount_exempt'];

/** Document (invoice/quote) for clients: without internal columns, the items (`items`) likewise. */
function customerDocument(doc) {
  if (!doc) return doc;
  const out = { ...doc };
  for (const f of INTERNAL_DOC_FIELDS) delete out[f];
  if (Array.isArray(out.items)) out.items = out.items.map(customerItem);
  return out;
}
function customerItem(item) {
  const out = { ...item };
  for (const f of INTERNAL_ITEM_FIELDS) delete out[f];
  return out;
}

/** Secret client columns (portal password hash, encrypted 2FA secret) – never deliver. */
const CLIENT_SECRET_FIELDS = ['portal_password_hash', 'portal_totp_secret'];

/**
 * Client for signed-in users: without portal secrets, with `portal_password_set` instead
 * (the 2FA state is still in `portal_totp_enabled`).
 */
function clientWithoutSecrets(client) {
  if (!client) return client;
  const out = { ...client, portal_password_set: !!client.portal_password_hash };
  for (const f of CLIENT_SECRET_FIELDS) delete out[f];
  return out;
}

/** What a document or project shows of its client to members without the right for clients. */
const DOCUMENT_CLIENT_FIELDS = [
  'id', ...PUBLIC_CLIENT_FIELDS, 'phone', 'currency', 'tax_mode', 'typ', 'kundennummer', 'buyer_reference', 'updated_at',
];

/**
 * Document or archive version (`content`) for members without the right for clients: its client is reduced to what the document
 * needs. Notes, custom fields, source and portal state stay out.
 */
function withReducedClient(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const out = { ...doc };
  if (out.client && typeof out.client === 'object') out.client = pick(out.client, DOCUMENT_CLIENT_FIELDS);
  if (out.content && typeof out.content === 'object') out.content = withReducedClient(out.content);
  return out;
}

/** The same for an answer of the API: its `data`, and `current` of a conflict. */
function withoutClientRecord(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const out = { ...body };
  for (const key of ['data', 'current']) {
    if (out[key]) out[key] = Array.isArray(out[key]) ? out[key].map(withReducedClient) : withReducedClient(out[key]);
  }
  return out;
}

module.exports = { withReducedClient, withoutClientRecord, customerDocument, customerItem, companyForMember, SECRET_FIELDS, CLIENT_SECRET_FIELDS, withoutSecrets, publicCompany, publicClient, clientWithoutSecrets };
