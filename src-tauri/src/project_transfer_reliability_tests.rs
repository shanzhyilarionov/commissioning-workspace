use super::*;
use crate::test_support::{migrate_to, seed_workspace, workspace_snapshot};

fn source(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
    fs::create_dir_all(root).unwrap();
    let database = root.join("workspace.db");
    let projects = root.join("projects");
    migrate_to(&database, CURRENT_SCHEMA_VERSION);
    seed_workspace(&database, &projects);
    let package = root.join("project.cwp");
    (database, projects, package)
}

#[test]
fn actual_schema_round_trip_preserves_signed_records_audit_history_and_independent_imports() {
    let directory = TempDir::new().unwrap();
    let (database, projects, package) = source(&directory.path().join("source"));
    let baseline = workspace_snapshot(&database);
    let exported =
        create_project_package_at(&database, &projects, &package, &["project-1".to_string()])
            .unwrap();
    assert_eq!(exported.projects.len(), 1);
    assert_eq!(exported.file_count, 3);
    assert_eq!(
        workspace_snapshot(&database),
        baseline,
        "Export must not change the source"
    );
    let extracted = TempDir::new().unwrap();
    let validated = extract_and_validate_package(&package, extracted.path()).unwrap();
    let packaged = Connection::open(extracted.path().join(DATABASE_ENTRY)).unwrap();
    let packaged_ids: Vec<String> = packaged
        .prepare("SELECT id FROM projects ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(packaged_ids, vec!["project-1"]);
    let identities: Vec<String> = packaged
        .prepare(
            "SELECT value FROM workspace_settings WHERE key IN
         ('current_operator', 'reporting_organization', 'reporting_job_title') ORDER BY key",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(identities, vec!["", "", ""]);
    let audit_context: (i64, String, String, String) = packaged
        .query_row(
            "SELECT enabled, action, actor, reason FROM audit_operation_context WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        audit_context,
        (1, "".to_string(), "".to_string(), "".to_string())
    );
    drop(packaged);
    let destination = directory.path().join("destination.db");
    let destination_projects = directory.path().join("destination-projects");
    migrate_to(&destination, CURRENT_SCHEMA_VERSION);
    seed_workspace(&destination, &destination_projects);
    Connection::open(&destination).unwrap().execute(
        "UPDATE workspace_settings SET value = 'Destination operator' WHERE key = 'current_operator'", []
    ).unwrap();
    let existing = workspace_snapshot(&destination);
    let mut imported_ids = Vec::new();
    for round in 0..3 {
        let imported = import_package_data(
            &destination,
            &destination_projects,
            extracted.path(),
            &validated,
        )
        .unwrap();
        assert_eq!(imported.len(), 1);
        let expected_name = if round == 0 {
            "可靠性验证 Plant (Imported)".to_string()
        } else {
            format!("可靠性验证 Plant (Imported {})", round + 1)
        };
        assert_eq!(imported[0].name, expected_name);
        assert!(!imported_ids.contains(&imported[0].id));
        imported_ids.push(imported[0].id.clone());
        validate_database(&destination).unwrap();
    }
    fs::remove_dir_all(directory.path().join("source")).unwrap();
    let connection = Connection::open(&destination).unwrap();
    let operator: String = connection
        .query_row(
            "SELECT value FROM workspace_settings WHERE key = 'current_operator'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(operator, "Destination operator");
    let project_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
        .unwrap();
    assert_eq!(project_count, 5);
    for project in &imported_ids {
        let signed: (String, String) = connection
            .query_row(
                "SELECT signed_off_by, signed_off_at FROM test_records WHERE project_id = ?1",
                [project],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            signed,
            ("Ben".to_string(), "2026-01-01T12:00:00Z".to_string())
        );
        let linked: i64 = connection.query_row(
            "SELECT COUNT(*) FROM issue_test_item_links l JOIN issues i ON i.id = l.issue_id JOIN test_items t ON t.id = l.test_item_id JOIN test_records r ON r.id = t.test_record_id WHERE i.project_id = ?1 AND r.project_id = ?1", [project], |row| row.get(0)
        ).unwrap();
        assert_eq!(linked, 1);
        let (asset_id, system_id, subsystem_id, issue_id): (String, String, String, String) =
            connection
                .query_row(
                    "SELECT a.id, s.id, sub.id, i.id FROM assets a
             JOIN systems s ON s.id = a.system_id AND s.project_id = a.project_id
             JOIN subsystems sub ON sub.id = a.subsystem_id AND sub.system_id = s.id
             JOIN issues i ON i.asset_id = a.id AND i.project_id = a.project_id
             WHERE a.project_id = ?1",
                    [project],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
        assert_ne!(asset_id, "asset-1");
        assert_ne!(system_id, "system-1");
        assert_ne!(subsystem_id, "subsystem-1");
        let events: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM audit_events WHERE project_id = ?1",
                [project],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(events as usize, baseline["audit_events"].len() - 1);
        let paths: Vec<String> = connection.prepare("SELECT stored_path FROM project_documents WHERE project_id = ?1 ORDER BY original_file_name").unwrap()
            .query_map([project], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(paths.len(), 2);
        for path in paths {
            assert!(Path::new(&path).starts_with(destination_projects.join(project)));
            let bytes = fs::read(&path).unwrap();
            assert!(bytes.is_empty() || bytes == b"%PDF reliability fixture");
        }
        let (record_id, item_id): (String, String) = connection
            .query_row(
                "SELECT r.id, t.id FROM test_records r JOIN test_items t ON t.test_record_id = r.id WHERE r.project_id = ?1",
                [project],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let (audit_item_id, details): (String, String) = connection.query_row(
            "SELECT entity_id, details_json FROM audit_events WHERE project_id = ?1 AND entity_type = 'test_item'",
            [project], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!(audit_item_id, item_id);
        assert_eq!(
            serde_json::from_str::<JsonValue>(&details).unwrap()["recordId"],
            record_id
        );
        let blockers: String = connection
            .query_row(
                "SELECT blockers_json FROM readiness_stage_records WHERE system_id = ?1",
                [&system_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<JsonValue>(&blockers).unwrap()[0]["targetId"],
            issue_id
        );
        for table in ["turnover_packages", "test_record_revisions"] {
            let snapshot: String = connection
                .query_row(
                    &format!("SELECT snapshot_json FROM {table} WHERE project_id = ?1"),
                    [project],
                    |row| row.get(0),
                )
                .unwrap();
            let snapshot: JsonValue = serde_json::from_str(&snapshot).unwrap();
            if table == "turnover_packages" {
                assert_eq!(snapshot["project"]["id"], *project);
                assert_eq!(snapshot["scope"]["id"], system_id);
                assert_eq!(snapshot["assets"][0]["id"], asset_id);
                assert_eq!(snapshot["issues"][0]["id"], issue_id);
                let document_id: String = connection.query_row(
                    "SELECT id FROM project_documents WHERE project_id = ?1 AND original_file_name = '可靠性验证-附件.pdf'",
                    [project], |row| row.get(0),
                ).unwrap();
                assert_eq!(snapshot["documents"][0]["id"], document_id);
            } else {
                assert_eq!(snapshot["record"]["id"], record_id);
                assert_eq!(snapshot["record"]["projectId"], *project);
                assert_eq!(snapshot["items"][0]["id"], item_id);
            }
        }
    }
    connection
        .execute(
            "UPDATE assets SET description = 'Independent edit' WHERE project_id = ?1",
            [&imported_ids[0]],
        )
        .unwrap();
    for project in &imported_ids[1..] {
        let value: String = connection
            .query_row(
                "SELECT description FROM assets WHERE project_id = ?1",
                [project],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, "Baseline A");
    }
    drop(connection);
    crate::project_deletion::delete_project_at(
        &destination,
        &destination_projects,
        &imported_ids[0],
    )
    .unwrap();
    assert!(!destination_projects.join(&imported_ids[0]).exists());
    let remaining = workspace_snapshot(&destination);
    assert_eq!(remaining["projects"].len(), 4);
    for (table, rows) in existing {
        for row in rows {
            assert!(
                remaining[&table].contains(&row),
                "existing {table} row must be preserved"
            );
        }
    }
    for project in &imported_ids[1..] {
        assert!(destination_projects.join(project).is_dir());
    }
    validate_database(&destination).unwrap();
}

#[test]
fn import_database_failure_rolls_back_every_table_and_audit_context() {
    let directory = TempDir::new().unwrap();
    let (database, projects, package) = source(&directory.path().join("source"));
    create_project_package_at(&database, &projects, &package, &["project-1".to_string()]).unwrap();
    let extracted = TempDir::new().unwrap();
    let validated = extract_and_validate_package(&package, extracted.path()).unwrap();
    let destination = directory.path().join("destination.db");
    migrate_to(&destination, CURRENT_SCHEMA_VERSION);
    Connection::open(&destination).unwrap().execute_batch(
        "CREATE TRIGGER fail_import BEFORE INSERT ON issues BEGIN SELECT RAISE(ABORT, 'injected import failure'); END;"
    ).unwrap();
    let baseline = workspace_snapshot(&destination);
    let destination_projects = directory.path().join("destination-projects");
    let error = import_package_data(
        &destination,
        &destination_projects,
        extracted.path(),
        &validated,
    )
    .unwrap_err();
    assert!(error.contains("injected import failure"), "{error}");
    assert_eq!(workspace_snapshot(&destination), baseline);
    assert!(!destination_projects.exists());
    Connection::open(&destination)
        .unwrap()
        .execute_batch("DROP TRIGGER fail_import")
        .unwrap();
    import_package_data(
        &destination,
        &destination_projects,
        extracted.path(),
        &validated,
    )
    .unwrap();
    validate_database(&destination).unwrap();
}

#[test]
fn unwritable_document_destination_rolls_back_imported_rows() {
    let directory = TempDir::new().unwrap();
    let (database, projects, package) = source(&directory.path().join("source"));
    create_project_package_at(&database, &projects, &package, &["project-1".to_string()]).unwrap();
    let extracted = TempDir::new().unwrap();
    let validated = extract_and_validate_package(&package, extracted.path()).unwrap();
    let destination = directory.path().join("destination.db");
    migrate_to(&destination, CURRENT_SCHEMA_VERSION);
    let baseline = workspace_snapshot(&destination);
    let blocked = directory.path().join("blocked");
    fs::write(&blocked, b"existing file").unwrap();
    assert!(import_package_data(&destination, &blocked, extracted.path(), &validated).is_err());
    assert_eq!(workspace_snapshot(&destination), baseline);
    assert_eq!(fs::read(&blocked).unwrap(), b"existing file");
}

#[test]
fn export_missing_attachment_or_unknown_project_preserves_existing_package() {
    let directory = TempDir::new().unwrap();
    let (database, projects, package) = source(directory.path());
    fs::write(&package, b"previous package").unwrap();
    assert!(
        create_project_package_at(&database, &projects, &package, &["missing".to_string()])
            .is_err()
    );
    assert_eq!(fs::read(&package).unwrap(), b"previous package");
    fs::remove_file(projects.join("project-1/documents/document-1/可靠性验证-附件.pdf")).unwrap();
    assert!(
        create_project_package_at(&database, &projects, &package, &["project-1".to_string()])
            .is_err()
    );
    assert_eq!(fs::read(&package).unwrap(), b"previous package");
}

#[test]
fn exports_multiple_projects_and_rejects_package_schema_metadata_mismatch() {
    let directory = TempDir::new().unwrap();
    let (database, projects, package) = source(directory.path());
    let summary = create_project_package_at(
        &database,
        &projects,
        &package,
        &["project-1".to_string(), "project-2".to_string()],
    )
    .unwrap();
    assert_eq!(summary.projects.len(), 2);
    let extracted = TempDir::new().unwrap();
    let mut validated = extract_and_validate_package(&package, extracted.path()).unwrap();
    validated.manifest.schema_version += 1;
    assert!(
        validate_package_database(&extracted.path().join(DATABASE_ENTRY), &validated.manifest)
            .unwrap_err()
            .contains("schema")
    );
}

#[test]
fn deleting_a_missing_project_preserves_storage_and_leaves_no_temporary_directories() {
    let directory = TempDir::new().unwrap();
    let (database, projects, _) = source(directory.path());
    let baseline = workspace_snapshot(&database);
    let orphan = projects.join("missing-project");
    fs::create_dir(&orphan).unwrap();
    fs::write(orphan.join("preserved.txt"), b"preserve").unwrap();
    let error = crate::project_deletion::delete_project_at(&database, &projects, "missing-project")
        .unwrap_err();
    assert_eq!(error, "Project not found.");
    assert_eq!(workspace_snapshot(&database), baseline);
    assert_eq!(fs::read(orphan.join("preserved.txt")).unwrap(), b"preserve");
    assert!(!fs::read_dir(&projects).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".project-delete-")
    }));
}
