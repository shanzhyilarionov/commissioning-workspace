import { describe, expect, it } from "vitest";
import type { Issue } from "../types/issue";
import { isIssueOverdue, matchesIssueFilters } from "./issueFilters";

const today = "2026-11-30";

function issue(
  status: Issue["status"],
  priority: Issue["priority"],
  dueDate: string | null,
) {
  return { status, priority, dueDate };
}

describe("issue filters", () => {
  it("treats only open and in-progress issues as active", () => {
    expect(matchesIssueFilters(issue("open", "low", null), "active", "all", today)).toBe(true);
    expect(matchesIssueFilters(issue("in_progress", "low", null), "active", "all", today)).toBe(true);
    expect(matchesIssueFilters(issue("resolved", "low", null), "active", "all", today)).toBe(false);
    expect(matchesIssueFilters(issue("closed", "low", null), "active", "all", today)).toBe(false);
  });

  it("marks active issues due before today as overdue", () => {
    expect(isIssueOverdue(issue("open", "low", "2026-11-29"), today)).toBe(true);
    expect(isIssueOverdue(issue("open", "low", today), today)).toBe(false);
    expect(isIssueOverdue(issue("open", "low", null), today)).toBe(false);
    expect(isIssueOverdue(issue("open", "low", "  "), today)).toBe(false);
    expect(isIssueOverdue(issue("resolved", "low", "2026-01-01"), today)).toBe(false);
  });

  it("combines the status and priority filters", () => {
    const criticalOpen = issue("open", "critical", null);
    const criticalClosed = issue("closed", "critical", null);
    const highOpen = issue("open", "high", null);

    expect(matchesIssueFilters(criticalOpen, "active", "critical", today)).toBe(true);
    expect(matchesIssueFilters(criticalClosed, "active", "critical", today)).toBe(false);
    expect(matchesIssueFilters(highOpen, "active", "critical", today)).toBe(false);
    expect(matchesIssueFilters(criticalClosed, "closed", "all", today)).toBe(true);
    expect(matchesIssueFilters(highOpen, "all", "all", today)).toBe(true);
  });
});
