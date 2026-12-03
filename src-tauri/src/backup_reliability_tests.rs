use super::*;
use crate::migrations::CURRENT_SCHEMA_VERSION;
use crate::test_support::{migrate_to, seed_workspace, workspace_snapshot};

fn workspace(root: &Path) -> (PathBuf, PathBuf) {
    fs::create_dir_all(root).unwrap();
    let database = root.join(DATABASE_FILE_NAME);
    let projects = root.join(PROJECTS_DIRECTORY_NAME);
    migrate_to(&database, CURRENT_SCHEMA_VERSION);
    seed_workspace(&database, &projects);
    (database, projects)
}

fn restore_at(root: &Path, backup: &Path) -> Result<(), String> {
    let staging = TempDir::new_in(root).unwrap();
    extract_validated_backup(backup, staging.path())?;
    replace_workspace_data_at(
        root,
        &staging.path().join(DATABASE_FILE_NAME),
        &staging.path().join(PROJECTS_DIRECTORY_NAME),
    )
}

#[test]
fn whole_workspace_restore_and_safety_backup_preserve_every_table_and_attachment() {
    let directory = TempDir::new().unwrap();
    let root = directory.path().join("workspace");
    let (database, projects) = workspace(&root);
    let baseline = workspace_snapshot(&database);
    let backup = directory.path().join("baseline.cwb");
    let summary = create_backup_from_paths(&database, &projects, &backup).unwrap();
    assert_eq!(summary.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(summary.file_count, 3);
    Connection::open(&database)
        .unwrap()
        .execute_batch(
            "UPDATE assets SET description = 'Modified B' WHERE id = 'asset-1';
         INSERT INTO issues (id, project_id, title, created_at, updated_at)
         VALUES ('issue-after-backup', 'project-1', 'Added B', '2026-01-02', '2026-01-02');
         DELETE FROM project_documents WHERE id = 'document-1';",
        )
        .unwrap();
    let document = projects.join("project-1/documents/document-1/可靠性验证-附件.pdf");
    fs::remove_dir_all(document.parent().unwrap()).unwrap();
    let modified = workspace_snapshot(&database);
    let safety = directory.path().join("safety.cwb");
    create_backup_from_paths(&database, &projects, &safety).unwrap();

    restore_at(&root, &backup).unwrap();
    assert_eq!(workspace_snapshot(&database), baseline);
    assert_eq!(fs::read(&document).unwrap(), b"%PDF reliability fixture");
    assert_eq!(
        fs::read(projects.join("project-1/documents/document-2/empty.txt")).unwrap(),
        b""
    );
    validate_database(&database).unwrap();
    let stored: String = Connection::open(&database)
        .unwrap()
        .query_row(
            "SELECT stored_path FROM project_documents WHERE id = 'document-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(Path::new(&stored), document);

    restore_at(&root, &safety).unwrap();
    assert_eq!(workspace_snapshot(&database), modified);
    assert!(!document.exists());
    Connection::open(&database)
        .unwrap()
        .execute("UPDATE assets SET description = 'Still writable'", [])
        .unwrap();
    assert!(!root
        .join(format!("{DATABASE_FILE_NAME}.before-restore"))
        .exists());
    assert!(!root.join("projects.before-restore").exists());
}

#[test]
fn restores_into_a_different_workspace_and_rebases_unicode_document_paths() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(&directory.path().join("source"));
    let backup = directory.path().join("baseline.cwb");
    create_backup_from_paths(&database, &projects, &backup).unwrap();
    let target = directory.path().join("另一个账户");
    fs::create_dir_all(&target).unwrap();
    restore_at(&target, &backup).unwrap();
    assert_eq!(
        workspace_snapshot(&target.join(DATABASE_FILE_NAME)),
        workspace_snapshot(&database)
    );
    fs::remove_dir_all(directory.path().join("source")).unwrap();
    let connection = Connection::open(target.join(DATABASE_FILE_NAME)).unwrap();
    let paths: Vec<String> = connection
        .prepare("SELECT stored_path FROM project_documents")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for path in paths {
        assert!(Path::new(&path).is_file(), "{path}");
    }
}

#[test]
fn failed_database_install_restores_database_documents_and_wal_sidecars() {
    let directory = TempDir::new().unwrap();
    let root = directory.path().join("workspace");
    let (database, projects) = workspace(&root);
    let baseline = workspace_snapshot(&database);
    // Synthetic sidecars are compared before SQLite is reopened.
    fs::write(path_with_suffix(&database, "-wal"), b"wal marker").unwrap();
    fs::write(path_with_suffix(&database, "-shm"), b"shm marker").unwrap();
    let error = replace_workspace_data_at(
        &root,
        &root.join("missing.db"),
        &root.join("missing-projects"),
    )
    .unwrap_err();
    assert!(
        error.contains("Failed to install the restored database"),
        "{error}"
    );
    assert_eq!(
        fs::read(path_with_suffix(&database, "-wal")).unwrap(),
        b"wal marker"
    );
    assert_eq!(
        fs::read(path_with_suffix(&database, "-shm")).unwrap(),
        b"shm marker"
    );
    fs::remove_file(path_with_suffix(&database, "-wal")).unwrap();
    fs::remove_file(path_with_suffix(&database, "-shm")).unwrap();
    assert_eq!(workspace_snapshot(&database), baseline);
    assert!(projects
        .join("project-1/documents/document-1/可靠性验证-附件.pdf")
        .is_file());
}

#[test]
fn invalid_or_truncated_backup_does_not_change_the_live_workspace() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(directory.path());
    let baseline = workspace_snapshot(&database);
    let backup = directory.path().join("valid.cwb");
    create_backup_from_paths(&database, &projects, &backup).unwrap();
    let bytes = fs::read(&backup).unwrap();
    for (name, bytes) in [
        ("invalid.cwb", b"invalid backup".to_vec()),
        ("truncated.cwb", bytes[..bytes.len() / 2].to_vec()),
    ] {
        let invalid = directory.path().join(name);
        fs::write(&invalid, bytes).unwrap();
        assert!(restore_at(directory.path(), &invalid).is_err());
        assert_eq!(workspace_snapshot(&database), baseline);
        assert!(projects
            .join("project-1/documents/document-1/可靠性验证-附件.pdf")
            .is_file());
    }
}

