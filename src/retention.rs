//! Removes expired transient rows, such as old sessions and used OAuth
//! codes, and the words of deleted texts from the search index, a batch at a
//! time. Audit history is never removed.
use rusqlite::{Connection, params};

use crate::{AppResult, Db};

const DAY: i64 = 24 * 60 * 60;

/// Rows removed per table and pass, so one pass never holds the writer long.
const BATCH: i64 = 500;

/// Each table's prune, with the age its rows must reach. The `sessions`,
/// `mcp_tokens` and `mcp_grants` filters repeat their retention index
/// expressions in migrations/0001_initial.sql exactly: SQLite uses an
/// expression index only for the same expression, so another spelling, or a
/// parameter in place of `2592000`, scans the whole table without an error.
const PRUNES: [(&str, i64); 11] = [
    (
        "DELETE FROM outbox_messages WHERE rowid IN (SELECT rowid FROM outbox_messages WHERE delivered_at<=?1 AND rowid<>(SELECT MAX(rowid) FROM outbox_messages) LIMIT ?2)",
        7 * DAY,
    ),
    (
        "DELETE FROM sessions WHERE rowid IN (SELECT rowid FROM sessions WHERE MIN(COALESCE(revoked_at,absolute_expires_at),idle_expires_at,absolute_expires_at)<=?1 LIMIT ?2)",
        30 * DAY,
    ),
    (
        "DELETE FROM oauth_authorization_codes WHERE rowid IN (SELECT rowid FROM oauth_authorization_codes WHERE (grant_id IS NULL AND (expires_at<=?1 OR used_at IS NOT NULL)) OR grant_id IN (SELECT id FROM mcp_grants WHERE revoked_at IS NOT NULL OR expires_at<=?1) LIMIT ?2)",
        0,
    ),
    (
        "DELETE FROM oauth_authorization_requests WHERE rowid IN (SELECT rowid FROM oauth_authorization_requests WHERE expires_at<=?1 OR consumed_at IS NOT NULL LIMIT ?2)",
        0,
    ),
    (
        "DELETE FROM mcp_tokens WHERE rowid IN (SELECT rowid FROM mcp_tokens WHERE MIN(expires_at,COALESCE(revoked_at,expires_at))<=?1 LIMIT ?2)",
        90 * DAY,
    ),
    // Before `mcp_grants`, so a grant whose receipts expired goes in the same pass.
    (
        "DELETE FROM idempotency_keys WHERE rowid IN (SELECT rowid FROM idempotency_keys WHERE expires_at<=?1 LIMIT ?2)",
        0,
    ),
    (
        "DELETE FROM mcp_grants WHERE rowid IN (SELECT rowid FROM mcp_grants g WHERE MIN(expires_at,COALESCE(revoked_at,expires_at),COALESCE(last_used_at,created_at)+2592000)<=?1 AND NOT EXISTS(SELECT 1 FROM mcp_tokens t WHERE t.grant_id=g.id) AND NOT EXISTS(SELECT 1 FROM activity_events a WHERE a.actor_mcp_grant_id=g.id) AND NOT EXISTS(SELECT 1 FROM notification_events n WHERE n.actor_mcp_grant_id=g.id) AND NOT EXISTS(SELECT 1 FROM idempotency_keys i WHERE i.actor_mcp_grant_id=g.id) AND NOT EXISTS(SELECT 1 FROM file_deletion_jobs j WHERE j.actor_mcp_grant_id=g.id) LIMIT ?2)",
        90 * DAY,
    ),
    (
        "DELETE FROM file_leases WHERE rowid IN (SELECT rowid FROM file_leases WHERE expires_at<=?1 LIMIT ?2)",
        0,
    ),
    (
        "DELETE FROM oauth_registration_attempts WHERE rowid IN (SELECT rowid FROM oauth_registration_attempts WHERE created_at<=?1 LIMIT ?2)",
        3600,
    ),
    (
        "DELETE FROM oauth_clients WHERE rowid IN (SELECT rowid FROM oauth_clients WHERE last_used_at IS NULL AND created_at<=?1 LIMIT ?2)",
        DAY,
    ),
    (
        "DELETE FROM mcp_file_transfers WHERE rowid IN (SELECT rowid FROM mcp_file_transfers WHERE expires_at<=?1 LIMIT ?2)",
        0,
    ),
];

/// Removes at most one batch from each table; the maintenance loop retries
/// errors after a minute. Returns whether a table had a full batch, so a
/// backlog that grows faster than one batch an hour gets the next pass soon.
/// Refresh-family evidence stays 90 days after expiry or revocation, and a
/// grant that audit events name stays, so app attribution never disappears.
pub async fn prune_transient_state(db: &Db, now: i64) -> AppResult<bool> {
    db.transaction(move |tx| {
        let mut more = false;
        for (sql, age) in PRUNES {
            more |= tx.execute(sql, params![now - age, BATCH])? as i64 >= BATCH;
        }
        Ok(more)
    })
    .await
}

