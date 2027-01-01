'use strict';

/**
 * Points of the review after an update (`src/updateReview.js`) that a company has ticked off. Its time of installation is also the limit
 * for errors fixed in version 0.14.0. No existing data is changed.
 */
module.exports = {
  id: '0066_update_review',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS update_review_done (
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        check_id TEXT NOT NULL,
        done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        done_at TIMESTAMP NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, check_id)
      );
    `);
  },
};
