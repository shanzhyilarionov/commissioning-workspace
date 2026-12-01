import { jsPDF } from "jspdf";
import { autoTable, type CellInput } from "jspdf-autotable";
import type { ReportingIdentity } from "../types/reportingIdentity";
import { commissioningStageLabels } from "../types/system";
import { testRecordTypeLabels } from "../types/testRecord";
import type {
  TurnoverPackage,
  TurnoverTestRecordSnapshot,
} from "../types/turnover";
import { sanitizeFileName, savePdfDocument } from "./exportFiles";
import { toTitleCaseLabel } from "./format";
import {
  PAGE_MARGIN,
  displayText,
  drawPageNumbers,
  drawPdfTitle,
  drawTableSection,
  ensureVerticalSpace,
  formatPdfDate,
  formatPdfDateTime,
  nameWithJobTitle,
  tableEnd,
  tableOptions,
} from "./pdfLayout";

interface SaveTurnoverPackageInput {
  turnoverPackage: TurnoverPackage;
}

function packageReportingIdentity(
  turnoverPackage: TurnoverPackage,
): ReportingIdentity {
  return (
    turnoverPackage.snapshot.reportingIdentity ?? {
      operatorName: turnoverPackage.preparedBy,
      organization: "",
      jobTitle: "",
    }
  );
}

function packageTitle(turnoverPackage: TurnoverPackage): string {
  return turnoverPackage.packageNumber.trim() || "Turnover Package";
}

function drawPackageDetails(
  document: jsPDF,
  turnoverPackage: TurnoverPackage,
): number {
  const { snapshot } = turnoverPackage;
  const identity = packageReportingIdentity(turnoverPackage);
  const pageWidth = document.internal.pageSize.getWidth();
  const availableWidth = pageWidth - PAGE_MARGIN * 2;
  drawPdfTitle(
    document, packageTitle(turnoverPackage), "TURNOVER PACKAGE", identity.organization,
  );

  const fullRow = (label: string, value: string): CellInput[] => [
    label,
    { content: displayText(value), colSpan: 3 },
  ];
  const rows: CellInput[][] = [
    fullRow("Project", `${snapshot.project.name}\nStatus: ${toTitleCaseLabel(snapshot.project.status)}`),
    fullRow(
      toTitleCaseLabel(snapshot.scope.kind),
      [snapshot.scope.code, snapshot.scope.name].filter(Boolean).join(" - "),
    ),
    [
      "Revision", displayText(turnoverPackage.revision),
      "Status", turnoverPackage.status.toUpperCase(),
    ],
    fullRow("Issued", formatPdfDateTime(turnoverPackage.generatedAt)),
    fullRow(
      "Stage",
      `${commissioningStageLabels[turnoverPackage.stageAtGeneration]} | Current blockers: ${turnoverPackage.blockerCount}`,
    ),
  ];

  if (snapshot.project.client.trim()) {
    rows.push(fullRow("Client", snapshot.project.client));
  }
  if (snapshot.project.location.trim()) {
    rows.push(fullRow("Location", snapshot.project.location));
  }
  if (
    snapshot.scope.kind === "subsystem" &&
    (snapshot.scope.parentSystemCode || snapshot.scope.parentSystemName)
  ) {
    rows.push(fullRow(
      "System",
      [snapshot.scope.parentSystemCode, snapshot.scope.parentSystemName]
        .filter(Boolean).join(" - "),
    ));
  }
  if (snapshot.scope.description.trim()) {
    rows.push(fullRow("Scope", snapshot.scope.description));
  }
  if (turnoverPackage.notes.trim()) {
    rows.push(fullRow("Notes", turnoverPackage.notes));
  }
  if (turnoverPackage.status === "void") {
    rows.push(fullRow("Voided", formatPdfDateTime(turnoverPackage.voidedAt)));
    rows.push(fullRow("Reason", turnoverPackage.voidReason));
  }

  const options = tableOptions();
  autoTable(document, {
    ...options,
    startY: tableEnd(document) + 3,
    body: rows,
    columnStyles: {
      0: { ...options.headStyles, cellWidth: 22 },
      1: { cellWidth: availableWidth / 2 - 22 },
      2: { ...options.headStyles, cellWidth: 22 },
      3: { cellWidth: availableWidth / 2 - 22 },
    },
  });

  return tableEnd(document) + 9;
}

