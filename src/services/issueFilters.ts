import type { Issue } from "../types/issue";
import type {
  IssuePriorityFilter,
  IssueStatusFilter,
} from "../types/navigation";

export function isIssueActive(issue: Pick<Issue, "status">): boolean {
  return issue.status === "open" || issue.status === "in_progress";
}

// Mirrors the overdue count on the project overview: an active issue whose
// due date is set and falls before today's local date.
export function isIssueOverdue(
  issue: Pick<Issue, "status" | "dueDate">,
  today: string,
): boolean {
  const dueDate = issue.dueDate?.trim() ?? "";

  return isIssueActive(issue) && dueDate !== "" && dueDate.slice(0, 10) < today;
}

export function matchesIssueFilters(
  issue: Pick<Issue, "status" | "priority" | "dueDate">,
  statusFilter: IssueStatusFilter,
  priorityFilter: IssuePriorityFilter,
  today: string,
): boolean {
  const matchesStatus =
    statusFilter === "all"
      ? true
      : statusFilter === "active"
        ? isIssueActive(issue)
        : statusFilter === "overdue"
          ? isIssueOverdue(issue, today)
          : issue.status === statusFilter;

  return (
    matchesStatus &&
    (priorityFilter === "all" || issue.priority === priorityFilter)
  );
}
