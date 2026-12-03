//! The verified ZIP format shared by workspace backups and project packages.
//!
//! Every archive holds a `manifest.json` entry plus the files it lists. Each
//! listed file records its size and SHA-256 checksum, and nothing else may be
//! present in the archive. Functions take a `noun` (such as "backup") that
//! names the archive in user-facing messages.

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MANIFEST_ENTRY: &str = "manifest.json";
const MAX_MANIFEST_SIZE: u64 = 2 * 1024 * 1024;
const MAX_ENTRY_COUNT: usize = 100_000;
const MAX_UNCOMPRESSED_SIZE: u64 = 20 * 1024 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestFile {
    pub(crate) path: String,
    pub(crate) size: u64,
    pub(crate) sha256: String,
}

/// An archive entry name paired with the local file it is written from.
pub(crate) type ArchiveSource = (String, PathBuf);

pub(crate) type ArchiveReader = ZipArchive<BufReader<File>>;

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    let file =
        File::open(path).map_err(|error| format!("Failed to read {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    io::copy(&mut BufReader::new(file), &mut hasher)
        .map_err(|error| format!("Failed to read {}: {error}", path.display()))?;

    Ok(format!("{:x}", hasher.finalize()))
}

/// Builds the manifest entries for the files that will be archived.
pub(crate) fn describe_files(sources: &[ArchiveSource]) -> Result<Vec<ManifestFile>, String> {
    sources
        .iter()
        .map(|(archive_path, source_path)| {
            let metadata = fs::metadata(source_path)
                .map_err(|error| format!("Failed to inspect {}: {error}", source_path.display()))?;
            Ok(ManifestFile {
                path: archive_path.clone(),
                size: metadata.len(),
                sha256: sha256_file(source_path)?,
            })
        })
        .collect()
}

pub(crate) fn total_size(files: &[ManifestFile], noun: &str) -> Result<u64, String> {
    files.iter().try_fold(0_u64, |total, file| {
        total
            .checked_add(file.size)
            .ok_or_else(|| format!("The {noun} size is invalid."))
    })
}

/// Accepts only relative paths made of normal components with `/` separators.
fn validate_entry_name(name: &str, noun: &str) -> Result<(), String> {
    let is_unsafe = name.is_empty()
        || name.starts_with('/')
        || name.contains('\\')
        || Path::new(name)
            .components()
            .any(|component| !matches!(component, Component::Normal(_)));
    if is_unsafe {
        return Err(format!("The {noun} contains an unsafe path: {name}"));
    }

    Ok(())
}

/// Checks the file list of a manifest: safe and supported paths, no
/// duplicates, and well-formed checksums.
pub(crate) fn validate_manifest_files(
    files: &[ManifestFile],
    noun: &str,
    is_supported_path: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let mut paths = HashSet::new();
    for file in files {
        validate_entry_name(&file.path, noun)?;
        if !is_supported_path(&file.path) {
            return Err(format!(
                "The {noun} contains an unsupported file: {}",
                file.path
            ));
        }
        if !paths.insert(file.path.as_str()) {
            return Err(format!(
                "The {noun} manifest contains a duplicate path: {}",
                file.path
            ));
        }
        if file.sha256.len() != 64
            || !file
                .sha256
                .chars()
                .all(|character| character.is_ascii_hexdigit())
        {
            return Err(format!("The checksum for {} is invalid.", file.path));
        }
    }

    Ok(())
}

pub(crate) fn open_archive(path: &Path, noun: &str) -> Result<ArchiveReader, String> {
    let file =
        File::open(path).map_err(|error| format!("Failed to open the selected {noun}: {error}"))?;
    let archive = ZipArchive::new(BufReader::new(file))
        .map_err(|error| format!("The selected {noun} cannot be read: {error}"))?;
    if archive.len() > MAX_ENTRY_COUNT {
        return Err(format!("The {noun} contains too many files."));
    }

    Ok(archive)
}

pub(crate) fn read_manifest<T: DeserializeOwned, R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    noun: &str,
) -> Result<T, String> {
    let mut entry = archive
        .by_name(MANIFEST_ENTRY)
        .map_err(|_| format!("The selected file is not a valid Commissioning Workspace {noun}."))?;
    if entry.size() > MAX_MANIFEST_SIZE {
        return Err(format!("The {noun} manifest is unexpectedly large."));
    }

    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Failed to read the {noun} manifest: {error}"))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| format!("The {noun} manifest is invalid: {error}"))
}