function testResult(record: TurnoverTestRecordSnapshot): string {
  if (record.totalItemCount === 0) return "No items";

  const pending = Math.max(
    0,
    record.totalItemCount - record.passedItemCount -
      record.failedItemCount - record.notApplicableItemCount,
  );
  return [
    `${record.totalItemCount} total`,
    record.passedItemCount > 0 ? `${record.passedItemCount} passed` : "",
    record.failedItemCount > 0 ? `${record.failedItemCount} failed` : "",
    pending > 0 ? `${pending} pending` : "",
    record.notApplicableItemCount > 0 ? `${record.notApplicableItemCount} N/A` : "",
  ].filter(Boolean).join("\n");
}

function drawPackageContents(
  document: jsPDF,
  turnoverPackage: TurnoverPackage,
  startY: number,
): void {
  const { snapshot } = turnoverPackage;
  let y = drawTableSection(
    document,
    "Readiness blockers",
    ["Item", "Status", "Detail"],
    snapshot.readiness.blockers.map((blocker) => [
      `${blocker.title}\n${toTitleCaseLabel(blocker.type)}`,
      toTitleCaseLabel(blocker.status), blocker.detail,
    ]),
    startY,
    [52, 28, 0],
  );

  const stageRows = snapshot.readiness.stageRecords.map((record) => [
    `${commissioningStageLabels[record.fromStage]} to ${commissioningStageLabels[record.toStage]}${record.forced ? "\nFORCED" : ""}`,
    [displayText(record.recordedBy), formatPdfDateTime(record.createdAt)].join("\n"),
    [
      displayText(record.reason),
      `Blockers at transition: ${record.blockerCount}`,
    ].join("\n"),
  ]);
  const missingForcedRecords = turnoverPackage.forcedTransitionCount -
    snapshot.readiness.stageRecords.filter((record) => record.forced).length;
  if (missingForcedRecords > 0) {
    stageRows.push([
      "Forced transitions recorded", "-",
      `${missingForcedRecords} recorded; details unavailable in this snapshot.`,
    ]);
  }
  y = drawTableSection(
    document,
    "Commissioning stage history",
    ["Transition", "Recorded by / Date", "Reason"],
    stageRows,
    y,
    [48, 44, 0],
  );

  const showSubsystem = snapshot.scope.kind === "system" && snapshot.assets.some(
    (asset) => asset.subsystemCode.trim() || asset.subsystemName.trim(),
  );
  y = drawTableSection(
    document,
    "Equipment list",
    ["Tag", "Equipment", "Type", ...(showSubsystem ? ["Subsystem"] : []), "Status"],
    snapshot.assets.map((asset) => [
      displayText(asset.tag), asset.name, displayText(asset.assetType),
      ...(showSubsystem
        ? [displayText(
            [asset.subsystemCode, asset.subsystemName].filter(Boolean).join(" - "),
          )]
        : []),
      toTitleCaseLabel(asset.status),
    ]),
    y,
    showSubsystem ? [25, 0, 29, 39, 27] : [28, 0, 36, 28],
  );

  y = drawTableSection(
    document,
    "Checklists and functional tests",
    ["Asset", "Checklist / Test", "Result", "Executed", "Sign-off"],
    snapshot.testRecords.map((record) => [
      displayText(record.assetTag),
      [
        record.title,
        testRecordTypeLabels[record.recordType],
        record.completionNotes.trim() ? `Notes: ${record.completionNotes.trim()}` : "",
      ].filter(Boolean).join("\n"),
      testResult(record),
      [
        displayText(record.executedBy), formatPdfDate(record.executionDate),
        record.witnessedBy.trim() ? `Witness: ${record.witnessedBy.trim()}` : "",
      ].filter(Boolean).join("\n"),
      record.signedOffAt
        ? [record.signedOffBy.trim() || "Signed", formatPdfDateTime(record.signedOffAt)].join("\n")
        : ["Unsigned", record.signedOffBy.trim()].filter(Boolean).join("\n"),
    ]),
    y,
    [25, 0, 25, 34, 34],
  );

  y = drawTableSection(
    document,
    "Issues and exceptions",
    ["Asset", "Issue", "Priority", "Status", "Owner / Due"],
    snapshot.issues.map((issue) => [
      displayText(issue.assetTag), issue.title, toTitleCaseLabel(issue.priority), toTitleCaseLabel(issue.status),
      [issue.owner.trim(), issue.dueDate ? formatPdfDate(issue.dueDate) : ""]
        .filter(Boolean).join("\n") || "-",
    ]),
    y,
    [25, 0, 22, 27, 34],
  );

  y = drawTableSection(
    document,
    "Document index",
    ["Asset", "Document", "Rev.", "Status"],
    snapshot.documents.map((projectDocument) => [
      projectDocument.assetTag || "Project",
      [
        projectDocument.title,
        toTitleCaseLabel(projectDocument.category),
        `File: ${displayText(projectDocument.originalFileName)}`,
        projectDocument.requiredForReadiness ? "Required for readiness" : "Supporting document",
      ].join("\n"),
      displayText(projectDocument.revision),
      toTitleCaseLabel(projectDocument.status),
    ]),
    y,
    [28, 0, 18, 30],
  );

  y = drawTableSection(
    document,
    "Audit trail",
    ["Date / Operator", "Record / Action", "Reason"],
    (snapshot.auditEvents ?? []).map((event) => [
      [formatPdfDateTime(event.createdAt), displayText(event.actor)].join("\n"),
      [
        `${toTitleCaseLabel(event.entityType)}: ${displayText(event.entityLabel)}`,
        toTitleCaseLabel(event.action),
      ].join("\n"),
      displayText(event.reason),
    ]),
    y,
    [44, 64, 0],
  );

  const identity = packageReportingIdentity(turnoverPackage);
  autoTable(document, {
    ...tableOptions(),
    startY: ensureVerticalSpace(document, y, 25),
    head: [["Prepared by", "Approved by"]],
    body: [[
      displayText(nameWithJobTitle(turnoverPackage.preparedBy, identity)),
      displayText(turnoverPackage.approvedBy),
    ]],
    columnStyles: {
      0: { cellWidth: (document.internal.pageSize.getWidth() - PAGE_MARGIN * 2) / 2 },
    },
    pageBreak: "avoid",
  });
}

export function createTurnoverPackagePdf(
  turnoverPackage: TurnoverPackage,
): jsPDF {
  const document = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
    compress: true,
  });

  document.setProperties({
    title: `${turnoverPackage.packageNumber} - Turnover Package`,
    subject: `${turnoverPackage.scopeName} commissioning turnover package`,
    author: turnoverPackage.preparedBy,
    creator: "Commissioning Workspace",
  });

  const startY = drawPackageDetails(document, turnoverPackage);
  drawPackageContents(document, turnoverPackage, startY);
  drawPageNumbers(document);
  return document;
}

export function saveTurnoverPackagePdf({
  turnoverPackage,
}: SaveTurnoverPackageInput): Promise<string | null> {
  const fallbackName = "turnover-package";

  return savePdfDocument(
    "Save turnover package",
    `${sanitizeFileName(turnoverPackage.packageNumber, fallbackName)} - Rev ${sanitizeFileName(
      turnoverPackage.revision,
      fallbackName,
    )}${turnoverPackage.status === "void" ? " - VOID" : ""}.pdf`,
    () => createTurnoverPackagePdf(turnoverPackage),
  );
}
