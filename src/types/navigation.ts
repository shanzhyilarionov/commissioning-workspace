import type { AssetStatus } from "./asset";
import type { AuditEntityType } from "./audit";
import type { IssuePriority, IssueStatus } from "./issue";
import type { ProjectAttentionItem } from "./projectOverview";
import type { TestRecordStatus } from "./testRecord";

export type AttentionDestinationPage =
  | "Systems"
  | "Assets"
  | "Checklists & Tests"
  | "Issues"
  | "Documents"
  | "Turnover packages";

export type IssueStatusFilter = "all" | "active" | "overdue" | IssueStatus;
export type IssuePriorityFilter = "all" | IssuePriority;
export type AssetStatusFilter = "all" | AssetStatus;
export type TestRecordStatusFilter =
  | "all"
  | "has_failed_items"
  | TestRecordStatus;

export interface IssueFilterPreset {
  page: "Issues";
  status: IssueStatusFilter;
  priority: IssuePriorityFilter;
}

export interface AssetFilterPreset {
  page: "Assets";
  status: AssetStatusFilter;
}

export interface TestRecordFilterPreset {
  page: "Checklists & Tests";
  status: TestRecordStatusFilter;
}

export type ListFilterPreset =
  | IssueFilterPreset
  | AssetFilterPreset
  | TestRecordFilterPreset;

export interface AssetStructureNavigation {
  systemId: string | null;
  returnSystemId: string | null;
}

export interface AuditNavigationItem {
  navigationKind: "audit";
  entityType: AuditEntityType;
  id: string;
  matchText: string;
  parentId: string | null;
}

export type ProjectNavigationItem =
  | ProjectAttentionItem
  | AuditNavigationItem;

export function isAuditNavigationItem(
  item: ProjectNavigationItem,
): item is AuditNavigationItem {
  return "navigationKind" in item && item.navigationKind === "audit";
}

export function getAuditDestinationPage(
  entityType: AuditEntityType,
): AttentionDestinationPage | null {
  switch (entityType) {
    case "system":
    case "subsystem":
      return "Systems";
    case "asset":
      return "Assets";
    case "test_record":
    case "test_item":
      return "Checklists & Tests";
    case "issue":
      return "Issues";
    case "document":
      return "Documents";
    case "turnover_package":
      return "Turnover packages";
    case "project":
      return null;
  }
}
