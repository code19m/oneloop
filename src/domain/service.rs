//! Domain commands: one handler per operation, run once inside the shared
//! command envelope, and the row helpers the handlers share.
mod block;
mod checklist;
mod event;
mod membership;
mod ordering;
mod pool;
mod project;
mod roadmap;
mod task;
pub(super) mod validation;

use block::{block_task, unblock_task, update_block_reason};
use checklist::{
    add_checklist_item, delete_checklist_item, move_checklist_item, update_checklist_item,
};
use event::{delete_task_event, log_task_event, restore_task_event};
use membership::{add_membership, remove_membership, update_membership};
use pool::{
    create_pool_item, delete_pool_item, promote_pool_item, require_pool_scope, update_pool_item,
};
use project::{create_project, delete_project, update_project};
use roadmap::{
    complete_epic, create_epic, create_milestone, create_track, delete_epic, delete_milestone,
    delete_track, reopen_epic, reorder_track, restore_epic, update_epic, update_milestone,
    update_track,
};
use task::{create_task, delete_task, move_task, restore_task, update_task};

pub(crate) use event::purge_deleted_events;

use std::collections::{BTreeSet, HashSet};

use rusqlite::{OptionalExtension, Transaction, params};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Db,
    access::{Need, is_active_member, require_project},
    auth::Actor,
    blocking::{Lane, PerPerson},
    clock::unix_now,
    collaboration::{
        ActivityEvent, ActivityInput, NotificationInput,
        mentions::{self, MentionNotice, Mentioned},
        record_activity_tx, snapshot_notification_tx,
    },
    command::{Command, CommandResult, Mutation, check_revision},
    error::{AppError, AppResult},
    text,
    timezone::TimeZone,
};

use super::{
    Access, BlockReasonUpdate, ChecklistItemAdd, ChecklistItemMove, ChecklistItemUpdate,
    ChecklistItemView, DomainOperation, EntityId, EpicCreate, EpicSummary, EpicUpdate, EpicView,
    MembershipCreate, MembershipDelete, MembershipUpdate, MembershipView, MilestoneCreate,
    MilestoneUpdate, MilestoneView, PlacedEvent, PoolItemCreate, PoolItemPromote, PoolItemUpdate,
    PoolItemView, PoolScope, ProjectCreate, ProjectDelete, ProjectUpdate, TaskBlock, TaskCreate,
    TaskEventLog, TaskMove, TaskStatus, TaskUnblock, TaskUpdate, TaskView, TrackCreate,
    TrackReorder, TrackUpdate, TrackView, require_undo_window, resolve_task_id,
};

const TASK_POSITION_GAP: i64 = 1024;
const NAME_MAX: usize = 60;
const EPIC_TITLE_MAX: usize = 120;
const TASK_TITLE_MAX: usize = 140;
const EPIC_DESCRIPTION_MAX: usize = 2_000;
const POOL_DESCRIPTION_MAX: usize = 2_000;
const BLOCK_REASON_MAX: usize = 500;
const BLOCK_RESOLUTION_MAX: usize = 500;
const TASK_DESCRIPTION_MAX: usize = 4_000;
const MILESTONE_DESCRIPTION_MAX: usize = 500;
/// Searches across projects that run at once.
pub(super) const SEARCHES: usize = 4;

#[derive(Clone)]
pub struct DomainService {
    pub(super) db: Db,
    pub(super) time_zone: TimeZone,
    /// Who has a search running, and how many run at once: fewer than the
    /// database has connections, so other reads never wait for them.
    pub(super) searchers: PerPerson,
    pub(super) searches: Lane,
}

impl DomainService {
    pub fn new(db: Db, time_zone: TimeZone) -> Self {
        Self {
            db,
            time_zone,
            searchers: PerPerson::new(usize::MAX),
            searches: Lane::new("search", SEARCHES),
        }
    }

