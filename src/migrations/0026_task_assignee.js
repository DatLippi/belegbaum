'use strict';

/** Assign tasks to a team member (NULL = not assigned); the filter "my tasks" uses the index. */
module.exports = {
  id: '0026_task_assignee',
  async up(exec) {
    await exec(`
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(company_id, assigned_user_id);
    `);
  },
};
