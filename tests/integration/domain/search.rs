use super::*;
use oneloop::domain::{SearchGroup, SearchQuery, SearchResults};

async fn search(f: &Fixture, actor: &Actor, query: &str) -> SearchResults {
    f.service
        .search(
            actor,
            SearchQuery {
                query: query.into(),
                project_id: Some("p1".into()),
                cursor: None,
                limit: None,
            },
        )
        .await
        .unwrap()
}

/// Each result as `id place`, with what the place shows.
fn found(group: Option<&SearchGroup>) -> Vec<String> {
    group
        .into_iter()
        .flat_map(|group| &group.page.items)
        .map(|hit| {
            let place = format!("{:?}", hit.found_in).to_lowercase();
            [
                Some(&hit.id),
                Some(&place),
                hit.author.as_ref(),
                hit.excerpt.as_ref(),
            ]
            .into_iter()
            .flatten()
            .cloned()
            .collect::<Vec<_>>()
            .join(" ")
        })
        .collect()
}

/// Work to find: in `p1`, whose tasks had the prefix OLD before, in `p2`, which
/// the member can't open, and in `p3`, which they can.
async fn searchable() -> Fixture {
    let f = fixture().await;
    f.db.transaction(|tx| {
        tx.execute_batch(
            "INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p3','Project Three','W3',1,1);
             INSERT INTO project_prefixes(prefix,project_id,reserved_at) VALUES('W3','p3',1),('OLD','p1',1);
             INSERT INTO project_memberships(project_id,user_id,created_at,updated_at) VALUES('p3','u2',1,1);
             INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('tr3','p3','Track',0,1,1);",
        )?;
        for (number, (id, title, description, status, updated)) in [
            ("bell", "Qo\u{2bb}ng\u{2bb}iroq jadvali", "", "planning", 10),
            ("cafe", "Café payment schedule", "Totals per month", "planning", 20),
            ("late", "Remind about late payment", "", "done", 90),
            ("plan", "Move the schedule", "The payment day moves", "in_progress", 30),
            ("list", "Prepare the release", "🟢Launch with ₺1500", "planning", 40),
            ("talk", "Ask the bank", "", "planning", 50),
            ("gone", "Deleted payment", "", "planning", 60),
        ]
        .into_iter()
        .enumerate()
        {
            tx.execute(
                "INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,description,status,position,created_at,updated_at,deleted_at)
                 VALUES(?1,'p1','tr1',?2,?3,?4,?5,?6,?2,1,?7,?8)",
                params![id, number as i64 + 31, format!("ONE-{:03}", number + 31), title, description, status, updated, (id == "gone").then_some(1)],
            )?;
        }
        tx.execute_batch(
            "INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,description,position,created_at,updated_at)
             VALUES('two','p2','tr2',31,'TWO-031','Secret payment','Paymaster',1,1,99),
                   ('three','p3','tr3',31,'W3-031','Payment export','',1,1,99);
             INSERT INTO task_checklist_items(id,task_id,position,title,created_at,updated_at)
             VALUES('i1','list',0,'Check the totals',1,1),('i2','list',1,'Test the payment form',1,1);
             INSERT INTO comments(id,project_id,task_id,author_id,root_id,content,created_at,deleted_at)
             VALUES('c1','p1','talk','u1','c1','They confirmed the refund limit.',1,NULL),
                   ('c2','p1','talk','u2','c2','The bank asked again.',2,NULL),
                   ('c3','p1','talk','u1','c3','A deleted refund note.',3,3),
                   ('c4','p1','plan','u1','c4','Asked for a date.',4,NULL),
                   ('c5','p1','plan','u1','c5','No payment yet.',5,NULL);
             UPDATE epics SET title='Payments',description='**Refund** rules for the [bank](https://example.com/limits)' WHERE id='e1';",
        )?;
        Ok(())
    })
    .await
    .unwrap();
    f
}

