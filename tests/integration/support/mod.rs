//! Helpers that several areas share: data directories, accounts, actors, a
//! seeded project, commands, database reads, the application, outbox
//! delivery, HTTP helpers and waiting. An area may also use another area's
//! helpers to check that area's contract, as `docs` does with `mcp`. The first
//! scratch directory turns off SQLite's disk flushes in the process, and
//! `with_instant_busy_timeout` runs a test that waits for SQLite's busy
//! timeout without the wait; see `sqlite`.
//!
//! Accounts that sign in are created through the application's own account
//! and session services, then keep a cheap hash of their password; see
//! `add_user`. A seeded project inserts its rows directly for speed; its
//! people have no password, but their sessions work; see `seed_project`.

pub mod http;
mod project;
mod sqlite;

use std::{
    io::Write,
    path::Path,
    sync::{
        OnceLock,
        atomic::{AtomicU16, Ordering},
    },
    time::{Duration, Instant},
};

use oneloop::{
    AppState, Application, Config, Db,
    auth::{
        Actor, ActorSource, AuthService, IssuedSession, LoginResult, NewUser, create_user,
        password::PasswordPolicy,
    },
    collaboration::{CollaborationOperation, CollaborationRuntime},
    command::Command,
    db::{DataLayout, migrate},
    domain::DomainOperation,
    timezone::TimeZone,
};
use serde_json::Value;
use tempfile::TempDir;

pub use project::{Role, SeededProject, add_people, seed_project, seeded_project, session_cookie};
pub use sqlite::with_instant_busy_timeout;

const PASSWORD: &str = "test-only-password-012345";

/// The current Unix time in seconds, as the application records it.
pub fn now() -> i64 {
    oneloop::clock::unix_now().unwrap()
}

/// An empty private directory under Cargo's scratch directory for integration tests.
pub fn scratch_dir() -> TempDir {
    sqlite::skip_disk_flushes();
    let mut builder = tempfile::Builder::new();
    builder.prefix("oneloop-");
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700));
    builder.tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

