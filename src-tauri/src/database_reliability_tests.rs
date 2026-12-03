use super::*;
use crate::migrations::CURRENT_SCHEMA_VERSION;
use crate::test_support::{migrate_to, seed_workspace, workspace_snapshot};
use std::fs;

#[test]
fn live_wal_snapshot_contains_committed_data_and_excludes_pending_changes() {
    let directory = tempfile::tempdir().unwrap();
    let database = directory.path().join("workspace.db");
    migrate_to(&database, CURRENT_SCHEMA_VERSION);
    seed_workspace(&database, &directory.path().join("projects"));
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        UPDATE assets SET description = 'Committed WAL value' WHERE id = 'asset-1';",
        )
        .unwrap();
    let baseline = workspace_snapshot(&database);
    connection.execute_batch("BEGIN IMMEDIATE; UPDATE assets SET description = 'Pending value' WHERE id = 'asset-1';").unwrap();
    let copy = directory.path().join("snapshot.db");
    create_consistent_database_copy(&database, &copy).unwrap();
    validate_database(&copy).unwrap();
    assert_eq!(workspace_snapshot(&copy), baseline);
    connection.execute_batch("ROLLBACK;").unwrap();
    assert_eq!(workspace_snapshot(&database), baseline);
}

#[test]
fn validation_rejects_broken_foreign_keys_and_non_database_files() {
    let directory = tempfile::tempdir().unwrap();
    let database = directory.path().join("workspace.db");
    migrate_to(&database, CURRENT_SCHEMA_VERSION);
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = OFF;
        INSERT INTO assets (id, project_id, tag, name, created_at, updated_at)
        VALUES ('orphan', 'missing', 'P-101', 'Pump', '2026-01-01', '2026-01-01');",
        )
        .unwrap();
    assert!(validate_database(&database)
        .unwrap_err()
        .contains("invalid relationships"));
    let invalid = directory.path().join("invalid.db");
    fs::write(&invalid, b"not a database").unwrap();
    assert!(validate_database(&invalid).is_err());
}

#[cfg(unix)]
#[test]
fn process_termination_preserves_committed_data_and_rolls_back_uncommitted_changes() {
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    // The same test executable acts as a worker against an isolated workspace.
    // The parent kills it without running Rust destructors or closing SQLite.
    if let Ok(root) = std::env::var("CW_RELIABILITY_PROCESS_DIR") {
        let root = std::path::PathBuf::from(root);
        let committed = std::env::var("CW_RELIABILITY_PROCESS_MODE").unwrap() == "committed";
        let query = "UPDATE assets SET description = 'Process change' WHERE id = 'asset-1';
            INSERT INTO issues (id, project_id, asset_id, title, created_at, updated_at)
            VALUES ('process-issue', 'project-1', 'asset-1', 'Process issue', '2026-01-02', '2026-01-02');";
        if committed {
            tauri::async_runtime::block_on(async {
                let options = sqlx::sqlite::SqliteConnectOptions::new()
                    .filename(root.join("workspace.db"))
                    .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
                    .foreign_keys(true);
                let pool = sqlx::sqlite::SqlitePoolOptions::new()
                    .connect_with(options)
                    .await
                    .unwrap();
                let statements = query
                    .split(';')
                    .filter(|sql| !sql.trim().is_empty())
                    .map(|sql| serde_json::from_value(serde_json::json!({"query": sql})).unwrap())
                    .collect();
                crate::transactions::run_transaction(&pool, statements)
                    .await
                    .unwrap();
                fs::write(root.join("ready"), b"ready").unwrap();
                loop {
                    std::thread::park();
                }
            });
        } else {
            let connection = Connection::open(root.join("workspace.db")).unwrap();
            connection
                .execute_batch(
                    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;",
                )
                .unwrap();
            connection.execute_batch(query).unwrap();
            fs::write(root.join("ready"), b"ready").unwrap();
            loop {
                std::thread::park();
            }
        }
        unreachable!();
    }

    struct Worker(Child);
    impl Drop for Worker {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    for mode in ["committed", "pending"] {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("workspace.db");
        migrate_to(&database, CURRENT_SCHEMA_VERSION);
        seed_workspace(&database, &directory.path().join("projects"));
        let baseline = workspace_snapshot(&database);
        let mut worker = Worker(Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "database::reliability_tests::process_termination_preserves_committed_data_and_rolls_back_uncommitted_changes", "--nocapture"])
            .env("CW_RELIABILITY_PROCESS_DIR", directory.path())
            .env("CW_RELIABILITY_PROCESS_MODE", mode)
            .stdout(Stdio::null()).stderr(Stdio::inherit()).spawn().unwrap());
        let deadline = Instant::now() + Duration::from_secs(15);
        while !directory.path().join("ready").exists() {
            assert!(
                worker.0.try_wait().unwrap().is_none(),
                "worker exited early"
            );
            assert!(Instant::now() < deadline, "worker did not become ready");
            std::thread::sleep(Duration::from_millis(20));
        }
        worker.0.kill().unwrap();
        assert!(!worker.0.wait().unwrap().success());
        validate_database(&database).unwrap();
        if mode == "pending" {
            assert_eq!(workspace_snapshot(&database), baseline);
        } else {
            let connection = Connection::open(&database).unwrap();
            let value: String = connection
                .query_row(
                    "SELECT description FROM assets WHERE id = 'asset-1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(value, "Process change");
            let count: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM issues WHERE id = 'process-issue'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 1);
            let events: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM audit_events WHERE entity_id = 'process-issue'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(events, 1);
        }
        Connection::open(&database)
            .unwrap()
            .execute("UPDATE assets SET description = 'Writable after crash'", [])
            .unwrap();
    }
}