    /// Execute a logical write exactly once for an authenticated actor.
    ///
    /// The same method is used by browser and MCP adapters. The actor always
    /// comes from authentication middleware, never from command payload data.
    pub async fn execute(
        &self,
        actor: &Actor,
        command: Command<DomainOperation>,
    ) -> AppResult<CommandResult> {
        actor.require_ready()?;
        let envelope = command.envelope()?;
        let actor = actor.clone();
        self.db
            .transaction(move |tx| {
                let now = unix_now()?;
                envelope.run(
                    tx,
                    &actor,
                    now,
                    |actor, replay| authorize_replay(tx, actor, command.operation, replay, now),
                    |actor| dispatch(tx, actor, &command, now),
                )
            })
            .await
    }
}

fn dispatch(
    tx: &Transaction<'_>,
    actor: &Actor,
    command: &Command<DomainOperation>,
    now: i64,
) -> AppResult<Mutation> {
    macro_rules! payload {
        ($ty:ty) => {
            crate::input::parse_payload::<$ty>(&command.payload)?
        };
    }
    let expected = command.revision();
    match command.operation {
        DomainOperation::CreateProject => create_project(tx, actor, payload!(ProjectCreate), now),
        DomainOperation::UpdateProject => {
            update_project(tx, actor, payload!(ProjectUpdate), expected, now)
        }
        DomainOperation::DeleteProject => {
            delete_project(tx, actor, payload!(ProjectDelete), expected, now)
        }
        DomainOperation::AddMembership => {
            add_membership(tx, actor, payload!(MembershipCreate), now)
        }
        DomainOperation::UpdateMembership => {
            update_membership(tx, actor, payload!(MembershipUpdate), expected, now)
        }
        DomainOperation::RemoveMembership => {
            remove_membership(tx, actor, payload!(MembershipDelete), expected, now)
        }
        DomainOperation::CreateTrack => create_track(tx, actor, payload!(TrackCreate), now),
        DomainOperation::UpdateTrack => {
            update_track(tx, actor, payload!(TrackUpdate), expected, now)
        }
        DomainOperation::ReorderTrack => {
            reorder_track(tx, actor, payload!(TrackReorder), expected, now)
        }
        DomainOperation::DeleteTrack => delete_track(tx, actor, payload!(EntityId), expected, now),
        DomainOperation::CreateEpic => create_epic(tx, actor, payload!(EpicCreate), now),
        DomainOperation::UpdateEpic => update_epic(tx, actor, payload!(EpicUpdate), expected, now),
        DomainOperation::CompleteEpic => {
            complete_epic(tx, actor, payload!(EntityId), expected, now)
        }
        DomainOperation::ReopenEpic => reopen_epic(tx, actor, payload!(EntityId), expected, now),
        DomainOperation::DeleteEpic => delete_epic(tx, actor, payload!(EntityId), expected, now),
        DomainOperation::RestoreEpic => restore_epic(tx, actor, payload!(EntityId), expected, now),
        DomainOperation::CreateMilestone => {
            create_milestone(tx, actor, payload!(MilestoneCreate), now)
        }
        DomainOperation::UpdateMilestone => {
            update_milestone(tx, actor, payload!(MilestoneUpdate), expected, now)
        }
        DomainOperation::DeleteMilestone => {
            delete_milestone(tx, actor, payload!(EntityId), expected, now)
        }
        DomainOperation::CreateTask => create_task(tx, actor, payload!(TaskCreate), now, None),
        DomainOperation::UpdateTask => update_task(tx, actor, payload!(TaskUpdate), expected, now),
        DomainOperation::MoveTask => move_task(tx, actor, payload!(TaskMove), expected, now),
        DomainOperation::DeleteTask => delete_task(tx, actor, payload!(EntityId), expected, now),
        DomainOperation::RestoreTask => restore_task(tx, actor, payload!(EntityId), expected, now),
        DomainOperation::BlockTask => block_task(tx, actor, payload!(TaskBlock), expected, now),
        DomainOperation::UpdateBlockReason => {
            update_block_reason(tx, actor, payload!(BlockReasonUpdate), expected, now)
        }
        DomainOperation::UnblockTask => {
            unblock_task(tx, actor, payload!(TaskUnblock), expected, false, now)
        }
        DomainOperation::UnblockAndCompleteTask => {
            unblock_task(tx, actor, payload!(TaskUnblock), expected, true, now)
        }
        DomainOperation::AddChecklistItem => {
            add_checklist_item(tx, actor, payload!(ChecklistItemAdd), now)
        }
        DomainOperation::UpdateChecklistItem => {
            update_checklist_item(tx, actor, payload!(ChecklistItemUpdate), expected, now)
        }
        DomainOperation::MoveChecklistItem => {
            move_checklist_item(tx, actor, payload!(ChecklistItemMove), expected, now)
        }
        DomainOperation::DeleteChecklistItem => {
            delete_checklist_item(tx, actor, payload!(EntityId), expected, now)
        }
        DomainOperation::LogTaskEvent => log_task_event(tx, actor, payload!(TaskEventLog), now),
        DomainOperation::DeleteTaskEvent => {
            delete_task_event(tx, actor, payload!(EntityId), expected, now)
        }
        DomainOperation::RestoreTaskEvent => {
            restore_task_event(tx, actor, payload!(EntityId), expected, now)
        }
        DomainOperation::CreatePoolItem => {
            create_pool_item(tx, actor, payload!(PoolItemCreate), now)
        }
        DomainOperation::UpdatePoolItem => {
            update_pool_item(tx, actor, payload!(PoolItemUpdate), expected, now)
        }
        DomainOperation::DeletePoolItem => {
            delete_pool_item(tx, actor, payload!(EntityId), expected, now)
        }
        DomainOperation::PromotePoolItem => {
            promote_pool_item(tx, actor, payload!(PoolItemPromote), expected, now)
        }
    }
}