/// Confirms that the archive holds exactly the manifest and the listed files,
/// each with its declared size and checksum. Returns the total file size.
pub(crate) fn verify_contents<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    files: &[ManifestFile],
    noun: &str,
) -> Result<u64, String> {
    if archive.len() != files.len() + 1 {
        return Err(format!("The {noun} contents do not match its manifest."));
    }

    let mut entry_names = HashSet::new();
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("Failed to inspect the {noun}: {error}"))?;
        validate_entry_name(entry.name(), noun)?;
        if !entry_names.insert(entry.name().to_string()) {
            return Err(format!("The {noun} contains duplicate file entries."));
        }
    }

    let total_bytes = total_size(files, noun)?;
    if total_bytes > MAX_UNCOMPRESSED_SIZE {
        return Err(format!(
            "The {noun} is larger than the supported size limit."
        ));
    }

    for expected in files {
        let mut entry = archive
            .by_name(&expected.path)
            .map_err(|_| format!("The {noun} is missing {}.", expected.path))?;
        if entry.is_dir() || entry.size() != expected.size {
            return Err(format!(
                "The {noun} entry {} has an invalid size.",
                expected.path
            ));
        }

        let mut hasher = Sha256::new();
        let copied = io::copy(
            &mut entry.by_ref().take(expected.size.saturating_add(1)),
            &mut hasher,
        )
        .map_err(|error| format!("Failed to verify {}: {error}", expected.path))?;
        if copied != expected.size {
            return Err(format!(
                "The {noun} entry {} exceeds its declared size.",
                expected.path
            ));
        }
        if format!("{:x}", hasher.finalize()) != expected.sha256.to_ascii_lowercase() {
            return Err(format!(
                "The {noun} entry {} failed checksum validation.",
                expected.path
            ));
        }
    }

    Ok(total_bytes)
}

/// Extracts the listed files. `destination_for` maps an entry name to the
/// path it is written to.
pub(crate) fn extract_files<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    files: &[ManifestFile],
    noun: &str,
    destination_for: impl Fn(&str) -> Result<PathBuf, String>,
) -> Result<(), String> {
    for expected in files {
        let mut entry = archive
            .by_name(&expected.path)
            .map_err(|_| format!("The {noun} is missing {}.", expected.path))?;
        let output_path = destination_for(&expected.path)?;
        if let Some(parent) = output_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Failed to prepare extracted files: {error}"))?;
        }
        let mut output = BufWriter::new(
            File::create(&output_path)
                .map_err(|error| format!("Failed to create {}: {error}", output_path.display()))?,
        );
        io::copy(&mut entry, &mut output)
            .map_err(|error| format!("Failed to extract {}: {error}", expected.path))?;
        output
            .flush()
            .map_err(|error| format!("Failed to finalize {}: {error}", expected.path))?;
    }

    Ok(())
}

