use crate::database::validate_database;
use crate::migrations::CURRENT_SCHEMA_VERSION;
use crate::test_support::migrate_to;
use rusqlite::{types::Value, Connection};

#[test]
fn every_historical_schema_upgrades_without_losing_existing_values_or_relationships() {
    for version in 1..CURRENT_SCHEMA_VERSION {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("old.db");
        migrate_to(&path, version);
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON;
            INSERT INTO projects (id, name, description, created_at, updated_at)
            VALUES ('p', '旧项目 Plant', 'Preserve me', '2025-01-01', '2025-01-02');",
            )
            .unwrap();
        let seeds = [
            (2, "INSERT INTO assets (id, project_id, tag, name, created_at, updated_at) VALUES ('a', 'p', 'P-101', '泵 Pump', '2025-01-01', '2025-01-02')"),
            (3, "INSERT INTO issues (id, project_id, asset_id, title, created_at, updated_at) VALUES ('i', 'p', 'a', 'Leak', '2025-01-01', '2025-01-02')"),
            (4, "INSERT INTO test_records (id, project_id, asset_id, title, created_at, updated_at) VALUES ('r', 'p', 'a', 'Test', '2025-01-01', '2025-01-02'); INSERT INTO test_items (id, test_record_id, description, result, created_at, updated_at) VALUES ('t', 'r', 'Pressure', 'fail', '2025-01-01', '2025-01-02')"),
            (5, "INSERT INTO issue_test_item_links VALUES ('i', 't')"),
            (6, "UPDATE test_records SET signed_off_by = 'Ana', signed_off_at = '2025-01-02T12:00:00Z'"),
            (7, "INSERT INTO project_documents (id, project_id, asset_id, title, original_file_name, stored_path, created_at, updated_at) VALUES ('d', 'p', 'a', '图纸', '图纸.pdf', '/old/path/图纸.pdf', '2025-01-01', '2025-01-02')"),
            (8, "INSERT INTO systems (id, project_id, code, name, created_at, updated_at) VALUES ('s', 'p', 'SYS', 'Cooling', '2025-01-01', '2025-01-02'); INSERT INTO subsystems (id, system_id, code, name, created_at, updated_at) VALUES ('sub', 's', 'SUB', 'Pumps', '2025-01-01', '2025-01-02'); UPDATE assets SET system_id = 's', subsystem_id = 'sub'"),
            (9, "UPDATE systems SET commissioning_stage = 'ready'; UPDATE project_documents SET required_for_readiness = 1; INSERT INTO readiness_stage_records (id, system_id, from_stage, to_stage, recorded_by, created_at) VALUES ('ready', 's', 'in_progress', 'ready', 'Ana', '2025-01-02')"),
            (10, "INSERT INTO turnover_packages (id, project_id, scope_kind, scope_id, scope_name, package_number, revision, status, stage_at_generation, prepared_by, snapshot_json, generated_at) VALUES ('tp', 'p', 'system', 's', 'Cooling', 'TP-001', 'A', 'final', 'commissioned', 'Ana', '{\"assetId\":\"a\"}', '2025-01-02')"),
            (11, "UPDATE turnover_packages SET status = 'void', voided_at = '2025-01-03', void_reason = 'Correction'"),
        ];
        for (introduced, sql) in seeds {
            if version >= introduced {
                connection.execute_batch(sql).unwrap();
            }
        }
        let tables: Vec<String> = connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations'").unwrap()
            .query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        let baseline: Vec<_> = tables
            .into_iter()
            .map(|table| {
                let statement = connection
                    .prepare(&format!("SELECT * FROM {table}"))
                    .unwrap();
                let columns = statement
                    .column_names()
                    .iter()
                    .map(|name| format!("\"{name}\""))
                    .collect::<Vec<_>>()
                    .join(", ");
                let query = format!("SELECT {columns} FROM {table} ORDER BY rowid");
                let rows = read_values(&connection, &query);
                (table, query, rows)
            })
            .collect();
        drop(connection);

        migrate_to(&path, CURRENT_SCHEMA_VERSION);
        validate_database(&path).unwrap();
        let upgraded = Connection::open(&path).unwrap();
        for (table, query, expected) in baseline {
            assert_eq!(
                read_values(&upgraded, &query),
                expected,
                "schema {version}, table {table}"
            );
        }
        upgraded
            .execute_batch(
                "PRAGMA foreign_keys = ON;
            INSERT INTO assets (id, project_id, tag, name, created_at, updated_at)
            VALUES ('new', 'p', 'P-102', 'New pump', '2026-01-01', '2026-01-01');",
            )
            .unwrap();
        let events: i64 = upgraded
            .query_row(
                "SELECT COUNT(*) FROM audit_events WHERE entity_id = 'new' AND action = 'created'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            events, 1,
            "schema {version}: audit triggers must work after upgrade"
        );
        drop(upgraded);
        let snapshot = crate::test_support::workspace_snapshot(&path);
        migrate_to(&path, CURRENT_SCHEMA_VERSION);
        assert_eq!(
            crate::test_support::workspace_snapshot(&path),
            snapshot,
            "schema {version}: opening again must not rerun migrations"
        );
    }
}