#[test]
fn missing_referenced_attachment_is_rejected_before_a_backup_is_published() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(directory.path());
    fs::remove_file(projects.join("project-1/documents/document-1/可靠性验证-附件.pdf")).unwrap();
    let output = directory.path().join("missing-document.cwb");
    assert!(create_backup_from_paths(&database, &projects, &output).is_err());
    assert!(!output.exists());
}

#[test]
fn automatic_backup_retention_keeps_newest_five_and_preserves_unrelated_files() {
    let directory = TempDir::new().unwrap();
    for index in 0..7 {
        let path = directory.path().join(format!("backup-{index}.cwb"));
        fs::write(&path, b"fixture").unwrap();
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_times(
                fs::FileTimes::new()
                    .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(100 + index)),
            )
            .unwrap();
    }
    fs::write(directory.path().join("keep.txt"), b"unrelated").unwrap();
    fs::create_dir(directory.path().join("directory.cwb")).unwrap();
    prune_automatic_backups(directory.path(), 5).unwrap();
    for index in 0..7 {
        assert_eq!(
            directory
                .path()
                .join(format!("backup-{index}.cwb"))
                .exists(),
            index >= 2
        );
    }
    assert!(directory.path().join("keep.txt").exists());
    assert!(directory.path().join("directory.cwb").is_dir());
}

#[test]
fn automatic_backup_discovery_skips_corrupt_newest_backup() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(&directory.path().join("workspace"));
    let backups = directory.path().join("automatic");
    fs::create_dir(&backups).unwrap();
    let valid = backups.join("valid.cwb");
    create_backup_from_paths(&database, &projects, &valid).unwrap();
    fs::File::options()
        .write(true)
        .open(&valid)
        .unwrap()
        .set_times(
            fs::FileTimes::new().set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(100)),
        )
        .unwrap();
    fs::write(backups.join("corrupt.cwb"), b"corrupt").unwrap();
    let (summary, _) = latest_automatic_backup(&backups).unwrap().unwrap();
    assert_eq!(Path::new(&summary.path), valid);
}