/// Deleting a project also needs a recent sign-in.
fn require_sensitive_admin(actor: &Actor, now: i64) -> AppResult<()> {
    actor.require_admin()?;
    actor.require_recent_auth(now)
}

/// A retry needs the access its first run needed, checked against today's
/// data in the project the stored result names.
fn authorize_replay(
    tx: &Transaction<'_>,
    actor: &Actor,
    operation: DomainOperation,
    replay: &CommandResult,
    now: i64,
) -> AppResult<()> {
    let (need, destructive) = match operation.access() {
        Access::Admin => return actor.require_admin(),
        Access::SensitiveAdmin => return require_sensitive_admin(actor, now),
        Access::Project { need, destructive } => (need, destructive),
    };
    // Its receipt recorded the same project, from the same events.
    let project_id = replay
        .events
        .iter()
        .find_map(|event| event.project_id.as_deref())
        .or_else(|| {
            replay
                .entities
                .iter()
                .find_map(|entity| entity.get("projectId").and_then(Value::as_str))
        })
        .ok_or(AppError::Forbidden)?;
    let personal = replay.entities.iter().any(|entity| {
        entity.get("entityType").and_then(Value::as_str) == Some("poolItem")
            && entity.get("scope").and_then(Value::as_str) == Some("personal")
    });
    if personal
        && matches!(
            operation,
            DomainOperation::CreatePoolItem
                | DomainOperation::UpdatePoolItem
                | DomainOperation::DeletePoolItem
        )
    {
        return require_pool_scope(tx, actor, project_id, PoolScope::Personal, destructive);
    }
    require_project(tx, actor, project_id, need, destructive)
}

fn is_constraint(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::SqliteFailure(inner, _) if inner.code == rusqlite::ErrorCode::ConstraintViolation)
}

fn normalize_prefix(value: &str) -> AppResult<String> {
    let value = value.trim().to_ascii_uppercase();
    if !(2..=4).contains(&value.len())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
    {
        return Err(AppError::validation(
            "taskPrefix",
            "must contain 2–4 uppercase letters or digits",
        ));
    }
    Ok(value)
}

