'use strict';

/**
 * Email open tracking (optional, off by default – GDPR).
 *
 * - `companies.track_email_opens`: switch per company (default: off).
 * - `email_log.tracking_token`: unguessable random token for the tracking pixel (only with tracking active).
 * - `email_log.opened_at` / `open_count`: first opening and number of pixel requests (only an indication,
 *   mail proxies can fake or prevent openings).
 */
module.exports = {
  id: '0010_email_tracking',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS track_email_opens BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS tracking_token TEXT;
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS opened_at TIMESTAMP;
      ALTER TABLE email_log ADD COLUMN IF NOT EXISTS open_count INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_email_log_tracking_token
        ON email_log (tracking_token) WHERE tracking_token IS NOT NULL;
    `);
  },
};
