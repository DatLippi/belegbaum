'use strict';

/**
 * Aufgaben-Board (Kanban): Reihenfolge der Aufgaben innerhalb einer Spalte (Status) je Projekt.
 * `sort_order` wird nur über `PUT /api/tasks/reorder` und beim Anlegen (ans Spaltenende) gesetzt.
 * Bestehende Aufgaben behalten ihre bisherige Reihenfolge (nach id) je Projekt und Status.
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