fn ensure_project_and_active_user(
    tx: &Transaction<'_>,
    project_id: &str,
    user_id: &str,
) -> AppResult<()> {
    let project: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND deleted_at IS NULL)",
        [project_id],
        |row| row.get(0),
    )?;
    if !project {
        return Err(AppError::NotFound {
            resource: "project",
        });
    }
    let user: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE id=?1 AND is_active=1)",
        [user_id],
        |row| row.get(0),
    )?;
    if !user {
        return Err(AppError::NotFound {
            resource: "active user",
        });
    }
    Ok(())
}

struct TaskRow {
    project_id: String,
    track_id: String,
    epic_id: Option<String>,
    task_key: String,
    title: String,
    description: String,
    status: String,
    deadline: Option<String>,
    revision: i64,
    position: i64,
}

/// The columns `TaskRow::from_row` reads, in its order.
const TASK_ROW_COLUMNS: &str =
    "project_id,track_id,epic_id,task_key,title,description,status,deadline,revision,position";

impl TaskRow {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            project_id: row.get(0)?,
            track_id: row.get(1)?,
            epic_id: row.get(2)?,
            task_key: row.get(3)?,
            title: row.get(4)?,
            description: row.get(5)?,
            status: row.get(6)?,
            deadline: row.get(7)?,
            revision: row.get(8)?,
            position: row.get(9)?,
        })
    }
}

fn task_row(tx: &Transaction<'_>, id: &str) -> AppResult<TaskRow> {
    tx.query_row(
        &format!("SELECT {TASK_ROW_COLUMNS} FROM tasks WHERE id=?1 AND deleted_at IS NULL"),
        [id],
        TaskRow::from_row,
    )
    .optional()?
    .ok_or(AppError::NotFound { resource: "task" })
}

/// A record a command returns, tagged with its `entityType`.
#[derive(Serialize)]
#[serde(tag = "entityType", rename_all = "camelCase")]
enum Entity {
    Membership(MembershipView),
    Track(TrackView),
    Epic(EpicView),
    Milestone(MilestoneView),
    // A task is much larger than the others.
    Task(Box<TaskView>),
    ChecklistItem(ChecklistItemView),
    TaskEvent(PlacedEvent),
    PoolItem(PoolItemView),
}

impl Entity {
    fn value(self) -> AppResult<Value> {
        serde_json::to_value(self)
            .map_err(|error| AppError::internal(format!("serialize entity: {error}")))
    }
}

fn task_entity(tx: &Transaction<'_>, id: &str) -> AppResult<Value> {
    Entity::Task(Box::new(super::reads::task_view(tx, id)?)).value()
}

/// What a command returns for a record it deleted.
fn deleted(entity_type: &str, id: &str, project_id: &str, revision: i64) -> Value {
    json!({
        "entityType": entity_type,
        "id": id,
        "projectId": project_id,
        "deleted": true,
        "revision": revision,
    })
}

