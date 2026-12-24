//! The tests of the Knowledge service, and a synced project that its
//! submodules' tests share.

use super::*;
use crate::clock::unix_now;

/// A project with a synced folder of Markdown `files`, and a signed-in
/// admin for each of `people`.
pub(super) async fn synced_project(
    files: Vec<(String, String)>,
    people: &[&str],
) -> (tempfile::TempDir, KnowledgeService, Vec<Actor>) {
    use crate::auth::{AuthService, LoginResult, NewUser, create_user, password::PasswordPolicy};
    let (root, db) = crate::db::migrated_db();
    let password = "test-only-password-012345";
    let usernames: Vec<String> = people.iter().map(|name| (*name).to_owned()).collect();
    let names = usernames.clone();
    db.transaction(move |tx| {
        for username in names {
            let user = NewUser {
                display_name: username.clone(),
                username,
                password: password.into(),
                is_admin: true,
                must_change_password: false,
            };
            create_user(tx, user, unix_now()?, &PasswordPolicy::default())?;
        }
        tx.execute_batch(
            "INSERT INTO projects(id,name,task_prefix,created_at,updated_at) VALUES('p','Project','PRJ',1,1);
             INSERT INTO knowledge_sources(project_id,url,branch,folder,state,commit_id,created_at,updated_at,generation)
             VALUES('p','https://git.example.test/docs.git','main','','ready','c',1,1,'g');",
        )?;
        for (path, content) in files {
            tx.execute(
                "INSERT INTO knowledge_files(project_id,path,size,media_type,preview_kind,checksum,updated_at,content)
                 VALUES('p',?1,?2,'text/plain','markdown',?3,1,?4)",
                params![path, content.len() as i64, format!("sum-{path}"), content.into_bytes()],
            )?;
        }
        Ok(())
    })
    .await
    .unwrap();
    let auth = AuthService::new(db.clone(), PasswordPolicy::default());
    let mut actors = Vec::new();
    for username in &usernames {
        let login = auth
            .login(username, password, Default::default(), None)
            .await
            .unwrap();
        let LoginResult::Authenticated(session) = login else {
            panic!("the session limit can't be reached");
        };
        actors.push(session.actor);
    }
    (root, KnowledgeService::new(db, 0), actors)
}

#[tokio::test]
async fn html_that_older_syncs_stored_without_a_preview_previews_at_once() {
    // Syncs before 0.1.0-rc.8 stored HTML files over 1 MiB without a kind.
    let (_root, service, people) = synced_project(Vec::new(), &["admin"]).await;
    service
        .inner
        .db
        .transaction(|tx| {
            tx.execute(
                "INSERT INTO knowledge_files(project_id,path,size,media_type,preview_kind,checksum,updated_at,content)
                 VALUES('p','report.html',13,'text/html',NULL,'sum',1,?1)",
                [b"<p>Report</p>"],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let view = service.view(&people[0], "p").await.unwrap();
    assert_eq!(view.files[0].kind, Some(PreviewKind::Html));
    let preview = service
        .file(&people[0], "p", "report.html", FileMode::HtmlPreview, None)
        .await
        .unwrap();
    assert!(preview.body.is_some());
}
