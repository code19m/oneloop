use super::*;

/// The database file's path, for the child process that probes its locks.
#[cfg(unix)]
const LOCK_PROBE_ENV: &str = "SQLITE_LOCK_PROBE_DATABASE";

/// SQLite's shared-lock bytes on the database file (`SHARED_FIRST`,
/// `SHARED_SIZE`). A WAL connection keeps a read lock there while it is open,
/// and a closing SQLite client treats a free range as "no one else is using
/// the WAL", so it checkpoints and deletes it.
#[cfg(unix)]
const SHARED_RANGE: (u64, u64) = (0x4000_0002, 510);

#[cfg(unix)]
#[tokio::test]
async fn growing_the_pool_keeps_sqlite_lock_on_the_database_file() {
    let (_root, db) = migrated_db();
    // Hold the pool's only connection, so the next operation opens another.
    let (taken, wait_until_taken) = tokio::sync::oneshot::channel();
    let (release, wait_for_release) = std::sync::mpsc::channel::<()>();
    let holder = tokio::spawn({
        let db = db.clone();
        async move {
            db.run(move |_| {
                let _ = taken.send(());
                let _ = wait_for_release.recv();
                Ok(())
            })
            .await
        }
    });
    wait_until_taken.await.unwrap();
    let users: i64 = db
        .run(|connection| {
            Ok(connection.query_row("SELECT count(*) FROM users", [], |row| row.get(0))?)
        })
        .await
        .unwrap();
    assert_eq!(users, 0);

    // A process never conflicts with its own POSIX locks, so ask from another.
    let probe = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "db::tests::report_database_lock_holder",
            "--ignored",
            "--nocapture",
        ])
        .env(LOCK_PROBE_ENV, db.layout().database())
        .output()
        .unwrap();
    release.send(()).unwrap();
    holder.await.unwrap().unwrap();
    let stdout = String::from_utf8_lossy(&probe.stdout);
    assert!(probe.status.success(), "{stdout}");
    assert!(
        stdout.contains(&format!("lock holder: {}\n", std::process::id())),
        "{stdout}"
    );
}

#[cfg(unix)]
#[test]
#[ignore = "run only as a subprocess of the lock test above"]
fn report_database_lock_holder() {
    use rustix::process::{Flock, FlockOffsetType, FlockType, fcntl_getlk};
    let Some(path) = std::env::var_os(LOCK_PROBE_ENV) else {
        return;
    };
    let file = File::open(path).unwrap();
    let holder = fcntl_getlk(
        &file,
        &Flock {
            start: SHARED_RANGE.0,
            length: SHARED_RANGE.1,
            pid: None,
            typ: FlockType::WriteLock,
            offset_type: FlockOffsetType::Set,
        },
    )
    .unwrap();
    match holder {
        Some(lock) if lock.typ == FlockType::ReadLock => println!(
            "lock holder: {}",
            lock.pid.map_or(0, |pid| pid.as_raw_nonzero().get())
        ),
        other => println!("no read lock: {other:?}"),
    }
}

#[test]
fn a_lock_ends_with_its_guard_while_another_program_starts() {
    let root = tempfile::tempdir().unwrap();
    let layout = DataLayout::new(root.path());
    let lock = layout.try_backup_lock().unwrap().unwrap();
    // What a program that is being started holds until it runs.
    let copy = lock.try_clone().unwrap();
    assert!(layout.try_backup_lock().unwrap().is_none());
    drop(lock);
    assert!(layout.try_backup_lock().unwrap().is_some());
    drop(copy);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_waiting_for_the_data_lock_goes_before_later_file_operations() {
    let (root, db) = migrated_db();
    // A file operation is under way when a backup asks for the lock alone.
    let running = db.acquire_data_lease().await.unwrap();
    let layout = db.layout().clone();
    let waiting = std::thread::spawn(move || layout.open_exclusive_lock());
    let intent = open_lock_file(&root.path().join(DATA_INTENT_FILE)).unwrap();
    let deadline = Instant::now() + ADMISSION_TIMEOUT;
    while Instant::now() < deadline && intent.try_lock_shared().is_ok() {
        intent.unlock().unwrap();
        tokio::task::yield_now().await;
    }
    // One that starts now waits until the backup is done.
    let later = tokio::spawn({
        let db = db.clone();
        async move { db.acquire_data_lease().await }
    });
    drop(running);
    let exclusive = tokio::task::spawn_blocking(move || waiting.join().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert!(!later.is_finished());
    drop(exclusive);
    later.await.unwrap().unwrap();
}
