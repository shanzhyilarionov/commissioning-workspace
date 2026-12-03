import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn(), closeDatabase: vi.fn(), getDatabase: vi.fn(), chooseSavePath: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));
vi.mock("./database", () => ({ closeDatabase: mocks.closeDatabase, getDatabase: mocks.getDatabase }));
vi.mock("./exportFiles", () => ({ chooseSavePath: mocks.chooseSavePath, fileNameTimestamp: () => "test" }));

import { chooseAndCreateProjectPackage, chooseAndInspectProjectPackage, importProjectPackage } from "./projectTransferService";

const inspection = { path: "/test/project.cwp", createdAt: "2026-01-01", applicationVersion: "0.1.0", schemaVersion: 12, projects: [], fileCount: 1, totalBytes: 1, compatible: true };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.closeDatabase.mockResolvedValue(undefined);
  mocks.getDatabase.mockResolvedValue({});
});

describe("project transfer orchestration", () => {
  it("leaves the database open when export or import selection is cancelled", async () => {
    mocks.chooseSavePath.mockResolvedValue(null);
    mocks.open.mockResolvedValue(null);
    expect(await chooseAndCreateProjectPackage(["p"])).toBeNull();
    expect(await chooseAndInspectProjectPackage()).toBeNull();
    expect(mocks.closeDatabase).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it.each(["export", "import"])("closes before %s and reopens after success", async (operation) => {
    mocks.chooseSavePath.mockResolvedValue(inspection.path);
    mocks.invoke.mockResolvedValue({ success: true });
    const result = operation === "export" ? await chooseAndCreateProjectPackage(["p"]) : await importProjectPackage(inspection);
    expect(result).toEqual({ success: true });
    expect(mocks.closeDatabase.mock.invocationCallOrder[0]).toBeLessThan(mocks.invoke.mock.invocationCallOrder[0]);
    expect(mocks.invoke.mock.invocationCallOrder[0]).toBeLessThan(mocks.getDatabase.mock.invocationCallOrder[0]);
  });

  it.each(["export", "import"])("reopens after %s failure and retains the original error", async (operation) => {
    mocks.chooseSavePath.mockResolvedValue(inspection.path);
    mocks.invoke.mockRejectedValue("Original transfer failure");
    mocks.getDatabase.mockRejectedValue(new Error("Reopen failure"));
    const action = operation === "export" ? chooseAndCreateProjectPackage(["p"]) : importProjectPackage(inspection);
    await expect(action).rejects.toBe("Original transfer failure");
    expect(mocks.getDatabase).toHaveBeenCalledOnce();
  });
});
