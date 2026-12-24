//! The events that people and agents log on a task: logging one, removing it
//! and undoing that. A mistake is removed and logged again, so an event has
//! no edits.
use super::*;
use crate::{
    access::{require_author_or_admin, require_task},
    command::rewrite_receipts,
    domain::{
        UNDO_WINDOW_SECONDS,
        reads::placed_event,
        stages::{Effect, minute, names},
    },
};

/// The most events a task holds.
const TASK_EVENTS_MAX: i64 = 500;
const EVENT_NOTE_MAX: usize = 500;

/// Deleted events that the Undo window no longer needs, a batch at a time.
const PURGE_SQL: &str = "DELETE FROM task_events WHERE rowid IN
    (SELECT rowid FROM task_events INDEXED BY task_events_deleted_idx
     WHERE deleted_at<=?1 ORDER BY deleted_at LIMIT ?2)";
const PURGE_BATCH: usize = 500;

/// A logged event, deleted or not, with the project of its task.
struct EventRow {
    task_id: String,
    project_id: String,
    author_id: String,
    deleted_at: Option<i64>,
    revision: i64,
}

fn event_row(tx: &Transaction<'_>, id: &str) -> AppResult<EventRow> {
    tx.query_row(
        "SELECT e.task_id,t.project_id,e.author_id,e.deleted_at,e.revision
         FROM task_events e JOIN tasks t ON t.id=e.task_id
         WHERE e.id=?1 AND t.deleted_at IS NULL",
        [id],
        |row| {
            Ok(EventRow {
                task_id: row.get(0)?,
                project_id: row.get(1)?,
                author_id: row.get(2)?,
                deleted_at: row.get(3)?,
                revision: row.get(4)?,
            })
        },
    )
    .optional()?
    .ok_or(AppError::NotFound { resource: "event" })
}

/// Records a change to an event for the audit trail, which the feeds don't
/// show, and tells open pages of the task to read its activity again. The
/// audit trail keeps no text of the event, so nothing of a deleted one stays.
fn record(
    tx: &Transaction<'_>,
    actor: &Actor,
    (project_id, task_id, event_id): (&str, &str, &str),
    event_type: &str,
    revision: i64,
    now: i64,
) -> AppResult<ActivityEvent> {
    record_activity_tx(
        tx,
        actor,
        ActivityInput {
            project_id: Some(project_id),
            entity_type: "task_event",
            entity_id: event_id,
            task_id: Some(task_id),
            event_type,
            field_key: None,
            before: None,
            after: None,
            metadata: json!({}),
            entity_revision: Some(revision),
        },
        now,
    )
}

/// Refuses another event on a task that has as many as it holds.
fn require_room(tx: &Transaction<'_>, task_id: &str) -> AppResult<()> {
    let events: i64 = tx.query_row(
        "SELECT COUNT(*) FROM task_events WHERE task_id=?1 AND deleted_at IS NULL",
        [task_id],
        |row| row.get(0),
    )?;
    if events >= TASK_EVENTS_MAX {
        return Err(AppError::PreconditionFailed(format!(
            "a task can have at most {TASK_EVENTS_MAX} logged events"
        )));
    }
    Ok(())
}

pub(super) fn log_task_event(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: TaskEventLog,
    now: i64,
) -> AppResult<Mutation> {
    let task_id = resolve_task_id(tx, &input.task_id)?;
    let project_id = require_task(tx, actor, &task_id, Need::Board, false)?;
    let name = text::single_line(&input.event, "event", NAME_MAX)?;
    let (name, effect) = match (names::find(&name), input.starts) {
        (Some(_), Some(_)) => {
            return Err(AppError::validation(
                "starts",
                "is only for a name of your own; a ready name knows what it does",
            ));
        }
        (Some(ready), None) => (ready.name.to_owned(), ready.effect),
        (None, starts) => (name, starts.map(Effect::from)),
    };
    let note = text::optional(&input.note, "note", EVENT_NOTE_MAX)?;
    let created_at: i64 = tx.query_row(
        "SELECT created_at FROM tasks WHERE id=?1",
        [&task_id],
        |row| row.get(0),
    )?;
    let at = input.at.unwrap_or(now);
    if minute(at) > minute(now) {
        return Err(AppError::validation(
            "at",
            "is in Unix seconds and can't be in the future",
        ));
    }
    if minute(at) < minute(created_at) {
        return Err(AppError::validation(
            "at",
            "can't be before the task was created",
        ));
    }
    require_room(tx, &task_id)?;
    let id = Uuid::now_v7().to_string();
    let activity = record(
        tx,
        actor,
        (&project_id, &task_id, &id),
        "task.event.logged",
        1,
        now,
    )?;
    tx.execute(
        "INSERT INTO task_events (id,task_id,name,effect,note,happened_at,author_id,app_name,created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            id,
            task_id,
            name,
            effect.map(Effect::code),
            note,
            at,
            actor.user_id,
            activity.actor_app_name,
            now
        ],
    )?;
    let event = placed_event(tx, &task_id, &id, now)?;
    Ok(Mutation::one(
        Entity::TaskEvent(event).value()?,
        activity,
        "taskEvent",
        &id,
    ))
}

