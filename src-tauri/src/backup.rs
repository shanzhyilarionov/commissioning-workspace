//! Whole-workspace backups (`.cwb`): creation, automatic scheduling,
//! inspection, restore, and clearing the workspace behind a safety backup.

use crate::archive::{self, ArchiveReader, ArchiveSource, ManifestFile};
use crate::database::{create_consistent_database_copy, validate_database};
use crate::migrations::CURRENT_SCHEMA_VERSION;
use crate::storage::{
    application_data_dir, database_path, ensure_outside_project_storage, has_extension,
    managed_document_directory, project_storage_root, remove_directory_with_rollback,
    validate_storage_id, DATABASE_FILE_NAME, PROJECTS_DIRECTORY_NAME,
};
use chrono::{DateTime, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;
use tempfile::TempDir;
use walkdir::WalkDir;

const NOUN: &str = "backup";
const BACKUP_FORMAT: &str = "commissioning-workspace-backup";
const BACKUP_FORMAT_VERSION: u32 = 1;
const BACKUP_EXTENSION: &str = "cwb";
const DATABASE_ENTRY: &str = "data/commissioning-workspace.db";
const DOCUMENTS_PREFIX: &str = "data/projects";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifest {
    format: String,
    format_version: u32,
    application_version: String,
    created_at: String,
    schema_version: u32,
    database_path: String,
    files: Vec<ManifestFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBackupSummary {
    path: String,
    created_at: String,
    application_version: String,
    schema_version: u32,
    file_count: usize,
    total_bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomaticBackupStatus {
    last_backup: Option<WorkspaceBackupSummary>,
    created: bool,
    backup_root: String,
    next_backup_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBackupInspection {
    path: String,
    created_at: String,
    application_version: String,
    schema_version: u32,
    file_count: usize,
    total_bytes: u64,
    compatible: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRestoreSummary {
    restored_from: String,
    safety_backup_path: String,
    restored_at: String,
    file_count: usize,
    total_bytes: u64,
}

struct ValidatedBackup {
    manifest: BackupManifest,
    file_count: usize,
    total_bytes: u64,
}

fn backup_storage_root(
    app: &tauri::AppHandle,
    configured_root: Option<&str>,
) -> Result<PathBuf, String> {
    let directory = match configured_root
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        Some(path) => PathBuf::from(path),
        None => app
            .path()
            .app_local_data_dir()
            .map(|path| path.join("backups"))
            .map_err(|error| format!("Failed to resolve the backup directory: {error}"))?,
    };

    fs::create_dir_all(&directory)
        .map_err(|error| format!("Failed to create the backup directory: {error}"))?;
    let directory = fs::canonicalize(&directory)
        .map_err(|error| format!("Failed to resolve the backup directory: {error}"))?;

    ensure_outside_project_storage(
        &project_storage_root(app)?,
        &directory,
        "The backup location cannot be inside managed project document storage.",
    )?;

    tempfile::Builder::new()
        .prefix(".commissioning-workspace-write-test-")
        .tempfile_in(&directory)
        .map_err(|error| format!("The backup location is not writable: {error}"))?;

    Ok(directory)
}

fn normalized_relative_path(path: &Path) -> Result<String, String> {
    let components = path
        .components()
        .map(|component| match component {
            Component::Normal(value) => value
                .to_str()
                .map(str::to_owned)
                .ok_or_else(|| "A managed document path is not valid UTF-8.".to_string()),
            _ => Err("A managed document path contains an invalid component.".to_string()),
        })
        .collect::<Result<Vec<_>, _>>()?;

    Ok(components.join("/"))
}

fn collect_backup_files(
    database_copy: &Path,
    projects_root: &Path,
) -> Result<Vec<(String, PathBuf)>, String> {
    let mut files = vec![(DATABASE_ENTRY.to_string(), database_copy.to_path_buf())];

    if projects_root.exists() {
        for entry in WalkDir::new(projects_root).follow_links(false) {
            let entry =
                entry.map_err(|error| format!("Failed to inspect managed documents: {error}"))?;
            if entry.file_type().is_symlink() {
                return Err(format!(
                    "Managed document storage contains an unsupported symbolic link: {}",
                    entry.path().display()
                ));
            }
            if !entry.file_type().is_file() {
                continue;
            }

            let relative = entry
                .path()
                .strip_prefix(projects_root)
                .map_err(|_| "Failed to resolve a managed document path.".to_string())?;
            let relative = normalized_relative_path(relative)?;
            files.push((
                format!("{DOCUMENTS_PREFIX}/{relative}"),
                entry.path().to_path_buf(),
            ));
        }
    }

    files.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(files)
}

fn build_manifest(
    sources: &[ArchiveSource],
    schema_version: u32,
) -> Result<BackupManifest, String> {
    Ok(BackupManifest {
        format: BACKUP_FORMAT.to_string(),
        format_version: BACKUP_FORMAT_VERSION,
        application_version: env!("CARGO_PKG_VERSION").to_string(),
        created_at: Utc::now().to_rfc3339(),
        schema_version,
        database_path: DATABASE_ENTRY.to_string(),
        files: archive::describe_files(sources)?,
    })
}

fn create_backup_at(
    app: &tauri::AppHandle,
    output_path: &Path,
) -> Result<WorkspaceBackupSummary, String> {
    let database = database_path(app)?;
    if !database.is_file() {
        return Err("The workspace database does not exist.".to_string());
    }

    let temporary_directory = TempDir::new()
        .map_err(|error| format!("Failed to create backup working storage: {error}"))?;
    let database_copy = temporary_directory.path().join(DATABASE_FILE_NAME);
    let schema_version = create_consistent_database_copy(&database, &database_copy)?;
    let sources = collect_backup_files(&database_copy, &project_storage_root(app)?)?;
    let manifest = build_manifest(&sources, schema_version)?;
    let file_count = manifest.files.len();
    let total_bytes = manifest.files.iter().map(|file| file.size).sum();
    archive::write_archive(output_path, &manifest, &sources, NOUN)?;

    Ok(WorkspaceBackupSummary {
        path: output_path.to_string_lossy().into_owned(),
        created_at: manifest.created_at,
        application_version: manifest.application_version,
        schema_version,
        file_count,
        total_bytes,
    })
}

fn validate_manifest(manifest: &BackupManifest) -> Result<(), String> {
    if manifest.format != BACKUP_FORMAT {
        return Err("The selected file is not a Commissioning Workspace backup.".to_string());
    }
    if manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(format!(
            "Backup format version {} is not supported by this version of the application.",
            manifest.format_version
        ));
    }
    if manifest.database_path != DATABASE_ENTRY {
        return Err("The backup manifest does not reference the expected database.".to_string());
    }
    if !manifest
        .files
        .iter()
        .any(|file| file.path == DATABASE_ENTRY)
    {
        return Err("The backup does not contain the workspace database.".to_string());
    }

    let documents_prefix = format!("{DOCUMENTS_PREFIX}/");
    archive::validate_manifest_files(&manifest.files, NOUN, |path| {
        path == DATABASE_ENTRY || path.starts_with(&documents_prefix)
    })
}

/// Opens a backup and verifies its manifest and every file checksum.
fn open_validated_backup(path: &Path) -> Result<(ArchiveReader, ValidatedBackup), String> {
    let mut reader = archive::open_archive(path, NOUN)?;
    let manifest: BackupManifest = archive::read_manifest(&mut reader, NOUN)?;
    validate_manifest(&manifest)?;
    let total_bytes = archive::verify_contents(&mut reader, &manifest.files, NOUN)?;

    Ok((
        reader,
        ValidatedBackup {
            file_count: manifest.files.len(),
            total_bytes,
            manifest,
        },
    ))
}

fn validate_backup(path: &Path) -> Result<ValidatedBackup, String> {
    open_validated_backup(path).map(|(_, validated)| validated)
}

fn rebase_document_paths(database_path: &Path, projects_root: &Path) -> Result<(), String> {
    let connection = Connection::open(database_path)
        .map_err(|error| format!("Failed to prepare restored document paths: {error}"))?;
    let mut statement = connection
        .prepare("SELECT id, project_id, original_file_name FROM project_documents")
        .map_err(|error| format!("Failed to read restored document paths: {error}"))?;
    let documents = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| format!("Failed to read restored document paths: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read restored document paths: {error}"))?;
    drop(statement);

    for (document_id, project_id, original_file_name) in documents {
        validate_storage_id(&document_id, "document ID")?;
        validate_storage_id(&project_id, "project ID")?;
        if Path::new(&original_file_name)
            .file_name()
            .and_then(|value| value.to_str())
            != Some(original_file_name.as_str())
        {
            return Err(format!(
                "The restored document {document_id} has an invalid file name."
            ));
        }
        let restored_path = managed_document_directory(projects_root, &project_id, &document_id)
            .join(original_file_name);
        connection
            .execute(
                "UPDATE project_documents SET stored_path = ?1 WHERE id = ?2",
                [
                    restored_path.to_string_lossy().as_ref(),
                    document_id.as_str(),
                ],
            )
            .map_err(|error| format!("Failed to update restored document paths: {error}"))?;
    }

    Ok(())
}

fn extract_validated_backup(path: &Path, destination: &Path) -> Result<ValidatedBackup, String> {
    let (mut reader, validated) = open_validated_backup(path)?;
    archive::extract_files(&mut reader, &validated.manifest.files, NOUN, |entry| {
        Path::new(entry)
            .strip_prefix("data")
            .map(|relative| destination.join(relative))
            .map_err(|_| format!("The backup path {entry} is invalid."))
    })?;

    let restored_database = destination.join(DATABASE_FILE_NAME);
    rebase_document_paths(
        &restored_database,
        &project_storage_root_for_restore(destination)?,
    )?;
    validate_database(&restored_database)?;
    Ok(validated)
}

fn project_storage_root_for_restore(destination: &Path) -> Result<PathBuf, String> {
    let live_data_dir = destination
        .parent()
        .ok_or_else(|| "Failed to resolve restored document storage.".to_string())?;
    Ok(live_data_dir.join(PROJECTS_DIRECTORY_NAME))
}

fn safety_backup_path(
    app: &tauri::AppHandle,
    action: &str,
    configured_root: Option<&str>,
) -> Result<PathBuf, String> {
    let directory = backup_storage_root(app, configured_root)?.join("safety");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Failed to create the safety backup directory: {error}"))?;
    Ok(directory.join(format!(
        "Commissioning Workspace - Before {action} - {}.{BACKUP_EXTENSION}",
        Utc::now().format("%Y-%m-%d %H%M%S%.3f")
    )))
}

fn automatic_backup_directory(
    app: &tauri::AppHandle,
    configured_root: Option<&str>,
) -> Result<PathBuf, String> {
    let directory = backup_storage_root(app, configured_root)?.join("automatic");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Failed to create the automatic backup directory: {error}"))?;
    Ok(directory)
}

fn automatic_backup_files(directory: &Path) -> Result<Vec<(PathBuf, SystemTime)>, String> {
    let mut backups = Vec::new();
    for entry in fs::read_dir(directory)
        .map_err(|error| format!("Failed to inspect automatic backups: {error}"))?
    {
        let entry =
            entry.map_err(|error| format!("Failed to inspect an automatic backup: {error}"))?;
        let path = entry.path();
        if !entry
            .file_type()
            .map_err(|error| format!("Failed to inspect an automatic backup: {error}"))?
            .is_file()
            || !has_extension(&path, BACKUP_EXTENSION)
        {
            continue;
        }

        let modified = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .map_err(|error| format!("Failed to read automatic backup metadata: {error}"))?;
        backups.push((path, modified));
    }
    backups.sort_by_key(|(_, modified)| Reverse(*modified));
    Ok(backups)
}

/// Summarizes a backup from its manifest without verifying file checksums.
fn backup_summary(path: &Path) -> Result<WorkspaceBackupSummary, String> {
    let mut reader = archive::open_archive(path, NOUN)?;
    let manifest: BackupManifest = archive::read_manifest(&mut reader, NOUN)?;
    validate_manifest(&manifest)?;
    let total_bytes = archive::total_size(&manifest.files, NOUN)?;

    Ok(WorkspaceBackupSummary {
        path: path.to_string_lossy().into_owned(),
        created_at: manifest.created_at,
        application_version: manifest.application_version,
        schema_version: manifest.schema_version,
        file_count: manifest.files.len(),
        total_bytes,
    })
}

fn latest_automatic_backup(
    directory: &Path,
) -> Result<Option<(WorkspaceBackupSummary, SystemTime)>, String> {
    for (path, modified) in automatic_backup_files(directory)? {
        if let Ok(summary) = backup_summary(&path) {
            return Ok(Some((summary, modified)));
        }
    }
    Ok(None)
}

fn next_backup_time(
    latest_backup: Option<&(WorkspaceBackupSummary, SystemTime)>,
    interval: Duration,
) -> Option<String> {
    latest_backup
        .and_then(|(_, modified)| modified.checked_add(interval))
        .map(|time| DateTime::<Utc>::from(time).to_rfc3339())
}

fn latest_workspace_change(app: &tauri::AppHandle) -> Result<Option<SystemTime>, String> {
    let database = database_path(app)?;
    let mut latest = None;
    let mut consider = |path: &Path| -> Result<(), String> {
        if !path.exists() {
            return Ok(());
        }
        let modified = fs::metadata(path)
            .and_then(|metadata| metadata.modified())
            .map_err(|error| format!("Failed to inspect workspace changes: {error}"))?;
        if latest.is_none_or(|current| modified > current) {
            latest = Some(modified);
        }
        Ok(())
    };

    consider(&database)?;
    consider(&path_with_suffix(&database, "-wal"))?;

    let projects = project_storage_root(app)?;
    if projects.exists() {
        for entry in WalkDir::new(projects).follow_links(false) {
            let entry =
                entry.map_err(|error| format!("Failed to inspect managed documents: {error}"))?;
            if entry.file_type().is_file() {
                consider(entry.path())?;
            }
        }
    }

    Ok(latest)
}

fn prune_automatic_backups(directory: &Path, retention_count: usize) -> Result<(), String> {
    let backups = automatic_backup_files(directory)?;
    for (path, _) in backups.into_iter().skip(retention_count) {
        fs::remove_file(&path).map_err(|error| {
            format!(
                "Failed to remove old automatic backup {}: {error}",
                path.display()
            )
        })?;
    }
    Ok(())
}

fn remove_path_if_exists(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
    .map_err(|error| format!("Failed to remove {}: {error}", path.display()))
}

fn move_if_exists(source: &Path, destination: &Path) -> Result<(), String> {
    if source.exists() {
        fs::rename(source, destination).map_err(|error| {
            format!(
                "Failed to move {} to {}: {error}",
                source.display(),
                destination.display()
            )
        })?;
    }
    Ok(())
}

fn path_with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push(suffix);
    PathBuf::from(value)
}

fn clear_workspace_data(database: &Path, projects_root: &Path) -> Result<(), String> {
    let data_directory = projects_root
        .parent()
        .ok_or_else(|| "Failed to resolve managed document storage.".to_string())?;

    remove_directory_with_rollback(
        projects_root,
        data_directory,
        ".workspace-clear-",
        "workspace database",
        || {
            let mut connection = Connection::open(database)
                .map_err(|error| format!("Failed to open the workspace database: {error}"))?;
            connection
                .execute_batch("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")
                .map_err(|error| format!("Failed to prepare the workspace reset: {error}"))?;
            let transaction = connection
                .transaction()
                .map_err(|error| format!("Failed to start the workspace reset: {error}"))?;

            let context_rows = transaction
                .execute(
                    "
                    UPDATE audit_operation_context
                    SET enabled = 0, action = '', actor = '', reason = ''
                    WHERE id = 1
                ",
                    [],
                )
                .map_err(|error| format!("Failed to pause audit capture: {error}"))?;
            if context_rows != 1 {
                return Err("The workspace audit state is unavailable.".to_string());
            }

            transaction
                .execute("DELETE FROM projects", [])
                .map_err(|error| format!("Failed to remove workspace records: {error}"))?;
            transaction
                .execute("DELETE FROM workspace_settings", [])
                .map_err(|error| format!("Failed to reset workspace settings: {error}"))?;
            transaction
                .execute(
                    "
                    INSERT INTO workspace_settings (key, value, updated_at)
                    VALUES (
                        'current_operator',
                        '',
                        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                    )
                ",
                    [],
                )
                .map_err(|error| format!("Failed to restore workspace defaults: {error}"))?;
            transaction
                .execute(
                    "
                    UPDATE audit_operation_context
                    SET enabled = 1, action = '', actor = '', reason = ''
                    WHERE id = 1
                ",
                    [],
                )
                .map_err(|error| format!("Failed to restore audit capture: {error}"))?;
            transaction
                .commit()
                .map_err(|error| format!("Failed to commit the workspace reset: {error}"))?;
            Ok(())
        },
    )
}

fn replace_workspace_data(
    app: &tauri::AppHandle,
    staged_database: &Path,
    staged_projects: &Path,
) -> Result<(), String> {
    let data_dir = application_data_dir(app)?;
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("Failed to prepare application storage: {error}"))?;
    let live_database = database_path(app)?;
    let live_projects = project_storage_root(app)?;
    let old_database = data_dir.join(format!("{DATABASE_FILE_NAME}.before-restore"));
    let live_database_wal = path_with_suffix(&live_database, "-wal");
    let live_database_shm = path_with_suffix(&live_database, "-shm");
    let old_database_wal = path_with_suffix(&old_database, "-wal");
    let old_database_shm = path_with_suffix(&old_database, "-shm");
    let old_projects = data_dir.join(format!("{PROJECTS_DIRECTORY_NAME}.before-restore"));
    remove_path_if_exists(&old_database)?;
    remove_path_if_exists(&old_database_wal)?;
    remove_path_if_exists(&old_database_shm)?;
    remove_path_if_exists(&old_projects)?;

    move_if_exists(&live_database, &old_database)?;
    if let Err(error) = move_if_exists(&live_database_wal, &old_database_wal) {
        let _ = move_if_exists(&old_database, &live_database);
        return Err(error);
    }
    if let Err(error) = move_if_exists(&live_database_shm, &old_database_shm) {
        let _ = move_if_exists(&old_database_wal, &live_database_wal);
        let _ = move_if_exists(&old_database, &live_database);
        return Err(error);
    }
    if let Err(error) = move_if_exists(&live_projects, &old_projects) {
        let _ = move_if_exists(&old_database_shm, &live_database_shm);
        let _ = move_if_exists(&old_database_wal, &live_database_wal);
        let _ = move_if_exists(&old_database, &live_database);
        return Err(error);
    }

    let installation_result = (|| {
        fs::rename(staged_database, &live_database)
            .map_err(|error| format!("Failed to install the restored database: {error}"))?;
        if staged_projects.exists() {
            fs::rename(staged_projects, &live_projects)
                .map_err(|error| format!("Failed to install restored documents: {error}"))?;
        } else {
            fs::create_dir_all(&live_projects)
                .map_err(|error| format!("Failed to create restored document storage: {error}"))?;
        }
        Ok::<(), String>(())
    })();

    if let Err(error) = installation_result {
        let _ = remove_path_if_exists(&live_database);
        let _ = remove_path_if_exists(&live_database_wal);
        let _ = remove_path_if_exists(&live_database_shm);
        let _ = remove_path_if_exists(&live_projects);
        let database_rollback = move_if_exists(&old_database, &live_database);
        let wal_rollback = move_if_exists(&old_database_wal, &live_database_wal);
        let shm_rollback = move_if_exists(&old_database_shm, &live_database_shm);
        let projects_rollback = move_if_exists(&old_projects, &live_projects);
        if database_rollback.is_err()
            || wal_rollback.is_err()
            || shm_rollback.is_err()
            || projects_rollback.is_err()
        {
            return Err(format!(
                "{error} Automatic rollback also failed. Restore the safety backup before continuing."
            ));
        }
        return Err(error);
    }

    remove_path_if_exists(&old_database)?;
    remove_path_if_exists(&old_database_wal)?;
    remove_path_if_exists(&old_database_shm)?;
    remove_path_if_exists(&old_projects)?;
    Ok(())
}

