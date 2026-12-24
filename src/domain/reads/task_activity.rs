//! A task's activity: the moves and blocks of its card from the audit trail,
//! its logged events and every other change, in order, with the time each one
//! took. It is computed on every read and never stored.
use serde_json::{Value, json};

use super::*;
use crate::{
    collaboration::{ActivityEvent, CONSOLIDATION_WINDOW_SECONDS, card_activity, changes_activity},
    domain::{
        ActivityItem, Entry, PlacedEvent, TaskActivity, TaskEventView, TaskTimes, Visit,
        stages::{Effect, Signal, minute, names, stage_times, visits},
    },
};

/// Selects logged events in the columns that `event_row` reads.
macro_rules! select_events {
    ($rest:literal) => {
        concat!(
            "SELECT e.id,t.project_id,e.task_id,e.name,e.effect,e.note,e.happened_at,e.created_at,
                    e.author_id,u.display_name,e.app_name,e.revision
             FROM task_events e JOIN tasks t ON t.id=e.task_id JOIN users u ON u.id=e.author_id
             WHERE e.deleted_at IS NULL AND ",
            $rest
        )
    };
}

const TASK_EVENTS_SQL: &str = select_events!("e.task_id=?1 ORDER BY e.happened_at,e.id");

/// Where things stand within one minute. The card comes first, so an event
/// that an agent logs as it moves the card counts after the move.
const CARD: u8 = 0;
const OTHERS: u8 = 1;
const DONE: u8 = 2;

/// Something that happened to a task, before the clock reads it.
struct Happened {
    id: String,
    at: i64,
    rank: u8,
    /// None for a change that takes no time.
    signal: Option<Signal>,
    item: ActivityItem,
}

impl Happened {
    fn card(event: ActivityEvent) -> Self {
        Self {
            id: event.id.clone(),
            at: event.created_at,
            rank: CARD,
            signal: signal(&event),
            item: ActivityItem::Card(event),
        }
    }

    fn logged((event, effect): (TaskEventView, Option<Effect>)) -> Self {
        Self {
            id: event.id.clone(),
            at: event.at,
            rank: OTHERS,
            signal: Some(Signal::Logged(effect)),
            item: ActivityItem::Event(event),
        }
    }

    fn change(event: ActivityEvent) -> Self {
        Self {
            id: event.id.clone(),
            at: event.created_at,
            rank: OTHERS,
            signal: None,
            item: ActivityItem::Change(event),
        }
    }

    /// The event, when it only moved the card to another column.
    fn moved(&self) -> Option<&ActivityEvent> {
        match &self.item {
            ActivityItem::Card(event) if event.event_type == "task.moved" => Some(event),
            _ => None,
        }
    }
}

impl DomainService {
    /// Everything that happened to a task, with the time each thing took.
    pub async fn task_activity(&self, actor: &Actor, task_id: String) -> AppResult<TaskActivity> {
        access::read(&self.db, actor, move |connection, actor| {
            let task_id = resolve_task_id(connection, &task_id)?;
            let project_id = access::require_task(connection, actor, &task_id, Need::Read, false)?;
            let changes = changes_activity(connection, &project_id, &task_id)?;
            let visits = task_visits(connection, &task_id, changes, unix_now()?)?;
            Ok(TaskActivity { visits })
        })
        .await
    }

    /// The time of a task in each stage, and its logged events.
    pub async fn task_times(&self, actor: &Actor, task_id: String) -> AppResult<TaskTimes> {
        access::read(&self.db, actor, move |connection, actor| {
            let task_id = resolve_task_id(connection, &task_id)?;
            access::require_task(connection, actor, &task_id, Need::Read, false)?;
            let visits = task_visits(connection, &task_id, Vec::new(), unix_now()?)?;
            Ok(TaskTimes {
                stages: stage_times(&visits),
                events: visits.into_iter().flat_map(placed_events).collect(),
            })
        })
        .await
    }
}

fn placed_events(visit: Visit<ActivityItem>) -> impl Iterator<Item = PlacedEvent> {
    let place = visit.place;
    visit.entries.into_iter().filter_map(move |entry| {
        let ActivityItem::Event(item) = entry.item else {
            return None;
        };
        Some(PlacedEvent {
            place,
            entry: Entry {
                item,
                minutes: entry.minutes,
                silent_at: entry.silent_at,
                running: entry.running,
            },
        })
    })
}

