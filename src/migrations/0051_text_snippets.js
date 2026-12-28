'use strict';

/**
 * Text snippets of a company for documents and mails, and an explicit default among several mail templates of the same
 * kind. Until now the oldest template of a kind was always used; it becomes the default, so nothing changes for existing
 * companies. Without a default the built-in text applies.
 */
module.exports = {
  id: '0051_text_snippets',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS text_snippets (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        body TEXT NOT NULL,
        field TEXT NOT NULL DEFAULT '' CHECK (field IN ('', 'notes', 'terms', 'footer', 'mail')),
        created_at TIMESTAMP NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_text_snippets_company ON text_snippets (company_id);

      ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;
      UPDATE email_templates SET is_default=true WHERE id IN (SELECT MIN(id) FROM email_templates GROUP BY company_id, kind);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_email_templates_default ON email_templates (company_id, kind) WHERE is_default;
    `);
  },
};