#[tokio::test]
async fn each_word_is_found_wherever_a_task_or_epic_has_it_and_the_best_places_come_first() {
    let f = searchable().await;
    let cases: [(&str, &[&str], &[&str]); 21] = [
        // Words start with what is typed, in any order, case and spelling.
        ("SCHED pay cafe", &["cafe title"], &[]),
        ("qo'ng'iroq", &["bell title"], &[]),
        ("qongiroq", &["bell title"], &[]),
        ("ayment", &[], &[]),
        // Title, then description and checklist. Among equals the project on
        // screen, then open work, then the newest change.
        (
            "payment",
            &[
                "cafe title",
                "late title",
                "three title",
                "list checklist Test the payment form",
                "plan description The payment day moves",
            ],
            &["e1 title"],
        ),
        // The words may be in different places, and the excerpt shows what
        // the places before it lack, also when a newer comment has the rest.
        (
            "bank refund",
            &["talk comment Manager They confirmed the refund limit."],
            &["e1 description Refund rules for the bank"],
        ),
        (
            "asked payment",
            &["plan comment Manager Asked for a date."],
            &[],
        ),
        // A description shows its Markdown only when that hides a word.
        (
            "refund limits",
            &[],
            &["e1 description **Refund** rules for the [bank](https://example.com/limits)"],
        ),
        // A word starts after anything that is no letter or digit.
        ("launch", &["list description 🟢Launch with ₺1500"], &[]),
        ("1500", &["list description 🟢Launch with ₺1500"], &[]),
        (
            "release form",
            &["list checklist Test the payment form"],
            &[],
        ),
        // A task by its key, with any prefix its project had.
        ("ONE-031", &["bell key"], &[]),
        ("one31", &["bell key"], &[]),
        ("old 031", &["bell key"], &[]),
        ("https://example.com/#/task/ONE-031", &["bell key"], &[]),
        ("ONE-033 Remind about late payment", &["late key"], &[]),
        ("w331", &["three key"], &[]),
        // A number alone is a task of the project on screen.
        ("31", &["bell key"], &[]),
        // Nothing of a project the person can't open, or that is deleted.
        ("TWO-031", &[], &[]),
        ("secret", &[], &[]),
        ("ONE-037", &[], &[]),
    ];
    for (query, tasks, epics) in cases {
        let results = search(&f, &f.member, query).await;
        assert_eq!(found(results.tasks.as_ref()), tasks, "tasks for {query}");
        assert_eq!(found(results.epics.as_ref()), epics, "epics for {query}");
    }
}

#[tokio::test]
async fn a_misspelled_word_finds_close_matches_when_no_key_or_title_fits() {
    let f = searchable().await;
    let cases: [(&str, &[&str]); 11] = [
        // A letter missing, extra, wrong or swapped with the next.
        ("shedule", &["plan title", "cafe title"]),
        ("scheduule", &["plan title", "cafe title"]),
        ("schadule", &["plan title", "cafe title"]),
        ("cshedule", &[]),
        ("scehdule", &["plan title", "cafe title"]),
        // Two of them only from eight letters on.
        ("scehduel", &["plan title", "cafe title"]),
        ("relaese", &["list title"]),
        ("rleaes", &[]),
        // Short words and numbers have to be right.
        ("bnk", &[]),
        ("2027", &[]),
        // The rest of the words are found as ever.
        ("shedule totals", &["cafe description Totals per month"]),
    ];
    for (query, close) in cases {
        let results = search(&f, &f.member, query).await;
        assert_eq!(found(results.close.as_ref()), close, "{query}");
    }
    // An exact result isn't a close one too, and a name that fits needs no
    // guess.
    let results = search(&f, &f.member, "moves").await;
    assert_eq!(
        found(results.tasks.as_ref()),
        ["plan description The payment day moves"]
    );
    assert_eq!(results.close.unwrap().page.total, 0);
    assert!(search(&f, &f.member, "payment").await.close.is_none());
}