#[test]
fn audit_migration_attributes_status_changes_signatures_and_revisions() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("workspace.db");
    migrate_to(&path, 11);
    Connection::open(&path)
        .unwrap()
        .execute_batch(
            "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, created_at, updated_at)
         VALUES ('project-1', 'Plant', '2026-01-01', '2026-01-01');",
        )
        .unwrap();
    migrate_to(&path, CURRENT_SCHEMA_VERSION);
    let connection = Connection::open(&path).unwrap();
    connection.execute_batch(r#"
        PRAGMA foreign_keys = ON;
        UPDATE workspace_settings SET value = 'Morgan Lee' WHERE key = 'current_operator';
        INSERT INTO assets (id, project_id, tag, name, created_at, updated_at)
        VALUES ('asset-1', 'project-1', 'P-101', 'Feed Pump', '2026-01-01', '2026-01-01');
        UPDATE assets SET status = 'completed' WHERE id = 'asset-1';
        INSERT INTO test_records (id, project_id, asset_id, title, record_type, created_at, updated_at)
        VALUES ('record-1', 'project-1', 'asset-1', 'Pump run test', 'functional_test', '2026-01-01', '2026-01-01');
        UPDATE audit_operation_context
        SET action = 'signed', actor = 'Alex Chen', reason = 'Accepted after witness review'
        WHERE id = 1;
        UPDATE test_records
        SET signed_off_by = 'Alex Chen', signed_off_at = '2026-08-14T20:00:00.000Z'
        WHERE id = 'record-1';
        INSERT INTO test_record_revisions (
            id, project_id, test_record_id, revision_number, snapshot_json,
            reopened_by, reopen_reason, created_at
        ) VALUES (
            'revision-1', 'project-1', 'record-1', 1,
            '{"record":{"id":"record-1"},"items":[]}',
            'Morgan Lee', 'Correct instrument range', '2026-08-14T21:00:00.000Z'
        );
    "#).unwrap();
    let asset_events: Vec<(String, String)> = connection
        .prepare(
            "SELECT action, actor FROM audit_events WHERE entity_id = 'asset-1' ORDER BY rowid",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        asset_events,
        vec![
            ("created".to_string(), "Morgan Lee".to_string()),
            ("status_changed".to_string(), "Morgan Lee".to_string()),
        ]
    );
    let sign_event: (String, String, String) = connection.query_row(
        "SELECT action, actor, reason FROM audit_events WHERE entity_id = 'record-1' AND action = 'signed'",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(
        sign_event,
        (
            "signed".to_string(),
            "Alex Chen".to_string(),
            "Accepted after witness review".to_string(),
        )
    );
    let revision: (i64, String, String) = connection.query_row(
        "SELECT revision_number, reopened_by, reopen_reason FROM test_record_revisions WHERE id = 'revision-1'",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(
        revision,
        (
            1,
            "Morgan Lee".to_string(),
            "Correct instrument range".to_string()
        )
    );
    validate_database(&path).unwrap();
}

#[test]
fn turnover_migrations_preserve_documents_expand_categories_and_enforce_void_constraints() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("workspace.db");
    migrate_to(&path, 9);
    let connection = Connection::open(&path).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, created_at, updated_at)
         VALUES ('project-1', 'Plant', '2026-01-01', '2026-01-01');
         INSERT INTO assets (id, project_id, tag, name, created_at, updated_at)
         VALUES ('asset-1', 'project-1', 'P-101', 'Pump', '2026-01-01', '2026-01-01');
         INSERT INTO project_documents (
             id, project_id, asset_id, title, category, revision, status,
             original_file_name, stored_path, mime_type, file_size, notes,
             created_at, updated_at, required_for_readiness
         ) VALUES (
             'document-1', 'project-1', 'asset-1', 'Existing drawing', 'drawing', 'A', 'approved',
             'drawing.pdf', '/managed/drawing.pdf', 'application/pdf', 100, 'Preserve this record',
             '2026-08-01', '2026-08-01', 1
         );",
        )
        .unwrap();
    let query = "SELECT title, category, revision, status, original_file_name, stored_path,
                 mime_type, file_size, notes, created_at, updated_at, required_for_readiness
                 FROM project_documents WHERE id = 'document-1'";
    let document_before = read_values(&connection, query);
    drop(connection);
    migrate_to(&path, 10);
    let connection = Connection::open(&path).unwrap();
    assert_eq!(read_values(&connection, query), document_before);
    connection.execute_batch(
        "PRAGMA foreign_keys = ON;
         INSERT INTO project_documents (
             id, project_id, title, category, original_file_name, stored_path, created_at, updated_at
         ) VALUES (
             'document-2', 'project-1', 'Commissioning specification', 'specification',
             'specification.pdf', '/managed/specification.pdf', '2026-08-02', '2026-08-02'
         );
         INSERT INTO turnover_packages (
             id, project_id, scope_kind, scope_id, scope_name, package_number, revision,
             status, stage_at_generation, prepared_by, snapshot_json, generated_at
         ) VALUES (
             'package-1', 'project-1', 'system', 'system-1', 'Electrical', 'ELEC-TOP-001', 'A',
             'final', 'commissioned', 'Engineer', '{}', '2026-08-12'
         );"
    ).unwrap();
    drop(connection);
    migrate_to(&path, CURRENT_SCHEMA_VERSION);
    let connection = Connection::open(&path).unwrap();
    assert_eq!(read_values(&connection, query), document_before);
    let migrated: (String, Option<String>, String) = connection
        .query_row(
            "SELECT status, voided_at, void_reason FROM turnover_packages WHERE id = 'package-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(migrated, ("final".to_string(), None, "".to_string()));
    connection
        .execute(
            "UPDATE turnover_packages SET status = 'void', voided_at = '2026-08-12T13:00:00.000Z',
         void_reason = 'Issued with an incorrect revision.' WHERE id = 'package-1'",
            [],
        )
        .unwrap();
    for invalid in [
        "UPDATE turnover_packages SET status = 'deleted' WHERE id = 'package-1'",
        "UPDATE turnover_packages SET status = 'void', voided_at = NULL, void_reason = '' WHERE id = 'package-1'",
    ] {
        let error = connection.execute(invalid, []).unwrap_err();
        assert_eq!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::ConstraintViolation));
    }
    let voided: (String, String, String) = connection
        .query_row(
            "SELECT status, voided_at, void_reason FROM turnover_packages WHERE id = 'package-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        voided,
        (
            "void".to_string(),
            "2026-08-12T13:00:00.000Z".to_string(),
            "Issued with an incorrect revision.".to_string(),
        )
    );
    validate_database(&path).unwrap();
}

fn read_values(connection: &Connection, query: &str) -> Vec<Vec<Value>> {
    let mut statement = connection.prepare(query).unwrap();
    let count = statement.column_count();
    statement
        .query_map([], |row| {
            (0..count)
                .map(|index| row.get(index))
                .collect::<Result<Vec<Value>, _>>()
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}
