import { invoke } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";

// The SQL plugin runs every `execute` and `select` call on whichever pooled
// connection is free, so consecutive calls may use different connections.
// Never send BEGIN, COMMIT, ROLLBACK, or connection-level PRAGMAs through it:
// use `executeTransaction` for writes that must be atomic.
let databasePromise: Promise<Database> | null = null;

export function getDatabase(): Promise<Database> {
  if (!databasePromise) {
    databasePromise = Database.load("sqlite:commissioning-workspace.db");
  }

  return databasePromise;
}

export async function closeDatabase(): Promise<void> {
  const currentDatabasePromise = databasePromise;
  databasePromise = null;

  if (!currentDatabasePromise) {
    return;
  }

  try {
    const database = await currentDatabasePromise;
    await database.close();
  } catch {
  }
}

export interface TransactionStatement {
  query: string;
  values?: unknown[];
  // Rolls the transaction back with `message` when the statement changes a
  // different number of rows, e.g. when a guarded update finds no match.
  expectedRowsAffected?: {
    count: number;
    message: string;
  };
}

// Runs the statements in order inside one transaction on a single pooled
// connection. Any failure rolls back every statement.
export async function executeTransaction(
  statements: TransactionStatement[],
): Promise<void> {
  // Loading the database opens the pool the Rust command runs on.
  await getDatabase();
  await invoke("execute_transaction", { statements });
}
