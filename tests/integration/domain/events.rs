use super::*;
use oneloop::{command::CommandResult, domain::UNDO_WINDOW_SECONDS};

/// The minute a test starts in. Its times count back from there, so the
/// minutes between two of them are exact.
#[derive(Clone, Copy)]
struct Minute(i64);

impl Minute {
    fn now() -> Self {
        Self(now() / 60)
    }

    fn ago(self, minutes: i64) -> i64 {
        (self.0 - minutes) * 60
    }
}

/// Adds task `ONE-1` in `p1`, and returns its ID.
async fn old_task(f: &Fixture, created_at: i64) -> String {
    f.db.transaction(move |tx| {
        tx.execute(
            "INSERT INTO tasks(id,project_id,track_id,epic_id,task_number,task_key,title,status,position,created_at,updated_at)
             VALUES('old','p1','tr1','e1',1,'ONE-1','Old task','planning',0,?1,?1)",
            [created_at],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    "old".into()
}

/// Runs a command as `actor`, with a key of its own.
async fn run(
    f: &Fixture,
    actor: &Actor,
    operation: DomainOperation,
    payload: Value,
    revision: Option<i64>,
) -> Result<CommandResult, AppError> {
    let key = uuid::Uuid::now_v7().to_string();
    f.service
        .execute(actor, command(operation, payload, &key, revision))
        .await
}

/// Logs an event on the old task as the manager, and returns it.
async fn log(f: &Fixture, event: Value) -> Value {
    let mut payload = json!({"taskId":"ONE-1"});
    payload
        .as_object_mut()
        .unwrap()
        .extend(event.as_object().unwrap().clone());
    let logged = run(f, &f.manager, DomainOperation::LogTaskEvent, payload, None).await;
    logged.unwrap().entities[0].clone()
}

/// The names of the task's logged events, as a member reads them.
async fn events(f: &Fixture, task: &str) -> Vec<String> {
    let times = f.service.task_times(&f.member, task.into()).await.unwrap();
    times
        .events
        .into_iter()
        .map(|event| event.entry.item.name)
        .collect()
}

#[tokio::test]
async fn a_logged_event_starts_the_time_of_a_stage() {
    let (f, start) = (fixture().await, Minute::now());
    old_task(&f, start.ago(100)).await;
    let (note, at) = ("Branch one-1", start.ago(90));
    let started = log(&f, json!({"event":"build STARTED","note":note,"at":at})).await;
    assert_eq!(
        started,
        json!({"entityType":"taskEvent","id":started["id"],"name":"Build started","note":note,
               "at":at,"loggedAt":started["loggedAt"],"authorId":"u1","authorName":"Manager",
               "revision":1,"place":"build","minutes":started["minutes"],"silentAt":at + 7200,
               "running":"work"})
    );
    let own = json!({"event":"Design sync","starts":"waiting","at":start.ago(60)});
    let own = log(&f, own).await;
    assert_eq!([&own["place"], &own["running"]], ["build", "waiting"]);
    let failed = json!({"event":"Tests failed","at":start.ago(50)});
    assert_eq!(log(&f, failed).await["failed"], true);

    let read = f.service.task_activity(&f.member, "ONE-1".into()).await;
    let read = serde_json::to_value(read.unwrap()).unwrap();
    let [queue, build] = [&read["visits"][0], &read["visits"][1]];
    assert_eq!(
        (&queue["place"], &build["place"]),
        (&json!("queue"), &json!("build"))
    );
    assert_eq!(queue["entries"][0]["card"]["eventType"], "task.created");
    assert_eq!(queue["entries"][0]["minutes"]["queued"], 10);
    let [first, second, last] = [0, 1, 2].map(|index| &build["entries"][index]);
    assert_eq!(first["event"]["id"], started["id"]);
    assert_eq!(
        first["minutes"],
        json!({"work":30,"waiting":0,"noActivity":0})
    );
    assert_eq!(
        second["minutes"],
        json!({"work":0,"waiting":10,"noActivity":0})
    );
    assert_eq!(last["running"], "waiting");
}

#[tokio::test]
async fn logging_refuses_what_the_clock_or_the_page_cannot_use() {
    let (f, start) = (fixture().await, Minute::now());
    old_task(&f, start.ago(60)).await;
    for (event, field) in [
        (json!({"event":"  "}), "event"),
        (json!({"event":"Two\nlines"}), "event"),
        (json!({"event":"x".repeat(61)}), "event"),
        (json!({"event":"plan ready","starts":"build"}), "starts"),
        (json!({"event":"Demo","starts":"nap"}), "starts"),
        (json!({"event":"Demo","note":"x".repeat(501)}), "note"),
        (json!({"event":"Demo","at":now() + 3600}), "at"),
        (json!({"event":"Demo","at":start.ago(61)}), "at"),
    ] {
        let mut payload = event.clone();
        payload["taskId"] = json!("ONE-1");
        let refused = run(&f, &f.manager, DomainOperation::LogTaskEvent, payload, None).await;
        assert!(
            matches!(&refused, Err(AppError::Validation { field: named, .. }) if named == field),
            "{event}: {refused:?}"
        );
    }
}

#[tokio::test]
async fn a_task_holds_500_events_and_an_agent_reads_the_newest_100() {
    use DomainOperation::{DeleteTaskEvent as Delete, LogTaskEvent as Log};
    let (f, start) = (fixture().await, Minute::now());
    let task = old_task(&f, start.ago(60)).await;
    f.db.transaction(move |tx| {
        tx.execute(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500)
             INSERT INTO task_events(id,task_id,name,happened_at,author_id,created_at)
             SELECT 'e'||i,'old','Demo '||i,?1+i,'u1',?1+i FROM n",
            [start.ago(60)],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    let read = events(&f, &task).await;
    assert_eq!(
        (read.len(), &*read[0], &*read[99]),
        (100, "Demo 401", "Demo 500")
    );

    let demo = json!({"taskId":"ONE-1","event":"Demo"});
    let refused = run(&f, &f.manager, Log, demo.clone(), None).await;
    assert!(
        matches!(&refused, Err(AppError::PreconditionFailed(message)) if message.contains("500")),
        "{refused:?}"
    );
    // A deleted event makes room for another.
    let first = json!({"id":"e1"});
    run(&f, &f.manager, Delete, first, Some(1)).await.unwrap();
    run(&f, &f.manager, Log, demo, None).await.unwrap();
}

#[tokio::test]
async fn an_event_on_a_finished_task_starts_nothing() {
    let (f, start) = (fixture().await, Minute::now());
    old_task(&f, start.ago(60)).await;
    f.db.transaction(move |tx| {
        tx.execute(
            "UPDATE tasks SET status='done',completed_at=?1 WHERE id='old'",
            [start.ago(30)],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    for (minutes, place) in [(20, "done"), (40, "ship")] {
        let deploy = json!({"event":"Deploy started","at":start.ago(minutes)});
        let deploy = log(&f, deploy).await;
        assert_eq!(
            (&deploy["place"], &deploy["running"]),
            (&json!(place), &Value::Null)
        );
    }
}

#[tokio::test]
async fn an_event_is_its_authors_and_an_admins_to_delete_and_to_restore() {
    let f = fixture().await;
    let task = old_task(&f, now()).await;
    f.db.run(|connection| {
        connection.execute(
            "UPDATE project_memberships SET manage_board=1 WHERE user_id='u3'",
            [],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    let other_manager = support::browser_actor("u3", "Assignee", "s-u3", now());
    let payload = json!({"taskId":"ONE-1","event":"Demo"});
    let refused = run(&f, &f.member, DomainOperation::LogTaskEvent, payload, None).await;
    assert!(matches!(refused, Err(AppError::Forbidden)), "{refused:?}");

    let event = json!({"id":log(&f, json!({"event":"Demo"})).await["id"]});
    let change = async |actor, operation, revision| {
        run(&f, actor, operation, event.clone(), Some(revision)).await
    };
    use DomainOperation::{DeleteTaskEvent as Delete, RestoreTaskEvent as Restore};
    let refused = change(&other_manager, Delete, 1).await;
    assert!(matches!(refused, Err(AppError::Forbidden)), "{refused:?}");
    let stale = change(&f.manager, Delete, 2).await;
    assert!(
        matches!(stale, Err(AppError::RevisionConflict { .. })),
        "{stale:?}"
    );
    change(&f.admin, Delete, 1).await.unwrap();
    assert!(events(&f, &task).await.is_empty());
    let again = change(&f.manager, Delete, 2).await;
    assert!(matches!(again, Err(AppError::Conflict(_))), "{again:?}");
    let refused = change(&other_manager, Restore, 2).await;
    assert!(matches!(refused, Err(AppError::Forbidden)), "{refused:?}");
    let restored = change(&f.manager, Restore, 2).await.unwrap();
    assert_eq!(
        (
            &restored.entities[0]["name"],
            &restored.entities[0]["revision"]
        ),
        (&json!("Demo"), &json!(3))
    );
    assert_eq!(events(&f, &task).await, ["Demo"]);
    let live = change(&f.manager, Restore, 3).await;
    assert!(matches!(live, Err(AppError::Conflict(_))), "{live:?}");

    change(&f.manager, Delete, 3).await.unwrap();
    f.db.run(|connection| {
        connection.execute(
            "UPDATE task_events SET deleted_at=deleted_at-?1",
            [UNDO_WINDOW_SECONDS],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    let late = change(&f.manager, Restore, 4).await;
    assert!(
        matches!(&late, Err(AppError::PreconditionFailed(message)) if message.contains("5 minutes")),
        "{late:?}"
    );
}

#[tokio::test]
async fn a_deleted_event_leaves_its_text_nowhere_but_in_its_row() {
    let f = fixture().await;
    old_task(&f, now()).await;
    let payload = json!({"taskId":"ONE-1","event":"Secret name","note":"Secret note"});
    let send = async || {
        let log = command(DomainOperation::LogTaskEvent, payload.clone(), "log", None);
        f.service.execute(&f.manager, log).await.unwrap()
    };
    let event = send().await.entities[0].clone();
    let id = json!({"id":event["id"]});
    let delete = DomainOperation::DeleteTaskEvent;
    let deleted = run(&f, &f.manager, delete, id, Some(1)).await.unwrap();
    let retried = send().await;
    assert!(retried.replayed);
    assert_eq!(retried.entities, deleted.entities);
    let texts: (i64, i64, i64) = query_one(
        &f.db,
        "SELECT (SELECT COUNT(*) FROM task_events WHERE note='Secret note'),
                (SELECT COUNT(*) FROM idempotency_keys WHERE response_json LIKE '%Secret%'),
                (SELECT COUNT(*) FROM activity_events
                 WHERE COALESCE(before_json,'')||COALESCE(after_json,'')||metadata_json LIKE '%Secret%')",
        [],
    )
    .await;
    assert_eq!(texts, (1, 0, 0), "its row, retries, audit trail");
}

#[tokio::test]
async fn logged_events_stay_out_of_the_feeds_and_name_their_task_to_open_pages() {
    let f = fixture().await;
    let task = old_task(&f, now()).await;
    let event = log(&f, json!({"event":"Demo"})).await;
    let feed = CollaborationService::new(f.db.clone())
        .activity(&f.member, "p1", Some(&task), None, Some(100))
        .await
        .unwrap();
    assert!(feed.items.is_empty());
    let hint: String = query_one(
        &f.db,
        "SELECT payload_json FROM outbox_messages ORDER BY id DESC LIMIT 1",
        [],
    )
    .await;
    let hint: Value = serde_json::from_str(&hint).unwrap();
    assert_eq!(
        [&hint["entityType"], &hint["entityId"], &hint["taskId"]],
        [&json!("task_event"), &event["id"], &json!(task)]
    );
}