/// The track of an open epic of the project, which a task can join.
fn open_epic_track(tx: &Transaction<'_>, epic_id: &str, project_id: &str) -> AppResult<String> {
    let epic: Option<(String, String)> = tx
        .query_row(
            "SELECT track_id,state FROM epics WHERE id=?1 AND project_id=?2 AND deleted_at IS NULL",
            params![epic_id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match epic {
        None => Err(AppError::validation(
            "epicId",
            "epic does not belong to this project",
        )),
        Some((_, state)) if state == "done" => Err(AppError::PreconditionFailed(
            "completed epics cannot receive new tasks".into(),
        )),
        Some((track_id, _)) => Ok(track_id),
    }
}

/// Where a new task goes: on the track that `track_id` names, or without
/// one on its epic's track, and in its epic when it has one.
fn new_task_place(
    tx: &Transaction<'_>,
    project_id: &str,
    track_id: Option<String>,
    epic_id: Option<String>,
) -> AppResult<(String, Option<String>)> {
    let Some(epic_id) = epic_id else {
        let track_id = track_id
            .ok_or_else(|| AppError::validation("trackId", "provide a trackId or an epicId"))?;
        roadmap::ensure_track_project(tx, &track_id, project_id)?;
        return Ok((track_id, None));
    };
    let epic_track = open_epic_track(tx, &epic_id, project_id)?;
    if let Some(track_id) = track_id
        && track_id != epic_track
    {
        roadmap::ensure_track_project(tx, &track_id, project_id)?;
        return Err(AppError::validation(
            "epicId",
            "epic is on another track than trackId",
        ));
    }
    Ok((epic_track, Some(epic_id)))
}

fn validate_assignees(
    tx: &Transaction<'_>,
    project_id: &str,
    ids: Vec<String>,
) -> AppResult<Vec<String>> {
    let mut unique = BTreeSet::new();
    for id in ids {
        if !unique.insert(id.clone()) {
            continue;
        }
        if !is_active_member(tx, project_id, &id)? {
            return Err(AppError::validation(
                "assigneeIds",
                "every assignee must be an active project member",
            ));
        }
    }
    Ok(unique.into_iter().collect())
}

fn assignee_ids(tx: &Transaction<'_>, task_id: &str) -> AppResult<Vec<String>> {
    let mut statement = tx.prepare(
        "SELECT user_id FROM task_assignees WHERE task_id=?1 ORDER BY assigned_at,user_id",
    )?;
    Ok(statement
        .query_map([task_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?)
}

fn set_assignees(
    tx: &Transaction<'_>,
    task_id: &str,
    actor_id: &str,
    old: &[String],
    new: &[String],
    now: i64,
) -> AppResult<()> {
    let old: HashSet<_> = old.iter().collect();
    let new_set: HashSet<_> = new.iter().collect();
    for id in old.difference(&new_set) {
        tx.execute(
            "DELETE FROM task_assignees WHERE task_id=?1 AND user_id=?2",
            params![task_id, id],
        )?;
    }
    for id in new_set.difference(&old) {
        tx.execute("INSERT INTO task_assignees (task_id,user_id,assigned_by,assigned_at) VALUES (?1,?2,?3,?4)",params![task_id,id,actor_id,now])?;
    }
    Ok(())
}

fn activated_epic_entity(project_id: &str, event: &ActivityEvent) -> Value {
    json!({"entityType":"epic", "id":event.entity_id, "projectId":project_id,
        "state":"active", "revision":event.entity_revision})
}

fn activate_epic_for_work(
    tx: &Transaction<'_>,
    actor: &Actor,
    project_id: &str,
    epic_id: &str,
    now: i64,
) -> AppResult<Option<ActivityEvent>> {
    let revision: Option<i64> = tx
        .query_row(
            "SELECT revision FROM epics WHERE id=?1 AND state='planning' AND deleted_at IS NULL",
            [epic_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(revision) = revision {
        tx.execute("UPDATE epics SET state='active',updated_at=?1,revision=revision+1 WHERE id=?2 AND revision=?3",params![now,epic_id,revision])?;
        return record_activity_tx(
            tx,
            actor,
            ActivityInput {
                project_id: Some(project_id),
                entity_type: "epic",
                entity_id: epic_id,
                task_id: None,
                event_type: "epic.activated",
                field_key: Some("state"),
                before: Some(json!("planning")),
                after: Some(json!("active")),
                metadata: json!({"automatic":true}),
                entity_revision: Some(revision + 1),
            },
            now,
        )
        .map(Some);
    }
    Ok(None)
}

const MEMBERSHIP_PERMISSIONS_SQL: &str = "SELECT manage_roadmap,manage_board,revision FROM project_memberships WHERE project_id=?1 \
                     AND user_id=?2";
const HAS_OPEN_ASSIGNMENTS_SQL: &str = "SELECT EXISTS(SELECT 1 FROM task_assignees a JOIN tasks t ON t.id=a.task_id WHERE \
                     a.user_id=?1 AND t.project_id=?2 AND t.deleted_at IS NULL AND t.status<>'done')";
const NEXT_TRACK_POSITION_SQL: &str =
    "SELECT COALESCE(MAX(position),-1)+1 FROM tracks WHERE project_id=?1 AND deleted_at IS NULL";
const NEXT_EPIC_POSITION_SQL: &str =
    "SELECT COALESCE(MAX(position),-1)+1 FROM epics WHERE track_id=?1 AND deleted_at IS NULL";
const INSERT_EPIC_SQL: &str = "INSERT INTO epics (id,project_id,track_id,title,description,start_date,end_date,state,\
                     position,created_by,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,'planning',?8,?9,?10,?10)";
const EPIC_ROW_SQL: &str = "SELECT project_id,track_id,title,description,start_date,end_date,state,position,revision \
                     FROM epics WHERE id=?1 AND deleted_at IS NULL";
const SET_EPIC_STATE_SQL: &str = "UPDATE epics SET state=?1,completed_at=?2,updated_at=?3,revision=?4 WHERE id=?5 AND revision=?6";
const MILESTONE_ROW_SQL: &str = "SELECT project_id,title,description,milestone_date,revision FROM milestones WHERE id=?1 \
                     AND deleted_at IS NULL";
const INSERT_TASK_SQL: &str = "INSERT INTO tasks (id,project_id,track_id,epic_id,task_number,task_key,title,description,\
                     status,position,deadline,created_by,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,\
                     'planning',?9,?10,?11,?12,?12)";
/// Moves a task, and gives it the next completion order when it enters Done.
/// A task that enters In Progress or In Review without a start of work gets
/// one; it keeps it until it goes back to Planning.
const MOVE_TASK_SQL: &str = "UPDATE tasks SET status=?1,position=?2,completed_at=CASE WHEN status=?1 THEN completed_at ELSE ?3 END,\
                     completion_order=CASE WHEN status=?1 THEN completion_order WHEN ?1='done' THEN (SELECT \
                     COALESCE(MAX(completion_order),0)+1 FROM tasks WHERE completion_order>0) ELSE 0 END,\
                     started_at=CASE WHEN ?1='planning' THEN NULL WHEN ?1 IN ('in_progress','in_review') AND \
                     status<>?1 THEN COALESCE(started_at,?4) ELSE started_at END,updated_at=?4,revision=revision+1 WHERE id=?5 AND revision=?6";

const ACTIVE_BLOCK_SQL: &str = "SELECT b.project_id,b.task_id,b.reason,b.revision FROM task_blocks b \
    JOIN tasks t ON t.id=b.task_id AND t.deleted_at IS NULL WHERE b.id=?1 AND b.resolved_at IS NULL";
const POOL_ITEM_SQL: &str = "SELECT project_id,scope,owner_user_id,title,description,created_at,revision \
                     FROM pool_items WHERE id=?1";

struct TrackRow {
    project_id: String,
    name: String,
    position: i64,
    revision: i64,
}
impl TrackRow {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            project_id: row.get(0)?,
            name: row.get(1)?,
            position: row.get(2)?,
            revision: row.get(3)?,
        })
    }
}

struct EpicRow {
    project_id: String,
    track_id: String,
    title: String,
    description: String,
    start_date: String,
    end_date: Option<String>,
    state: String,
    position: i64,
    revision: i64,
}
impl EpicRow {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            project_id: row.get(0)?,
            track_id: row.get(1)?,
            title: row.get(2)?,
            description: row.get(3)?,
            start_date: row.get(4)?,
            end_date: row.get(5)?,
            state: row.get(6)?,
            position: row.get(7)?,
            revision: row.get(8)?,
        })
    }
}

struct MilestoneRow {
    project_id: String,
    title: String,
    description: String,
    milestone_date: String,
    revision: i64,
}
impl MilestoneRow {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            project_id: row.get(0)?,
            title: row.get(1)?,
            description: row.get(2)?,
            milestone_date: row.get(3)?,
            revision: row.get(4)?,
        })
    }
}

struct BlockRow {
    project_id: String,
    task_id: String,
    reason: String,
    revision: i64,
}
impl BlockRow {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            project_id: row.get(0)?,
            task_id: row.get(1)?,
            reason: row.get(2)?,
            revision: row.get(3)?,
        })
    }
}
