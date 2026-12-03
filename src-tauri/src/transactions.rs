//! Atomic multi-statement writes for the frontend.
//!
//! The SQL plugin serves every `execute`/`select` call from a connection pool,
//! so consecutive calls from the frontend can run on different connections.
//! A `BEGIN` sent that way leaves its transaction (and the write lock) open on
//! whichever connection received it, and every later write elsewhere fails
//! with "database is locked". This command runs a whole transaction on one
//! pooled connection instead.

use serde::Deserialize;
use serde_json::Value as JsonValue;
use sqlx::{query::Query, sqlite::SqliteArguments, Sqlite, SqlitePool};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::migrations::DATABASE_URL;

/// Fails the transaction when a statement changes an unexpected number of
/// rows, which is how optimistic concurrency checks are expressed.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExpectedRowsAffected {
    count: u64,
    message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TransactionStatement {
    query: String,
    #[serde(default)]
    values: Vec<JsonValue>,
    #[serde(default)]
    expected_rows_affected: Option<ExpectedRowsAffected>,
}

#[tauri::command]
pub(crate) async fn execute_transaction(
    instances: State<'_, DbInstances>,
    statements: Vec<TransactionStatement>,
) -> Result<(), String> {
    let pool = {
        let instances = instances.0.read().await;
        match instances.get(DATABASE_URL) {
            Some(DbPool::Sqlite(pool)) => pool.clone(),
            _ => return Err("The workspace database is not open.".to_string()),
        }
    };

    run_transaction(&pool, statements).await
}

pub(crate) async fn run_transaction(
    pool: &SqlitePool,
    statements: Vec<TransactionStatement>,
) -> Result<(), String> {
    // IMMEDIATE takes the write lock up front, so a busy database is waited
    // on by the busy timeout instead of failing halfway through.
    let mut transaction = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| error.to_string())?;

    for statement in statements {
        let outcome = bind_values(sqlx::query(&statement.query), statement.values)
            .execute(&mut *transaction)
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| match statement.expected_rows_affected {
                Some(expected) if result.rows_affected() != expected.count => Err(expected.message),
                _ => Ok(()),
            });

        if let Err(message) = outcome {
            // A failed rollback leaves nothing to recover here: sqlx discards
            // the connection instead of returning it to the pool.
            let _ = transaction.rollback().await;
            return Err(message);
        }
    }

    transaction
        .commit()
        .await
        .map_err(|error| error.to_string())
}