/// A data directory holding a freshly migrated database.
///
/// The schema is migrated once per test process and each test receives a
/// private copy of the resulting database file, which is much cheaper than
/// replaying the migration. Migration tests call `migrate` directly.
pub fn data_dir() -> TempDir {
    static TEMPLATE: OnceLock<Vec<u8>> = OnceLock::new();
    let template = TEMPLATE.get_or_init(|| {
        let root = scratch_dir();
        migrate(root.path(), None).expect("migrate the template database");
        let wal = root.path().join("oneloop.sqlite3-wal");
        assert!(
            std::fs::metadata(&wal).map_or(true, |metadata| metadata.len() == 0),
            "the template database must be fully checkpointed"
        );
        std::fs::read(DataLayout::new(root.path()).database()).expect("read the template")
    });
    let root = scratch_dir();
    let layout = DataLayout::new(root.path());
    // Creating the runtime directories up front lets `Db::open` skip its
    // durable directory syncs, which dominate fixture cost on macOS.
    for directory in [
        layout.files(),
        layout.staging(),
        layout.keys(),
        layout.previews(),
    ] {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(directory).unwrap();
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(layout.database())
        .unwrap()
        .write_all(template)
        .unwrap();
    root
}

/// The migrations of earlier releases, as `db migrate` applied them.
const EARLIER_MIGRATIONS: [(i64, &str, &str); 8] = [
    (
        1,
        "initial",
        include_str!("../../../migrations/0001_initial.sql"),
    ),
    (
        2,
        "knowledge",
        include_str!("../../../migrations/0002_knowledge.sql"),
    ),
    (
        3,
        "file_deletion_provenance",
        include_str!("../../../migrations/0003_file_deletion_provenance.sql"),
    ),
    (
        4,
        "done_order",
        include_str!("../../../migrations/0004_done_order.sql"),
    ),
    (5, "undo", include_str!("../../../migrations/0005_undo.sql")),
    (
        6,
        "completion_order",
        include_str!("../../../migrations/0006_completion_order.sql"),
    ),
    (
        7,
        "upload_replaces",
        include_str!("../../../migrations/0007_upload_replaces.sql"),
    ),
    (
        8,
        "task_checklist",
        include_str!("../../../migrations/0008_task_checklist.sql"),
    ),
];

/// Creates `oneloop.sqlite3` in `root` at schema `version`, as an earlier
/// release left it: 2 is 0.1.0-rc.2's, 3 is `main`'s before 0.1.0-rc.4. Returns
/// a connection for adding rows before an upgrade.
pub fn database_at_schema(root: &Path, version: i64) -> rusqlite::Connection {
    use sha2::{Digest, Sha256};
    let connection = rusqlite::Connection::open(root.join("oneloop.sqlite3")).unwrap();
    // Stored triggers need the server's Unicode lower-case function.
    connection
        .create_scalar_function(
            "oneloop_lower",
            1,
            rusqlite::functions::FunctionFlags::SQLITE_UTF8
                | rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,
            |context| Ok(context.get::<String>(0)?.to_lowercase()),
        )
        .unwrap();
    connection.execute_batch("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)").unwrap();
    for (version, name, sql) in EARLIER_MIGRATIONS.into_iter().take(version as usize) {
        connection.execute_batch(sql).unwrap();
        connection
            .execute(
                "INSERT INTO schema_migrations VALUES(?1,?2,?3,1)",
                rusqlite::params![version, name, hex::encode(Sha256::digest(sql.as_bytes()))],
            )
            .unwrap();
        connection
            .pragma_update(None, "user_version", version)
            .unwrap();
    }
    connection
}

/// A fresh migrated data directory and an open database handle.
pub fn database() -> (TempDir, Db) {
    let root = data_dir();
    let db = Db::open(root.path()).expect("open current database");
    (root, db)
}

/// The one row that `sql` selects, as one value or a tuple, such as a count
/// or `(state, size)`. Prefer an API read when one shows the same thing.
pub async fn query_one<T: Selected>(
    db: &Db,
    sql: &str,
    params: impl rusqlite::Params + Send + 'static,
) -> T {
    let sql = sql.to_owned();
    db.run(move |connection| Ok(connection.query_one(&sql, params, T::read)?))
        .await
        .unwrap()
}

/// Whether the search index holds these letters of a word, also when no search
/// finds the word any more. A page of the index leaves out the letters that a
/// word shares with the one before it, so look for its last ones.
pub async fn search_index_holds(db: &Db, letters: &'static str) -> bool {
    let sql = "SELECT count(*)>0 FROM search_index_data WHERE instr(block,CAST(?1 AS BLOB))>0";
    query_one(db, sql, [letters]).await
}

/// What `query_one` reads from a row: one value, or a tuple of values.
pub trait Selected: Sized + Send + 'static {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self>;
}

macro_rules! selected {
    ($($value:ty),*) => {$(
        impl Selected for $value {
            fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
                row.get(0)
            }
        }
    )*};
}
selected!(bool, i64, String, Vec<u8>, Option<i64>, Option<String>);

macro_rules! selected_tuple {
    ($($column:ident),+) => {
        impl<$($column: rusqlite::types::FromSql + Send + 'static),+> Selected for ($($column,)+) {
            fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
                row.try_into()
            }
        }
    };
}
selected_tuple!(A, B);
selected_tuple!(A, B, C);
selected_tuple!(A, B, C, D);

/// Configuration for an in-process application backed by `root`.
pub fn config(root: &Path, public_url: &str, extra: &[(&str, &str)]) -> Config {
    let mut values = vec![
        ("ONELOOP_PUBLIC_URL", public_url),
        ("ONELOOP_DATA_DIR", root.to_str().unwrap()),
    ];
    values.extend_from_slice(extra);
    Config::from_os_iter(values).unwrap()
}

/// The in-process application for `db` in `root`, served at `public_url`.
pub fn app(root: &Path, db: &Db, public_url: &str, extra: &[(&str, &str)]) -> Application {
    oneloop::application(AppState::new(config(root, public_url, extra), db.clone()))
}

/// UTC from the timezone database built into oneloop.
pub fn utc() -> TimeZone {
    TimeZone::built_in("UTC").unwrap()
}

