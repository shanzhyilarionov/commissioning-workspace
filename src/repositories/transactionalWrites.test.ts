import type { Database } from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionStatement } from "../services/database";
import {
  createMigratedTestDatabase,
  createPluginDatabase,
  createTransactionExecutor,
} from "../testing/sqlite";

const state = vi.hoisted(() => ({
  database: null as unknown as Database,
  executeTransaction: null as unknown as (
    statements: TransactionStatement[],
  ) => Promise<void>,
}));

vi.mock("../services/database", () => ({
  getDatabase: async () => createPluginDatabase(state.database),
  executeTransaction: (statements: TransactionStatement[]) =>
    state.executeTransaction(statements),
}));

import { createIssueFromFailedTestItem } from "./commissioningWorkflowRepository";
import { transitionStructureStage } from "./readinessRepository";
import {
  completeTestRecord,
  listTestRecordRevisions,
  reopenTestRecord,
  createTestItem,
  deleteTestItem,
  deleteTestRecord,
  updateTestItem,
} from "./testRecordRepository";

const timestamp = "2026-11-30T09:00:00.000Z";

function seedWorkspace(database: Database) {
  database.run(`
    INSERT INTO projects (id, name, created_at, updated_at)
    VALUES ('project-1', 'Plant', '${timestamp}', '${timestamp}');
    INSERT INTO systems (id, project_id, code, name, created_at, updated_at)
    VALUES ('system-1', 'project-1', 'SYS-1', 'Cooling water', '${timestamp}', '${timestamp}');
    INSERT INTO assets (id, project_id, system_id, tag, name, created_at, updated_at)
    VALUES ('asset-1', 'project-1', 'system-1', 'P-101', 'Pump', '${timestamp}', '${timestamp}');
    INSERT INTO test_records (id, project_id, asset_id, title, created_at, updated_at)
    VALUES ('record-1', 'project-1', 'asset-1', 'Pump checklist', '${timestamp}', '${timestamp}');
    INSERT INTO test_items (id, test_record_id, description, result, created_at, updated_at)
    VALUES
      ('item-pass', 'record-1', 'Rotation checked', 'pass', '${timestamp}', '${timestamp}'),
      ('item-fail', 'record-1', 'Vibration within limits', 'fail', '${timestamp}', '${timestamp}');
  `);
}

function rows(database: Database, query: string) {
  const [result] = database.exec(query);
  return (result?.values ?? []).map((values) =>
    Object.fromEntries(
      result.columns.map((column, index) => [column, values[index]]),
    ),
  );
}

function auditContextIsCleared(database: Database) {
  return rows(
    database,
    "SELECT action, actor, reason FROM audit_operation_context WHERE id = 1",
  ).every((row) => row.action === "" && row.actor === "" && row.reason === "");
}

