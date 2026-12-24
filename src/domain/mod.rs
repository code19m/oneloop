//! Shared product-domain services used by the browser API and MCP.
//!
//! Transport handlers deliberately do not contain product rules. Every write
//! enters through [`DomainService::execute`], which performs authorization,
//! optimistic concurrency, idempotency, persistence, audit recording and
//! outbox enqueueing in one database transaction.

mod models;
mod reads;
mod service;
mod stages;
mod types;

pub use crate::paging::PageQuery;
pub use models::*;
pub use reads::{
    BoardQuery, BoardViewQuery, BootstrapQuery, LanesQuery, ListKind, NAMED_TASKS_LIMIT, PoolQuery,
    RoadmapListQuery, RoadmapWindow, SearchQuery, TaskFilter,
};
pub use service::DomainService;
pub use stages::{
    Entry, Minutes, Pace, Place, Stage, StageTime, Visit,
    names::{NameGroup, event_names},
};
pub use types::*;

pub(crate) use reads::resolve_task_id;
pub(crate) use service::purge_deleted_events;