#[cfg(unix)]
#[test]
fn backup_rejects_symlinked_documents() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(directory.path());
    std::os::unix::fs::symlink(&database, projects.join("outside-link")).unwrap();
    assert!(
        create_backup_from_paths(&database, &projects, &directory.path().join("symlink.cwb"))
            .unwrap_err()
            .contains("symbolic link")
    );
}

#[test]
fn daily_and_weekly_automatic_backups_require_both_elapsed_interval_and_changed_data() {
    for days in [1, 7] {
        let directory = TempDir::new().unwrap();
        let (database, projects) = workspace(&directory.path().join("workspace"));
        let backup_root = directory.path().join("backups");
        let first = run_automatic_backup_from_paths(
            &database,
            &projects,
            &backup_root,
            days,
            5,
            SystemTime::now(),
        )
        .unwrap();
        assert!(first.created);
        let first_path = PathBuf::from(first.last_backup.unwrap().path);
        let backed_up = fs::metadata(&first_path).unwrap().modified().unwrap();
        let interval = Duration::from_secs(days * 86400);
        let unchanged = run_automatic_backup_from_paths(
            &database,
            &projects,
            &backup_root,
            days,
            5,
            backed_up + interval,
        )
        .unwrap();
        assert!(
            !unchanged.created,
            "unchanged workspace must not create another backup"
        );
        Connection::open(&database)
            .unwrap()
            .execute("UPDATE assets SET description = 'Next backup value'", [])
            .unwrap();
        fs::File::options()
            .write(true)
            .open(&database)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(backed_up + Duration::from_secs(1)))
            .unwrap();
        let early = run_automatic_backup_from_paths(
            &database,
            &projects,
            &backup_root,
            days,
            5,
            backed_up + interval - Duration::from_secs(1),
        )
        .unwrap();
        assert!(
            !early.created,
            "one second before the interval must not create a backup"
        );
        let due = run_automatic_backup_from_paths(
            &database,
            &projects,
            &backup_root,
            days,
            5,
            backed_up + interval,
        )
        .unwrap();
        assert!(
            due.created,
            "the exact interval boundary must create a changed backup"
        );
        let restore_root = directory.path().join("restored");
        fs::create_dir(&restore_root).unwrap();
        restore_at(&restore_root, Path::new(&due.last_backup.unwrap().path)).unwrap();
        let value: String = Connection::open(restore_root.join(DATABASE_FILE_NAME))
            .unwrap()
            .query_row(
                "SELECT description FROM assets WHERE id = 'asset-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, "Next backup value");
    }
}

#[test]
fn backup_creation_failure_preserves_existing_backup_and_live_data() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(&directory.path().join("workspace"));
    let baseline = workspace_snapshot(&database);
    let blocked = directory.path().join("blocked");
    fs::write(&blocked, b"existing file").unwrap();
    assert!(create_backup_from_paths(&database, &projects, &blocked.join("backup.cwb")).is_err());
    assert_eq!(fs::read(&blocked).unwrap(), b"existing file");
    assert_eq!(workspace_snapshot(&database), baseline);
}

#[test]
fn archive_with_valid_checksums_but_missing_referenced_document_is_not_restored() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(&directory.path().join("workspace"));
    let baseline = workspace_snapshot(&database);
    // Simulates a self-consistent ZIP whose database references an omitted file.
    let sources = vec![(DATABASE_ENTRY.to_string(), database.clone())];
    let manifest = build_manifest(&sources, CURRENT_SCHEMA_VERSION).unwrap();
    let backup = directory.path().join("incomplete.cwb");
    archive::write_archive(&backup, &manifest, &sources, NOUN).unwrap();
    assert!(restore_at(database.parent().unwrap(), &backup)
        .unwrap_err()
        .contains("missing"));
    assert_eq!(workspace_snapshot(&database), baseline);
    assert!(projects
        .join("project-1/documents/document-1/可靠性验证-附件.pdf")
        .is_file());
}

