use super::*;
use oneloop::{command::CommandResult, domain::UNDO_WINDOW_SECONDS};

/// Whole minutes before now, so the times between two of them are exact.
fn ago(minutes: i64) -> i64 {
    now() / 60 * 60 - minutes * 60
}

/// Adds task `ONE-1` in `p1`, created `minutes` ago, and returns its ID.
async fn old_task(f: &Fixture, minutes: i64) -> String {
    let created_at = ago(minutes);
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
    let f = fixture().await;
    let task = old_task(&f, 100).await;
    let note = "Branch one-1";
    let started = log(
        &f,
        json!({"event":"build STARTED","note":note,"at":ago(90)}),
    )
    .await;
    assert_eq!(
        started,
        json!({"entityType":"taskEvent","id":started["id"],"projectId":"p1","taskId":task,
               "name":"Build started","effect":"Starts Build","note":note,"at":ago(90),
               "loggedAt":started["loggedAt"],"authorId":"u1","authorName":"Manager","revision":1})
    );
    let own = json!({"event":"Design sync","starts":"waiting","at":ago(60)});
    assert_eq!(log(&f, own).await["effect"], "Starts waiting");
    let failed = log(&f, json!({"event":"Tests failed","at":ago(50)})).await;
    assert_eq!(
        (&failed["effect"], &failed["failed"]),
        (&Value::Null, &json!(true))
    );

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
    let f = fixture().await;
    old_task(&f, 60).await;
    for (event, field) in [
        (json!({"event":"  "}), "event"),
        (json!({"event":"Two\nlines"}), "event"),
        (json!({"event":"x".repeat(61)}), "event"),
        (json!({"event":"plan ready","starts":"build"}), "starts"),
        (json!({"event":"Demo","starts":"nap"}), "starts"),
        (json!({"event":"Demo","note":"x".repeat(501)}), "note"),
        (json!({"event":"Demo","at":now() + 120}), "at"),
        (json!({"event":"Demo","at":ago(61)}), "at"),
    ] {
        let mut payload = event.clone();
        payload["taskId"] = json!("ONE-1");
        let refused = run(&f, &f.manager, DomainOperation::LogTaskEvent, payload, None).await;
        assert!(
            matches!(&refused, Err(AppError::Validation { field: named, .. }) if named == field),
            "{event}: {refused:?}"
        );
    }
    f.db.transaction(|tx| {
        tx.execute_batch(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500)
             INSERT INTO task_events(id,task_id,name,happened_at,author_id,created_at)
             SELECT 'e'||i,'old','Demo',1,'u1',1 FROM n",
        )?;
        Ok(())
    })
    .await
    .unwrap();
    let payload = json!({"taskId":"ONE-1","event":"Demo"});
    let refused = run(
        &f,
        &f.manager,
        DomainOperation::LogTaskEvent,
        payload.clone(),
        None,
    )
    .await;
    assert!(matches!(refused, Err(AppError::Conflict(_))), "{refused:?}");
    // A removed event makes room for another.
    let one = json!({"id":"e1"});
    run(
        &f,
        &f.manager,
        DomainOperation::DeleteTaskEvent,
        one,
        Some(1),
    )
    .await
    .unwrap();
    run(&f, &f.manager, DomainOperation::LogTaskEvent, payload, None)
        .await
        .unwrap();
}

#[tokio::test]
async fn an_event_on_a_finished_task_starts_nothing() {
    let f = fixture().await;
    old_task(&f, 60).await;
    f.db.transaction(|tx| {
        tx.execute(
            "UPDATE tasks SET status='done',completed_at=?1 WHERE id='old'",
            [ago(30)],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    let deploy = |minutes| json!({"event":"Deploy started","at":ago(minutes)});
    assert_eq!(log(&f, deploy(20)).await["effect"], Value::Null);
    assert_eq!(log(&f, deploy(40)).await["effect"], "Starts Ship");
}

#[tokio::test]
async fn an_event_is_its_authors_and_an_admins_to_remove_and_to_restore() {
    let f = fixture().await;
    let task = old_task(&f, 60).await;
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
async fn a_removed_event_leaves_its_text_nowhere_but_in_its_row() {
    let f = fixture().await;
    old_task(&f, 60).await;
    let payload = json!({"taskId":"ONE-1","event":"Secret name","note":"Secret note"});
    let send = async || {
        let log = command(DomainOperation::LogTaskEvent, payload.clone(), "log", None);
        f.service.execute(&f.manager, log).await.unwrap()
    };
    let event = send().await.entities[0].clone();
    let id = json!({"id":event["id"]});
    let removed = run(
        &f,
        &f.manager,
        DomainOperation::DeleteTaskEvent,
        id,
        Some(1),
    )
    .await;
    let retried = send().await;
    assert!(retried.replayed);
    assert_eq!(retried.entities, removed.unwrap().entities);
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
    let task = old_task(&f, 60).await;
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
