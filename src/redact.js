'use strict';

/**
 * Ausgabe-Sichten auf Firmen und Kunden.
 * Zugangsdaten (SMTP, Zahlungsanbieter, Portal-Passwort-Hashes) verlassen den Server nie – weder
 * an angemeldete Benutzer (auch nicht an viewer/API-Tokens) noch über öffentliche Beleglinks.
 */

const SECRET_FIELDS = ['smtp_pass', 'stripe_secret', 'stripe_webhook_secret'];

/** Firma für angemeldete Benutzer: alles außer Secrets, dafür `<feld>_set`-Flags. */
/** Interna der Verwaltung (Mailserver, DATEV-Konten, Sperrbegründung) – nur für Benutzer mit Verwaltungsrecht. */
const ADMIN_ONLY_FIELDS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_secure', 'lock_note', 'lock_reason', 'datev_consultant_number', 'datev_client_number'];

/** Firma für Benutzer ohne Verwaltungsrecht: ohne Secrets und Verwaltungsinterna. */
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

/** Firmenfelder, die auf öffentlichen Beleglinks sichtbar sein dürfen (stehen ohnehin auf dem Beleg). */
const PUBLIC_COMPANY_FIELDS = [
  'name', 'address1', 'address2', 'postal_code', 'city', 'state', 'country', 'email', 'phone',
  'website', 'vat_number', 'currency', 'locale', 'logo', 'brand_color', 'bank_details', 'invoice_footer',
];
const PUBLIC_CLIENT_FIELDS = [
  'name', 'contact_name', 'email', 'address1', 'address2', 'postal_code', 'city', 'state', 'country', 'vat_number',
];

/** Firma für anonyme Zugriffe (öffentliche Links): nur die Whitelist. */
const publicCompany = (company) => pick(company, PUBLIC_COMPANY_FIELDS);

/** Kunde für anonyme Zugriffe (öffentliche Links): nur die Whitelist. */
const publicClient = (client) => pick(client, PUBLIC_CLIENT_FIELDS);

/** Interne Belegspalten (Mandant, Verknüpfungen, Zusatzfelder) – nicht über öffentliche Links/Portal ausliefern. */
const INTERNAL_DOC_FIELDS = [
  'company_id', 'client_id', 'custom', 'credit_for_invoice_id', 'deposit_quote_id', 'deposit_applied_to',
  'converted_invoice_id', 'exchange_rate', 'public_token',
];
const INTERNAL_ITEM_FIELDS = ['invoice_id', 'quote_id', 'product_id', 'deposit_invoice_id'];

/** Beleg (Rechnung/Angebot) für Kunden: ohne interne Spalten, Positionen (`items`) ebenso. */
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

/** Geheime Kundenspalten (Portal-Passwort-Hash, verschlüsseltes 2FA-Secret) – nie ausliefern. */
const CLIENT_SECRET_FIELDS = ['portal_password_hash', 'portal_totp_secret'];

/**
 * Kunde für angemeldete Benutzer: ohne Portal-Secrets, dafür `portal_password_set`
 * (2FA-Status steht weiterhin in `portal_totp_enabled`).
 */
function clientWithoutSecrets(client) {
  if (!client) return client;
  const out = { ...client, portal_password_set: !!client.portal_password_hash };
  for (const f of CLIENT_SECRET_FIELDS) delete out[f];
  return out;
}

module.exports = { customerDocument, customerItem, companyForMember, SECRET_FIELDS, CLIENT_SECRET_FIELDS, withoutSecrets, publicCompany, publicClient, clientWithoutSecrets };
