//! Shared product-domain services used by the browser API and MCP.
//!
//! Transport handlers deliberately do not contain product rules. Every write
//! enters through [`DomainService::execute`], which performs authorization,
//! optimistic concurrency, idempotency, persistence, audit recording and
//! outbox enqueueing in one database transaction.

mod models;
mod reads;
mod service;
mod types;

pub use crate::paging::PageQuery;
pub use models::*;
pub use reads::{
    BoardQuery, BoardViewQuery, BootstrapQuery, LanesQuery, ListKind, NAMED_TASKS_LIMIT, PoolQuery,
    RoadmapListQuery, RoadmapWindow, SearchQuery, TaskFilter,
};
pub use service::DomainService;
pub use types::*;

pub(crate) use reads::{forget_deleted_texts, resolve_task_id};