/// A loopback port that is free now, from the range reserved for servers
/// started by local tests. Ports are handed out once per test process.
pub fn free_port() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(19800);
    loop {
        let port = NEXT.fetch_add(1, Ordering::Relaxed);
        assert!(port < 19900, "no free test port in 19800-19899");
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
}

/// Waits for the effect of a detached background task that has no completion
/// signal, such as cleanup spawned when a handle is dropped. `check` returns
/// `Some` once the effect is visible; the wait fails after ten seconds.
pub async fn eventually<T>(what: &str, mut check: impl AsyncFnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(value) = check().await {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting until {what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// A Work command for `DomainService::execute`.
pub fn command(
    operation: DomainOperation,
    payload: Value,
    key: &str,
    revision: Option<i64>,
) -> Command<DomainOperation> {
    Command {
        operation,
        payload,
        idempotency_key: key.into(),
        expected_revision: revision,
    }
}

/// A discussion or Inbox command for `CollaborationService::execute`, such as
/// `discussion.comment.create`.
pub fn collaboration_command(
    operation: &str,
    payload: Value,
    key: &str,
    revision: Option<i64>,
) -> Command<CollaborationOperation> {
    Command {
        operation: CollaborationOperation::parse(operation).expect("a collaboration operation"),
        payload,
        idempotency_key: key.into(),
        expected_revision: revision,
    }
}

/// Delivers every outbox message that is ready now.
pub async fn drain(runtime: &CollaborationRuntime) {
    let worker = runtime.worker();
    while worker.run_once().await.unwrap() {}
}

/// A cached browser actor, for tests that deliberately bypass authentication
/// or exercise stale credentials.
pub fn browser_actor(
    id: &str,
    display_name: &str,
    session_id: &str,
    authenticated_at: i64,
) -> Actor {
    Actor {
        user_id: id.into(),
        username: id.into(),
        display_name: display_name.into(),
        is_admin: false,
        must_change_password: false,
        authenticated_at,
        source: ActorSource::BrowserSession {
            session_id: session_id.into(),
        },
    }
}

/// The account service with the default password rules.
pub fn auth_service(db: &Db) -> AuthService {
    AuthService::new(db.clone(), PasswordPolicy::default())
}

/// Creates an account whose display name is its username, then signs it in.
///
/// The account gets the real rules and password hash. Then the hash is
/// replaced with an Argon2id hash of the same password at the lowest cost.
/// Sign-in reads the cost from the stored hash, so each sign-in to a fixture
/// account takes microseconds, not a full hash in the four password workers
/// that all tests share. The `auth` tests create their own accounts, and a
/// changed password gets the real cost again.
pub async fn add_user(db: &Db, username: &str, admin: bool) -> IssuedSession {
    let input = NewUser {
        display_name: username.to_owned(),
        username: username.to_owned(),
        password: PASSWORD.into(),
        is_admin: admin,
        must_change_password: false,
    };
    db.transaction(move |tx| {
        let user = create_user(tx, input, now(), &PasswordPolicy::default())?;
        tx.execute(
            "UPDATE users SET password_hash=?1 WHERE id=?2",
            rusqlite::params![low_cost_hash(PASSWORD), user.id],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    match auth_service(db)
        .login(username, PASSWORD, Default::default(), None)
        .await
        .unwrap()
    {
        LoginResult::Authenticated(session) => session,
        LoginResult::SessionLimit { .. } => panic!("fixture reached the session limit"),
    }
}

/// `password` as an Argon2id hash at the lowest cost Argon2 allows.
fn low_cost_hash(password: &str) -> String {
    use argon2::{Algorithm, Argon2, Params, Version, password_hash::PasswordHasher};
    let params = Params::new(Params::MIN_M_COST, Params::MIN_T_COST, 1, None).unwrap();
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password(password.as_bytes())
        .unwrap()
        .to_string()
}

/// A migrated instance with one signed-in administrator named `owner`.
pub struct TestInstance {
    pub root: TempDir,
    pub db: Db,
    pub owner: IssuedSession,
}

impl TestInstance {
    pub async fn new() -> Self {
        let (root, db) = database();
        let owner = add_user(&db, "owner", true).await;
        Self { root, db, owner }
    }
}