#[tauri::command]
pub fn create_workspace_backup(
    app: tauri::AppHandle,
    output_path: String,
) -> Result<WorkspaceBackupSummary, String> {
    let path = PathBuf::from(output_path);
    if !has_extension(&path, BACKUP_EXTENSION) {
        return Err("Workspace backups must use the .cwb extension.".to_string());
    }

    let output_parent = path
        .parent()
        .ok_or_else(|| "The backup destination is invalid.".to_string())?;
    ensure_outside_project_storage(
        &project_storage_root(&app)?,
        output_parent,
        "The backup cannot be saved inside managed project document storage.",
    )?;

    create_backup_at(&app, &path)
}

#[tauri::command]
pub fn get_automatic_workspace_backup_status(
    app: tauri::AppHandle,
    frequency_days: u64,
    backup_root: Option<String>,
) -> Result<AutomaticBackupStatus, String> {
    if !(1..=30).contains(&frequency_days) {
        return Err("The automatic backup frequency is invalid.".to_string());
    }

    let directory = automatic_backup_directory(&app, backup_root.as_deref())?;
    let latest_backup = latest_automatic_backup(&directory)?;
    let interval = Duration::from_secs(frequency_days * 24 * 60 * 60);
    Ok(AutomaticBackupStatus {
        next_backup_at: next_backup_time(latest_backup.as_ref(), interval),
        last_backup: latest_backup.map(|(summary, _)| summary),
        created: false,
        backup_root: backup_storage_root(&app, backup_root.as_deref())?
            .to_string_lossy()
            .into_owned(),
    })
}

