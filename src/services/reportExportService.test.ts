import { inflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../types/project";
import type { TestRecordReportBundle } from "../types/report";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: mocks.save }));
import { saveTestRecordReport } from "./reportExportService";

const project: Project = {
  id: "project-1", name: "Reliability Plant", client: "Client", location: "Edmonton",
  description: "Pump commissioning", status: "active", createdAt: "2026-01-01", updatedAt: "2026-01-01",
};
const bundle: TestRecordReportBundle = {
  record: {
    id: "record-1", projectId: project.id, assetId: "asset-1", assetTag: "P-101",
    assetName: "Feed Pump", assetSystemName: "Cooling", title: "Pump run test",
    recordType: "functional_test", description: "Verify vibration", totalItemCount: 1,
    passedItemCount: 0, failedItemCount: 1, notApplicableItemCount: 0,
    executedBy: "Ana", witnessedBy: "Ben", executionDate: "2026-01-01",
    signedOffBy: "Cam", signedOffAt: "2026-01-01T12:00:00Z", completionNotes: "Retest tracked",
    createdAt: "2026-01-01", updatedAt: "2026-01-01",
  },
  items: [{
    id: "item-1", testRecordId: "record-1", description: "Vibration check",
    acceptanceCriteria: "Within limits", result: "fail", notes: "Measured high", sortOrder: 0,
    linkedIssue: { id: "issue-1", title: "Vibration high", priority: "high", status: "open", owner: "Ana", dueDate: "2026-01-02" },
  }],
};
const reportingIdentity = { operatorName: "Cam", organization: "Plant Engineering", jobTitle: "Lead Engineer" };

function exportedPages(): string[] {
  const bytes = Uint8Array.from(mocks.invoke.mock.calls[0][1].bytes as number[]);
  expect(Buffer.from(bytes.subarray(0, 4)).toString()).toBe("%PDF");
  const pdf = Buffer.from(bytes).toString("latin1");
  return Array.from(
    pdf.matchAll(/\/Filter \/FlateDecode[\s\S]*?stream\r?\n([\s\S]*?)\r?\nendstream/g),
    (match) => {
      const stream = inflateSync(Buffer.from(match[1], "latin1")).toString("latin1");
      return Array.from(stream.matchAll(/\(((?:\\[\s\S]|[^\\)])*)\) Tj/g),
        (text) => text[1].replace(/\\([\\()])/g, "$1"),
      ).join("\n");
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.save.mockResolvedValue("/test/report.pdf");
  mocks.invoke.mockResolvedValue(undefined);
});

describe("completion report PDF export", () => {
  it("preserves actual signed results, linked deficiencies, and reporting identity in the PDF bytes", async () => {
    expect(await saveTestRecordReport({ project, bundle, reportingIdentity })).toBe("/test/report.pdf");
    expect(mocks.invoke).toHaveBeenCalledWith("save_report_pdf", expect.objectContaining({ path: "/test/report.pdf" }));
    const text = exportedPages().join(" ").replace(/\s+/g, " ");
    for (const expected of ["Reliability Plant", "P-101", "Vibration check", "Within limits", "Vibration high", "Measured high", "Ana", "Ben", "Cam", "Lead Engineer", "Plant Engineering", "Completed with linked deficiencies", "Retest tracked", "1 total", "1 failed"]) {
      expect(text).toContain(expected);
    }
  });

  it("preserves every item and the final signature in a report spanning many pages", async () => {
    const items = Array.from({ length: 120 }, (_, index) => ({
      ...bundle.items[0], id: `item-${index}`, sortOrder: index,
      description: `CHECK-${index.toString().padStart(3, "0")}`,
      acceptanceCriteria: "A longer acceptance criterion that must be retained in the report.",
    }));
    await saveTestRecordReport({ project, bundle: {
      record: { ...bundle.record, totalItemCount: items.length, failedItemCount: items.length }, items,
    }, reportingIdentity });
    const pages = exportedPages();
    expect(pages.length).toBeGreaterThan(1);
    const text = pages.join(" ");
    for (const item of items) { expect(text).toContain(item.description); }
    expect(text).toContain("Cam");
    expect(text).toContain("Retest tracked");
    for (const [index, page] of pages.entries()) {
      expect(page).toContain(`Page ${index + 1} of ${pages.length}`);
    }
  });

  it("does not write a file when the save dialog is cancelled and propagates save failures", async () => {
    mocks.save.mockResolvedValueOnce(null);
    expect(await saveTestRecordReport({ project, bundle, reportingIdentity })).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
    mocks.invoke.mockRejectedValueOnce("Destination unavailable");
    await expect(saveTestRecordReport({ project, bundle, reportingIdentity })).rejects.toBe("Destination unavailable");
  });
});
