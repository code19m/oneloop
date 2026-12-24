//! Domain commands: the operations, what each needs, and their payloads,
//! with the values they share, such as `TaskStatus`.
use serde::{Deserialize, Serialize};

use crate::{
    access::{McpRoute, McpTool, Need},
    collaboration::MentionToken,
};

/// Patch fields distinguish omission (keep) from an explicit null (clear).
fn nullable_patch<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// How long a deleted task, comment, attachment or logged event can be
/// restored. Its content stays until then, and maintenance removes it soon
/// after.
pub const UNDO_WINDOW_SECONDS: i64 = 5 * 60;

/// Refuses a restore once the Undo window has passed, when maintenance may
/// already have removed the content.
pub(crate) fn require_undo_window(item: &str, deleted_at: i64, now: i64) -> crate::AppResult<()> {
    if now.saturating_sub(deleted_at) < UNDO_WINDOW_SECONDS {
        return Ok(());
    }
    Err(crate::AppError::PreconditionFailed(format!(
        "the {item} was deleted more than {} minutes ago and can no longer be restored",
        UNDO_WINDOW_SECONDS / 60
    )))
}

crate::command::operations! {
    /// Stable command vocabulary shared by HTTP and MCP adapters, with what
    /// each operation says about `expectedRevision`.
    pub enum DomainOperation {
        CreateProject = "project.create" => Create,
        UpdateProject = "project.update" => Existing,
        DeleteProject = "project.delete" => Existing,
        AddMembership = "membership.add" => Create,
        UpdateMembership = "membership.update" => Existing,
        RemoveMembership = "membership.remove" => Existing,
        CreateTrack = "track.create" => Create,
        UpdateTrack = "track.update" => Existing,
        ReorderTrack = "track.reorder" => Existing,
        DeleteTrack = "track.delete" => Existing,
        CreateEpic = "epic.create" => Create,
        UpdateEpic = "epic.update" => Existing,
        CompleteEpic = "epic.complete" => Existing,
        ReopenEpic = "epic.reopen" => Existing,
        DeleteEpic = "epic.delete" => Existing,
        RestoreEpic = "epic.restore" => Existing,
        CreateMilestone = "milestone.create" => Create,
        UpdateMilestone = "milestone.update" => Existing,
        DeleteMilestone = "milestone.delete" => Existing,
        CreateTask = "task.create" => Create,
        UpdateTask = "task.update" => Existing,
        MoveTask = "task.move" => Existing,
        DeleteTask = "task.delete" => Existing,
        RestoreTask = "task.restore" => Existing,
        BlockTask = "task.block" => Existing,
        UpdateBlockReason = "task.block.update" => Existing,
        UnblockTask = "task.unblock" => Existing,
        UnblockAndCompleteTask = "task.unblock-and-complete" => Existing,
        AddChecklistItem = "task.checklist.add" => Create,
        UpdateChecklistItem = "task.checklist.update" => Existing,
        MoveChecklistItem = "task.checklist.move" => Existing,
        DeleteChecklistItem = "task.checklist.delete" => Existing,
        LogTaskEvent = "task.event.log" => Create,
        DeleteTaskEvent = "task.event.delete" => Existing,
        RestoreTaskEvent = "task.event.restore" => Existing,
        CreatePoolItem = "pool.create" => Create,
        UpdatePoolItem = "pool.update" => Existing,
        DeletePoolItem = "pool.delete" => Existing,
        PromotePoolItem = "pool.promote" => Existing,
    }
}

/// What a domain operation needs from its caller. A retry checks it again
/// before it returns the stored result.
#[derive(Clone, Copy)]
pub(crate) enum Access {
    /// An administrator in the browser.
    Admin,
    /// An administrator in the browser who signed in recently.
    SensitiveAdmin,
    /// Access to the project, and an MCP client's destructive scope when
    /// `destructive`.
    Project { need: Need, destructive: bool },
}