/// Writes the archive to a temporary sibling of `output_path` and moves it
/// into place only after it has been fully written and synced.
pub(crate) fn write_archive(
    output_path: &Path,
    manifest: &impl Serialize,
    sources: &[ArchiveSource],
    noun: &str,
) -> Result<(), String> {
    let parent = output_path
        .parent()
        .ok_or_else(|| format!("The {noun} destination is invalid."))?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create the {noun} destination: {error}"))?;

    let temporary = tempfile::Builder::new()
        .prefix(".commissioning-workspace-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|error| format!("Failed to create a temporary {noun} file: {error}"))?;
    let file = temporary
        .as_file()
        .try_clone()
        .map_err(|error| format!("Failed to prepare the temporary {noun} file: {error}"))?;
    let mut archive = ZipWriter::new(BufWriter::new(file));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600);

    archive
        .start_file(MANIFEST_ENTRY, options)
        .map_err(|error| format!("Failed to write the {noun} manifest: {error}"))?;
    serde_json::to_writer_pretty(&mut archive, manifest)
        .map_err(|error| format!("Failed to serialize the {noun} manifest: {error}"))?;

    for (archive_path, source_path) in sources {
        archive
            .start_file(archive_path, options)
            .map_err(|error| format!("Failed to add {archive_path} to the {noun}: {error}"))?;
        let mut source = BufReader::new(
            File::open(source_path)
                .map_err(|error| format!("Failed to read {}: {error}", source_path.display()))?,
        );
        io::copy(&mut source, &mut archive)
            .map_err(|error| format!("Failed to copy {archive_path} into the {noun}: {error}"))?;
    }

    let mut output = archive
        .finish()
        .map_err(|error| format!("Failed to finalize the {noun}: {error}"))?;
    output
        .flush()
        .map_err(|error| format!("Failed to flush the {noun}: {error}"))?;
    output
        .get_ref()
        .sync_all()
        .map_err(|error| format!("Failed to persist the {noun}: {error}"))?;
    drop(output);

    // Renaming over an existing file is not supported on every platform.
    if output_path.exists() {
        fs::remove_file(output_path)
            .map_err(|error| format!("Failed to replace the existing {noun}: {error}"))?;
    }
    temporary
        .persist(output_path)
        .map_err(|error| format!("Failed to publish the {noun}: {}", error.error))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_entry_names() {
        for name in ["", "/absolute", "..\\escape", "data/../escape", "./data"] {
            assert!(validate_entry_name(name, "archive").is_err(), "{name}");
        }
        assert!(validate_entry_name("data/projects/a/b.pdf", "archive").is_ok());
    }

    #[test]
    fn round_trips_and_detects_tampering() {
        let directory = tempfile::TempDir::new().unwrap();
        let source = directory.path().join("source.txt");
        fs::write(&source, b"payload").unwrap();
        let sources = vec![("data/source.txt".to_string(), source)];
        let files = describe_files(&sources).unwrap();
        let archive_path = directory.path().join("archive.zip");
        write_archive(&archive_path, &files, &sources, "archive").unwrap();

        let mut archive = open_archive(&archive_path, "archive").unwrap();
        let manifest: Vec<ManifestFile> = read_manifest(&mut archive, "archive").unwrap();
        assert_eq!(
            verify_contents(&mut archive, &manifest, "archive").unwrap(),
            7
        );

        let mut tampered = manifest;
        tampered[0].sha256 = "0".repeat(64);
        assert!(verify_contents(&mut archive, &tampered, "archive")
            .unwrap_err()
            .contains("checksum"));
    }

    #[test]
    fn rejects_changed_attachment_bytes_even_when_the_size_matches() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("attachment");
        fs::write(&source, b"original").unwrap();
        let sources = vec![("data/attachment".to_string(), source.clone())];
        let files = describe_files(&sources).unwrap();
        fs::write(&source, b"modified").unwrap();
        let path = directory.path().join("tampered.zip");
        write_archive(&path, &files, &sources, "backup").unwrap();
        let mut archive = open_archive(&path, "backup").unwrap();
        assert!(verify_contents(&mut archive, &files, "backup")
            .unwrap_err()
            .contains("checksum"));
    }

    #[test]
    fn rejects_missing_extra_and_incorrectly_sized_archive_entries() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("attachment");
        fs::write(&source, b"original").unwrap();
        let sources = vec![("data/attachment".to_string(), source)];
        let mut files = describe_files(&sources).unwrap();
        for (name, entries) in [
            ("missing", Vec::new()),
            (
                "extra",
                vec![
                    sources[0].clone(),
                    ("data/extra".to_string(), sources[0].1.clone()),
                ],
            ),
        ] {
            let path = directory.path().join(name);
            write_archive(&path, &files, &entries, "backup").unwrap();
            assert!(verify_contents(
                &mut open_archive(&path, "backup").unwrap(),
                &files,
                "backup"
            )
            .is_err());
        }
        files[0].size += 1;
        let path = directory.path().join("wrong-size");
        write_archive(&path, &files, &sources, "backup").unwrap();
        assert!(verify_contents(
            &mut open_archive(&path, "backup").unwrap(),
            &files,
            "backup"
        )
        .unwrap_err()
        .contains("invalid size"));
    }

    #[test]
    fn failed_archive_creation_preserves_previous_backup_and_removes_temporary_files() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("existing.cwb");
        fs::write(&path, b"previous backup").unwrap();
        let sources = vec![("data/missing".to_string(), directory.path().join("missing"))];
        assert!(write_archive(&path, &Vec::<ManifestFile>::new(), &sources, "backup").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"previous backup");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn rejects_duplicate_manifest_paths_and_invalid_checksums() {
        let file = || ManifestFile {
            path: "data/a".to_string(),
            size: 0,
            sha256: "0".repeat(64),
        };
        assert!(
            validate_manifest_files(&[file(), file()], "backup", |_| true)
                .unwrap_err()
                .contains("duplicate")
        );
        for checksum in ["short".to_string(), "z".repeat(64)] {
            let mut invalid = file();
            invalid.sha256 = checksum;
            assert!(validate_manifest_files(&[invalid], "backup", |_| true).is_err());
        }
    }
}
