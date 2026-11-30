import { useEffect, useState } from "react";
import ActivityHistoryModal from "../components/ActivityHistoryModal";
import AuditEventDetailModal from "../components/AuditEventDetailModal";
import ImmediateAttentionPanel, {
  type ImmediateAttentionItem,
} from "../components/ImmediateAttentionPanel";
import PieChart, { type PieChartSegment } from "../components/PieChart";
import { progressWidthStyle } from "../styles/layout/progress";
import { listAuditEvents } from "../repositories/auditRepository";
import { getProjectOverview } from "../repositories/projectOverviewRepository";
import type { AuditEvent } from "../types/audit";
import {
  getAuditDestinationPage,
  type AttentionDestinationPage,
  type ListFilterPreset,
  type ProjectNavigationItem,
} from "../types/navigation";
import type { Project } from "../types/project";
import type { WorkspaceDeliverableKind } from "../types/workspaceDeliverable";
import type { ProjectScopedWorkspaceMetricKind } from "../types/workspaceMetric";
import type {
  ProjectOverview,
  ProjectOverviewScopeStages,
} from "../types/projectOverview";

interface ProjectOverviewPageProps {
  currentProject: Project;
  onNavigate: (
    page: AttentionDestinationPage,
    item?: ProjectNavigationItem,
  ) => void;
  onOpenDeliverables: (kind: WorkspaceDeliverableKind) => void;
  onOpenMetric: (kind: ProjectScopedWorkspaceMetricKind) => void;
  onOpenFilteredList: (preset: ListFilterPreset) => void;
  onEditProject: () => void;
}

// Each Immediate attention count opens the project's own list page with the
// filters that reproduce that count.
const attentionPresets: Record<ImmediateAttentionItem, ListFilterPreset> = {
  critical_issues: { page: "Issues", status: "active", priority: "critical" },
  overdue_issues: { page: "Issues", status: "overdue", priority: "all" },
  failed_test_items: { page: "Checklists & Tests", status: "has_failed_items" },
  blocked_assets: { page: "Assets", status: "blocked" },
};

interface ReadinessRowData {
  label: string;
  onOpen: () => void;
  percent: number;
  total: number;
  remaining: number;
  complete: number;
}