#[tauri::command]
pub fn run_automatic_workspace_backup(
    app: tauri::AppHandle,
    frequency_days: u64,
    retention_count: usize,
    backup_root: Option<String>,
) -> Result<AutomaticBackupStatus, String> {
    if !(1..=30).contains(&frequency_days) {
        return Err("The automatic backup frequency is invalid.".to_string());
    }
    if !(1..=100).contains(&retention_count) {
        return Err("The automatic backup retention count is invalid.".to_string());
    }

    let resolved_backup_root = backup_storage_root(&app, backup_root.as_deref())?;
    let directory = automatic_backup_directory(&app, backup_root.as_deref())?;
    prune_automatic_backups(&directory, retention_count)?;
    let latest_backup = latest_automatic_backup(&directory)?;
    let workspace_change = latest_workspace_change(&app)?;
    let now = SystemTime::now();
    let interval = Duration::from_secs(frequency_days * 24 * 60 * 60);
    let is_due = latest_backup.as_ref().is_none_or(|(_, modified)| {
        now.duration_since(*modified)
            .is_ok_and(|elapsed| elapsed >= interval)
    });
    let has_changes = match (workspace_change, latest_backup.as_ref()) {
        (Some(_), None) => true,
        (Some(changed), Some((_, backed_up))) => changed > *backed_up,
        _ => false,
    };

    if !is_due || !has_changes {
        return Ok(AutomaticBackupStatus {
            next_backup_at: next_backup_time(latest_backup.as_ref(), interval),
            last_backup: latest_backup.map(|(summary, _)| summary),
            created: false,
            backup_root: resolved_backup_root.to_string_lossy().into_owned(),
        });
    }

    let path = directory.join(format!(
        "Commissioning Workspace - Automatic - {}.{BACKUP_EXTENSION}",
        Utc::now().format("%Y-%m-%d %H%M%S%.3f")
    ));
    let summary = create_backup_at(&app, &path)?;
    prune_automatic_backups(&directory, retention_count)?;
    let next_backup_at = SystemTime::now()
        .checked_add(interval)
        .map(|time| DateTime::<Utc>::from(time).to_rfc3339());

    Ok(AutomaticBackupStatus {
        last_backup: Some(summary),
        created: true,
        backup_root: resolved_backup_root.to_string_lossy().into_owned(),
        next_backup_at,
    })
}

