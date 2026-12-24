-- Events that people and agents log on a task, such as "Tests started", next
-- to the moves of its card that oneloop records itself. `effect` is what the
-- event does to the task's clock, as it was when the event was logged, so a
-- later change of the ready names leaves past times as they are. An event
-- without one marks a moment.
CREATE TABLE task_events (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    effect TEXT,
    note TEXT NOT NULL DEFAULT '',
    happened_at INTEGER NOT NULL,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    app_name TEXT,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
) STRICT;

-- A task's events in the order they happened.
CREATE INDEX task_events_task_idx ON task_events(task_id, happened_at, id);

-- A removed event stays for its Undo, until the purge finds it here.
CREATE INDEX task_events_deleted_idx ON task_events(deleted_at) WHERE deleted_at IS NOT NULL;