function formatProjectStatus(status: Project["status"]): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatDate(value: string): string {
  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-CA");
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function formatAuditAction(action: string): string {
  return action
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function calculatePercent(completed: number, total: number): number {
  return total === 0 ? 0 : Math.round((completed / total) * 100);
}

function ScopePieChart({
  label,
  stages,
}: {
  label: string;
  stages: ProjectOverviewScopeStages;
}) {
  const segments: PieChartSegment[] = [
    {
      label: "Handed over",
      value: stages.handedOver,
      tone: "positive",
    },
    {
      label: "Commissioned",
      value: stages.commissioned,
      tone: "info",
    },
    {
      label: "Ready",
      value: stages.ready,
      tone: "warning",
    },
    {
      label: "In progress",
      value: stages.inProgress,
      tone: "accent",
    },
    {
      label: "Not started",
      value: stages.notStarted,
      tone: "neutral",
    },
  ];
  return (
    <PieChart
      label={label}
      segments={segments}
      className="overview-scope-pie-card"
    />
  );
}

function ProjectOverviewPage({
  currentProject,
  onNavigate,
  onOpenDeliverables,
  onOpenMetric,
  onOpenFilteredList,
  onEditProject,
}: ProjectOverviewPageProps) {
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [selectedAuditEvent, setSelectedAuditEvent] =
    useState<AuditEvent | null>(null);
  const [isActivityHistoryOpen, setIsActivityHistoryOpen] =
    useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function loadOverview() {
      setIsLoading(true);
      setLoadError(null);

      try {
        const [nextOverview, nextAuditEvents] = await Promise.all([
          getProjectOverview(currentProject.id),
          listAuditEvents(currentProject.id, 12),
        ]);

        if (!cancelled) {
          setOverview(nextOverview);
          setAuditEvents(nextAuditEvents);
        }
      } catch (error) {
        if (!cancelled) {
          setOverview(null);
          setAuditEvents([]);
          setLoadError(
            error instanceof Error
              ? error.message
              : "Failed to load the project overview.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadOverview();

    return () => {
      cancelled = true;
    };
  }, [currentProject.id, reloadKey]);

  function handleOpenAuditRecord(event: AuditEvent) {
    const target = getAuditDestinationPage(event.entityType);

    if (!target) {
      return;
    }

    setSelectedAuditEvent(null);
    onNavigate(target, {
      navigationKind: "audit",
      entityType: event.entityType,
      id: event.entityId,
      matchText: event.entityLabel,
      parentId: event.parentEntityId,
    });
  }

  const assetCompletionPercent = overview
    ? calculatePercent(overview.assets.completed, overview.assets.total)
    : 0;
  const assessedTestItems = overview
    ? overview.testItems.passed + overview.testItems.failed
    : 0;
  const assessedPassRate = overview
    ? calculatePercent(overview.testItems.passed, assessedTestItems)
    : 0;
  const commissionedSystems = overview
    ? overview.scope.systems.commissioned +
      overview.scope.systems.handedOver
    : 0;
  const systemCommissioningPercent = overview
    ? calculatePercent(commissionedSystems, overview.scope.systems.total)
    : 0;
  const readinessRows: ReadinessRowData[] = overview
    ? [
        {
          label: "Required documents",
          onOpen: () => onOpenDeliverables("required_documents"),
          percent: calculatePercent(
            overview.deliverables.requiredDocumentsApproved,
            overview.deliverables.requiredDocumentsTotal,
          ),
          total: overview.deliverables.requiredDocumentsTotal,
          remaining:
            overview.deliverables.requiredDocumentsTotal -
            overview.deliverables.requiredDocumentsApproved,
          complete: overview.deliverables.requiredDocumentsApproved,
        },
        {
          label: "Test records",
          onOpen: () => onNavigate("Checklists & Tests"),
          percent: calculatePercent(
            overview.deliverables.testRecordsSigned,
            overview.deliverables.testRecordsTotal,
          ),
          total: overview.deliverables.testRecordsTotal,
          remaining:
            overview.deliverables.testRecordsTotal -
            overview.deliverables.testRecordsSigned,
          complete: overview.deliverables.testRecordsSigned,
        },
        {
          label: "Subsystem handover",
          onOpen: () => onOpenDeliverables("subsystem_handover"),
          percent: calculatePercent(
            overview.deliverables.subsystemsHandedOver,
            overview.deliverables.subsystemsTotal,
          ),
          total: overview.deliverables.subsystemsTotal,
          remaining:
            overview.deliverables.subsystemsTotal -
            overview.deliverables.subsystemsHandedOver,
          complete: overview.deliverables.subsystemsHandedOver,
        },
      ]
    : [];

  return (
    <>
      <section className="content-card section-card overview-page">
        <div className="card-header overview-page-header">
          <h3>{currentProject.name}</h3>
          <span className={`status-badge ${currentProject.status}`}>
            {formatProjectStatus(currentProject.status)}
          </span>
        </div>

        <div className="overview-scroll-container">
          <div className="section-body overview-body">
            {isLoading ? (
              <div className="overview-state">
                <span className="home-analytics-loader" />
                <h3>Preparing the project overview</h3>
              </div>
            ) : loadError ? (
              <div className="overview-state">
                <h3>Unable to load the project overview</h3>
                <p>{loadError}</p>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setReloadKey((current) => current + 1)}
                >
                  Try again
                </button>
              </div>
            ) : overview ? (
              <>
                <div
                  className="home-project-metrics"
                  aria-label="Project commissioning summary"
                >
                  <button
                    type="button"
                    onClick={() => onNavigate("Assets")}
                    className={`home-project-metric ${
                      overview.assets.total === 0
                        ? "neutral"
                        : assetCompletionPercent === 100
                          ? "positive"
                          : "accent"
                    }`}
                  >
                    <span>Asset completion</span>
                    <strong>
                      {overview.assets.total === 0
                        ? "-"
                        : `${assetCompletionPercent}%`}
                    </strong>
                    <small>
                      {overview.assets.total === 0
                        ? "No assets recorded"
                        : `${overview.assets.completed} of ${overview.assets.total} assets`}
                    </small>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenMetric("test_results")}
                    className={`home-project-metric ${
                      assessedTestItems === 0
                        ? "neutral"
                        : assessedPassRate === 100
                          ? "positive"
                          : assessedPassRate >= 90
                            ? "accent"
                            : "negative"
                    }`}
                  >
                    <span>Assessed test pass rate</span>
                    <strong>
                      {assessedTestItems === 0
                        ? "-"
                        : `${assessedPassRate}%`}
                    </strong>
                    <small>
                      {assessedTestItems === 0
                        ? "No assessed test items"
                        : `${overview.testItems.passed} passed · ${overview.testItems.failed} failed`}
                    </small>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate("Issues")}
                    className={`home-project-metric ${
                      overview.issues.active > 0
                        ? "negative"
                        : "positive"
                    }`}
                  >
                    <span>Active issues</span>
                    <strong>{overview.issues.active}</strong>
                    <small>
                      {overview.issues.active === 0
                        ? "No issues need attention"
                        : `${overview.issues.critical} critical · ${overview.issues.overdue} overdue`}
                    </small>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate("Systems")}
                    className={`home-project-metric ${
                      overview.scope.systems.total === 0
                        ? "neutral"
                        : systemCommissioningPercent === 100
                          ? "positive"
                          : "accent"
                    }`}
                  >
                    <span>System commissioning</span>
                    <strong>
                      {overview.scope.systems.total === 0
                        ? "-"
                        : `${systemCommissioningPercent}%`}
                    </strong>
                    <small>
                      {overview.scope.systems.total === 0
                        ? "No systems recorded"
                        : `${commissionedSystems} of ${overview.scope.systems.total} systems commissioned`}
                    </small>
                  </button>
                </div>

                <div className="home-closeout-row overview-closeout-row">
                  <ImmediateAttentionPanel
                    counts={{
                      critical_issues: overview.issues.critical,
                      overdue_issues: overview.issues.overdue,
                      failed_test_items: overview.testItems.failed,
                      blocked_assets: overview.assets.blocked,
                    }}
                    onOpen={(item) =>
                      onOpenFilteredList(attentionPresets[item])
                    }
                  />

                  <section
                    className="home-panel home-readiness-panel"
                    aria-label="Deliverables readiness"
                  >
                    <div className="home-readiness-heading">
                      <h4>Deliverables readiness</h4>
                    </div>
                    <div
                      className="home-readiness-table-header"
                      aria-hidden="true"
                    >
                      <span>Workstream</span>
                      <span>Progress</span>
                      <span>Total</span>
                      <span>Outstanding</span>
                      <span>Ready</span>
                    </div>
                    <div className="home-readiness-table-body">
                      {readinessRows.map((row) => (
                        <button
                          className="home-readiness-row"
                          key={row.label}
                          type="button"
                          aria-label={`View all ${row.label.toLowerCase()}`}
                          onClick={row.onOpen}
                        >
                          <strong>{row.label}</strong>
                          <span className="home-readiness-progress-cell">
                            <span
                              className="home-readiness-progress"
                              role="progressbar"
                              aria-label={`${row.label} readiness`}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={row.percent}
                            >
                              <span style={progressWidthStyle(row.percent)} />
                            </span>
                            <small>{row.percent}%</small>
                          </span>
                          <span className="total">{row.total}</span>
                          <span className="remaining">{row.remaining}</span>
                          <span className="complete">{row.complete}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                </div>

                <div className="overview-dashboard-main-row">
                  <div className="overview-scope-pie-grid">
                    <ScopePieChart
                      label="Systems"
                      stages={overview.scope.systems}
                    />
                    <ScopePieChart
                      label="Subsystems"
                      stages={overview.scope.subsystems}
                    />
                  </div>

                  <section className="home-panel overview-dashboard-activity-panel">
                    <div className="home-panel-header overview-centered-panel-heading">
                      <h4>Recent activity</h4>
                      {auditEvents.length > 0 && (
                        <button
                          type="button"
                          className="secondary-button overview-activity-view-all"
                          onClick={() => setIsActivityHistoryOpen(true)}
                        >
                          View all
                        </button>
                      )}
                    </div>

                    {auditEvents.length === 0 ? (
                      <div className="overview-activity-empty">
                        <strong>No recorded activity yet</strong>
                        <span>New changes will appear here automatically.</span>
                      </div>
                    ) : (
                      <div className="overview-activity-list overview-dashboard-activity-list">
                        {auditEvents.map((event) => (
                          <button
                            key={event.id}
                            type="button"
                            className="overview-activity-item"
                            onClick={() => setSelectedAuditEvent(event)}
                          >
                            <span className="overview-activity-copy">
                              <strong>
                                {event.entityLabel || "Untitled record"}
                              </strong>
                              <small>
                                {event.actor}
                                {" · "}
                                {event.reason ||
                                  formatAuditAction(event.action)}
                              </small>
                            </span>
                            <time dateTime={event.createdAt}>
                              {formatDateTime(event.createdAt)}
                            </time>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                </div>

                <section className="home-panel overview-project-panel">
                  <div className="home-panel-header overview-centered-panel-heading">
                    <h4>Project details</h4>
                    <button
                      type="button"
                      className="secondary-button overview-project-edit-button"
                      onClick={onEditProject}
                    >
                      Edit details
                    </button>
                  </div>

                  <div className="overview-project-grid">
                    <div>
                      <span>Client</span>
                      <strong>{currentProject.client || "-"}</strong>
                    </div>
                    <div>
                      <span>Location</span>
                      <strong>{currentProject.location || "-"}</strong>
                    </div>
                    <div>
                      <span>Created</span>
                      <strong>{formatDate(currentProject.createdAt)}</strong>
                    </div>
                    <div>
                      <span>Updated</span>
                      <strong>{formatDate(currentProject.updatedAt)}</strong>
                    </div>
                  </div>

                  <div className="overview-project-description">
                    <span>Description</span>
                    <strong>
                      {currentProject.description || "No description."}
                    </strong>
                  </div>
                </section>
              </>
            ) : null}
          </div>
        </div>
      </section>

      <ActivityHistoryModal
        isOpen={isActivityHistoryOpen}
        projectId={currentProject.id}
        projectName={currentProject.name}
        onClose={() => setIsActivityHistoryOpen(false)}
        onOpenRecord={handleOpenAuditRecord}
      />

      <AuditEventDetailModal
        event={selectedAuditEvent}
        onClose={() => setSelectedAuditEvent(null)}
        onOpenRecord={handleOpenAuditRecord}
      />
    </>
  );
}

export default ProjectOverviewPage;