/// One logged event, as the command that logged or restored it returns it.
pub(in crate::domain) fn task_event(
    connection: &rusqlite::Connection,
    id: &str,
) -> AppResult<TaskEventView> {
    connection
        .prepare_cached(select_events!("e.id=?1"))?
        .query_row([id], event_row)
        .optional()?
        .map(|(event, _)| event)
        .ok_or(AppError::NotFound { resource: "event" })
}

fn event_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(TaskEventView, Option<Effect>)> {
    let name: String = row.get(3)?;
    let effect = row
        .get::<_, Option<String>>(4)?
        .and_then(|code| Effect::from_code(&code));
    let event = TaskEventView {
        id: row.get(0)?,
        project_id: row.get(1)?,
        task_id: row.get(2)?,
        effect: effect.map(Effect::phrase),
        failed: names::find(&name).is_some_and(|ready| ready.failed),
        name,
        note: row.get(5)?,
        at: row.get(6)?,
        logged_at: row.get(7)?,
        author_id: row.get(8)?,
        author_name: row.get(9)?,
        app_name: row.get(10)?,
        revision: row.get(11)?,
    };
    Ok((event, effect))
}

/// The visits of a task until `now`, with `changes` among them.
fn task_visits(
    connection: &rusqlite::Connection,
    task_id: &str,
    changes: Vec<ActivityEvent>,
    now: i64,
) -> AppResult<Vec<Visit<ActivityItem>>> {
    let mut happened = card(connection, task_id)?;
    let mut statement = connection.prepare_cached(TASK_EVENTS_SQL)?;
    for event in statement.query_map([task_id], event_row)? {
        happened.push(Happened::logged(event?));
    }
    happened.sort_by(|a, b| (a.at, &a.id).cmp(&(b.at, &b.id)));
    let mut happened = without_passing_moves(happened);
    rank_done(&mut happened);
    happened.extend(changes.into_iter().map(Happened::change));
    happened.sort_by(|a, b| {
        (minute(a.at), a.rank, a.at, &a.id).cmp(&(minute(b.at), b.rank, b.at, &b.id))
    });
    let items = happened
        .into_iter()
        .map(|happened| (happened.item, happened.at, happened.signal));
    Ok(visits(items, now))
}

/// Takes out the moves of a card that came back to its column within a few
/// minutes, as the feeds do, so a card dropped in the wrong column leaves
/// nothing behind. Something logged or blocked in between keeps them.
fn without_passing_moves(happened: Vec<Happened>) -> Vec<Happened> {
    let mut kept: Vec<Happened> = Vec::with_capacity(happened.len());
    for item in happened {
        let start = item.moved().and_then(|back| {
            kept.iter()
                .enumerate()
                .rev()
                .map_while(|(index, earlier)| Some((index, earlier.moved()?)))
                .take_while(|(_, away)| {
                    away.actor_user_id == back.actor_user_id
                        && back.created_at - away.created_at <= CONSOLIDATION_WINDOW_SECONDS
                })
                .find(|(_, away)| away.before == back.after)
                .map(|(index, _)| index)
        });
        match start {
            Some(index) => kept.truncate(index),
            None => kept.push(item),
        }
    }
    kept
}

/// Puts a move to Done last in its minute, after what was logged as the task
/// was finished, unless the card left Done within that minute.
fn rank_done(happened: &mut [Happened]) {
    let mut next_move = None;
    for item in happened.iter_mut().rev() {
        if let Some(Signal::Status(status)) = item.signal {
            let minute = minute(item.at);
            if status == TaskStatus::Done && next_move != Some(minute) {
                item.rank = DONE;
            }
            next_move = Some(minute);
        }
    }
}

