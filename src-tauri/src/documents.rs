//! Commands for files stored in managed project document storage.

use crate::storage::{managed_document_directory, project_storage_root, validate_storage_id};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedProjectDocumentFile {
    original_file_name: String,
    stored_path: String,
    mime_type: String,
    file_size: u64,
}

fn mime_type_for_path(path: &Path) -> String {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("tif") | Some("tiff") => "image/tiff",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("ppt") => "application/vnd.ms-powerpoint",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("txt") => "text/plain",
        Some("csv") => "text/csv",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// Resolves a stored document path, rejecting anything outside managed
/// storage. Returns `None` when the file no longer exists.
fn managed_document_path(
    app: &tauri::AppHandle,
    stored_path: &str,
) -> Result<Option<PathBuf>, String> {
    let path = PathBuf::from(stored_path);

    if !path.exists() {
        return Ok(None);
    }

    let canonical_path = fs::canonicalize(&path)
        .map_err(|error| format!("Failed to resolve the managed document path: {error}"))?;
    let storage_root = project_storage_root(app)?;

    if !storage_root.exists() {
        return Err("The managed document storage directory does not exist.".to_string());
    }

    let canonical_root = fs::canonicalize(storage_root).map_err(|error| {
        format!("Failed to resolve the managed document storage directory: {error}")
    })?;

    if !canonical_path.starts_with(canonical_root) {
        return Err("The requested file is outside managed document storage.".to_string());
    }

    Ok(Some(canonical_path))
}

fn remove_empty_parent_directories(path: &Path, stop_at: &Path) {
    let mut current = path.parent();

    while let Some(directory) = current {
        if directory == stop_at || !directory.starts_with(stop_at) {
            break;
        }

        match fs::remove_dir(directory) {
            Ok(()) => current = directory.parent(),
            Err(_) => break,
        }
    }
}

#[tauri::command]
pub fn import_project_document(
    app: tauri::AppHandle,
    source_path: String,
    project_id: String,
    document_id: String,
) -> Result<ImportedProjectDocumentFile, String> {
    validate_storage_id(&project_id, "project ID")?;
    validate_storage_id(&document_id, "document ID")?;

    let source = fs::canonicalize(&source_path)
        .map_err(|error| format!("Failed to resolve the selected document: {error}"))?;

    if !source.is_file() {
        return Err("The selected path is not a file.".to_string());
    }

    let original_file_name = source
        .file_name()
        .and_then(|file_name| file_name.to_str())
        .filter(|file_name| !file_name.is_empty())
        .ok_or_else(|| "The selected document has an invalid file name.".to_string())?
        .to_string();

    let document_directory =
        managed_document_directory(&project_storage_root(&app)?, &project_id, &document_id);

    fs::create_dir_all(&document_directory)
        .map_err(|error| format!("Failed to create managed document storage: {error}"))?;

    let destination = document_directory.join(&original_file_name);

    if let Err(error) = fs::copy(&source, &destination) {
        let _ = fs::remove_dir_all(&document_directory);
        return Err(format!("Failed to import the document: {error}"));
    }

    let metadata = fs::metadata(&destination)
        .map_err(|error| format!("Failed to read the imported document metadata: {error}"))?;

    Ok(ImportedProjectDocumentFile {
        original_file_name,
        stored_path: destination.to_string_lossy().into_owned(),
        mime_type: mime_type_for_path(&destination),
        file_size: metadata.len(),
    })
}

#[tauri::command]
pub fn open_project_document(app: tauri::AppHandle, stored_path: String) -> Result<(), String> {
    let path = managed_document_path(&app, &stored_path)?
        .ok_or_else(|| "The managed document file no longer exists.".to_string())?;

    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("Failed to open the document: {error}"))
}

#[tauri::command]
pub fn delete_project_document_file(
    app: tauri::AppHandle,
    stored_path: String,
) -> Result<(), String> {
    let Some(path) = managed_document_path(&app, &stored_path)? else {
        return Ok(());
    };

    let storage_root = project_storage_root(&app)?;

    fs::remove_file(&path)
        .map_err(|error| format!("Failed to delete the managed document: {error}"))?;

    remove_empty_parent_directories(&path, &storage_root);

    Ok(())
}
