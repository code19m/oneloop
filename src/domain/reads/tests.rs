use super::board::{
    BLOCKED_COUNT_SQL, CHECKLIST_COUNTS_SQL, TASK_ASSIGNEES_SQL, TASK_BLOCKS_SQL,
    TASK_MENTIONS_SQL, TASK_VIEWS_SQL,
};
use super::lanes::{
    DONE_DAYS_SQL, LATE_PLANS_SQL, MARKS_SQL, NAMED_SQL, OPEN_SQL, OVERDUE_SQL, PLAN_DAYS_SQL,
    REACH_SQL, SECTION_COUNTS_SQL, SECTION_DONE_SQL, SECTION_OPEN_SQL, SECTION_PLANS_SQL, timeline,
};
use super::roadmap::{EPIC_SUMMARY_SQL, epics_on, local_midnight};
use super::search::ITEM_TEXTS_SQL;
use super::*;
use crate::auth::ActorSource;
use crate::db::{query_plan, query_plan_with};
use crate::domain::service::SEARCHES;
use jiff::{Timestamp, civil::date};

#[test]
fn epic_summary_uses_covering_index_and_preserves_local_day_boundaries() {
    let (_root, c) = crate::db::migrated_connection();
    c.execute_batch("INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
        INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('tr','p','Track',0,1,1);
        INSERT INTO epics(id,project_id,track_id,title,start_date,position,created_at,updated_at) VALUES('e','p','tr','Epic','2026-11-01',0,1,1),('empty','p','tr','Empty','2026-11-02',1,1,1);").unwrap();
    let zone = TimeZone::built_in("America/New_York").unwrap();
    let sunday = local_midnight(&zone, date(2026, 11, 1)).unwrap();
    let monday = local_midnight(&zone, date(2026, 11, 2)).unwrap();
    assert_eq!(monday - sunday, 25 * 3600);
    for (id, status, completed, deleted) in [
        (1, "done", None, None),
        (2, "done", Some(sunday - 1), None),
        (3, "done", Some(sunday), None),
        (4, "done", Some(monday - 1), None),
        (5, "done", Some(monday), None),
        (6, "done", Some(monday + 86400), None),
        (7, "planning", Some(monday), None),
        (8, "done", Some(monday), Some(1)),
    ] {
        c.execute("INSERT INTO tasks(id,project_id,track_id,epic_id,task_number,task_key,title,status,position,created_at,updated_at,completed_at,deleted_at) VALUES(?1,'p','tr','e',?2,?1,'Task',?3,?2,1,1,?4,?5)",params![format!("t{id}"),id,status,completed,deleted]).unwrap();
    }
    let result = epics_on(&c, "p", &zone, date(2026, 11, 2)).unwrap();
    let epic = result[0].summary.as_ref().unwrap();
    assert_eq!((epic.task_total, epic.task_done, epic.task_open), (7, 6, 1));
    assert_eq!(
        (epic.completed_this_week, epic.completed_since_start),
        (2, 4)
    );
    assert_eq!(epic.weekly_completions, vec![0, 0, 0, 0, 1, 2, 1]);
    let empty = result[1].summary.as_ref().unwrap();
    assert_eq!(empty.task_total, 0);
    assert_eq!(empty.weekly_completions, vec![0; 7]);
    let plan = query_plan(&c, EPIC_SUMMARY_SQL);
    assert!(
        !plan.contains("TEMP B-TREE") && plan.contains("COVERING INDEX tasks_project_summary_idx"),
        "{plan}"
    );
}

#[test]
fn the_blocked_count_reads_open_blocks_first_whatever_the_statistics() {
    let (_root, c) = crate::db::migrated_connection();
    // No statistics; statistics for `tasks` only, as `PRAGMA optimize` leaves
    // them while nobody has blocked a task; and statistics for both tables.
    // `ANALYZE sqlite_schema` makes SQLite load the rows written here.
    for statistics in [
        "",
        "ANALYZE sqlite_schema;
         INSERT INTO sqlite_stat1 VALUES('tasks','tasks_project_summary_idx','100000 1112 1112 1112 1112 1112'),
           ('tasks','sqlite_autoindex_tasks_1','100000 1');
         ANALYZE sqlite_schema;",
        "INSERT INTO sqlite_stat1 VALUES('task_blocks','task_blocks_one_open_idx','8 1');
         ANALYZE sqlite_schema;",
    ] {
        c.execute_batch(statistics).unwrap();
        let plan = query_plan(&c, BLOCKED_COUNT_SQL);
        assert!(
            plan.starts_with("SCAN b") && plan.contains("SEARCH t"),
            "{plan}"
        );
    }
}

mod epic_date_tests {
    use super::*;

    fn fixture(completed: &[i64], start: &str) -> rusqlite::Connection {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE epics(id TEXT,project_id TEXT,track_id TEXT,title TEXT,description TEXT,start_date TEXT,end_date TEXT,state TEXT,position INTEGER,revision INTEGER,deleted_at INTEGER);
            CREATE TABLE tasks(epic_id TEXT,project_id TEXT,status TEXT,completed_at INTEGER,deleted_at INTEGER);").unwrap();
        connection
            .execute(
                "INSERT INTO epics VALUES('e','p','t','Epic','',?1,NULL,'active',0,1,NULL)",
                [start],
            )
            .unwrap();
        for instant in completed {
            connection
                .execute(
                    "INSERT INTO tasks VALUES('e','p','done',?1,NULL)",
                    [instant],
                )
                .unwrap();
        }
        connection
    }

    #[test]
    fn throughput_uses_instance_midnight_and_monday_boundaries() {
        let zone = TimeZone::built_in("Pacific/Kiritimati").unwrap();
        let monday = date(2026, 9, 28);
        let boundary = local_midnight(&zone, monday).unwrap();
        let connection = fixture(&[boundary - 1, boundary, boundary + 1], "2026-09-01");
        for (offset, weekly, last) in [(-1, 3, 1), (0, 2, 2), (1, 2, 2)] {
            let instant = Timestamp::from_second(boundary + offset).unwrap();
            let today = zone.rules().to_datetime(instant).date();
            let epic = epics_on(&connection, "p", &zone, today)
                .unwrap()
                .remove(0)
                .summary
                .unwrap();
            assert_eq!(epic.completed_this_week, weekly);
            assert_eq!(epic.weekly_completions[6], last);
            assert_eq!(epic.completed_since_start, 3);
        }
    }

    #[test]
    fn throughput_buckets_cover_dst_midnight_gaps_and_skipped_dates() {
        for (name, year, month, day, hours) in [
            ("Pacific/Auckland", 2026, 9, 27, 23),
            ("America/Santiago", 2026, 9, 6, 23),
            ("Pacific/Apia", 2011, 12, 30, 0),
        ] {
            let zone = TimeZone::built_in(name).unwrap();
            let day = date(year, month, day);
            let next = day.tomorrow().unwrap();
            let start = local_midnight(&zone, day).unwrap();
            let end = local_midnight(&zone, next).unwrap();
            assert_eq!(end - start, hours * 3600, "{name}");
            let connection = fixture(&[start - 1, start, end - 1, end], &day.to_string());
            let epic = epics_on(&connection, "p", &zone, next)
                .unwrap()
                .remove(0)
                .summary
                .unwrap();
            assert_eq!(
                epic.weekly_completions[5],
                if hours == 0 { 0 } else { 2 },
                "{name}"
            );
            assert_eq!(
                epic.weekly_completions[6],
                if hours == 0 { 2 } else { 1 },
                "{name}"
            );
            assert_eq!(
                epic.completed_since_start,
                if hours == 0 { 2 } else { 3 },
                "{name}"
            );
        }
    }

    #[test]
    fn day_boundaries_follow_rule_changes_since_tzdb_2025b() {
        // British Columbia and Alberta stop falling back on 2026-11-01 (IANA
        // 2026b and 2026c), and Morocco moves from +01 to +00 on 2026-09-20
        // (2026c). With 2025b data these days were 25, 25 and 24 hours long.
        for (name, day, hours) in [
            ("America/Vancouver", date(2026, 11, 1), 24),
            ("America/Edmonton", date(2026, 11, 1), 24),
            ("Africa/Casablanca", date(2026, 9, 20), 25),
        ] {
            let zone = TimeZone::built_in(name).unwrap();
            let start = local_midnight(&zone, day).unwrap();
            let end = local_midnight(&zone, day.tomorrow().unwrap()).unwrap();
            assert_eq!(end - start, hours * 3600, "{name}");
        }
    }
}

#[test]
fn a_task_is_found_by_its_id_or_key_through_their_indexes_whatever_the_statistics() {
    let (_root, c) = crate::db::migrated_connection();
    // No statistics; those of an empty table, as `PRAGMA optimize` leaves
    // them before any task exists; and those of a large one.
    for statistics in [
        "",
        "ANALYZE;",
        "INSERT INTO sqlite_stat1 VALUES('tasks','sqlite_autoindex_tasks_1','100000 1'),
           ('tasks','sqlite_autoindex_tasks_2','100000 1');
         ANALYZE sqlite_schema;",
    ] {
        c.execute_batch(statistics).unwrap();
        let plan = query_plan(&c, TASK_BY_ID_OR_KEY_SQL);
        assert!(
            plan.matches("SEARCH tasks USING INDEX").count() == 2 && !plan.contains("SCAN"),
            "{statistics}\n{plan}"
        );
    }
}

#[test]
fn the_cards_of_a_page_are_read_by_their_ids_whatever_the_statistics() {
    // No statistics; and those the server gathers for one project of 450
    // tasks whose deleted tasks each have their own `deleted_at`
    // (`analyzed_tracks`), which make few tasks look live.
    let (_empty_root, empty) = crate::db::migrated_connection();
    let (_root, analyzed) = analyzed_tracks();
    let ids = r#"["t1","t2"]"#;
    for (name, c) in [("no statistics", &empty), ("analyzed", &analyzed)] {
        for (sql, wanted) in [
            (
                TASK_VIEWS_SQL,
                "USING INDEX sqlite_autoindex_tasks_1 (id=?)",
            ),
            (
                TASK_ASSIGNEES_SQL,
                "USING INDEX sqlite_autoindex_task_assignees_1 (task_id=?)",
            ),
            (
                TASK_BLOCKS_SQL,
                "USING INDEX task_blocks_one_open_idx (task_id=?)",
            ),
            (
                TASK_MENTIONS_SQL,
                "USING INDEX task_blocks_one_open_idx (task_id=?)",
            ),
            (
                CHECKLIST_COUNTS_SQL,
                "USING INDEX sqlite_autoindex_task_checklist_items_2 (task_id=?)",
            ),
        ] {
            let plan = if sql.contains("?2") {
                query_plan_with(c, sql, params![ids, false])
            } else {
                query_plan_with(c, sql, params![ids])
            };
            // Each table found by the IDs, none read whole or skipped through.
            let scans = plan
                .lines()
                .any(|step| step.contains("SCAN") && !step.contains("VIRTUAL TABLE"));
            assert!(
                plan.contains(wanted) && !scans && !plan.contains("ANY("),
                "{name}: {sql}\n{plan}"
            );
        }
    }
}

#[test]
fn checklist_counts_read_only_the_items_of_the_page() {
    let (_root, c) = crate::db::migrated_connection();
    let plan = query_plan(&c, CHECKLIST_COUNTS_SQL);
    assert!(
        plan.contains("SEARCH task_checklist_items USING INDEX") && !plan.contains("TEMP B-TREE"),
        "{plan}"
    );
}

/// A project of 400 tasks on three tracks, with deleted tasks that each have
/// their own `deleted_at`, and the statistics the server gathers for it. They
/// make SQLite think few tasks aren't deleted, so it reads a whole column by
/// `tasks_project_status_idx` unless a read names the track index. A read of
/// a track's tasks shows its plan here. Every task has a deadline, and done
/// tasks a completion time, as the Roadmap reads them.
fn analyzed_tracks() -> (tempfile::TempDir, rusqlite::Connection) {
    let (root, c) = crate::db::migrated_connection();
    c.execute_batch("INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
        INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('a','p','A',0,1,1),('b','p','B',1,1,1),('c','p','C',2,1,1);
        INSERT INTO epics(id,project_id,track_id,title,start_date,position,created_at,updated_at) VALUES('ea','p','a','A work','2026-01-01',0,1,1),('eb','p','b','B work','2026-01-01',1,1,1),('ec','p','c','C work','2026-01-01',2,1,1);").unwrap();
    let statuses = ["planning", "in_progress", "in_review", "done"];
    for n in 0..450_i64 {
        let deleted = (n >= 400).then_some(n);
        let track = ["a", "b", "c"][n as usize % 3];
        // Every fifth task is in its track's epic.
        let epic = (n % 5 == 0).then(|| format!("e{track}"));
        c.execute(
            "INSERT INTO tasks(id,project_id,track_id,epic_id,task_number,task_key,title,status,position,created_at,updated_at,deleted_at,deadline,completed_at)
             VALUES(?1,'p',?2,?3,?4,?1,'Task',?5,?4,1,1,?6,?7,CASE WHEN ?5='done' THEN 1781000000+?4 END)",
            params![format!("t{n}"), track, epic, n + 1, statuses[n as usize % 4], deleted, format!("2026-{:02}-10", n % 12 + 1)],
        )
        .unwrap();
    }
    c.execute_batch("ANALYZE").unwrap();
    (root, c)
}

thread_local! {
    static STATEMENTS: std::cell::RefCell<Vec<(String, i32)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The SQL of each statement that `run` makes `connection` execute, and how
/// many steps of SQLite's virtual machine it took.
fn statements(
    connection: &mut rusqlite::Connection,
    run: impl FnOnce(&rusqlite::Connection),
) -> Vec<(String, i32)> {
    STATEMENTS.with_borrow_mut(Vec::clear);
    connection
        .trace_v2(
            rusqlite::trace::TraceEventCodes::SQLITE_TRACE_PROFILE,
            Some(|event: rusqlite::trace::TraceEvent<'_>| {
                if let rusqlite::trace::TraceEvent::Profile(statement, _) = event {
                    let steps = statement.get_status(rusqlite::StatementStatus::VmStep);
                    STATEMENTS
                        .with_borrow_mut(|all| all.push((statement.sql().into_owned(), steps)));
                }
            }),
        )
        .unwrap();
    run(connection);
    connection
        .trace_v2(
            rusqlite::trace::TraceEventCodes::empty(),
            None::<fn(rusqlite::trace::TraceEvent<'_>)>,
        )
        .unwrap();
    STATEMENTS.take()
}

#[test]
fn reads_of_a_tracks_tasks_use_the_track_index_whatever_the_statistics() {
    let (_root, mut c) = analyzed_tracks();
    let plan = query_plan_with(&c, TRACK_CONTENTS_SQL, params!["p", "a"]);
    assert!(
        plan.contains(
            "SEARCH tasks USING COVERING INDEX tasks_project_track_status_idx (project_id=? AND track_id=?)"
        ),
        "{plan}"
    );
    // The Board's track filter, as a Board read runs it.
    let generation = board::task_page_generation(&c, "p").unwrap();
    let query = BoardQuery {
        project_id: "p".into(),
        status: TaskStatus::InProgress,
        cursor: None,
        limit: Some(50),
        filter: TaskFilter {
            track_ids: vec!["a".into()],
            ..Default::default()
        },
    };
    let mut page = None;
    let sql = statements(&mut c, |c| {
        page = Some(board::board_page_with_total(c, &query, None, generation).unwrap());
    });
    assert_eq!(page.unwrap().total, 33);
    let (filtered, _) = sql
        .iter()
        .find(|(sql, _)| sql.contains("track_id IN"))
        .expect("the track filter");
    let plan = query_plan_with(&c, filtered, params!["p", "in_progress", r#"["a"]"#, 51]);
    assert!(
        plan.contains("SEARCH t USING INDEX tasks_project_track_status_idx (project_id=? AND track_id=? AND status=?)"),
        "{plan}"
    );
}

#[test]
fn roadmap_reads_use_their_indexes_whatever_the_statistics() {
    for analyzed in [false, true] {
        let (_root, c) = if analyzed {
            analyzed_tracks()
        } else {
            crate::db::migrated_connection()
        };
        for (sql, parameters, expected) in [
            (
                SECTION_COUNTS_SQL,
                params!["p"],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_project_track_status_idx (project_id=?)",
                ][..],
            ),
            (
                OVERDUE_SQL,
                params!["p", "2026-06-10"],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_dated_plans_idx (project_id=? AND deadline>? AND deadline<?)",
                    "SEARCH tasks USING INDEX tasks_project_status_idx (project_id=? AND deleted_at=? AND status=?)",
                ],
            ),
            (
                REACH_SQL,
                params!["p"],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_project_done_completed_idx (project_id=? AND completed_at>?)",
                    "SEARCH tasks USING COVERING INDEX tasks_dated_plans_idx (project_id=? AND deadline>?)",
                ],
            ),
            (
                NAMED_SQL,
                params!["p", r#"["t1","t2"]"#],
                &["SEARCH t USING INDEX sqlite_autoindex_tasks_1 (id=?)"],
            ),
            (
                OPEN_SQL,
                params!["p"],
                &[
                    "SEARCH t USING INDEX tasks_project_status_idx (project_id=? AND deleted_at=? AND status=?)",
                    "SEARCH b USING INDEX task_blocks_one_open_idx (task_id=?)",
                ],
            ),
            (
                SECTION_OPEN_SQL,
                params!["p", "a", "ea"],
                &[
                    "SEARCH t USING INDEX tasks_project_track_status_idx (project_id=? AND track_id=? AND status=? AND epic_id=? AND deleted_at=?)",
                ],
            ),
            (
                LATE_PLANS_SQL,
                params!["p", "2026-06-10", 20],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_dated_plans_idx (project_id=? AND deadline>? AND deadline<?)",
                ],
            ),
            (
                DONE_DAYS_SQL,
                params!["p", 1781000000, 1782000000],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_project_done_completed_idx (project_id=? AND completed_at>? AND completed_at<?)",
                ],
            ),
            (
                PLAN_DAYS_SQL,
                params!["p", "2026-01-01", "2026-12-31"],
                &[
                    "SEARCH t USING COVERING INDEX tasks_dated_plans_idx (project_id=? AND deadline>? AND deadline<?)",
                ],
            ),
            (
                SECTION_DONE_SQL,
                params!["p", "a", "ea", 1781000000, 1782000000],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_project_done_completed_idx (project_id=? AND completed_at>? AND completed_at<?)",
                ],
            ),
            (
                SECTION_PLANS_SQL,
                params!["p", "a", "ea", "2026-01-01", "2026-12-31"],
                &[
                    "SEARCH tasks USING COVERING INDEX tasks_dated_plans_idx (project_id=? AND deadline>? AND deadline<?)",
                ],
            ),
            (
                MARKS_SQL,
                params![r#"["t1","t2"]"#],
                &["SEARCH t USING INDEX sqlite_autoindex_tasks_1 (id=?)"],
            ),
        ] {
            let plan = query_plan_with(&c, sql, parameters);
            for step in expected {
                assert!(plan.contains(step), "{analyzed}: {sql}\n{plan}");
            }
            assert!(
                !plan.contains("SCAN tasks") && !plan.contains("TEMP B-TREE"),
                "{analyzed}: {sql}\n{plan}"
            );
        }
    }
}

#[test]
fn the_roadmap_read_runs_the_same_statements_for_any_number_of_tracks_and_tasks() {
    let (_small_root, mut small) = crate::db::migrated_connection();
    small.execute_batch("INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
        INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('a','p','A',0,1,1);
        INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,status,position,created_at,updated_at,deadline,completed_at)
        VALUES('t1','p','a',1,'ONE-1','Task','in_progress',0,1,1,NULL,NULL),('t2','p','a',2,'ONE-2','Task','planning',0,1,1,'2026-01-10',NULL),
              ('t3','p','a',3,'ONE-3','Task','done',0,1,1,NULL,1781000000);").unwrap();
    let (_large_root, mut large) = analyzed_tracks();
    // Days with one task each, whose tasks come with the counts.
    large.execute_batch("INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,status,position,created_at,updated_at,deadline,completed_at)
        VALUES('alone-done','p','a',1001,'ONE-1001','Task','done',0,1,1,NULL,1772400000),('alone-plan','p','a',1002,'ONE-1002','Task','planning',0,1,1,'2026-03-02',NULL);").unwrap();
    let today = date(2026, 6, 10);
    let zone = TimeZone::built_in("UTC").unwrap();
    let query = LanesQuery {
        window: RoadmapWindow {
            from: Some("2026-01-01".into()),
            marks: Some(400),
            cell: Some(3),
            ..RoadmapWindow::default()
        },
        ..LanesQuery::default()
    };
    let run = |c: &mut rusqlite::Connection| {
        let mut read = None;
        let sql = statements(c, |c| {
            read = Some(timeline(c, "p", &zone, today, &query).unwrap().0)
        });
        (sql.len(), read.unwrap())
    };
    let (small_count, small_read) = run(&mut small);
    let (large_count, large_read) = run(&mut large);
    let marks = |read: &crate::domain::RoadmapTimeline| -> usize {
        read.days
            .sections
            .iter()
            .map(|section| section.marks.len())
            .sum()
    };
    assert_eq!(
        (
            small_read.open.len(),
            small_read.days.sections.len(),
            marks(&small_read)
        ),
        (1, 1, 2)
    );
    // Each track's own work and its epic; three bars at most in each.
    assert_eq!(large_read.sections.len(), 6);
    assert!(large_read.open.len() <= 18);
    assert_eq!(marks(&large_read), 2);
    assert_eq!(small_count, large_count);
}

fn person(id: &str, is_admin: bool) -> Actor {
    Actor {
        user_id: id.into(),
        username: id.into(),
        display_name: id.into(),
        is_admin,
        must_change_password: false,
        authenticated_at: 1,
        source: ActorSource::BrowserSession {
            session_id: id.into(),
        },
    }
}

fn search_query(query: &str) -> SearchQuery {
    SearchQuery {
        query: query.into(),
        project_id: None,
        cursor: None,
        limit: None,
    }
}

#[test]
fn the_texts_that_a_search_shows_are_read_through_their_indexes() {
    let (_root, fresh) = crate::db::migrated_connection();
    let (_root_too, analyzed) = analyzed_tracks();
    for c in [&fresh, &analyzed] {
        // The texts of a page of results, and of one task when it is written.
        for sql in [
            ITEM_TEXTS_SQL,
            "SELECT source_id,place,item_id FROM search_texts WHERE source_id=?1",
        ] {
            let plan = query_plan(c, sql);
            for table in ["tasks", "task_checklist_items", "comments"] {
                assert!(
                    plan.contains(&format!("SEARCH {table} "))
                        && !plan.contains(&format!("SCAN {table}")),
                    "{plan}"
                );
            }
        }
    }
}

#[test]
fn a_search_costs_as_much_as_it_finds_whatever_the_statistics() {
    const TASK: &str = "INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,position,created_at,updated_at)
        VALUES('t'||?1,'p','a',?1,'ONE-'||?1,'Payment',?1,1,1)";
    const EPIC: &str =
        "INSERT INTO epics(id,project_id,track_id,title,start_date,position,created_at,updated_at)
        VALUES('e'||?1,'p','a','Payment','2026-01-01',?1,1,1)";
    // A connection keeps the statistics from when it opened, also those of a
    // database that had a single task or epic then.
    for (insert, analyzed) in [(TASK, 1), (TASK, 200), (EPIC, 1), (EPIC, 200)] {
        let (_root, mut c) = crate::db::migrated_connection();
        c.execute_batch("INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
            INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('a','p','A',0,1,1);").unwrap();
        let add = |c: &rusqlite::Connection, numbers: std::ops::RangeInclusive<i64>| {
            for number in numbers {
                c.execute(insert, [number]).unwrap();
            }
        };
        let cost = |c: &mut rusqlite::Connection| {
            c.flush_prepared_statement_cache();
            let mut found = 0;
            let ran = statements(c, |c| {
                let query = search_query("payment");
                let results = search_connection(c, &person("ann", true), query).unwrap();
                found = results.tasks.unwrap().page.total + results.epics.unwrap().page.total;
            });
            (found, ran.iter().map(|(_, steps)| steps).sum::<i32>())
        };
        add(&c, 1..=analyzed);
        c.execute_batch("ANALYZE").unwrap();
        add(&c, analyzed + 1..=200);
        let (some, cost_of_some) = cost(&mut c);
        add(&c, 201..=400);
        let (twice, cost_of_twice) = cost(&mut c);
        assert_eq!((some, twice), (200, 400));
        assert!(
            cost_of_twice < cost_of_some * 3,
            "{cost_of_some} steps for {some}, {cost_of_twice} for {twice}: {insert}, {analyzed} analyzed"
        );
    }
}

#[tokio::test]
async fn a_persons_searches_take_turns_and_a_few_people_search_at_once() {
    let (_root, db) = crate::db::migrated_db();
    let now = crate::clock::unix_now().unwrap();
    db.transaction(move |tx| {
        for person in ["ann", "bob"] {
            tx.execute(
                "INSERT INTO users(id,username,display_name,password_hash,password_changed_at,created_at,updated_at)
                 VALUES(?1,?1,?1,'hash',1,1,1)",
                [person],
            )?;
            tx.execute(
                "INSERT INTO sessions(id,user_id,token_hash,created_at,last_activity_at,authenticated_at,idle_expires_at,absolute_expires_at)
                 VALUES(?1,?1,?1,1,1,1,?2,?2)",
                params![person, now + 3600],
            )?;
        }
        Ok(())
    })
    .await
    .unwrap();
    let service = DomainService::new(db, TimeZone::built_in("UTC").unwrap());
    let search = async |id: &str| {
        service
            .search(&person(id, false), search_query("schedule"))
            .await
    };
    let waits = async |id: &str| {
        tokio::time::pause();
        let waited = search(id).await;
        tokio::time::resume();
        assert!(
            matches!(waited, Err(AppError::Unavailable(_))),
            "{id}: {waited:?}"
        );
    };
    let running = service.searchers.claim("ann").ok().unwrap();
    search("bob").await.unwrap();
    waits("ann").await;
    drop(running);
    search("ann").await.unwrap();
    let mut running = Vec::new();
    for _ in 0..SEARCHES {
        running.push(service.searches.turn().await);
    }
    waits("bob").await;
    running.pop();
    search("bob").await.unwrap();
}