impl DomainOperation {
    /// The access each handler checks. A personal Pool item needs only read
    /// access and the private Pool; its handlers and retries check that.
    pub(crate) fn access(self) -> Access {
        let project = |need, destructive| Access::Project { need, destructive };
        match self {
            Self::CreateProject
            | Self::UpdateProject
            | Self::AddMembership
            | Self::UpdateMembership
            | Self::RemoveMembership => Access::Admin,
            Self::DeleteProject => Access::SensitiveAdmin,
            Self::CreateTrack
            | Self::UpdateTrack
            | Self::ReorderTrack
            | Self::CreateEpic
            | Self::UpdateEpic
            | Self::CompleteEpic
            | Self::ReopenEpic
            | Self::CreateMilestone
            | Self::UpdateMilestone => project(Need::Roadmap, false),
            // Restoring is the Undo of a deletion, so it needs what deleting needs.
            Self::DeleteTrack | Self::DeleteEpic | Self::RestoreEpic | Self::DeleteMilestone => {
                project(Need::Roadmap, true)
            }
            Self::CreateTask
            | Self::UpdateTask
            | Self::MoveTask
            | Self::BlockTask
            | Self::UpdateBlockReason
            | Self::UnblockTask
            | Self::UnblockAndCompleteTask
            | Self::AddChecklistItem
            | Self::UpdateChecklistItem
            | Self::MoveChecklistItem
            | Self::LogTaskEvent
            | Self::CreatePoolItem
            | Self::UpdatePoolItem
            | Self::PromotePoolItem => project(Need::Board, false),
            // Restoring is the Undo of a deletion, so it needs what deleting needs.
            Self::DeleteTask
            | Self::RestoreTask
            | Self::DeleteChecklistItem
            | Self::DeleteTaskEvent
            | Self::RestoreTaskEvent
            | Self::DeletePoolItem => project(Need::Board, true),
        }
    }

