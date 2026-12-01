import { invoke } from "@tauri-apps/api/core";
import { auditEntityLabels, type AuditEvent } from "../types/audit";
import {
  formatAuditDetailValue,
  formatAuditFieldName,
  getAuditEventDetails,
} from "./auditEventDetails";
import { chooseSavePath, sanitizeFileName } from "./exportFiles";
import { toTitleCaseLabel } from "./format";

interface SaveAuditHistoryCsvInput {
  projectName: string;
  events: AuditEvent[];
}

function protectSpreadsheetFormula(value: string): string {
  const firstCharacter = value.trimStart().charAt(0);
  return ["=", "+", "-", "@"].includes(firstCharacter)
    ? `'${value}`
    : value;
}

function csvCell(value: string): string {
  return `"${protectSpreadsheetFormula(value).replace(/"/g, '""')}"`;
}

function formatChanges(event: AuditEvent): string {
  return getAuditEventDetails(event)
    .changes.map(
      (change) =>
        `${formatAuditFieldName(change.field)}: ${formatAuditDetailValue(
          change.before,
        )} -> ${formatAuditDetailValue(change.after)}`,
    )
    .join(" | ");
}

function formatRecordedValues(event: AuditEvent): string {
  return getAuditEventDetails(event)
    .values.map(
      (detail) =>
        `${formatAuditFieldName(detail.field)}: ${formatAuditDetailValue(
          detail.value,
        )}`,
    )
    .join(" | ");
}

export function createAuditHistoryCsv(
  projectName: string,
  events: AuditEvent[],
): string {
  const header = [
    "Project",
    "Timestamp (UTC)",
    "Operator",
    "Action",
    "Entity type",
    "Record",
    "Reason",
    "Changes",
    "Recorded values",
    "Entity ID",
    "Parent entity ID",
    "Event ID",
  ];
  const rows = events.map((event) => [
    projectName,
    event.createdAt,
    event.actor || "Unknown operator",
    toTitleCaseLabel(event.action),
    auditEntityLabels[event.entityType],
    event.entityLabel || "Untitled record",
    event.reason,
    formatChanges(event),
    formatRecordedValues(event),
    event.entityId,
    event.parentEntityId ?? "",
    event.id,
  ]);

  return `\uFEFF${[header, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n")}\r\n`;
}

export async function saveAuditHistoryCsv({
  projectName,
  events,
}: SaveAuditHistoryCsvInput): Promise<string | null> {
  if (events.length === 0) {
    throw new Error("There are no audit records to export.");
  }

  const outputPath = await chooseSavePath({
    title: "Export audit history",
    defaultFileName: `${sanitizeFileName(projectName, "commissioning-project")} - Audit history.csv`,
    filterName: "CSV document",
    extension: "csv",
  });

  if (!outputPath) {
    return null;
  }

  const bytes = Array.from(
    new TextEncoder().encode(createAuditHistoryCsv(projectName, events)),
  );

  await invoke("save_audit_history_csv", {
    path: outputPath,
    bytes,
  });

  return outputPath;
}