#[tokio::test]
async fn a_search_never_tells_which_words_other_projects_have() {
    let f = searchable().await;
    // `Paymaster` is only in a project that the member can't open, and nothing
    // is close to `waymastr`.
    let answer = async |actor: &Actor, query: &str| {
        let results = search(&f, actor, query).await;
        serde_json::to_string(&results).unwrap().replace(query, "")
    };
    assert_eq!(
        answer(&f.member, "paymastr").await,
        answer(&f.member, "waymastr").await
    );
    let close = search(&f, &f.manager, "paymastr").await.close.unwrap();
    assert_eq!(close.words, ["paymastr", "paymaster"]);
    assert_eq!(close.page.total, 1);
    // Every close word counts. With a limit, a word of another project could
    // push out one of the member's own.
    f.db.transaction(|tx| {
        let words: Vec<_> = (100..160).map(|end| format!("budgat{end}")).collect();
        tx.execute(
            "UPDATE tasks SET description=?1 WHERE id='plan'",
            [words.join(" ")],
        )?;
        tx.execute("UPDATE tasks SET title='Budgatzz' WHERE id='talk'", [])?;
        Ok(())
    })
    .await
    .unwrap();
    let close = search(&f, &f.member, "budget").await.close.unwrap();
    assert_eq!(close.page.total, 2);
}

#[tokio::test]
async fn a_group_continues_after_its_last_result_while_the_work_changes() {
    let f = searchable().await;
    let page = async |cursor: Option<String>| {
        let query = SearchQuery {
            query: "payment".into(),
            project_id: Some("p1".into()),
            cursor,
            limit: Some(2),
        };
        f.service.search(&f.member, query).await.unwrap()
    };
    let first = page(None).await;
    assert!(first.epics.is_some());
    let mut group = first.tasks.unwrap();
    assert_eq!(group.page.total, 5);
    // Without its first result the group is shorter, and nothing is skipped.
    f.db.transaction(|tx| {
        tx.execute("UPDATE tasks SET deleted_at=1 WHERE id='cafe'", [])?;
        Ok(())
    })
    .await
    .unwrap();
    let mut ids = Vec::new();
    loop {
        ids.extend(group.page.items.into_iter().map(|hit| hit.id));
        let Some(cursor) = group.page.next_cursor else {
            break;
        };
        let next = page(Some(cursor)).await;
        assert!(next.epics.is_none() && next.close.is_none());
        group = next.tasks.unwrap();
        assert_eq!(group.page.total, 4);
    }
    assert_eq!(ids, ["cafe", "late", "three", "list", "plan"]);
}

#[tokio::test]
async fn a_query_with_too_little_to_look_for_is_refused() {
    let f = fixture().await;
    let query = SearchQuery {
        query: "a".into(),
        project_id: None,
        cursor: None,
        limit: None,
    };
    let refused = f.service.search(&f.member, query).await;
    assert!(
        matches!(refused, Err(AppError::Validation { .. })),
        "{refused:?}"
    );
}

