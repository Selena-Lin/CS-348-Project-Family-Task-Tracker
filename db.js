const Database = require('better-sqlite3');
const path = require('path');

// Run `python python/setup_db.py` first to create the file.
const dbPath = process.env.DB_PATH || path.join(__dirname, 'family_tracker.db');
const db = new Database(dbPath, { fileMustExist: true });

db.pragma('foreign_keys = ON');   // SQLite leaves FK enforcement off unless asked, per connection
db.pragma('journal_mode = WAL');  // readers see a snapshot and don't block the single writer
db.pragma('busy_timeout = 5000'); // wait up to 5s for the write lock instead of failing with SQLITE_BUSY

// Mark a task done (SQLite has no stored procedures, so this lives in app code).
// The status <> 'done' guard makes it safe if two people click Complete at once:
// only one UPDATE changes a row. Returns true if the task was changed.
const completeStmt = db.prepare(`UPDATE tasks SET status = 'done', completed_at = datetime('now'),
                                        version = version + 1
                                 WHERE task_id = ? AND status <> 'done'`);
db.completeTask = (taskId) => completeStmt.run(taskId).changes === 1;

module.exports = db;