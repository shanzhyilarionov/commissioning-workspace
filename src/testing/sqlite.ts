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