#[tokio::test]
async fn the_index_follows_every_change_of_the_work() {
    let f = searchable().await;
    let discussion = CollaborationService::new(f.db.clone());
    let revision = async |table: &str, id: &str| -> i64 {
        query_one(
            &f.db,
            &format!("SELECT revision FROM {table} WHERE id=?1"),
            [id.to_owned()],
        )
        .await
    };
    let work = async |operation, payload, revision| {
        let key = uuid::Uuid::now_v7().to_string();
        let result = f
            .service
            .execute(&f.manager, command(operation, payload, &key, revision))
            .await;
        result.unwrap().entities[0]["id"]
            .as_str()
            .map(str::to_owned)
    };
    let discuss = async |operation: &str, payload, revision| {
        let key = uuid::Uuid::now_v7().to_string();
        let result = discussion
            .execute(
                &f.manager,
                collaboration_command(operation, payload, &key, revision),
            )
            .await;
        result.unwrap().entities[0]["id"]
            .as_str()
            .map(str::to_owned)
    };
    // Every search finds `zebra` where the work has it now.
    let zebra = async |expected: &[&str], when: &str| {
        let results = search(&f, &f.manager, "zebra").await;
        let shown = [found(results.tasks.as_ref()), found(results.epics.as_ref())].concat();
        assert_eq!(shown, expected, "{when}");
    };
    use DomainOperation as Do;
    let task = work(
        Do::CreateTask,
        json!({"projectId":"p1","trackId":"tr1","title":"A zebra","checklist":["Feed"]}),
        None,
    )
    .await
    .unwrap();
    zebra(&[&format!("{task} title")], "a new task").await;
    work(
        Do::UpdateTask,
        json!({"taskId":task,"title":"A horse","description":"Zebra stripes"}),
        Some(1),
    )
    .await;
    zebra(
        &[&format!("{task} description Zebra stripes")],
        "an edited task",
    )
    .await;
    work(
        Do::UpdateTask,
        json!({"taskId":task,"description":""}),
        Some(2),
    )
    .await;
    zebra(&[], "a removed description").await;

    let item = work(
        Do::AddChecklistItem,
        json!({"taskId":task,"title":"Call the zebra"}),
        None,
    )
    .await
    .unwrap();
    zebra(
        &[&format!("{task} checklist Call the zebra")],
        "a new checklist item",
    )
    .await;
    work(
        Do::UpdateChecklistItem,
        json!({"itemId":item,"title":"Call the vet"}),
        Some(1),
    )
    .await;
    zebra(&[], "an edited checklist item").await;
    work(
        Do::UpdateChecklistItem,
        json!({"itemId":item,"title":"Zebra again"}),
        Some(2),
    )
    .await;
    work(Do::DeleteChecklistItem, json!({"id":item}), Some(3)).await;
    zebra(&[], "a deleted checklist item").await;

    let comment = discuss(
        "discussion.comment.create",
        json!({"taskId":task,"content":"Where is it?"}),
        None,
    )
    .await
    .unwrap();
    zebra(&[], "a comment about something else").await;
    discuss(
        "discussion.comment.edit",
        json!({"commentId":comment,"content":"The zebra ran"}),
        Some(1),
    )
    .await;
    let in_comment = format!("{task} comment Manager The zebra ran");
    zebra(&[&in_comment], "an edited comment").await;
    discuss(
        "discussion.comment.delete",
        json!({"commentId":comment}),
        Some(2),
    )
    .await;
    zebra(&[], "a deleted comment").await;
    discuss(
        "discussion.comment.restore",
        json!({"commentId":comment}),
        Some(3),
    )
    .await;
    zebra(&[&in_comment], "a restored comment").await;

    let now = revision("tasks", &task).await;
    work(Do::DeleteTask, json!({"id":task}), Some(now)).await;
    zebra(&[], "a deleted task").await;
    work(Do::RestoreTask, json!({"id":task}), Some(now + 1)).await;
    zebra(&[&in_comment], "a restored task").await;

    let epic = work(
        Do::CreateEpic,
        json!({"projectId":"p1","trackId":"tr1","title":"Zebra crossing","startDate":"2026-01-01"}),
        None,
    )
    .await
    .unwrap();
    let in_epic = format!("{epic} title");
    zebra(&[&in_comment, &in_epic], "a new epic").await;
    work(
        Do::UpdateEpic,
        json!({"epicId":epic,"title":"Crossing"}),
        Some(1),
    )
    .await;
    zebra(&[&in_comment], "an edited epic").await;

    // A deleted project takes its texts with it.
    let delete = json!({"projectId":"p1","confirmedName":"Project One"});
    let delete = command(Do::DeleteProject, delete, "delete", Some(1));
    f.service.execute(&f.admin, delete).await.unwrap();
    zebra(&[], "a deleted project").await;
    let entries: (i64, i64) = query_one(
        &f.db,
        "SELECT (SELECT count(*) FROM search_entries),(SELECT count(*) FROM search_texts)",
        [],
    )
    .await;
    assert_eq!(entries.0, entries.1);
}
