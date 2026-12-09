'use strict';

/**
 * E-Mail-Öffnungs-Tracking (optional, standardmäßig aus – DSGVO).
 *
 * - `companies.track_email_opens`: Schalter je Firma (Standard: aus).
 * - `email_log.tracking_token`: unerratbarer Zufallstoken für das Zähl-Pixel (nur bei aktivem Tracking).
 * - `email_log.opened_at` / `open_count`: erste Öffnung und Anzahl der Pixel-Abrufe (nur ein Hinweis,
 *   Mail-Proxys können Öffnungen vortäuschen oder verhindern).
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
