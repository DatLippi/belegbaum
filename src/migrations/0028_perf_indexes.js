'use strict';

/**
 * Indexes from the load test (scripts/loadtest.mjs, scripts/perf-seed.js): lists and totals per company/project, and
 * foreign keys that Postgres checks when the parent record is deleted (without an index: a scan of the whole table).
 * Without CONCURRENTLY (the migration runs in a transaction) – with very large databases briefly locked for writing.
 */
module.exports = {
  id: '0028_perf_indexes',
  async up(exec) {
    await exec(`
      CREATE INDEX IF NOT EXISTS idx_time_entries_company_date ON time_entries (company_id, entry_date DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_time_entries_project ON time_entries (project_id);
      CREATE INDEX IF NOT EXISTS idx_time_entries_task ON time_entries (task_id) WHERE task_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_time_entries_invoiced ON time_entries (invoiced_invoice_id) WHERE invoiced_invoice_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_items_deposit_invoice ON invoice_items (deposit_invoice_id) WHERE deposit_invoice_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_quote_items_quote ON quote_items (quote_id);
      CREATE INDEX IF NOT EXISTS idx_quotes_client ON quotes (client_id);
      CREATE INDEX IF NOT EXISTS idx_payments_client ON payments (client_id);
      CREATE INDEX IF NOT EXISTS idx_expenses_client ON expenses (client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_projects_company ON projects (company_id);
      CREATE INDEX IF NOT EXISTS idx_projects_client ON projects (client_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks (project_id);
      CREATE INDEX IF NOT EXISTS idx_invoice_reminders_invoice ON invoice_reminders (invoice_id);
      CREATE INDEX IF NOT EXISTS idx_email_log_entity ON email_log (company_id, entity, entity_id);
      CREATE INDEX IF NOT EXISTS idx_recurring_invoice_items_parent ON recurring_invoice_items (recurring_invoice_id);
      CREATE INDEX IF NOT EXISTS idx_recurring_quote_items_parent ON recurring_quote_items (recurring_quote_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_order_items_parent ON purchase_order_items (purchase_order_id);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries (webhook_id);
      CREATE INDEX IF NOT EXISTS idx_vendors_company ON vendors (company_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_orders_company ON purchase_orders (company_id);
      CREATE INDEX IF NOT EXISTS idx_recurring_invoices_company ON recurring_invoices (company_id);
      CREATE INDEX IF NOT EXISTS idx_recurring_expenses_company ON recurring_expenses (company_id);
      CREATE INDEX IF NOT EXISTS idx_bank_transactions_company ON bank_transactions (company_id);
      CREATE INDEX IF NOT EXISTS idx_attachments_company ON attachments (company_id);
    `);
  },
};
