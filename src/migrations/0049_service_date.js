'use strict';

/**
 * Date of supply (§ 14 (4) no. 6 UStG): `service_from`/`service_to` of an invoice (equal = a single day, NULL = not
 * stated) and the rule for recurring templates (`service_period`, see src/serviceDate.js; `last_run_date` closes its periods without gaps).
 *
 * `service_date_legacy` marks invoices issued before these fields existed. Their e-invoice stays as it was: for
 * intra-Community supplies it named the invoice date as the delivery date. The column default marks the existing rows
 * without touching them; drafts are not issued yet and get the new behaviour.
 */
module.exports = {
  id: '0049_service_date',
  async up(exec) {
    await exec(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS service_from DATE;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS service_to DATE;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS service_date_legacy BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE invoices ALTER COLUMN service_date_legacy SET DEFAULT false;
      UPDATE invoices SET service_date_legacy=false WHERE status='draft';
      ALTER TABLE recurring_invoices ADD COLUMN IF NOT EXISTS service_period TEXT NOT NULL DEFAULT '';
      ALTER TABLE recurring_invoices ADD COLUMN IF NOT EXISTS last_run_date DATE;
    `);
  },
};
