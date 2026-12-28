'use strict';

/**
 * Performance indexes for frequent filters/reports (list, period, status).
 * Idempotent – can be run again at any time.
 */
module.exports = {
  id: '0002_performance_indexes',
  async up(exec) {
    await exec(`
      CREATE INDEX IF NOT EXISTS idx_invoices_company_date ON invoices(company_id, invoice_date);
      CREATE INDEX IF NOT EXISTS idx_invoices_company_status ON invoices(company_id, status);
      CREATE INDEX IF NOT EXISTS idx_quotes_company_date ON quotes(company_id, quote_date);
      CREATE INDEX IF NOT EXISTS idx_payments_company_date ON payments(company_id, payment_date);
      CREATE INDEX IF NOT EXISTS idx_expenses_company_date ON expenses(company_id, expense_date);
      CREATE INDEX IF NOT EXISTS idx_activity_company_created ON activity_log(company_id, created_at);
    `);
  },
};
