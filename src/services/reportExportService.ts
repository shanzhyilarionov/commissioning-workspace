import { jsPDF } from "jspdf";
import { autoTable, type CellInput } from "jspdf-autotable";
import { issuePriorityLabels, issueStatusLabels } from "../types/issue";
import { projectStatusLabels, type Project } from "../types/project";
import type { ReportingIdentity } from "../types/reportingIdentity";
import type {
  ReportLinkedIssue,
  ReportRecordSummary,
  ReportTestItem,
  TestRecordReportBundle,
} from "../types/report";
import { testItemResultLabels, testRecordTypeLabels } from "../types/testRecord";
import { sanitizeFileName, savePdfDocument } from "./exportFiles";
import {
  PAGE_MARGIN,
  displayText,
  drawPageNumbers,
  drawPdfTitle,
  drawTableSection,
  formatPdfDate,
  formatPdfDateTime,
  nameWithJobTitle,
  tableEnd,
  tableOptions,
  tableSectionHead,
} from "./pdfLayout";

interface SaveTestRecordReportInput {
  project: Project;
  bundle: TestRecordReportBundle;
  reportingIdentity: ReportingIdentity;
}

function getLinkedIssueText(issue: ReportLinkedIssue | null): string {
  if (!issue) {
    return "-";
  }

  const details = [
    issuePriorityLabels[issue.priority],
    issueStatusLabels[issue.status],
    issue.owner.trim() ? `Owner: ${issue.owner.trim()}` : null,
    issue.dueDate ? `Due: ${formatPdfDate(issue.dueDate)}` : null,
  ].filter((value): value is string => value !== null);

  return `Issue: ${issue.title}\n${details.join(" | ")}`;
}

function drawFields(
  document: jsPDF,
  rows: string[][],
  startY: number,
): number {
  const options = tableOptions();
  autoTable(document, {
    ...options,
    startY,
    body: rows.map(([label, value]) => [label, displayText(value)]),
    columnStyles: {
      0: { ...options.headStyles, cellWidth: 24 },
    },
  });
  return tableEnd(document) + 9;
}

function drawInformation(
  document: jsPDF,
  project: Project,
  record: ReportRecordSummary,
): number {
  const pendingItemCount = Math.max(
    0,
    record.totalItemCount - record.passedItemCount -
      record.failedItemCount - record.notApplicableItemCount,
  );
  const rows = [
    [
      "Project",
      `${project.name}\nStatus: ${projectStatusLabels[project.status]}`,
    ],
    ["Record ID", record.id],
  ];
  if (project.client.trim()) rows.push(["Client", project.client]);
  if (project.location.trim()) rows.push(["Location", project.location]);
  const asset = [record.assetTag, record.assetName]
    .filter((value) => value?.trim()).join(" - ");
  if (asset) rows.push(["Asset", asset]);
  if (record.assetSystemName?.trim()) rows.push(["System", record.assetSystemName]);
  if (record.description.trim()) rows.push(["Record scope", record.description]);
  if (project.description.trim()) rows.push(["Project scope", project.description]);
  rows.push(["Results", [
    `${record.totalItemCount} total`,
    `${record.passedItemCount} passed`,
    `${record.failedItemCount} failed`,
    `${record.notApplicableItemCount} N/A`,
    pendingItemCount > 0 ? `${pendingItemCount} pending` : "",
  ].filter(Boolean).join(" | ")]);

  return drawFields(document, rows, tableEnd(document) + 3);
}

function buildTableRows(items: ReportTestItem[]): string[][] {
  return items.map((item, index) => [
    String(index + 1),
    [
      displayText(item.description),
      item.acceptanceCriteria.trim()
        ? `Acceptance: ${item.acceptanceCriteria.trim()}` : "",
    ].filter(Boolean).join("\n"),
    testItemResultLabels[item.result],
    [
      item.notes.trim(),
      item.linkedIssue ? getLinkedIssueText(item.linkedIssue) : "",
    ].filter(Boolean).join("\n") || "-",
  ]);
}

function drawSignoff(
  document: jsPDF,
  record: ReportRecordSummary,
  reportingIdentity: ReportingIdentity,
  startY: number,
): void {
  const body: CellInput[][] = [
    [
      [displayText(record.executedBy), formatPdfDate(record.executionDate)].join("\n"),
      displayText(record.witnessedBy),
      [
        displayText(nameWithJobTitle(record.signedOffBy, reportingIdentity)),
        formatPdfDateTime(record.signedOffAt),
      ].join("\n"),
    ],
    [{
      content: `Final result: ${record.failedItemCount > 0 ? "Completed with linked deficiencies" : "Completed"}`,
      colSpan: 3,
    }],
  ];
  if (record.completionNotes.trim()) {
    body.push([{ content: `Completion notes: ${record.completionNotes.trim()}`, colSpan: 3 }]);
  }
  const nameColumnWidth = (document.internal.pageSize.getWidth() - PAGE_MARGIN * 2 - 50) / 2;
  autoTable(document, {
    ...tableOptions(),
    startY,
    head: tableSectionHead("Completion and sign-off", ["Executed", "Witnessed by", "Signed off"]),
    body,
    columnStyles: {
      0: { cellWidth: nameColumnWidth },
      1: { cellWidth: 50 },
      2: { cellWidth: nameColumnWidth },
    },
    pageBreak: "avoid",
  });
}

function createTestRecordReportPdf({
  project,
  bundle,
  reportingIdentity,
}: SaveTestRecordReportInput): jsPDF {
  const { record, items } = bundle;
  const document = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
    compress: true,
  });

  document.setProperties({
    title: `${record.title} - Completion Report`,
    subject: `${testRecordTypeLabels[record.recordType]} completion report`,
    author: record.signedOffBy,
    creator: "Commissioning Workspace",
  });

  drawPdfTitle(
    document,
    record.title.trim() || "Record Report",
    `${testRecordTypeLabels[record.recordType]} completion report`.toUpperCase(),
    reportingIdentity.organization,
  );
  let y = drawInformation(document, project, record);
  y = drawTableSection(
    document,
    "Checklist and test items",
    ["No.", "Item / Acceptance criteria", "Result", "Notes / Linked issue"],
    buildTableRows(items),
    y,
    [9, 0, 18, 66],
  );
  drawSignoff(document, record, reportingIdentity, y);
  drawPageNumbers(document);
  return document;
}

export function saveTestRecordReport(
  input: SaveTestRecordReportInput,
): Promise<string | null> {
  const { project, bundle } = input;
  const fallbackName = "commissioning-report";

  return savePdfDocument(
    "Save commissioning report",
    `${sanitizeFileName(project.name, fallbackName)} - ${sanitizeFileName(
      bundle.record.title,
      fallbackName,
    )}.pdf`,
    () => createTestRecordReportPdf(input),
  );
}
