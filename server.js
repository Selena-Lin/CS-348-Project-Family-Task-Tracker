const express = require('express');
const path = require('path');
const db = require('./db');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- helpers ----------
const nz = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
const num = (v) => (nz(v) === null ? null : Number(v));
const toIntArray = (v) =>
  [...new Set((v === undefined ? [] : [].concat(v)).map(Number).filter(Number.isInteger))];
const toId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);

// Dropdown / checkbox data always comes from the database (never hard-coded)
function lookups() {
  return {
    categories: db.prepare('SELECT category_id, name FROM categories ORDER BY name').all(),
    members: db.prepare('SELECT member_id, name FROM family_members ORDER BY name').all(),
  };
}

// Server-side validation (the DB CHECK / NOT NULL / FK constraints are the second layer)
function validTask(b) {
  const minutes = nz(b.estimated_minutes);
  return (
    nz(b.title) !== null &&
    Number.isInteger(Number(b.category_id)) &&
    /^\d{4}-\d{2}-\d{2}$/.test(b.due_date ?? '') &&
    (nz(b.due_time) === null || /^\d{2}:\d{2}$/.test(b.due_time)) &&
    [1, 2, 3].includes(Number(b.priority)) &&
    ['open', 'in_progress', 'done'].includes(b.status) &&
    (minutes === null || (Number.isInteger(Number(minutes)) && Number(minutes) > 0))
  );
}

// Task fields from a submitted form, as named parameters
function taskFields(b) {
  return {
    title: String(b.title).trim(), description: nz(b.description), category_id: Number(b.category_id),
    due_date: b.due_date, due_time: nz(b.due_time), priority: Number(b.priority), status: b.status,
    estimated_minutes: num(b.estimated_minutes), location: nz(b.location),
  };
}

// Thrown when the task changed (or vanished) since the edit form was loaded
class ConflictError extends Error {}

const insertAssignee = db.prepare('INSERT INTO task_assignees (task_id, member_id) VALUES (?, ?)');

// ---------- REQUIREMENT 1: create / read / update / delete tasks ----------
app.get('/', (req, res) => res.redirect('/tasks'));

// READ: every task with its assignees (the task_details view does the joins)
app.get('/tasks', (req, res) => {
  const tasks = db.prepare(`
    SELECT task_id, title, category, priority, status, due_date, due_time, assignees
    FROM task_details ORDER BY due_date DESC, task_id DESC`).all();
  res.render('tasks', { tasks });
});

app.get('/tasks/new', (req, res) => {
  res.render('task_form', { ...lookups(), task: null, selected: [], action: '/tasks', heading: 'New task' });
});

