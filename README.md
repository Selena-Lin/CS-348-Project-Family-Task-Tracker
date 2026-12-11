# Family Tracker (SQLite edition)

Track chores, shopping, appointments, homework, bills, and pet care for a family.

- **Node.js + Express + EJS**: web app (all SQL written with `better-sqlite3`)
- **Python (built-in `sqlite3`)**: schema/seed script (no pip packages needed)
- **SQLite**: one file, `family_tracker.db`

## Database

| Table | Purpose |
|---|---|
| `family_members(member_id PK, name, role, email)` | people |
| `categories(category_id PK, name, description)` | Chore, Shopping, Appointment... |
| `tasks(task_id PK, title, description, category_id FK, due_date, due_time, priority, status, estimated_minutes, location, created_at, completed_at)` | **main table** |
| `task_assignees(task_id FK, member_id FK, PK(task_id, member_id))` | many-to-many link |
| `task_details` (view) | task + category name + assignee names, used by the list and report |

## Run locally

```bash
python python/setup_db.py     # creates family_tracker.db with 30 sample tasks
npm install                   # needs Node 18+
npm start                     # http://localhost:8080
```

- **Requirement 1** (add/edit/delete tasks + assignees): `server.js`, section "REQUIREMENT 1"; views `tasks.ejs`, `task_form.ejs`
- **Requirement 2** (filter report + stats): `server.js`, section "REQUIREMENT 2"; view `report.ejs`
- **Dynamic dropdowns/checkboxes:** `lookups()` in `server.js` queries `categories` and `family_members`


## Stage 3 notes

**SQL injection.** All user values reach SQL as bound parameters (`?` / `@name`) in better-sqlite3 prepared
statements. The report's WHERE clause is assembled from fixed strings, one per filter the user supplied, so
user input never becomes SQL text. Server-side validation (`validTask`) rejects malformed input with a 400, and
the schema's CHECK / NOT NULL / FOREIGN KEY constraints are a second layer. EJS `<%= %>` escapes output (XSS).

**Indexes** (see `explain_plans.js` for EXPLAIN QUERY PLAN with and without each index)

| Index | Used by |
|---|---|
| `idx_tasks_due_date` | `/tasks` list (`ORDER BY due_date DESC, task_id DESC`, no sort step); report date-range filter |
| `idx_tasks_category_due (category_id, due_date)` | Report category filter, alone or with a date range |
| `idx_tasks_status_due (status, due_date)` | Report status filter, alone or with a date range |
| `idx_assignees_member` | Report member filter (`member_id IN (...)` drives the query); `ON DELETE CASCADE` of a member |
| `idx_members_name` | Assignee checkbox list (`ORDER BY name`), covering index |
| PK `(task_id, member_id)` | `assignees` subquery in the `task_details` view, per-task assignee lookup on the edit form |
| `categories.name` UNIQUE | Category dropdown (`ORDER BY name`), covering index |

**Transactions and isolation.** Create and update each run in one transaction (task row + assignee rows),
started with `.immediate()` so the write lock is taken up front. The report runs its three queries in one
read transaction so the table and statistics come from the same snapshot. SQLite transactions are
SERIALIZABLE. WAL mode lets readers proceed during a write and `busy_timeout` makes a second writer wait.
`completeTask` uses `WHERE status <> 'done'`, so two simultaneous clicks change the row only once.
Known limitation: two users editing the same task is last-write-wins (a version column would fix this).


**AI Usage**
- **Tools used:** Claude (Anthropic) chat assistant.
- **Tasks it assisted with:** reviewing the code for SQL injection risks, suggesting the index set and
  the dynamic report filter, wrapping the report in a read transaction, discussing isolation levels, and
  drafting the EXPLAIN script.
- **How I verified:** Read the better-sqlite3 transaction docs and SQLite docs on WAL, reviewed isolation and Explain Query Plan, tested injection strings