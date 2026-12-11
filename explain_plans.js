// Demo script for the "Indexes" part of Stage 3.
// Usage: node explain_plans.js
// Works on a TEMPORARY COPY of family_tracker.db (your real data is never touched):
//   1. loads 50,000 extra tasks into the copy so index benefits are visible
//   2. prints EXPLAIN QUERY PLAN for each report/UI query WITH the indexes
//   3. drops the indexes in the copy and prints the plans again WITHOUT them
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');

const tmp = path.join(os.tmpdir(), `explain_copy_${process.pid}.db`);
let copy;

function main() {
copy.exec(`
  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50000)
  INSERT INTO tasks (title, category_id, due_date, priority, status, estimated_minutes, completed_at)
  SELECT 'Bulk ' || i,
         (SELECT min(category_id) FROM categories) + i % 6,
         date('2026-01-01', '+' || (i % 365) || ' days'),
         1 + i % 3,
         CASE i % 3 WHEN 0 THEN 'done' WHEN 1 THEN 'open' ELSE 'in_progress' END,
         15 + i % 90,
         CASE WHEN i % 3 = 0 THEN datetime('2026-01-01') END
  FROM n;
  INSERT INTO task_assignees (task_id, member_id)
  SELECT task_id, (SELECT min(member_id) FROM family_members) + task_id % 5
  FROM tasks WHERE title LIKE 'Bulk %';
  ANALYZE;
`);

const q = {
  'Task list  (/tasks): ORDER BY due_date DESC, task_id DESC':
    `SELECT task_id, title FROM tasks ORDER BY due_date DESC, task_id DESC LIMIT 50`,
  'Report: date range + category':
    `SELECT d.task_id FROM task_details d
     WHERE d.due_date >= '2026-03-01' AND d.due_date <= '2026-03-31' AND d.category_id = 2
     ORDER BY d.due_date, d.priority`,
  'Report: status + date range':
    `SELECT d.task_id FROM task_details d
     WHERE d.status = 'done' AND d.due_date >= '2026-03-01' AND d.due_date <= '2026-03-31'`,
  'Report: status only (e.g. all open tasks)':
    `SELECT d.task_id FROM task_details d WHERE d.status = 'open'`,
  'Report: member filter':
    `SELECT d.task_id FROM task_details d
     WHERE d.task_id IN (SELECT x.task_id FROM task_assignees x WHERE x.member_id = 3)`,
  'Report: category filter':
    `SELECT d.task_id FROM task_details d WHERE d.category_id = 4`,
  'Dropdown: categories ORDER BY name': `SELECT category_id, name FROM categories ORDER BY name`,
  'Checkboxes: members ORDER BY name': `SELECT member_id, name FROM family_members ORDER BY name`,
};

function show(label) {
  console.log(`\n================ ${label} ================`);
  for (const [name, sql] of Object.entries(q)) {
    console.log(`\n-- ${name}`);
    for (const r of copy.prepare('EXPLAIN QUERY PLAN ' + sql).all()) console.log('   ', r.detail);
  }
}

show('WITH INDEXES');

const dropped = copy
  .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'`).all();
dropped.forEach((i) => copy.exec(`DROP INDEX ${i.name}`));
copy.exec('ANALYZE');
show('WITHOUT INDEXES (dropped: ' + dropped.map((i) => i.name).join(', ') + ')');
}

// db.backup() copies the live database to a temp file (the original is untouched)
db.backup(tmp).then(() => {
  copy = new Database(tmp);
  copy.pragma('journal_mode = DELETE');
  copy.pragma('foreign_keys = ON');
  main();
  copy.close();
  fs.unlinkSync(tmp);
});