#[test]
fn backup_schema_metadata_must_match_the_database_before_restore() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(&directory.path().join("workspace"));
    let sources = collect_backup_files(&database, &projects).unwrap();
    let manifest = build_manifest(&sources, CURRENT_SCHEMA_VERSION - 1).unwrap();
    let backup = directory.path().join("schema-mismatch.cwb");
    archive::write_archive(&backup, &manifest, &sources, NOUN).unwrap();
    let baseline = workspace_snapshot(&database);
    assert!(restore_at(database.parent().unwrap(), &backup).is_err());
    assert_eq!(workspace_snapshot(&database), baseline);
}

#[test]
fn restores_a_schema_11_backup_then_upgrades_to_the_current_schema() {
    let directory = TempDir::new().unwrap();
    let source = directory.path().join("old.db");
    migrate_to(&source, 11);
    Connection::open(&source).unwrap().execute_batch(
        "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('old-project', 'Old plant', '2025-01-01', '2025-01-01');
         INSERT INTO assets (id, project_id, tag, name, created_at, updated_at) VALUES ('old-asset', 'old-project', 'P-101', 'Old pump', '2025-01-01', '2025-01-01');"
    ).unwrap();
    let old_projects = directory.path().join("old-projects");
    let old_document = old_projects.join("old-project/documents/old-document/manual.pdf");
    fs::create_dir_all(old_document.parent().unwrap()).unwrap();
    fs::write(&old_document, b"old manual").unwrap();
    Connection::open(&source).unwrap().execute(
        "INSERT INTO project_documents (
             id, project_id, asset_id, title, original_file_name, stored_path, created_at, updated_at
         ) VALUES (
             'old-document', 'old-project', 'old-asset', 'Manual', 'manual.pdf', ?1, '2025-01-01', '2025-01-01'
         )", [old_document.to_string_lossy().as_ref()],
    ).unwrap();
    let backup = directory.path().join("old.cwb");
    create_backup_from_paths(&source, &old_projects, &backup).unwrap();
    let target = directory.path().join("target");
    fs::create_dir(&target).unwrap();
    restore_at(&target, &backup).unwrap();
    fs::remove_dir_all(old_projects).unwrap();
    let restored = target.join(DATABASE_FILE_NAME);
    migrate_to(&restored, CURRENT_SCHEMA_VERSION);
    validate_database(&restored).unwrap();
    let connection = Connection::open(&restored).unwrap();
    let name: String = connection
        .query_row(
            "SELECT name FROM assets WHERE id = 'old-asset'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(name, "Old pump");
    let restored_document: String = connection
        .query_row(
            "SELECT stored_path FROM project_documents WHERE id = 'old-document'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        Path::new(&restored_document),
        target.join("projects/old-project/documents/old-document/manual.pdf")
    );
    assert_eq!(fs::read(&restored_document).unwrap(), b"old manual");
    connection
        .execute(
            "UPDATE assets SET name = 'Updated after restore' WHERE id = 'old-asset'",
            [],
        )
        .unwrap();
    let events: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM audit_events WHERE entity_id = 'old-asset'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(events, 1);
}