    pub(crate) fn mcp_route(self) -> McpRoute {
        match self {
            Self::CreateProject
            | Self::UpdateProject
            | Self::DeleteProject
            | Self::AddMembership
            | Self::UpdateMembership
            | Self::RemoveMembership => McpRoute::Administration,
            Self::RestoreTask | Self::RestoreEpic | Self::RestoreTaskEvent => McpRoute::Undo,
            Self::DeleteTrack
            | Self::DeleteEpic
            | Self::DeleteMilestone
            | Self::DeleteTask
            | Self::DeleteChecklistItem
            | Self::DeleteTaskEvent
            | Self::DeletePoolItem => McpRoute::Tool(McpTool::Destructive),
            Self::CreateTrack
            | Self::UpdateTrack
            | Self::ReorderTrack
            | Self::CreateEpic
            | Self::UpdateEpic
            | Self::CompleteEpic
            | Self::ReopenEpic
            | Self::CreateMilestone
            | Self::UpdateMilestone
            | Self::CreateTask
            | Self::UpdateTask
            | Self::MoveTask
            | Self::BlockTask
            | Self::UpdateBlockReason
            | Self::UnblockTask
            | Self::UnblockAndCompleteTask
            | Self::AddChecklistItem
            | Self::UpdateChecklistItem
            | Self::MoveChecklistItem
            | Self::LogTaskEvent
            | Self::CreatePoolItem
            | Self::UpdatePoolItem
            | Self::PromotePoolItem => McpRoute::Tool(McpTool::Work),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectCreate {
    pub name: String,
    pub task_prefix: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectUpdate {
    pub project_id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub task_prefix: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectDelete {
    pub project_id: String,
    pub confirmed_name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MembershipCreate {
    pub project_id: String,
    pub user_id: String,
    #[serde(default)]
    pub manage_roadmap: bool,
    #[serde(default)]
    pub manage_board: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MembershipUpdate {
    pub project_id: String,
    pub user_id: String,
    pub manage_roadmap: bool,
    pub manage_board: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MembershipDelete {
    pub project_id: String,
    pub user_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrackCreate {
    pub project_id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrackUpdate {
    pub track_id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrackReorder {
    pub track_id: String,
    pub position: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EntityId {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EpicCreate {
    pub project_id: String,
    pub track_id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub start_date: String,
    #[serde(default)]
    pub end_date: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EpicUpdate {
    pub epic_id: String,
    #[serde(default)]
    pub track_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub start_date: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable_patch",
        skip_serializing_if = "Option::is_none"
    )]
    pub end_date: Option<Option<String>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MilestoneCreate {
    pub project_id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub milestone_date: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MilestoneUpdate {
    pub milestone_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub milestone_date: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Planning,
    InProgress,
    InReview,
    Done,
}

impl TaskStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Planning => "planning",
            Self::InProgress => "in_progress",
            Self::InReview => "in_review",
            Self::Done => "done",
        }
    }
}

/// Creates a task at the top of Planning, on the track that `trackId` names
/// or, without one, on the track of the epic that `epicId` names.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskCreate {
    pub project_id: String,
    #[serde(default)]
    pub track_id: Option<String>,
    /// An open epic on the task's track; omit it for a task without an epic.
    #[serde(default)]
    pub epic_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub deadline: Option<String>,
    #[serde(default)]
    pub assignee_ids: Vec<String>,
    /// Checklist item titles, in order: at most 50, each one line of at most 140 characters.
    #[serde(default)]
    pub checklist: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskUpdate {
    /// Task ID or key, such as `WEB-042`.
    pub task_id: String,
    /// Moves the task to another track of its project. Its epic, which is on
    /// the old track, is cleared unless `epicId` names one on the new track.
    #[serde(default)]
    pub track_id: Option<String>,
    /// An open epic on the task's track, or null for no epic.
    #[serde(
        default,
        deserialize_with = "nullable_patch",
        skip_serializing_if = "Option::is_none"
    )]
    pub epic_id: Option<Option<String>>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable_patch",
        skip_serializing_if = "Option::is_none"
    )]
    pub deadline: Option<Option<String>>,
    #[serde(default)]
    pub assignee_ids: Option<Vec<String>>,
}

/// Moves a task to `status`, at the place that one of `position`, `beforeTaskId` and `afterTaskId` gives. Without a place, the task goes to the top of the column; a move within the task's own column needs one.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskMove {
    /// Task ID or key, such as `WEB-042`.
    pub task_id: String,
    pub status: TaskStatus,
    /// The task's index in the column, counted from 0 at the top, without the task itself.
    #[serde(default)]
    pub position: Option<usize>,
    /// The ID or key of a task in the column; the task goes just above it.
    #[serde(default)]
    pub before_task_id: Option<String>,
    /// The ID or key of a task in the column; the task goes just below it.
    #[serde(default)]
    pub after_task_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskBlock {
    /// Task ID or key, such as `WEB-042`.
    pub task_id: String,
    pub reason: String,
    #[serde(default)]
    pub mentions: Vec<MentionToken>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlockReasonUpdate {
    pub block_id: String,
    pub reason: String,
    #[serde(default)]
    pub mentions: Vec<MentionToken>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskUnblock {
    /// Task ID or key, such as `WEB-042`.
    pub task_id: String,
    #[serde(default)]
    pub resolution: Option<String>,
}

/// Adds an item at the end of a task's checklist.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChecklistItemAdd {
    /// Task ID or key, such as `WEB-042`.
    pub task_id: String,
    /// One line of at most 140 characters.
    pub title: String,
}

/// Changes a checklist item's title, whether it is done, or both.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChecklistItemUpdate {
    pub item_id: String,
    /// One line of at most 140 characters.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub done: Option<bool>,
}

/// Moves a checklist item to the place that one of `position`, `beforeItemId` and `afterItemId` gives.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChecklistItemMove {
    pub item_id: String,
    /// The item's index in the checklist, counted from 0 at the top, without the item itself.
    #[serde(default)]
    pub position: Option<usize>,
    /// The ID of another item of the checklist; the item goes just above it.
    #[serde(default)]
    pub before_item_id: Option<String>,
    /// The ID of another item of the checklist; the item goes just below it.
    #[serde(default)]
    pub after_item_id: Option<String>,
}

/// What an event starts: work in a stage, or waiting in the current one.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum EventStart {
    Plan,
    Build,
    Test,
    Review,
    Ship,
    Waiting,
}

/// Logs an event in a task's Activity, which shows how long each stage worked and waited: Plan, Build, Test, Review and Ship. Log the turning points of the work, about ten on a big task, not its small steps: what starts, what waits for someone, what came back, and how tests and reviews came out. Each event lasts until the next one, so the end of a stage needs no event; work counts for at most 2 hours after an event. The card's moves and blocks count without an event. The answer has the `place` the event put the task in and, while its time runs, how it is `running`: as `work`, as `waiting`, or still `queued`, since a task waits only once a stage has started.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskEventLog {
    /// Task ID or key, such as `WEB-042`.
    pub task_id: String,
    #[schemars(description = event_names_for_agents())]
    pub event: String,
    /// Only for a name of your own: what the event starts. Omit it for an event that marks a moment.
    #[serde(default)]
    pub starts: Option<EventStart>,
    /// What came out, or a link: at most 500 characters.
    #[serde(default)]
    pub note: String,
    /// When it happened, in Unix seconds and not rounded to the minute. Without it, the event happens now.
    #[serde(default)]
    pub at: Option<i64>,
}

fn event_names_for_agents() -> String {
    format!(
        "A ready name, or one line of your own of at most 60 characters. Each ready name knows what it does. {}",
        super::stages::names::described()
    )
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum PoolScope {
    Personal,
    Team,
}

impl PoolScope {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Personal => "personal",
            Self::Team => "team",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PoolItemCreate {
    pub project_id: String,
    pub scope: PoolScope,
    pub title: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PoolItemUpdate {
    pub pool_item_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PoolItemPromote {
    pub pool_item_id: String,
    /// The new task's track, as in `task.create`.
    #[serde(default)]
    pub track_id: Option<String>,
    /// The new task's epic, as in `task.create`.
    #[serde(default)]
    pub epic_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub deadline: Option<String>,
    #[serde(default)]
    pub assignee_ids: Vec<String>,
}
