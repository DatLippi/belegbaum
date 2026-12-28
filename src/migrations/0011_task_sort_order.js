'use strict';

/**
 * Task board (Kanban): order of the tasks within a column (status) per project.
 * `sort_order` is only set via `PUT /api/tasks/reorder` and on creation (at the end of the column).
 * Existing tasks keep their previous order (by id) per project and status.
 */
module.exports = {
  id: '0011_task_sort_order',
  async up(exec) {
    await exec(`
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
      UPDATE tasks t SET sort_order = r.rn
        FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id, status ORDER BY id) - 1 AS rn FROM tasks) r
        WHERE t.id = r.id AND t.sort_order = 0 AND r.rn > 0;
      CREATE INDEX IF NOT EXISTS idx_tasks_board ON tasks (company_id, project_id, status, sort_order);
    `);
  },
};