pub(super) fn delete_task_event(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: EntityId,
    expected: i64,
    now: i64,
) -> AppResult<Mutation> {
    let before = event_row(tx, &input.id)?;
    require_project(tx, actor, &before.project_id, Need::Board, true)?;
    require_author_or_admin(actor, &before.author_id)?;
    if before.deleted_at.is_some() {
        return Err(AppError::Conflict("the event is already deleted".into()));
    }
    check_revision(expected, before.revision)?;
    // Hidden for the Undo window; `purge_deleted_events` removes it after it.
    let revision = expected + 1;
    tx.execute(
        "UPDATE task_events SET deleted_at=?1,revision=?2 WHERE id=?3 AND revision=?4",
        params![now, revision, input.id, expected],
    )?;
    let entity = deleted("taskEvent", &input.id, &before.project_id, revision);
    rewrite_receipts(tx, "taskEvent", &input.id, &entity)?;
    let activity = record(
        tx,
        actor,
        (&before.project_id, &before.task_id, &input.id),
        "task.event.deleted",
        revision,
        now,
    )?;
    Ok(Mutation::one(entity, activity, "taskEvent", &input.id))
}

/// Undoes a deletion within the Undo window, for the people who could delete
/// the event.
pub(super) fn restore_task_event(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: EntityId,
    expected: i64,
    now: i64,
) -> AppResult<Mutation> {
    let before = event_row(tx, &input.id)?;
    require_project(tx, actor, &before.project_id, Need::Board, true)?;
    require_author_or_admin(actor, &before.author_id)?;
    let Some(deleted_at) = before.deleted_at else {
        return Err(AppError::Conflict("the event is not deleted".into()));
    };
    check_revision(expected, before.revision)?;
    require_undo_window("event", deleted_at, now)?;
    require_room(tx, &before.task_id)?;
    let revision = expected + 1;
    tx.execute(
        "UPDATE task_events SET deleted_at=NULL,revision=?1 WHERE id=?2 AND revision=?3",
        params![revision, input.id, expected],
    )?;
    let event = placed_event(tx, &before.task_id, &input.id, now)?;
    let entity = Entity::TaskEvent(event).value()?;
    rewrite_receipts(tx, "taskEvent", &input.id, &entity)?;
    let activity = record(
        tx,
        actor,
        (&before.project_id, &before.task_id, &input.id),
        "task.event.restored",
        revision,
        now,
    )?;
    Ok(Mutation::one(entity, activity, "taskEvent", &input.id))
}

/// Removes the events deleted longer ago than the Undo window, a batch at a
/// time. Returns whether the batch was full, so more may be waiting.
pub(crate) async fn purge_deleted_events(db: &Db, now: i64) -> AppResult<bool> {
    db.delivery_transaction(move |tx| {
        let cutoff = now.saturating_sub(UNDO_WINDOW_SECONDS);
        Ok(tx.execute(PURGE_SQL, params![cutoff, PURGE_BATCH as i64])? == PURGE_BATCH)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrated_connection, migrated_db, query_plan};

    #[test]
    fn the_purge_reads_only_deleted_events() {
        let (_root, connection) = migrated_connection();
        let plan = query_plan(&connection, PURGE_SQL);
        assert!(
            plan.contains("task_events_deleted_idx") && !plan.contains("SCAN"),
            "{plan}"
        );
    }

    #[tokio::test]
    async fn the_purge_removes_an_event_once_it_can_no_longer_come_back() {
        let (_root, db) = migrated_db();
        db.run(|connection| {
            connection.execute_batch(
                "INSERT INTO users(id,username,display_name,password_hash,password_changed_at,created_at,updated_at)
                    VALUES('maya','maya','Maya','x',1,1,1);
                 INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
                 INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('track','p','Track',0,1,1);
                 INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,position,created_at,updated_at)
                    VALUES('task','p','track',1,'ONE-1','Task',0,1,1);
                 INSERT INTO task_events(id,task_id,name,happened_at,author_id,created_at,deleted_at)
                    VALUES('live','task','Demo',1,'maya',1,NULL),
                          ('undoable','task','Demo',1,'maya',1,701),
                          ('gone','task','Demo',1,'maya',1,700);",
            )?;
            Ok(())
        })
        .await
        .unwrap();
        assert!(
            !purge_deleted_events(&db, 700 + UNDO_WINDOW_SECONDS)
                .await
                .unwrap()
        );
        let left: String = db
            .run(|connection| {
                Ok(connection.query_row(
                    "SELECT group_concat(id,' ' ORDER BY id) FROM task_events",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(left, "live undoable");
    }
}