/// The card's history: its creation, its moves and its blocks. The audit
/// trail of an old database can lack the creation or a move. The task's own
/// row then says when it was created, or since when the card is where it is.
fn card(connection: &rusqlite::Connection, task_id: &str) -> AppResult<Vec<Happened>> {
    let mut events = card_activity(connection, task_id)?;
    let (status, created_at, moved_at): (String, i64, i64) = connection
        .prepare_cached(
            "SELECT status,created_at,CASE status WHEN 'done' THEN COALESCE(completed_at,updated_at)
                 WHEN 'planning' THEN updated_at ELSE COALESCE(started_at,updated_at) END
             FROM tasks WHERE id=?1",
        )?
        .query_row([task_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    if !events
        .iter()
        .any(|event| event.event_type == "task.created")
    {
        events.insert(0, filled_in(task_id, "task.created", created_at, None));
    }
    let column = Value::String(status);
    let last_move = events.iter().rev().find_map(|event| match signal(event) {
        Some(Signal::Status(status)) => Some((status, event.created_at)),
        _ => None,
    });
    if let Some((status, since)) = last_move
        && Some(status) != self::status(&column)
    {
        let at = moved_at.max(since);
        events.push(filled_in(task_id, "task.moved", at, Some(column)));
    }
    Ok(events.into_iter().map(Happened::card).collect())
}

/// A card event that the audit trail lacks, by nobody.
fn filled_in(task_id: &str, event_type: &str, at: i64, after: Option<Value>) -> ActivityEvent {
    ActivityEvent {
        id: format!("{task_id}:{event_type}"),
        project_id: None,
        entity_type: "task".into(),
        entity_id: task_id.into(),
        task_id: Some(task_id.into()),
        actor_user_id: None,
        actor_name: None,
        actor_mcp_grant_id: None,
        actor_app_name: None,
        event_type: event_type.into(),
        field_key: after.is_some().then(|| "status".into()),
        before: None,
        after,
        metadata: json!({}),
        entity_revision: None,
        created_at: at,
    }
}

/// What a card event does to the clock.
fn signal(event: &ActivityEvent) -> Option<Signal> {
    let after = event.after.as_ref();
    match event.event_type.as_str() {
        "task.blocked" => Some(Signal::Blocked),
        "task.unblocked" => Some(Signal::Unblocked),
        "task.unblocked_and_completed" => Some(Signal::Status(TaskStatus::Done)),
        // Old versions could create a task in any column.
        "task.created" => Some(Signal::Status(
            after
                .and_then(|task| status(task.get("status")?))
                .unwrap_or(TaskStatus::Planning),
        )),
        _ => status(after?).map(Signal::Status),
    }
}

fn status(value: &Value) -> Option<TaskStatus> {
    serde_json::from_value(value.clone()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Adds a task whose card is in `column`, with what happened to it: the
    /// second, the person, and a move such as `moved planning in_progress`,
    /// another card event or the name of a logged one. Returns its visits,
    /// such as `queue: created | build: moved in_progress, Commit pushed`.
    fn story(
        connection: &rusqlite::Connection,
        number: usize,
        column: &str,
        rows: &[(i64, &str, &str)],
    ) -> String {
        let task = format!("task-{number}");
        connection
            .execute(
                "INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,status,position,
                                   created_at,updated_at,started_at,completed_at)
                 VALUES(?1,'p','track',?2,?1,'Task',?3,?2,0,500,500,500)",
                params![task, number as i64 + 1, column],
            )
            .unwrap();
        for (index, (at, who, what)) in rows.iter().enumerate() {
            let id = format!("{task}-{index}");
            let words: Vec<&str> = what.split(' ').collect();
            let (event_type, field, before, after) = match words[..] {
                ["created"] => (
                    "task.created",
                    None,
                    None,
                    Some(json!({"status":"planning"})),
                ),
                ["blocked"] => ("task.blocked", None, None, Some(json!({"reason":"Access"}))),
                ["moved", from, to] => (
                    "task.moved",
                    Some("status"),
                    Some(json!(from)),
                    Some(json!(to)),
                ),
                _ => {
                    let effect = names::find(what).unwrap().effect.map(Effect::code);
                    connection
                        .execute(
                            "INSERT INTO task_events(id,task_id,name,effect,happened_at,author_id,created_at)
                             VALUES(?1,?2,?3,?4,?5,?6,?5)",
                            params![id, task, what, effect, at, who],
                        )
                        .unwrap();
                    continue;
                }
            };
            connection
                .execute(
                    "INSERT INTO activity_events(id,entity_type,entity_id,task_id,actor_user_id,event_type,
                                                 field_key,before_json,after_json,created_at)
                     VALUES(?1,'task',?2,?2,?3,?4,?5,?6,?7,?8)",
                    params![
                        id,
                        task,
                        who,
                        event_type,
                        field,
                        before.map(|value| value.to_string()),
                        after.map(|value| value.to_string()),
                        at
                    ],
                )
                .unwrap();
        }
        let visits = task_visits(connection, &task, Vec::new(), 600).unwrap();
        let visits = visits.iter().map(|visit| {
            let items = visit.entries.iter().map(|entry| match &entry.item {
                ActivityItem::Event(event) => event.name.clone(),
                ActivityItem::Card(event) | ActivityItem::Change(event) => {
                    let name = event.event_type.trim_start_matches("task.");
                    match event.after.as_ref().and_then(Value::as_str) {
                        Some(column) => format!("{name} {column}"),
                        None => name.to_owned(),
                    }
                }
            });
            let place = json!(visit.place);
            format!(
                "{}: {}",
                place.as_str().unwrap(),
                items.collect::<Vec<_>>().join(", ")
            )
        });
        visits.collect::<Vec<_>>().join(" | ")
    }

    #[test]
    fn passing_moves_go_and_the_card_comes_first_in_its_minute() {
        let (_root, connection) = crate::db::migrated_connection();
        connection
            .execute_batch(
                "INSERT INTO users(id,username,display_name,password_hash,password_changed_at,created_at,updated_at)
                    VALUES('maya','maya','Maya','x',1,1,1),('jonas','jonas','Jonas','x',1,1,1);
                 INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
                 INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('track','p','Track',0,1,1);",
            )
            .unwrap();
        let created = (0, "maya", "created");
        let started = (60, "maya", "moved planning in_progress");
        type Case<'a> = (&'a str, &'a str, &'a [(i64, &'a str, &'a str)], &'a str);
        let cases: &[Case<'_>] = &[
            (
                "a card dropped in the wrong column leaves nothing behind",
                "planning",
                &[
                    created,
                    started,
                    (360, "maya", "moved in_progress planning"),
                ],
                "queue: created",
            ),
            (
                "whatever columns it went through",
                "planning",
                &[
                    created,
                    started,
                    (70, "maya", "moved in_progress in_review"),
                    (80, "maya", "moved in_review planning"),
                ],
                "queue: created",
            ),
            (
                "the way to the column it came back to stays",
                "in_progress",
                &[
                    created,
                    started,
                    (70, "maya", "moved in_progress in_review"),
                    (80, "maya", "moved in_review in_progress"),
                ],
                "queue: created | build: moved in_progress",
            ),
            (
                "a card that comes back later was there",
                "planning",
                &[
                    created,
                    started,
                    (361, "maya", "moved in_progress planning"),
                ],
                "queue: created | build: moved in_progress | queue: moved planning",
            ),
            (
                "so was one that someone else moved back",
                "planning",
                &[
                    created,
                    started,
                    (90, "jonas", "moved in_progress planning"),
                ],
                "queue: created | build: moved in_progress | queue: moved planning",
            ),
            (
                "and one with something in between",
                "planning",
                &[
                    created,
                    started,
                    (70, "maya", "blocked"),
                    (90, "maya", "moved in_progress planning"),
                ],
                "queue: created | build: moved in_progress, blocked | queue: moved planning",
            ),
            (
                "an event logged just before the move of its minute counts after it",
                "in_progress",
                &[
                    created,
                    (50, "maya", "Commit pushed"),
                    (55, "maya", "moved planning in_progress"),
                ],
                "queue: created | build: moved in_progress, Commit pushed",
            ),
            (
                "one logged just after the move to Done counts before it",
                "done",
                &[
                    created,
                    started,
                    (130, "maya", "moved in_progress done"),
                    (140, "maya", "Released"),
                ],
                "queue: created | build: moved in_progress, Released | done: moved done",
            ),
            (
                "unless the card went on in that minute",
                "in_review",
                &[
                    created,
                    started,
                    (130, "maya", "moved in_progress done"),
                    (140, "maya", "Released"),
                    (150, "jonas", "moved done in_review"),
                ],
                "queue: created | build: moved in_progress | done: moved done | \
                 review: moved in_review, Released",
            ),
            (
                "the task's own row fills in what the audit trail lacks",
                "done",
                &[],
                "queue: created | done: moved done",
            ),
            (
                "also the last move only",
                "in_review",
                &[created, (60, "maya", "moved planned in_progress")],
                "queue: created | build: moved in_progress | review: moved in_review",
            ),
        ];
        for (number, (rule, column, rows, expected)) in cases.iter().enumerate() {
            assert_eq!(
                story(&connection, number, column, rows),
                *expected,
                "{rule}"
            );
        }
    }
}
