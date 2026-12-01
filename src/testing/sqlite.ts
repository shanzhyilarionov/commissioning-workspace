import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import initSqlJs, { type Database } from "sql.js";

const require = createRequire(import.meta.url);

// An empty in-memory SQLite database for tests that run real SQL.
export async function createTestDatabase(): Promise<Database> {
  const SQL = await initSqlJs({
    locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm"),
  });

  return new SQL.Database();
}

// Reads the SQL of a schema migration from the Rust source, which is the
// single source of truth for the database schema.
export function readMigrationSql(version: number): string {
  const source = readFileSync(
    new URL("../../src-tauri/src/migrations.rs", import.meta.url),
    "utf8",
  );
  const match = source.match(
    new RegExp(
      `version:\\s*${version},[\\s\\S]*?sql:\\s*r#"\\n([\\s\\S]*?)\\n\\s*"#,\\n\\s*kind:\\s*MigrationKind::Up`,
    ),
  );

  if (!match) {
    throw new Error(`Migration ${version} SQL was not found.`);
  }

  return match[1];
}

// An in-memory database with every schema migration applied in order.
export async function createMigratedTestDatabase(): Promise<Database> {
  const source = readFileSync(
    new URL("../../src-tauri/src/migrations.rs", import.meta.url),
    "utf8",
  );
  const versions = [...source.matchAll(/version:\s*(\d+),/g)]
    .map((match) => Number(match[1]))
    .sort((left, right) => left - right);
  const database = await createTestDatabase();

  database.run("PRAGMA foreign_keys = ON");

  for (const version of versions) {
    database.run(readMigrationSql(version));
  }

  return database;
}

function bindNumbered(values: readonly unknown[] = []) {
  return Object.fromEntries(
    values.map((value, index) => [`$${index + 1}`, value ?? null]),
  ) as Record<string, number | string | null>;
}

function runStatement(
  database: Database,
  query: string,
  values?: readonly unknown[],
): number {
  database.run(query, bindNumbered(values));
  return database.getRowsModified();
}

// Mirrors the SQL plugin's `Database` API over sql.js, including its
// `$1`-style numbered placeholders.
export function createPluginDatabase(database: Database) {
  return {
    async select<T>(query: string, values?: readonly unknown[]): Promise<T> {
      const statement = database.prepare(query, bindNumbered(values));
      const rows: Record<string, unknown>[] = [];

      try {
        while (statement.step()) {
          rows.push(statement.getAsObject());
        }
      } finally {
        statement.free();
      }

      return rows as T;
    },
    async execute(query: string, values?: readonly unknown[]) {
      return { rowsAffected: runStatement(database, query, values) };
    },
  };
}

// Mirrors the `execute_transaction` Rust command over sql.js: one
// transaction, an optional row-count check per statement, and a rollback
// that rejects with the command's error string.
export function createTransactionExecutor(database: Database) {
  return async (
    statements: {
      query: string;
      values?: readonly unknown[];
      expectedRowsAffected?: { count: number; message: string };
    }[],
  ): Promise<void> => {
    database.run("BEGIN IMMEDIATE");

    try {
      for (const statement of statements) {
        const rowsAffected = runStatement(
          database,
          statement.query,
          statement.values,
        );
        const expected = statement.expectedRowsAffected;

        if (expected && rowsAffected !== expected.count) {
          throw expected.message;
        }
      }

      database.run("COMMIT");
    } catch (error) {
      database.run("ROLLBACK");
      throw error instanceof Error ? error.message : error;
    }
  };
}