#[tauri::command]
pub fn inspect_workspace_backup(path: String) -> Result<WorkspaceBackupInspection, String> {
    let path = PathBuf::from(path);
    let validated = validate_backup(&path)?;
    Ok(WorkspaceBackupInspection {
        path: path.to_string_lossy().into_owned(),
        created_at: validated.manifest.created_at,
        application_version: validated.manifest.application_version,
        schema_version: validated.manifest.schema_version,
        file_count: validated.file_count,
        total_bytes: validated.total_bytes,
        compatible: validated.manifest.schema_version <= CURRENT_SCHEMA_VERSION,
    })
}

#[tauri::command]
pub fn restore_workspace_backup(
    app: tauri::AppHandle,
    path: String,
    backup_root: Option<String>,
) -> Result<WorkspaceRestoreSummary, String> {
    let backup_path = PathBuf::from(&path);
    let data_dir = application_data_dir(&app)?;
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("Failed to prepare application storage: {error}"))?;
    let staging = TempDir::new_in(&data_dir)
        .map_err(|error| format!("Failed to create restore working storage: {error}"))?;
    let validated = extract_validated_backup(&backup_path, staging.path())?;
    if validated.manifest.schema_version > CURRENT_SCHEMA_VERSION {
        return Err(format!(
            "This backup uses schema version {}, which is newer than this application supports.",
            validated.manifest.schema_version
        ));
    }

    let safety_path = safety_backup_path(&app, "Restore", backup_root.as_deref())?;
    create_backup_at(&app, &safety_path)?;
    replace_workspace_data(
        &app,
        &staging.path().join(DATABASE_FILE_NAME),
        &staging.path().join(PROJECTS_DIRECTORY_NAME),
    )?;

    Ok(WorkspaceRestoreSummary {
        restored_from: path,
        safety_backup_path: safety_path.to_string_lossy().into_owned(),
        restored_at: Utc::now().to_rfc3339(),
        file_count: validated.file_count,
        total_bytes: validated.total_bytes,
    })
}

