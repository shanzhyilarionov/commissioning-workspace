//! File-backed fixtures using the application's actual migrations.

use crate::migrations::migrations;
use rusqlite::{types::Value, Connection};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

pub(crate) fn migrate_to(path: &Path, version: u32) {
    let mut connection = Connection::open(path).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS _sqlx_migrations (
                 version INTEGER PRIMARY KEY, success INTEGER NOT NULL
             );",
        )
        .unwrap();
    let current: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations",
            [],
            |row| row.get(0),
        )
        .unwrap();
    for migration in migrations() {
        if migration.version <= current || migration.version > i64::from(version) {
            continue;
        }
        let transaction = connection.transaction().unwrap();
        transaction.execute_batch(migration.sql).unwrap();
        transaction
            .execute(
                "INSERT INTO _sqlx_migrations VALUES (?1, 1)",
                [migration.version],
            )
            .unwrap();
        transaction.commit().unwrap();
    }
}

pub(crate) fn seed_workspace(path: &Path, projects_root: &Path) {
    let connection = Connection::open(path).unwrap();
    connection.execute_batch(r#"
        PRAGMA foreign_keys = ON;
        UPDATE workspace_settings SET value = '工程师 Ana' WHERE key = 'current_operator';
        INSERT INTO workspace_settings (key, value, updated_at) VALUES
            ('reporting_organization', 'Plant Engineering', '2026-01-01'),
            ('reporting_job_title', 'Lead Engineer', '2026-01-01');
        INSERT INTO projects (id, name, created_at, updated_at)
        VALUES ('project-1', '可靠性验证 Plant', '2026-01-01', '2026-01-01'),
               ('project-2', 'Unrelated project', '2026-01-01', '2026-01-01');
        INSERT INTO systems (id, project_id, code, name, created_at, updated_at, commissioning_stage)
        VALUES ('system-1', 'project-1', 'SYS-1', 'Cooling', '2026-01-01', '2026-01-01', 'ready');
        INSERT INTO subsystems (id, system_id, code, name, created_at, updated_at)
        VALUES ('subsystem-1', 'system-1', 'SUB-1', 'Pumps', '2026-01-01', '2026-01-01');
        INSERT INTO assets (id, project_id, system_id, subsystem_id, tag, name, description, created_at, updated_at)
        VALUES ('asset-1', 'project-1', 'system-1', 'subsystem-1', 'P-101', '泵 Pump', 'Baseline A', '2026-01-01', '2026-01-01');
        INSERT INTO test_records (id, project_id, asset_id, title, executed_by, execution_date, signed_off_by, signed_off_at, created_at, updated_at)
        VALUES ('record-1', 'project-1', 'asset-1', 'Pump run', 'Ana', '2026-01-01', 'Ben', '2026-01-01T12:00:00Z', '2026-01-01', '2026-01-01');
        INSERT INTO test_items (id, test_record_id, description, result, created_at, updated_at)
        VALUES ('item-1', 'record-1', 'Vibration', 'fail', '2026-01-01', '2026-01-01');
        INSERT INTO issues (id, project_id, asset_id, title, created_at, updated_at)
        VALUES ('issue-1', 'project-1', 'asset-1', 'Vibration high', '2026-01-01', '2026-01-01');
        INSERT INTO issue_test_item_links VALUES ('issue-1', 'item-1');
        INSERT INTO readiness_stage_records (id, system_id, from_stage, to_stage, recorded_by, blockers_json, created_at)
        VALUES ('readiness-1', 'system-1', 'in_progress', 'ready', 'Ana', '[{"targetId":"issue-1"}]', '2026-01-01');
        INSERT INTO turnover_packages (id, project_id, scope_kind, scope_id, scope_name, package_number, revision, stage_at_generation, prepared_by, snapshot_json, generated_at)
        VALUES ('turnover-1', 'project-1', 'system', 'system-1', 'Cooling', 'TP-001', 'A', 'ready', 'Ana', '{"project":{"id":"project-1"},"scope":{"id":"system-1"},"assets":[{"id":"asset-1"}],"issues":[{"id":"issue-1"}],"documents":[{"id":"document-1"}]}', '2026-01-01');
        INSERT INTO test_record_revisions (id, project_id, test_record_id, revision_number, snapshot_json, reopened_by, reopen_reason, created_at)
        VALUES ('revision-1', 'project-1', 'record-1', 1, '{"record":{"id":"record-1","projectId":"project-1","signedOffBy":"Ben"},"items":[{"id":"item-1"}]}', 'Ana', 'Retest', '2026-01-01');
    "#).unwrap();

    for (id, name, contents) in [
        (
            "document-1",
            "可靠性验证-附件.pdf",
            b"%PDF reliability fixture".as_slice(),
        ),
        ("document-2", "empty.txt", b"".as_slice()),
    ] {
        let file = projects_root
            .join("project-1/documents")
            .join(id)
            .join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, contents).unwrap();
        connection.execute(
            "INSERT INTO project_documents (id, project_id, asset_id, title, original_file_name, stored_path, file_size, created_at, updated_at)
             VALUES (?1, 'project-1', 'asset-1', ?2, ?2, ?3, ?4, '2026-01-01', '2026-01-01')",
            rusqlite::params![id, name, file.to_string_lossy(), contents.len()],
        ).unwrap();
    }
}

/// Compare every persisted value, allowing only document root relocation.
pub(crate) fn workspace_snapshot(path: &Path) -> BTreeMap<String, Vec<Vec<Value>>> {
    let connection = Connection::open(path).unwrap();
    let tables: Vec<String> = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .unwrap().query_map([], |row| row.get(0)).unwrap()
        .collect::<Result<_, _>>().unwrap();
    tables
        .into_iter()
        .map(|table| {
            let mut statement = connection
                .prepare(&format!("SELECT * FROM \"{table}\" ORDER BY rowid"))
                .unwrap();
            let count = statement.column_count();
            let stored_path = statement
                .column_names()
                .iter()
                .position(|name| *name == "stored_path");
            let rows = statement
                .query_map([], |row| {
                    (0..count)
                        .map(|index| {
                            if Some(index) == stored_path {
                                Ok(Value::Text("<managed-document-path>".to_string()))
                            } else {
                                row.get(index)
                            }
                        })
                        .collect::<Result<Vec<Value>, _>>()
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            (table, rows)
        })
        .collect()
}
