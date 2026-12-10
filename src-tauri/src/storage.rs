use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;
use tempfile::TempDir;

pub(crate) const DATABASE_FILE_NAME: &str = "commissioning-workspace.db";
pub(crate) const PROJECTS_DIRECTORY_NAME: &str = "projects";

/// The directory holding the workspace database and managed documents.
///
/// tauri-plugin-sql always opens SQLite databases in the app config directory,
/// so backend commands must use the same directory to see the same database.
/// The config and data directories coincide on macOS and Windows but not on Linux.
pub(crate) fn application_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|error| format!("Failed to resolve the application data directory: {error}"))
}

pub(crate) fn database_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(application_data_dir(app)?.join(DATABASE_FILE_NAME))
}

pub(crate) fn project_storage_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(application_data_dir(app)?.join(PROJECTS_DIRECTORY_NAME))
}

pub(crate) fn managed_document_directory(
    projects_root: &Path,
    project_id: &str,
    document_id: &str,
) -> PathBuf {
    projects_root
        .join(project_id)
        .join("documents")
        .join(document_id)
}

pub(crate) fn validate_storage_id(value: &str, field_name: &str) -> Result<(), String> {
    if value.is_empty()
        || !value.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
    {
        return Err(format!("Invalid {field_name}."));
    }

    Ok(())
}

pub(crate) fn has_extension(path: &Path, expected: &str) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case(expected))
}

pub(crate) fn ensure_outside_project_storage(
    projects_root: &Path,
    directory: &Path,
    message: &str,
) -> Result<(), String> {
    if !projects_root.exists() {
        return Ok(());
    }

    let canonical_projects = fs::canonicalize(projects_root)
        .map_err(|error| format!("Failed to resolve managed document storage: {error}"))?;
    let canonical_directory = fs::canonicalize(directory)
        .map_err(|error| format!("Failed to resolve the destination directory: {error}"))?;
    if canonical_directory.starts_with(canonical_projects) {
        return Err(message.to_string());
    }

    Ok(())
}

struct StagedDirectory {
    temporary_directory: TempDir,
    staged_path: PathBuf,
    original_path: PathBuf,
}

impl StagedDirectory {
    fn stage(original: &Path, staging_parent: &Path, prefix: &str) -> Result<Option<Self>, String> {
        if !original.exists() {
            return Ok(None);
        }

        let temporary_directory = tempfile::Builder::new()
            .prefix(prefix)
            .tempdir_in(staging_parent)
            .map_err(|error| format!("Failed to prepare managed document removal: {error}"))?;
        let staged_path = temporary_directory.path().join("staged");
        fs::rename(original, &staged_path)
            .map_err(|error| format!("Failed to stage managed documents for removal: {error}"))?;

        Ok(Some(Self {
            temporary_directory,
            staged_path,
            original_path: original.to_path_buf(),
        }))
    }

    fn restore(self, scope: &str) -> Result<(), String> {
        if self.original_path.exists() {
            let recovery_path = self.temporary_directory.keep();
            return Err(format!(
                "The {scope} was not changed, but its managed documents could not be restored because the original path already exists. The documents were preserved at {}.",
                recovery_path.display()
            ));
        }

        if let Err(error) = fs::rename(&self.staged_path, &self.original_path) {
            let recovery_path = self.temporary_directory.keep();
            return Err(format!(
                "The {scope} was not changed, but its managed documents could not be restored: {error}. The documents were preserved at {}.",
                recovery_path.display()
            ));
        }

        let _ = self.temporary_directory.close();
        Ok(())
    }
}

pub(crate) fn remove_directory_with_rollback(
    directory: &Path,
    staging_parent: &Path,
    staging_prefix: &str,
    scope: &str,
    operation: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let staged = StagedDirectory::stage(directory, staging_parent, staging_prefix)?;

    match (operation(), staged) {
        (Ok(()), Some(staged)) => {
            let _ = staged.temporary_directory.close();
            Ok(())
        }
        (Err(error), Some(staged)) => match staged.restore(scope) {
            Ok(()) => Err(error),
            Err(restore_error) => Err(format!("{error} {restore_error}")),
        },
        (result, None) => result,
    }
}
