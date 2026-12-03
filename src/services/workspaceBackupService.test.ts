import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), open: vi.fn(), closeDatabase: vi.fn(), getDatabase: vi.fn(), chooseSavePath: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));
vi.mock("./database", () => ({ closeDatabase: mocks.closeDatabase, getDatabase: mocks.getDatabase }));
vi.mock("./exportFiles", () => ({ chooseSavePath: mocks.chooseSavePath, fileNameTimestamp: () => "test" }));

const inspection = {
  path: "/test/baseline.cwb", createdAt: "2026-01-01", applicationVersion: "0.1.0",
  schemaVersion: 12, fileCount: 3, totalBytes: 100, compatible: true,
};
const status = { lastBackup: null, created: false, backupRoot: "/test/backups", nextBackupAt: null };
let storage: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  storage = new Map();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  mocks.closeDatabase.mockResolvedValue(undefined);
  mocks.getDatabase.mockResolvedValue({});
  mocks.invoke.mockResolvedValue(status);
});
afterEach(() => vi.unstubAllGlobals());

describe("workspace backup orchestration", () => {
  it("uses safe defaults for missing, corrupt, or invalid preferences", async () => {
    const service = await import("./workspaceBackupService");
    const defaults = { enabled: true, frequency: "daily", retentionCount: 10, backupRoot: null };
    expect(service.getAutomaticBackupPreferences()).toEqual(defaults);
    for (const value of ["broken JSON", "null", '{"frequency":"hourly","retentionCount":-1,"backupRoot":"  "}']) {
      storage.set("commissioning-workspace.automatic-backups", value);
      expect(service.getAutomaticBackupPreferences()).toEqual(defaults);
    }
    const preferences = { enabled: false, frequency: "weekly" as const, retentionCount: 5, backupRoot: "/test/custom" };
    service.saveAutomaticBackupPreferences(preferences);
    expect(service.getAutomaticBackupPreferences()).toEqual(preferences);
  });

  it("does not change the workspace when backup creation or selection is cancelled", async () => {
    const service = await import("./workspaceBackupService");
    mocks.chooseSavePath.mockResolvedValue(null);
    mocks.open.mockResolvedValue(null);
    expect(await service.chooseAndCreateWorkspaceBackup()).toBeNull();
    expect(await service.chooseAndInspectWorkspaceBackup()).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.closeDatabase).not.toHaveBeenCalled();
  });

  it("closes the database before restoring and uses the selected safety backup location", async () => {
    const service = await import("./workspaceBackupService");
    service.saveAutomaticBackupPreferences({ enabled: true, frequency: "daily", retentionCount: 10, backupRoot: "/test/custom" });
    await service.restoreWorkspaceBackup(inspection);
    expect(mocks.invoke).toHaveBeenCalledWith("restore_workspace_backup", { path: inspection.path, backupRoot: "/test/custom" });
    expect(mocks.closeDatabase.mock.invocationCallOrder[0]).toBeLessThan(mocks.invoke.mock.invocationCallOrder[0]);
  });

  it.each(["restore", "clear"])("reopens the database after a failed %s and preserves the original error", async (operation) => {
    const service = await import("./workspaceBackupService");
    mocks.invoke.mockRejectedValue("Original operation failed");
    mocks.getDatabase.mockRejectedValue(new Error("Reopen failed too"));
    const action = operation === "restore" ? service.restoreWorkspaceBackup(inspection) : service.clearWorkspace();
    await expect(action).rejects.toBe("Original operation failed");
    expect(mocks.getDatabase).toHaveBeenCalledOnce();
  });

  it.each([["daily", 1], ["weekly", 7]] as const)("sends the %s interval and retention to the backend", async (frequency, days) => {
    const service = await import("./workspaceBackupService");
    await service.checkAutomaticWorkspaceBackup({ enabled: true, frequency, retentionCount: 5, backupRoot: "/test/custom" });
    expect(mocks.invoke).toHaveBeenCalledWith("run_automatic_workspace_backup", { frequencyDays: days, retentionCount: 5, backupRoot: "/test/custom" });
  });

  it("only reads backup status when automatic backups are disabled", async () => {
    const service = await import("./workspaceBackupService");
    await service.checkAutomaticWorkspaceBackup({ enabled: false, frequency: "daily", retentionCount: 10, backupRoot: null });
    expect(mocks.invoke).toHaveBeenCalledWith("get_automatic_workspace_backup_status", { frequencyDays: 1, backupRoot: null });
  });

  it("serializes backup checks and recovers the queue and visible status after failure", async () => {
    const service = await import("./workspaceBackupService");
    let rejectFirst!: (reason: string) => void;
    mocks.invoke.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    const listener = vi.fn();
    const unsubscribe = service.subscribeAutomaticBackupMonitor(listener);
    const first = service.checkAutomaticWorkspaceBackup().catch((error: unknown) => error);
    const second = service.checkAutomaticWorkspaceBackup();
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
    rejectFirst("Backup location unavailable");
    expect(await first).toBe("Backup location unavailable");
    expect(await second).toEqual(status);
    expect(listener.mock.calls.some(([snapshot]) => snapshot.error === "Backup location unavailable")).toBe(true);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ status, error: null }));
    unsubscribe();
    const count = listener.mock.calls.length;
    await service.checkAutomaticWorkspaceBackup();
    expect(listener).toHaveBeenCalledTimes(count);
  });
});