/// Pages of the search index rewritten in one step, so other writes wait only
/// shortly, and the most steps of one pass, which are enough for 800 MB.
const INDEX_PAGES: i64 = 200;
const INDEX_STEPS: usize = 1000;

/// Rewrites the search index without the words of deleted texts and of texts
/// before they were edited. No search finds them, but the index keeps them
/// until it rewrites the part of itself that has them. When other writes cut a
/// pass short, the next one does the rest.
pub async fn clean_search_index(db: &Db) -> AppResult<()> {
    for pages in index_steps(INDEX_PAGES) {
        let more = db
            .delivery_transaction(move |tx| rewrite_index_pages(tx, pages))
            .await?;
        if !more {
            break;
        }
    }
    Ok(())
}

/// What each step of a pass asks for. A negative number begins to rewrite the
/// whole index. A positive one goes on, also after other writes, where another
/// negative one begins again.
fn index_steps(pages: i64) -> impl Iterator<Item = i64> {
    std::iter::once(-pages).chain(std::iter::repeat_n(pages, INDEX_STEPS - 1))
}

/// Returns whether there was something to rewrite.
fn rewrite_index_pages(connection: &Connection, pages: i64) -> AppResult<bool> {
    let before = connection.total_changes();
    connection.execute(
        "INSERT INTO search_index(search_index,rank) VALUES('merge',?1)",
        [pages],
    )?;
    // The command itself counts as one change.
    Ok(connection.total_changes() - before > 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrated_connection, migrated_db, query_plan};

    #[test]
    fn indexed_prunes_read_their_retention_indexes() {
        let (_root, connection) = migrated_connection();
        let mut checked = 0;
        for (sql, _) in PRUNES {
            for table in ["sessions", "mcp_tokens", "mcp_grants"] {
                if sql.starts_with(&format!("DELETE FROM {table} ")) {
                    let plan = query_plan(&connection, sql);
                    assert!(plan.contains(&format!("{table}_retention_idx")), "{plan}");
                    checked += 1;
                }
            }
        }
        assert_eq!(checked, 3, "a prune of an indexed table was not found");
    }

    #[tokio::test]
    async fn words_of_deleted_texts_leave_the_search_index_while_others_write() {
        fn add_task(connection: &Connection, number: i64, title: &str) -> AppResult<()> {
            connection.execute(
                "INSERT INTO tasks(id,project_id,track_id,task_number,task_key,title,position,created_at,updated_at)
                 VALUES(?1,'p','t',?1,'ONE-'||?1,?2,?1,1,1)",
                params![number, title],
            )?;
            Ok(())
        }
        // Searches leave deleted texts out, so only the index itself tells. It
        // drops the letters that a word shares with the one before it.
        fn holds(connection: &Connection, letters: &str) -> bool {
            connection
                .query_row(
                    "SELECT count(*)>0 FROM search_index_data WHERE instr(block,CAST(?1 AS BLOB))>0",
                    [letters],
                    |row| row.get(0),
                )
                .unwrap()
        }
        let (_root, db) = migrated_db();
        db.run(|connection| {
            connection.execute_batch(
                "INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','ONE',1,1);
                 INSERT INTO tracks(id,project_id,name,position,created_at,updated_at) VALUES('t','p','Track',0,1,1);",
            )?;
            // An index of many pages, rewritten before.
            let tx = connection.transaction()?;
            add_task(&tx, 1, "Zebra crossing")?;
            for number in 2..500 {
                let word =
                    |place| format!("{:x}", (number * 8 + place) * 2_654_435_761 % (1 << 32));
                let words: Vec<_> = (0..8).map(word).collect();
                add_task(&tx, number, &words.join(" "))?;
            }
            tx.commit()?;
            while rewrite_index_pages(connection, -INDEX_PAGES)? {}
            connection.execute("UPDATE tasks SET title='Zebra' WHERE id='1'", [])?;
            assert!(holds(connection, "ossing"));
            let mut steps = 0;
            for pages in index_steps(4) {
                if !rewrite_index_pages(connection, pages)? {
                    break;
                }
                steps += 1;
                if steps == 1 {
                    for number in 1000..1003 {
                        add_task(connection, number, "Short note")?;
                    }
                }
            }
            assert!(!holds(connection, "ossing"));
            assert!(steps > 2, "the index has too few pages for steps");
            connection.execute("UPDATE tasks SET title='Horse' WHERE title='Short note'", [])?;
            assert!(holds(connection, "note"));
            Ok(())
        })
        .await
        .unwrap();
        clean_search_index(&db).await.unwrap();
        db.run(|connection| {
            assert!(!holds(connection, "note"));
            assert!(holds(connection, "orse"));
            Ok(())
        })
        .await
        .unwrap();
    }
}