#[tauri::command]
pub fn clear_workspace(app: tauri::AppHandle, backup_root: Option<String>) -> Result<(), String> {
    let safety_path = safety_backup_path(&app, "Clear", backup_root.as_deref())?;
    create_backup_at(&app, &safety_path)?;
    validate_backup(&safety_path)
        .map_err(|error| format!("The safety backup could not be verified: {error}"))?;
    clear_workspace_data(&database_path(&app)?, &project_storage_root(&app)?)
}

#[tauri::command]
pub fn open_workspace_backup_directory(
    app: tauri::AppHandle,
    backup_root: Option<String>,
) -> Result<(), String> {
    let directory = backup_storage_root(&app, backup_root.as_deref())?;
    app.opener()
        .open_path(directory.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("Failed to open the backup directory: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_test_database(path: &Path) {
        let connection = Connection::open(path).unwrap();
        connection
            .execute_batch(
                r#"
                CREATE TABLE _sqlx_migrations (version INTEGER, success INTEGER);
                INSERT INTO _sqlx_migrations VALUES (11, 1);
                CREATE TABLE projects (id TEXT PRIMARY KEY);
                CREATE TABLE assets (id TEXT PRIMARY KEY);
                CREATE TABLE issues (id TEXT PRIMARY KEY);
                CREATE TABLE test_records (id TEXT PRIMARY KEY);
                CREATE TABLE test_items (id TEXT PRIMARY KEY);
                CREATE TABLE project_documents (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    original_file_name TEXT NOT NULL,
                    stored_path TEXT NOT NULL
                );
                CREATE TABLE systems (id TEXT PRIMARY KEY);
                CREATE TABLE subsystems (id TEXT PRIMARY KEY);
                CREATE TABLE readiness_stage_records (id TEXT PRIMARY KEY);
                CREATE TABLE turnover_packages (id TEXT PRIMARY KEY);
                INSERT INTO projects VALUES ('project-1');
                "#,
            )
            .unwrap();
    }

    fn create_workspace_clear_test_database(path: &Path) {
        let connection = Connection::open(path).unwrap();
        connection
            .execute_batch(
                r#"
                PRAGMA foreign_keys = ON;

                CREATE TABLE projects (id TEXT PRIMARY KEY);
                CREATE TABLE project_records (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    FOREIGN KEY (project_id)
                        REFERENCES projects(id)
                        ON DELETE CASCADE
                );
                CREATE TABLE audit_events (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    FOREIGN KEY (project_id)
                        REFERENCES projects(id)
                        ON DELETE CASCADE
                );
                CREATE TABLE test_record_revisions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    FOREIGN KEY (project_id)
                        REFERENCES projects(id)
                        ON DELETE CASCADE
                );
                CREATE TABLE workspace_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE audit_operation_context (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    enabled INTEGER NOT NULL,
                    action TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    reason TEXT NOT NULL
                );

                INSERT INTO projects VALUES ('project-1');
                INSERT INTO project_records VALUES ('record-1', 'project-1');
                INSERT INTO audit_events VALUES ('event-1', 'project-1');
                INSERT INTO test_record_revisions VALUES ('revision-1', 'project-1');
                INSERT INTO workspace_settings VALUES (
                    'current_operator',
                    'Operator One',
                    '2026-01-01T00:00:00.000Z'
                );
                INSERT INTO workspace_settings VALUES (
                    'future_workspace_setting',
                    'value',
                    '2026-01-01T00:00:00.000Z'
                );
                INSERT INTO audit_operation_context VALUES (
                    1,
                    1,
                    'update',
                    'Operator One',
                    'Testing'
                );
                "#,
            )
            .unwrap();
    }

    #[test]
    fn writes_and_validates_a_complete_archive() {
        let directory = TempDir::new().unwrap();
        let database = directory.path().join("database.db");
        create_test_database(&database);
        let document = directory.path().join("manual.pdf");
        fs::write(&document, b"document bytes").unwrap();
        let files = vec![
            (DATABASE_ENTRY.to_string(), database),
            (
                "data/projects/project-1/documents/document-1/manual.pdf".to_string(),
                document,
            ),
        ];
        let manifest = build_manifest(&files, 11).unwrap();
        let backup = directory.path().join("backup.cwb");
        archive::write_archive(&backup, &manifest, &files, NOUN).unwrap();

        let validated = validate_backup(&backup).unwrap();
        assert_eq!(validated.file_count, 2);
        assert_eq!(validated.manifest.schema_version, 11);
    }

    #[test]
    fn rejects_manifest_paths_outside_managed_storage() {
        let manifest = BackupManifest {
            format: "commissioning-workspace-backup".to_string(),
            format_version: 1,
            application_version: "0.1.0".to_string(),
            created_at: Utc::now().to_rfc3339(),
            schema_version: 11,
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
    fn extracts_a_backup_and_rebases_document_paths() {
        let data_directory = TempDir::new().unwrap();
        let source_database = data_directory.path().join("source.db");
        create_test_database(&source_database);
        let connection = Connection::open(&source_database).unwrap();
        connection
            .execute(
                r#"
                INSERT INTO project_documents (
                    id,
                    project_id,
                    original_file_name,
                    stored_path
                ) VALUES (?1, ?2, ?3, ?4)
                "#,
                [
                    "document-1",
                    "project-1",
                    "manual.pdf",
                    "/old/location/manual.pdf",
                ],
            )
            .unwrap();
        drop(connection);

        let document = data_directory.path().join("manual.pdf");
        fs::write(&document, b"document bytes").unwrap();
        let files = vec![
            (DATABASE_ENTRY.to_string(), source_database),
            (
                "data/projects/project-1/documents/document-1/manual.pdf".to_string(),
                document,
            ),
        ];
        let manifest = build_manifest(&files, 11).unwrap();
        let backup = data_directory.path().join("backup.cwb");
        archive::write_archive(&backup, &manifest, &files, NOUN).unwrap();

        let staging = data_directory.path().join("staging");
        fs::create_dir_all(&staging).unwrap();
        extract_validated_backup(&backup, &staging).unwrap();

        let restored_database =
            Connection::open(staging.join("commissioning-workspace.db")).unwrap();
        let stored_path: String = restored_database
            .query_row(
                "SELECT stored_path FROM project_documents WHERE id = 'document-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            PathBuf::from(stored_path),
            data_directory
                .path()
                .join("projects/project-1/documents/document-1/manual.pdf")
        );
        assert!(staging
            .join("projects/project-1/documents/document-1/manual.pdf")
            .is_file());
    }

    #[test]
    fn clears_workspace_records_settings_and_documents() {
        let data_directory = TempDir::new().unwrap();
        let database = data_directory.path().join("workspace.db");
        create_workspace_clear_test_database(&database);
        let projects_root = data_directory.path().join("projects");
        let document = projects_root.join("project-1/documents/manual.pdf");
        fs::create_dir_all(document.parent().unwrap()).unwrap();
        fs::write(&document, b"managed document").unwrap();

        clear_workspace_data(&database, &projects_root).unwrap();

        let connection = Connection::open(&database).unwrap();
        for table in [
            "projects",
            "project_records",
            "audit_events",
            "test_record_revisions",
        ] {
            let count: i64 = connection
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0, "{table} should be empty");
        }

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

        let audit_context: (i64, String, String, String) = connection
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
        assert!(!projects_root.exists());
    }

    #[test]
    fn restores_documents_when_workspace_clear_fails() {
        let data_directory = TempDir::new().unwrap();
        let database = data_directory.path().join("workspace.db");
        Connection::open(&database).unwrap();
        let projects_root = data_directory.path().join("projects");
        let document = projects_root.join("project-1/documents/manual.pdf");
        fs::create_dir_all(document.parent().unwrap()).unwrap();
        fs::write(&document, b"managed document").unwrap();

        assert!(clear_workspace_data(&database, &projects_root).is_err());
        assert_eq!(fs::read(&document).unwrap(), b"managed document");
    }
}