describe("transactional writes", () => {
  beforeEach(async () => {
    state.database = await createMigratedTestDatabase();
    state.executeTransaction = createTransactionExecutor(state.database);
    seedWorkspace(state.database);
  });

  afterEach(() => state.database.close());

  it("creates an issue linked to a failed test item", async () => {
    const issueId = await createIssueFromFailedTestItem("item-fail");

    expect(
      rows(
        state.database,
        "SELECT id, project_id, asset_id, title, priority, status FROM issues",
      ),
    ).toEqual([
      {
        id: issueId,
        project_id: "project-1",
        asset_id: "asset-1",
        title: "Test failure: Vibration within limits",
        priority: "high",
        status: "open",
      },
    ]);
    expect(
      rows(state.database, "SELECT issue_id, test_item_id FROM issue_test_item_links"),
    ).toEqual([{ issue_id: issueId, test_item_id: "item-fail" }]);
  });

  it("creates nothing when the test item changes before the write", async () => {
    const execute = state.executeTransaction;
    state.executeTransaction = async (statements) => {
      // Another write marks the item as passed after it was read.
      state.database.run("UPDATE test_items SET result = 'pass' WHERE id = 'item-fail'");
      return execute(statements);
    };

    await expect(createIssueFromFailedTestItem("item-fail")).rejects.toBe(
      "This test item changed while the issue was being created. Refresh and try again.",
    );
    expect(rows(state.database, "SELECT id FROM issues")).toEqual([]);
    expect(rows(state.database, "SELECT issue_id FROM issue_test_item_links")).toEqual([]);
  });

  it("signs off and reopens a test record with numbered revisions and audit attribution", async () => {
    await createIssueFromFailedTestItem("item-fail");

    for (const round of [1, 2]) {
      const signed = await completeTestRecord("record-1", {
        executedBy: "Ana",
        witnessedBy: "Ben",
        executionDate: "2026-11-30",
        signedOffBy: `Signer ${round}`,
        completionNotes: "All checks recorded.",
      });
      expect(signed.signedOffBy).toBe(`Signer ${round}`);
      expect(signed.signedOffAt).not.toBeNull();

      const reopened = await reopenTestRecord("record-1", {
        reopenedBy: `Reviewer ${round}`,
        reason: "Retest required.",
      });
      expect(reopened.signedOffAt).toBeNull();
    }

    const revisions = await listTestRecordRevisions("record-1");
    expect(
      revisions.map(({ revisionNumber, reopenedBy }) => ({
        revisionNumber,
        reopenedBy,
      })),
    ).toEqual([
      { revisionNumber: 2, reopenedBy: "Reviewer 2" },
      { revisionNumber: 1, reopenedBy: "Reviewer 1" },
    ]);
    expect(
      rows(
        state.database,
        `
          SELECT action, actor
          FROM audit_events
          WHERE entity_type = 'test_record' AND action IN ('signed', 'reopened')
          ORDER BY rowid
        `,
      ),
    ).toEqual([
      { action: "signed", actor: "Signer 1" },
      { action: "reopened", actor: "Reviewer 1" },
      { action: "signed", actor: "Signer 2" },
      { action: "reopened", actor: "Reviewer 2" },
    ]);
    expect(auditContextIsCleared(state.database)).toBe(true);
  });

  it("advances a commissioning stage with a stage record and audit attribution", async () => {
    await transitionStructureStage("system", "system-1", {
      targetStage: "in_progress",
      recordedBy: "Cam",
      reason: "Mechanical completion reached.",
      force: false,
    });

    expect(
      rows(state.database, "SELECT commissioning_stage FROM systems WHERE id = 'system-1'"),
    ).toEqual([{ commissioning_stage: "in_progress" }]);
    expect(
      rows(
        state.database,
        "SELECT system_id, from_stage, to_stage, recorded_by, is_forced FROM readiness_stage_records",
      ),
    ).toEqual([
      {
        system_id: "system-1",
        from_stage: "not_started",
        to_stage: "in_progress",
        recorded_by: "Cam",
        is_forced: 0,
      },
    ]);
    expect(
      rows(
        state.database,
        "SELECT action, actor, reason FROM audit_events WHERE entity_type = 'system' AND entity_id = 'system-1' AND action = 'stage_advanced'",
      ),
    ).toEqual([
      {
        action: "stage_advanced",
        actor: "Cam",
        reason: "Mechanical completion reached.",
      },
    ]);
    expect(auditContextIsCleared(state.database)).toBe(true);
  });

  it("rolls back the stage change and audit context when the stage changed concurrently", async () => {
    const execute = state.executeTransaction;
    state.executeTransaction = async (statements) => {
      state.database.run("UPDATE systems SET commissioning_stage = 'in_progress' WHERE id = 'system-1'");
      return execute(statements);
    };

    await expect(
      transitionStructureStage("system", "system-1", {
        targetStage: "in_progress",
        recordedBy: "Cam",
        reason: "",
        force: false,
      }),
    ).rejects.toBe("The commissioning stage changed while it was being reviewed.");
    expect(rows(state.database, "SELECT id FROM readiness_stage_records")).toEqual([]);
    expect(auditContextIsCleared(state.database)).toBe(true);
  });

  const completion = {
    executedBy: "Ana", witnessedBy: "Ben", executionDate: "2026-11-30",
    signedOffBy: "Signer", completionNotes: "Reviewed",
  };

  it("rolls back signoff if the audit record cannot be written", async () => {
    await createIssueFromFailedTestItem("item-fail");
    const auditBefore = rows(state.database, "SELECT * FROM audit_events ORDER BY rowid");
    state.database.run(`CREATE TRIGGER fail_signoff BEFORE INSERT ON audit_events
      WHEN NEW.action = 'signed' BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END;`);
    await expect(completeTestRecord("record-1", completion)).rejects.toBe("injected audit failure");
    expect(rows(state.database, "SELECT signed_off_by, signed_off_at FROM test_records")).toEqual([{ signed_off_by: "", signed_off_at: null }]);
    expect(rows(state.database, "SELECT * FROM audit_events ORDER BY rowid")).toEqual(auditBefore);
    expect(auditContextIsCleared(state.database)).toBe(true);
    state.database.run("DROP TRIGGER fail_signoff");
    expect((await completeTestRecord("record-1", completion)).signedOffBy).toBe("Signer");
  });

  it("rolls back a revision if reopening fails, then permits a clean retry", async () => {
    await createIssueFromFailedTestItem("item-fail");
    const signed = await completeTestRecord("record-1", completion);
    const auditBefore = rows(state.database, "SELECT * FROM audit_events ORDER BY rowid");
    state.database.run(`CREATE TRIGGER fail_reopen BEFORE UPDATE ON test_records
      WHEN NEW.signed_off_at IS NULL BEGIN SELECT RAISE(ABORT, 'injected reopen failure'); END;`);
    await expect(reopenTestRecord("record-1", { reopenedBy: "Reviewer", reason: "Retest" })).rejects.toBe("injected reopen failure");
    expect(rows(state.database, "SELECT signed_off_at FROM test_records")).toEqual([{ signed_off_at: signed.signedOffAt }]);
    expect(rows(state.database, "SELECT * FROM test_record_revisions")).toEqual([]);
    expect(rows(state.database, "SELECT * FROM audit_events ORDER BY rowid")).toEqual(auditBefore);
    expect(auditContextIsCleared(state.database)).toBe(true);
    state.database.run("DROP TRIGGER fail_reopen");
    await reopenTestRecord("record-1", { reopenedBy: "Reviewer", reason: "Retest" });
    expect((await listTestRecordRevisions("record-1"))[0].revisionNumber).toBe(1);
  });

  it("rolls back the stage and audit when stage history cannot be written", async () => {
    const auditBefore = rows(state.database, "SELECT * FROM audit_events ORDER BY rowid");
    state.database.run(`CREATE TRIGGER fail_stage_history BEFORE INSERT ON readiness_stage_records
      BEGIN SELECT RAISE(ABORT, 'injected stage history failure'); END;`);
    await expect(transitionStructureStage("system", "system-1", { targetStage: "in_progress", recordedBy: "Cam", reason: "Start", force: false })).rejects.toBe("injected stage history failure");
    expect(rows(state.database, "SELECT commissioning_stage FROM systems")).toEqual([{ commissioning_stage: "not_started" }]);
    expect(rows(state.database, "SELECT * FROM readiness_stage_records")).toEqual([]);
    expect(rows(state.database, "SELECT * FROM audit_events ORDER BY rowid")).toEqual(auditBefore);
    expect(auditContextIsCleared(state.database)).toBe(true);
  });

  it("rejects edits and deletion of signed records without changing their items", async () => {
    await createIssueFromFailedTestItem("item-fail");
    await completeTestRecord("record-1", completion);
    const input = { description: "Changed", acceptanceCriteria: "", result: "pass" as const, notes: "", sortOrder: 0 };
    const itemsBefore = rows(state.database, "SELECT * FROM test_items ORDER BY id");
    for (const action of [
      () => createTestItem("record-1", input),
      () => updateTestItem("item-fail", input),
      () => deleteTestItem("item-fail"),
    ]) {
      await expect(action()).rejects.toThrow("Reopen this signed record before making changes.");
    }
    await expect(deleteTestRecord("record-1")).rejects.toThrow("controlled records");
    expect(rows(state.database, "SELECT * FROM test_items ORDER BY id")).toEqual(itemsBefore);
    await reopenTestRecord("record-1", { reopenedBy: "Reviewer", reason: "Retest" });
    const snapshotBefore = rows(state.database, "SELECT snapshot_json FROM test_record_revisions");
    await updateTestItem("item-fail", input);
    expect(rows(state.database, "SELECT snapshot_json FROM test_record_revisions")).toEqual(snapshotBefore);
    await expect(deleteTestRecord("record-1")).rejects.toThrow("controlled records");
  });
});
