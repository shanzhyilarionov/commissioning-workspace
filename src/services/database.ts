import { invoke } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";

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
  expectedRowsAffected?: {
    count: number;
    message: string;
  };
}

export async function executeTransaction(
  statements: TransactionStatement[],
): Promise<void> {
  await getDatabase();
  await invoke("execute_transaction", { statements });
}
