//! Direct SQLite access used when copying, validating, or replacing the
//! workspace database outside the SQL plugin.

use rusqlite::{backup::Backup, Connection, OpenFlags};
use std::path::Path;
use std::time::Duration;

const REQUIRED_TABLES: [&str; 10] = [
    "projects",
    "assets",
    "issues",
    "test_records",
    "test_items",
    "project_documents",
    "systems",
    "subsystems",
    "readiness_stage_records",
    "turnover_packages",
];

pub(crate) fn open_read_only_database(path: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("Failed to open the database: {error}"))
}

pub(crate) fn schema_version(connection: &Connection) -> Result<u32, String> {
    let version: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Failed to read the database schema version: {error}"))?;

    u32::try_from(version).map_err(|_| "The database schema version is invalid.".to_string())
}

/// Copies a live database through the SQLite backup API so the copy is
/// consistent even while the application holds the source open. Returns the
/// schema version of the copied database.
pub(crate) fn create_consistent_database_copy(
    source: &Path,
    destination: &Path,
) -> Result<u32, String> {
    let source_connection = open_read_only_database(source)?;
    let schema_version = schema_version(&source_connection)?;
    let mut destination_connection = Connection::open(destination)
        .map_err(|error| format!("Failed to create the database copy: {error}"))?;
    let backup = Backup::new(&source_connection, &mut destination_connection)
        .map_err(|error| format!("Failed to initialize the database copy: {error}"))?;
    backup
        .run_to_completion(256, Duration::from_millis(5), None)
        .map_err(|error| format!("Failed to copy the workspace database: {error}"))?;
    drop(backup);
    destination_connection
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
        .map_err(|error| format!("Failed to finalize the database copy: {error}"))?;

    Ok(schema_version)
}

/// Checks integrity, the presence of the core tables, and foreign keys.
pub(crate) fn validate_database(path: &Path) -> Result<(), String> {
    let connection = open_read_only_database(path)?;
    let integrity: String = connection
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|error| format!("Failed to validate the database: {error}"))?;
    if integrity != "ok" {
        return Err(format!(
            "The database failed its integrity check: {integrity}"
        ));
    }

    for table in REQUIRED_TABLES {
        let exists: i64 = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                [table],
                |row| row.get(0),
            )
            .map_err(|error| format!("Failed to inspect the database: {error}"))?;
        if exists != 1 {
            return Err(format!("The database is missing the {table} table."));
        }
    }

    let foreign_key_error_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .map_err(|error| format!("Failed to validate database relationships: {error}"))?;
    if foreign_key_error_count != 0 {
        return Err("The database contains invalid relationships.".to_string());
    }

    Ok(())
}

#[cfg(test)]
#[path = "database_reliability_tests.rs"]
mod reliability_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn creates_a_consistent_sqlite_snapshot() {
        let directory = TempDir::new().unwrap();
        let source = directory.path().join("source.db");
        let destination = directory.path().join("destination.db");
        Connection::open(&source)
            .unwrap()
            .execute_batch(
                "
                CREATE TABLE _sqlx_migrations (version INTEGER, success INTEGER);
                INSERT INTO _sqlx_migrations VALUES (11, 1);
                CREATE TABLE projects (id TEXT PRIMARY KEY);
                INSERT INTO projects VALUES ('project-1');
                ",
            )
            .unwrap();

        let version = create_consistent_database_copy(&source, &destination).unwrap();
        let copied = open_read_only_database(&destination).unwrap();
        let project_count: i64 = copied
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .unwrap();

        assert_eq!(version, 11);
        assert_eq!(project_count, 1);
    }
}