#[cfg(unix)]
#[test]
fn document_install_permission_failure_rolls_back_the_already_installed_database() {
    use std::os::unix::fs::PermissionsExt;
    let directory = TempDir::new().unwrap();
    let root = directory.path().join("workspace");
    let (database, projects) = workspace(&root);
    let baseline = workspace_snapshot(&database);
    let staged_database = directory.path().join("staged.db");
    migrate_to(&staged_database, CURRENT_SCHEMA_VERSION);
    let protected = directory.path().join("protected");
    let staged_projects = protected.join("projects");
    fs::create_dir_all(&staged_projects).unwrap();
    fs::set_permissions(&protected, fs::Permissions::from_mode(0o500)).unwrap();
    let result = replace_workspace_data_at(&root, &staged_database, &staged_projects);
    fs::set_permissions(&protected, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(result
        .unwrap_err()
        .contains("Failed to install restored documents"));
    assert_eq!(workspace_snapshot(&database), baseline);
    assert_eq!(
        fs::read(projects.join("project-1/documents/document-1/可靠性验证-附件.pdf")).unwrap(),
        b"%PDF reliability fixture"
    );
}

#[test]
fn actual_schema_workspace_clear_can_be_fully_undone_with_its_safety_backup() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(&directory.path().join("workspace"));
    Connection::open(&database).unwrap().execute_batch(
        "INSERT INTO workspace_settings (key, value, updated_at)
         VALUES ('future_workspace_setting', 'value', '2026-01-01');
         UPDATE audit_operation_context SET action = 'update', actor = 'Operator One', reason = 'Testing' WHERE id = 1;"
    ).unwrap();
    let baseline = workspace_snapshot(&database);
    let backup = directory.path().join("before-clear.cwb");
    create_backup_from_paths(&database, &projects, &backup).unwrap();
    validate_backup(&backup).unwrap();
    clear_workspace_data(&database, &projects).unwrap();
    let cleared = workspace_snapshot(&database);
    for (table, rows) in &cleared {
        if ![
            "_sqlx_migrations",
            "workspace_settings",
            "audit_operation_context",
        ]
        .contains(&table.as_str())
        {
            assert!(rows.is_empty(), "{table} must be empty");
        }
    }
    let connection = Connection::open(&database).unwrap();
    let settings: Vec<(String, String)> = connection
        .prepare("SELECT key, value FROM workspace_settings ORDER BY key")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        settings,
        vec![("current_operator".to_string(), "".to_string())]
    );
    let context: (i64, String, String, String) = connection
        .query_row(
            "SELECT enabled, action, actor, reason FROM audit_operation_context WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(context, (1, "".to_string(), "".to_string(), "".to_string()));
    drop(connection);
    assert!(!projects.exists());
    restore_at(database.parent().unwrap(), &backup).unwrap();
    assert_eq!(workspace_snapshot(&database), baseline);
    assert!(projects
        .join("project-1/documents/document-1/可靠性验证-附件.pdf")
        .is_file());
}

#[test]
fn backup_inspection_reports_future_schema_as_incompatible() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(directory.path());
    let sources = collect_backup_files(&database, &projects).unwrap();
    let manifest = build_manifest(&sources, CURRENT_SCHEMA_VERSION + 1).unwrap();
    let backup = directory.path().join("future.cwb");
    archive::write_archive(&backup, &manifest, &sources, NOUN).unwrap();
    let inspection = inspect_workspace_backup(backup.to_string_lossy().into_owned()).unwrap();
    assert!(!inspection.compatible);
}

#[test]
fn rejects_manifest_paths_outside_managed_storage() {
    let manifest = BackupManifest {
        format: BACKUP_FORMAT.to_string(),
        format_version: BACKUP_FORMAT_VERSION,
        application_version: "0.1.0".to_string(),
        created_at: Utc::now().to_rfc3339(),
        schema_version: CURRENT_SCHEMA_VERSION,
        database_path: DATABASE_ENTRY.to_string(),
        files: vec![ManifestFile {
            path: "../outside".to_string(),
            size: 0,
            sha256: "0".repeat(64),
        }],
    };
    assert!(validate_manifest(&manifest).is_err());
}

#[test]
fn failed_workspace_clear_restores_all_records_settings_and_documents() {
    let directory = TempDir::new().unwrap();
    let (database, projects) = workspace(directory.path());
    Connection::open(&database)
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_clear BEFORE DELETE ON projects
         BEGIN SELECT RAISE(ABORT, 'injected clear failure'); END;",
        )
        .unwrap();
    let baseline = workspace_snapshot(&database);
    let error = clear_workspace_data(&database, &projects).unwrap_err();
    assert!(error.contains("injected clear failure"), "{error}");
    assert_eq!(workspace_snapshot(&database), baseline);
    assert_eq!(
        fs::read(projects.join("project-1/documents/document-1/可靠性验证-附件.pdf")).unwrap(),
        b"%PDF reliability fixture"
    );
    assert!(!fs::read_dir(directory.path()).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".workspace-clear-")
    }));
}