/// Binds values exactly as the SQL plugin does, so a statement behaves the
/// same whether it runs through `database.execute` or inside a transaction.
fn bind_values<'q>(
    mut query: Query<'q, Sqlite, SqliteArguments<'q>>,
    values: Vec<JsonValue>,
) -> Query<'q, Sqlite, SqliteArguments<'q>> {
    for value in values {
        query = match value {
            JsonValue::Null => query.bind(None::<JsonValue>),
            JsonValue::String(text) => query.bind(text),
            JsonValue::Number(number) => query.bind(number.as_f64().unwrap_or_default()),
            other => query.bind(other),
        };
    }

    query
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::{sqlite::SqlitePoolOptions, Executor, Row};
    use std::time::{Duration, Instant};

    fn statement(query: &str, values: Vec<JsonValue>) -> TransactionStatement {
        TransactionStatement {
            query: query.to_string(),
            values,
            expected_rows_affected: None,
        }
    }

    /// A file-backed pool that already holds several idle connections, like the
    /// app's pool after a page has issued parallel queries.
    async fn warm_pool(directory: &tempfile::TempDir) -> SqlitePool {
        let url = format!(
            "sqlite:{}?mode=rwc",
            directory.path().join("workspace.db").display()
        );
        let pool = SqlitePoolOptions::new()
            .acquire_timeout(Duration::from_secs(30))
            .connect(&url)
            .await
            .unwrap();

        pool.execute("CREATE TABLE entries (id TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .await
            .unwrap();

        // Holding four connections at once forces the pool to open them.
        drop(acquire_connections(&pool, 4).await);
        assert!(pool.size() >= 4);

        pool
    }

    async fn acquire_connections(
        pool: &SqlitePool,
        count: usize,
    ) -> Vec<sqlx::pool::PoolConnection<Sqlite>> {
        let mut connections = Vec::new();
        for _ in 0..count {
            connections.push(pool.acquire().await.unwrap());
        }
        connections
    }

    async fn entry_ids(pool: &SqlitePool) -> Vec<String> {
        sqlx::query("SELECT id FROM entries ORDER BY id")
            .fetch_all(pool)
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.get::<String, _>("id"))
            .collect()
    }

    /// Every pooled connection must be able to write without waiting on a
    /// lock left behind by the transaction.
    async fn assert_no_lock_is_held(pool: &SqlitePool) {
        for connection in acquire_connections(pool, pool.size() as usize)
            .await
            .iter_mut()
        {
            let started = Instant::now();
            connection
                .execute("UPDATE entries SET value = value WHERE 0")
                .await
                .unwrap();
            assert!(started.elapsed() < Duration::from_secs(1));
        }
    }

    #[test]
    fn commits_all_statements_on_one_connection() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let pool = warm_pool(&directory).await;

            run_transaction(
                &pool,
                vec![
                    statement(
                        "INSERT INTO entries (id, value) VALUES ($1, $2)",
                        vec![json!("a"), json!("first")],
                    ),
                    statement(
                        "INSERT INTO entries (id, value) VALUES ($1, $2)",
                        vec![json!("b"), json!("second")],
                    ),
                    TransactionStatement {
                        expected_rows_affected: Some(ExpectedRowsAffected {
                            count: 2,
                            message: "unexpected".to_string(),
                        }),
                        ..statement("UPDATE entries SET value = value || '!'", vec![])
                    },
                ],
            )
            .await
            .unwrap();

            assert_eq!(entry_ids(&pool).await, ["a", "b"]);
            assert_no_lock_is_held(&pool).await;
        });
    }

    #[test]
    fn rolls_back_and_reports_an_unexpected_row_count() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let pool = warm_pool(&directory).await;

            let error = run_transaction(
                &pool,
                vec![
                    statement(
                        "INSERT INTO entries (id, value) VALUES ($1, $2)",
                        vec![json!("a"), json!("first")],
                    ),
                    TransactionStatement {
                        expected_rows_affected: Some(ExpectedRowsAffected {
                            count: 1,
                            message: "This record was already signed.".to_string(),
                        }),
                        ..statement(
                            "UPDATE entries SET value = 'x' WHERE id = 'missing'",
                            vec![],
                        )
                    },
                ],
            )
            .await
            .unwrap_err();

            assert_eq!(error, "This record was already signed.");
            assert!(entry_ids(&pool).await.is_empty());
            assert_no_lock_is_held(&pool).await;
        });
    }

    #[test]
    fn rolls_back_and_reports_a_failing_statement() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let pool = warm_pool(&directory).await;

            let error = run_transaction(
                &pool,
                vec![
                    statement(
                        "INSERT INTO entries (id, value) VALUES ($1, $2)",
                        vec![json!("a"), json!("first")],
                    ),
                    statement(
                        "INSERT INTO entries (id, value) VALUES ($1, $2)",
                        vec![json!("a"), json!("duplicate")],
                    ),
                ],
            )
            .await
            .unwrap_err();

            assert!(error.contains("UNIQUE constraint failed"), "{error}");
            assert!(entry_ids(&pool).await.is_empty());
            assert_no_lock_is_held(&pool).await;
        });
    }

    #[test]
    fn binds_numbered_placeholders_by_number_like_the_sql_plugin() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let pool = warm_pool(&directory).await;

            run_transaction(
                &pool,
                vec![statement(
                    "INSERT INTO entries (value, id) VALUES ($2 || $3, $1)",
                    vec![json!("a"), json!("v"), json!(1)],
                )],
            )
            .await
            .unwrap();

            let value: String = sqlx::query_scalar("SELECT value FROM entries WHERE id = 'a'")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(value, "v1.0");
        });
    }

    #[test]
    fn concurrent_transactions_commit_complete_pairs_without_leaking_locks() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let pool = warm_pool(&directory).await;
            let mut tasks = Vec::new();
            for index in 0..24 {
                let pool = pool.clone();
                tasks.push(tauri::async_runtime::spawn(async move {
                    run_transaction(
                        &pool,
                        vec![
                            statement(
                                "INSERT INTO entries VALUES ($1, $2)",
                                vec![json!(format!("{index}-a")), json!("first")],
                            ),
                            statement(
                                "INSERT INTO entries VALUES ($1, $2)",
                                vec![json!(format!("{index}-b")), json!("second")],
                            ),
                        ],
                    )
                    .await
                }));
            }
            for task in tasks {
                task.await.unwrap().unwrap();
            }
            assert_eq!(entry_ids(&pool).await.len(), 48);
            assert_no_lock_is_held(&pool).await;
        });
    }
}