// CREATE: task row + assignee rows in ONE transaction (auto-rollback if anything throws).
// Called with .immediate() so the write lock is taken at BEGIN.
const createTask = db.transaction((fields, assignees) => {
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO tasks (title, description, category_id, due_date, due_time, priority,
                       status, estimated_minutes, location, completed_at)
    VALUES (@title, @description, @category_id, @due_date, @due_time, @priority,
            @status, @estimated_minutes, @location,
            CASE WHEN @status = 'done' THEN datetime('now') END)`).run(fields);
  assignees.forEach((m) => insertAssignee.run(lastInsertRowid, m));
});

app.post('/tasks', (req, res) => {
  if (!validTask(req.body)) return res.status(400).send('Invalid input');
  createTask.immediate(taskFields(req.body), toIntArray(req.body.assignees));
  res.redirect('/tasks');
});

app.get('/tasks/:id/edit', (req, res) => {
  const id = toId(req.params.id);
  const task = id === null ? undefined : db.prepare(`
    SELECT task_id, title, description, category_id, due_date, due_time, priority, status,
           estimated_minutes, location, version
    FROM tasks WHERE task_id = ?`).get(id);
  if (!task) return res.status(404).send('Task not found');
  const selected = db.prepare('SELECT member_id FROM task_assignees WHERE task_id = ?')
    .all(id).map((r) => r.member_id);
  res.render('task_form', {
    ...lookups(), task, selected, action: `/tasks/${id}/edit`, heading: 'Edit task',
  });
});

// UPDATE: task row, then replace its assignee rows, in ONE transaction (.immediate(), see above).
// Optimistic locking: the UPDATE only matches if the version is the one the form was loaded with.
// If someone else saved first, 0 rows change, we throw, and the transaction rolls back.
const updateTask = db.transaction((id, version, fields, assignees) => {
  const { changes } = db.prepare(`
    UPDATE tasks
    SET title = @title, description = @description, category_id = @category_id,
        due_date = @due_date, due_time = @due_time, priority = @priority, status = @status,
        estimated_minutes = @estimated_minutes, location = @location,
        completed_at = CASE WHEN @status = 'done' THEN COALESCE(completed_at, datetime('now')) END,
        version = version + 1
    WHERE task_id = @id AND version = @version`).run({ ...fields, id, version });
  if (changes === 0) throw new ConflictError();
  db.prepare('DELETE FROM task_assignees WHERE task_id = ?').run(id);
  assignees.forEach((m) => insertAssignee.run(id, m));
});

app.post('/tasks/:id/edit', (req, res) => {
  const id = toId(req.params.id);
  const version = toId(req.body.version);
  if (id === null || version === null || !validTask(req.body)) return res.status(400).send('Invalid input');
  try {
    updateTask.immediate(id, version, taskFields(req.body), toIntArray(req.body.assignees));
    res.redirect('/tasks');
  } catch (e) {
    if (e instanceof ConflictError) {
      return res.status(409).send(
        `This task was changed or deleted by someone else while you were editing. ` +
        `<a href="/tasks/${id}/edit">Reload it</a> and try again, or go back to <a href="/tasks">the list</a>.`);
    }
    throw e;
  }
});

// DELETE: assignee rows are removed by ON DELETE CASCADE
app.post('/tasks/:id/delete', (req, res) => {
  const id = toId(req.params.id);
  if (id === null) return res.status(400).send('Invalid input');
  db.prepare('DELETE FROM tasks WHERE task_id = ?').run(id);
  res.redirect('/tasks');
});

app.post('/tasks/:id/complete', (req, res) => {
  const id = toId(req.params.id);
  if (id === null) return res.status(400).send('Invalid input');
  db.completeTask(id);
  res.redirect('/tasks');
});


// ---------- REQUIREMENT 2: filterable report with statistics ----------
// The WHERE clause is built only from the filters the user actually supplied.
// The SQL text added for each filter is a fixed string chosen by this code; user values
// only ever travel as bound parameters. Unlike "(@x IS NULL OR col = @x)", this lets
// SQLite use the indexes on due_date, category_id, status and task_assignees.
function buildReportFilter(f) {
  const conds = [];
  const params = {};
  if (f.from) { conds.push('d.due_date >= @date_from'); params.date_from = f.from; }
  if (f.to) { conds.push('d.due_date <= @date_to'); params.date_to = f.to; }
  if (toId(f.category) !== null) { conds.push('d.category_id = @category'); params.category = Number(f.category); }
  if (f.status) { conds.push('d.status = @status'); params.status = f.status; }
  if (toId(f.member) !== null) {
    // IN (...) lets the planner start from idx_assignees_member; a correlated EXISTS does not
    conds.push('d.task_id IN (SELECT x.task_id FROM task_assignees x WHERE x.member_id = @member)');
    params.member = Number(f.member);
  }
  return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
}

// All three report queries run in ONE read transaction, so the table, the statistics and the
// per-category breakdown come from the same snapshot even if someone edits a task meanwhile.
const runReport = db.transaction((where, params) => ({
  rows: db.prepare(`
    SELECT d.task_id, d.title, d.category, d.priority, d.status, d.due_date,
           d.estimated_minutes, d.assignees
    FROM task_details d ${where}
    ORDER BY d.due_date, d.priority`).all(params),

  stats: db.prepare(`
    SELECT COUNT(*)                                             AS total,
           COALESCE(SUM(d.status = 'done'), 0)                  AS done,
           ROUND(100.0 * SUM(d.status = 'done') / NULLIF(COUNT(*), 0), 1) AS completion_rate,
           ROUND(AVG(d.estimated_minutes), 1)                   AS avg_minutes,
           ROUND(AVG(julianday(date(d.completed_at)) - julianday(d.due_date)), 1) AS avg_days_vs_due
    FROM task_details d ${where}`).get(params),

  byCategory: db.prepare(`
    SELECT d.category, COUNT(*) AS total, SUM(d.status = 'done') AS done,
           SUM(COALESCE(d.estimated_minutes, 0)) AS total_minutes
    FROM task_details d ${where}
    GROUP BY d.category ORDER BY total DESC`).all(params),
}));

app.get('/report', (req, res) => {
  const filters = {
    from: nz(req.query.from), to: nz(req.query.to), category: nz(req.query.category),
    member: nz(req.query.member), status: nz(req.query.status),
  };
  const submitted = Object.keys(req.query).length > 0;
  const data = { ...lookups(), filters, submitted, rows: [], stats: null, byCategory: [] };

  if (submitted) {
    const { where, params } = buildReportFilter(filters);
    Object.assign(data, runReport(where, params));
  }
  res.render('report', data);
});

// ---------- errors ----------
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Something went wrong. Please try again.'); // don't leak SQL/internal details
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Family Tracker running on http://localhost:${port}`));