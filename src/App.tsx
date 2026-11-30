import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import AttentionFocusManager, {
  type AttentionNavigationRequest,
} from "./components/AttentionFocusManager";
import CreateProjectModal from "./components/CreateProjectModal";
import DeleteConfirmationModal from "./components/DeleteConfirmationModal";
import EditProjectModal from "./components/EditProjectModal";
import SidebarToggle from "./components/SidebarToggle";
import AssetsPage from "./pages/AssetsPage";
import ChecklistsTestsPage from "./pages/ChecklistsTestsPage";
import ProjectOverviewPage from "./pages/DashboardPage";
import IssuesPage from "./pages/IssuesPage";
import DocumentsPage from "./pages/DocumentsPage";
import HomePage from "./pages/HomePage";
import WorkspaceDeliverablesPage from "./pages/WorkspaceDeliverablesPage";
import WorkspaceMetricPage from "./pages/WorkspaceMetricPage";
import type {
  WorkspaceDeliverable,
  WorkspaceDeliverableKind,
} from "./types/workspaceDeliverable";
import type {
  ProjectScopedWorkspaceMetricKind,
  WorkspaceMetricEntry,
  WorkspaceMetricKind,
} from "./types/workspaceMetric";
import ProjectsPage from "./pages/ProjectsPage";
import ReportsPage from "./pages/ReportsPage";
import SettingsPage from "./pages/SettingsPage";
import SystemManagementPage from "./pages/SystemManagementPage";
import {
  archiveProject,
  createProject,
  deleteProject,
  listProjects,
  restoreProject,
  updateProject,
} from "./repositories/projectRepository";
import {
  EMPTY_REPORTING_IDENTITY,
  getReportingIdentity,
} from "./repositories/workspaceSettingsRepository";
import type {
  CreateProjectInput,
  Project,
  UpdateProjectInput,
} from "./types/project";
import {
  getAuditDestinationPage,
  isAuditNavigationItem,
  type AssetStructureNavigation,
  type AttentionDestinationPage,
  type ListFilterPreset,
  type ProjectNavigationItem,
} from "./types/navigation";
import type { ReportingIdentity } from "./types/reportingIdentity";
import {
  getStoredTheme,
  saveTheme,
  type AppTheme,
  watchSystemTheme,
} from "./styles/theme";
import { syncWindowTheme } from "./styles/windowMaterial";
import {
  clearContinueWorkingLocation,
  continueWorkingPages,
  loadContinueWorkingLocation,
  saveContinueWorkingLocation,
  type ContinueWorkingItem,
} from "./services/continueWorkingService";
import {
  AUTOMATIC_BACKUP_CHECK_INTERVAL_MS,
  checkAutomaticWorkspaceBackup,
  getAutomaticBackupPreferences,
} from "./services/workspaceBackupService";
import commissioningWorkspaceLogo from "./assets/commissioning-workspace-logo-black.png";
import commissioningWorkspaceDarkLogo from "./assets/commissioning-workspace-logo-white.png";
import firstProjectLogo from "./assets/logo-black.png";
import firstProjectDarkLogo from "./assets/logo-white.png";

const globalPages = ["Home", "Projects"] as const;
const projectPages = continueWorkingPages;
const utilityPages = ["Settings"] as const;

type ProjectPage = (typeof projectPages)[number];
type Page =
  | (typeof globalPages)[number]
  | ProjectPage
  | (typeof utilityPages)[number]
  | "Deliverables"
  | "Workspace metric";
type ProjectStatusAction = "archive" | "restore";

function isProjectPage(page: Page): page is ProjectPage {
  return projectPages.includes(page as ProjectPage);
}

function App() {
  const [theme, setTheme] = useState<AppTheme>(() => getStoredTheme());
  const [activePage, setActivePage] = useState<Page>("Home");
  const [deliverableKind, setDeliverableKind] =
    useState<WorkspaceDeliverableKind>("required_documents");
  const [deliverablesProject, setDeliverablesProject] =
    useState<Project | null>(null);
  const [workspaceMetricSelection, setWorkspaceMetricSelection] =
    useState<
      | { kind: WorkspaceMetricKind; project: null; filter: string }
      | {
          kind: ProjectScopedWorkspaceMetricKind;
          project: Project;
          filter: string;
        }
    >({ kind: "assets", project: null, filter: "all" });
  const [projects, setProjects] = useState<Project[]>([]);
  const [reportingIdentity, setReportingIdentity] = useState<ReportingIdentity>(
    EMPTY_REPORTING_IDENTITY,
  );
  const [continueWorkingLocation, setContinueWorkingLocation] = useState(
    loadContinueWorkingLocation,
  );
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null);
  const [selectedSystemId, setSelectedSystemId] = useState<string | null>(null);
  const [assetStructureNavigation, setAssetStructureNavigation] =
    useState<AssetStructureNavigation | null>(null);
  const [listFilterPreset, setListFilterPreset] =
    useState<ListFilterPreset | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isCreateProjectOpen, setIsCreateProjectOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [changingProjectStatusId, setChangingProjectStatusId] = useState<
    string | null
  >(null);
  const [projectStatusActionError, setProjectStatusActionError] = useState<
    string | null
  >(null);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);

  useEffect(() => watchSystemTheme(theme), [theme]);

  // Runs after watchSystemTheme so that returning to the system theme is observed.
  useEffect(() => {
    void syncWindowTheme(theme);
  }, [theme]);
  const [projectDeleteError, setProjectDeleteError] = useState<string | null>(
    null,
  );
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);
  const [projectLoadError, setProjectLoadError] = useState<string | null>(null);
  const [attentionNavigation, setAttentionNavigation] =
    useState<AttentionNavigationRequest | null>(null);
  const attentionRequestSequence = useRef(0);

  useEffect(() => {
    function checkForAutomaticBackup() {
      const preferences = getAutomaticBackupPreferences();
      if (!preferences.enabled) {
        return;
      }

      void checkAutomaticWorkspaceBackup(preferences).catch(() => undefined);
    }

    const initialCheck = window.setTimeout(checkForAutomaticBackup, 0);
    const interval = window.setInterval(
      checkForAutomaticBackup,
      AUTOMATIC_BACKUP_CHECK_INTERVAL_MS,
    );

    return () => {
      window.clearTimeout(initialCheck);
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadStoredProjects() {
      try {
        const storedProjects = await listProjects();

        if (!cancelled) {
          setProjects(storedProjects);
        }
      } catch (error) {
        if (!cancelled) {
          setProjectLoadError(
            error instanceof Error ? error.message : "Failed to load projects.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoadingProjects(false);
        }
      }
    }

    void loadStoredProjects();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadReportingIdentity() {
      try {
        const storedIdentity = await getReportingIdentity();

        if (!cancelled) {
          setReportingIdentity(storedIdentity);
        }
      } catch {
        if (!cancelled) {
          setReportingIdentity(EMPTY_REPORTING_IDENTITY);
        }
      }
    }

    void loadReportingIdentity();

    return () => {
      cancelled = true;
    };
  }, []);

  const currentProject =
    projects.find((project) => project.id === currentProjectId) ?? null;
  const hasProjects = projects.length > 0;
  const continueWorkingProject = continueWorkingLocation
    ? (projects.find(
        (project) => project.id === continueWorkingLocation.projectId,
      ) ?? null)
    : null;
  const fallbackContinueWorkingProject =
    projects.find((project) => project.status === "active") ??
    projects[0] ??
    null;
  const continueWorkingItem: ContinueWorkingItem | null =
    continueWorkingLocation && continueWorkingProject
      ? {
          ...continueWorkingLocation,
          projectName: continueWorkingProject.name,
          isFallback: false,
        }
      : fallbackContinueWorkingProject
        ? {
            projectId: fallbackContinueWorkingProject.id,
            projectName: fallbackContinueWorkingProject.name,
            page: "Overview",
            visitedAt: fallbackContinueWorkingProject.updatedAt,
            isFallback: true,
          }
        : null;

  useEffect(() => {
    if (!currentProject || !currentProjectId || !isProjectPage(activePage)) {
      return;
    }

    const location = {
      projectId: currentProjectId,
      page: activePage,
      visitedAt: new Date().toISOString(),
    };

    saveContinueWorkingLocation(location);
    setContinueWorkingLocation(location);
  }, [activePage, currentProject?.id, currentProjectId]);

  useEffect(() => {
    if (
      isLoadingProjects ||
      !continueWorkingLocation ||
      continueWorkingProject
    ) {
      return;
    }

    clearContinueWorkingLocation();
    setContinueWorkingLocation(null);
  }, [continueWorkingLocation, continueWorkingProject, isLoadingProjects]);

  useEffect(() => {
    if (
      !isLoadingProjects &&
      !projectLoadError &&
      !hasProjects &&
      (activePage === "Projects" || isProjectPage(activePage))
    ) {
      setCurrentProjectId(null);
      setAttentionNavigation(null);
      setSelectedSystemId(null);
      setAssetStructureNavigation(null);
      setListFilterPreset(null);
      setActivePage("Home");
    }
  }, [activePage, hasProjects, isLoadingProjects, projectLoadError]);

  function handleNavigation(page: Page) {
    setAttentionNavigation(null);
    setSelectedSystemId(null);
    setAssetStructureNavigation(null);
    setListFilterPreset(null);
    setActivePage(page);
  }

  function handleOpenFilteredList(preset: ListFilterPreset) {
    handleNavigation(preset.page);
    setListFilterPreset(preset);
  }

  function handleOpenSystem(systemId: string | null) {
    handleNavigation("Systems");
    setSelectedSystemId(systemId);
  }

  function handleViewStructureAssets(
    systemId: string | null,
    returnSystemId?: string,
  ) {
    handleNavigation("Assets");
    setAssetStructureNavigation({
      systemId,
      returnSystemId: returnSystemId ?? null,
    });
  }

  function handleOpenDeliverables(
    kind: WorkspaceDeliverableKind,
    project: Project | null = null,
  ) {
    if (project && kind === "required_documents") {
      setCurrentProjectId(project.id);
      handleNavigation("Documents");
      return;
    }

    setDeliverableKind(kind);
    setDeliverablesProject(project);
    handleNavigation("Deliverables");
  }

  function handleOpenDeliverable(item: WorkspaceDeliverable) {
    const entityTypes = {
      required_documents: "document",
      test_records: "test_record",
      subsystem_handover: "subsystem",
    } as const;
    const entityType = entityTypes[item.kind];
    const page = getAuditDestinationPage(entityType);

    if (!page) {
      return;
    }

    setCurrentProjectId(item.projectId);
    handleOverviewNavigation(page, {
      navigationKind: "audit",
      entityType,
      id: item.id,
      matchText: item.title,
      parentId: item.parentId,
    });
  }

  function handleOpenWorkspaceMetric(
    kind: WorkspaceMetricKind,
    filter = "all",
  ) {
    setWorkspaceMetricSelection({ kind, project: null, filter });
    handleNavigation("Workspace metric");
  }

  function handleOpenProjectMetric(
    kind: ProjectScopedWorkspaceMetricKind,
    project: Project,
  ) {
    setWorkspaceMetricSelection({ kind, project, filter: "all" });
    handleNavigation("Workspace metric");
  }

  function handleOpenWorkspaceMetricEntry(entry: WorkspaceMetricEntry) {
    if (entry.kind === "attention_projects") {
      handleOpenProject(entry.projectId);
      return;
    }

    const entityTypes = {
      assets: "asset",
      test_results: "test_item",
      active_issues: "issue",
    } as const;
    const entityType = entityTypes[entry.kind];
    const page = getAuditDestinationPage(entityType);

    if (!page) {
      return;
    }

    setCurrentProjectId(entry.projectId);
    handleOverviewNavigation(page, {
      navigationKind: "audit",
      entityType,
      id: entry.id,
      matchText:
        entry.kind === "assets"
          ? entry.tag
          : entry.kind === "test_results"
            ? entry.description
            : entry.title,
      parentId: entry.kind === "test_results" ? entry.recordId : null,
    });
  }

  function handleOverviewNavigation(
    page: AttentionDestinationPage,
    item?: ProjectNavigationItem,
  ) {
    setAssetStructureNavigation(null);
    setListFilterPreset(null);
    setSelectedSystemId(
      item && isAuditNavigationItem(item) && item.entityType === "subsystem"
        ? item.parentId
        : null,
    );

    let destination = page;
    if (item) {
      if (isAuditNavigationItem(item)) {
        destination = getAuditDestinationPage(item.entityType) ?? page;
      } else if (item.type === "system_readiness") {
        destination = "Systems";
      }
    }

    if (item) {
      attentionRequestSequence.current += 1;
      setAttentionNavigation({
        requestId: attentionRequestSequence.current,
        page: destination,
        item,
      });
    } else {
      setAttentionNavigation(null);
    }

    setActivePage(destination);
  }

  const handleAttentionFocusComplete = useCallback((requestId: number) => {
    setAttentionNavigation((current) =>
      current?.requestId === requestId ? null : current,
    );
  }, []);

  async function handleCreateProject(input: CreateProjectInput): Promise<void> {
    const project = await createProject(input);

    setProjects((current) => [project, ...current]);
    setIsCreateProjectOpen(false);
    handleOpenProject(project.id);
  }

  async function handleUpdateProject(input: UpdateProjectInput): Promise<void> {
    if (!editingProject) {
      return;
    }

    const updatedProject = await updateProject(editingProject.id, input);

    setProjects((current) =>
      current.map((project) =>
        project.id === updatedProject.id ? updatedProject : project,
      ),
    );
    setEditingProject(null);
  }

  function handleOpenProject(projectId: string) {
    setCurrentProjectId(projectId);
    handleNavigation("Overview");
  }

  function handleContinueWorking() {
    if (!continueWorkingItem) {
      return;
    }

    const projectExists = projects.some(
      (project) => project.id === continueWorkingItem.projectId,
    );

    if (!projectExists) {
      clearContinueWorkingLocation();
      setContinueWorkingLocation(null);
      return;
    }

    setCurrentProjectId(continueWorkingItem.projectId);
    handleNavigation(continueWorkingItem.page);
  }

  async function handleProjectStatusAction(
    project: Project,
    action: ProjectStatusAction,
  ) {
    if (changingProjectStatusId !== null) {
      return;
    }

    setChangingProjectStatusId(project.id);
    setProjectStatusActionError(null);

    try {
      const updatedProject =
        action === "archive"
          ? await archiveProject(project.id)
          : await restoreProject(project.id);

      setProjects((current) =>
        current.map((currentProject) =>
          currentProject.id === updatedProject.id
            ? updatedProject
            : currentProject,
        ),
      );
    } catch (error) {
      setProjectStatusActionError(
        error instanceof Error
          ? error.message
          : action === "archive"
            ? "Failed to archive the project."
            : "Failed to restore the project.",
      );
    } finally {
      setChangingProjectStatusId(null);
    }
  }

  function handleRequestDeleteProject(project: Project) {
    setProjectDeleteError(null);
    setProjectToDelete(project);
  }

  function handleCloseDeleteProject() {
    if (isDeletingProject) {
      return;
    }

    setProjectToDelete(null);
    setProjectDeleteError(null);
  }

  async function handleConfirmDeleteProject() {
    if (!projectToDelete) {
      return;
    }

    const project = projectToDelete;

    setIsDeletingProject(true);
    setProjectDeleteError(null);

    try {
      await deleteProject(project.id);

      const remainingProjects = projects.filter(
        (currentProject) => currentProject.id !== project.id,
      );

      setProjects(remainingProjects);

      if (continueWorkingLocation?.projectId === project.id) {
        clearContinueWorkingLocation();
        setContinueWorkingLocation(null);
      }

      setEditingProject((current) =>
        current?.id === project.id ? null : current,
      );

      if (remainingProjects.length === 0) {
        setCurrentProjectId(null);
        handleNavigation("Home");
      } else if (currentProjectId === project.id) {
        setCurrentProjectId(null);
        handleNavigation("Projects");
      }

      setProjectToDelete(null);
    } catch (error) {
      setProjectDeleteError(
        error instanceof Error
          ? error.message
          : String(error || "Failed to delete the project."),
      );
    } finally {
      setIsDeletingProject(false);
    }
  }

  async function handleProjectsImported() {
    const storedProjects = await listProjects();
    setProjects(storedProjects);
    setProjectLoadError(null);
    setIsLoadingProjects(false);
  }

  function resetWorkspaceView() {
    clearContinueWorkingLocation();
    setContinueWorkingLocation(null);
    setCurrentProjectId(null);
    setSelectedSystemId(null);
    setAssetStructureNavigation(null);
    setIsCreateProjectOpen(false);
    setEditingProject(null);
    setChangingProjectStatusId(null);
    setProjectStatusActionError(null);
    setProjectToDelete(null);
    setIsDeletingProject(false);
    setProjectDeleteError(null);
    setAttentionNavigation(null);
    setListFilterPreset(null);
    setProjectLoadError(null);
    setIsLoadingProjects(false);
    setActivePage("Home");
  }

  function handleWorkspaceCleared() {
    setProjects([]);
    setReportingIdentity(EMPTY_REPORTING_IDENTITY);
    resetWorkspaceView();
  }

  async function handleWorkspaceRestored() {
    const restoredProjects = await listProjects();
    const restoredIdentity = await getReportingIdentity();

    setProjects(restoredProjects);
    setReportingIdentity(restoredIdentity);
    resetWorkspaceView();
  }

  function handleThemeChange(nextTheme: AppTheme) {
    saveTheme(nextTheme);
    setTheme(nextTheme);
  }

  function renderNoProjectSelected(message: string) {
    return (
      <section className="content-card placeholder">
        <h3>No project selected</h3>
        <p>{message}</p>
      </section>
    );
  }

  function handleWindowDrag(event: React.MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }

    void getCurrentWindow().startDragging();
  }

  function renderPage() {
    if (activePage === "Settings") {
      return (
        <SettingsPage
          projects={projects}
          theme={theme}
          onReportingIdentityChange={setReportingIdentity}
          onProjectsImported={handleProjectsImported}
          onThemeChange={handleThemeChange}
          onWorkspaceCleared={handleWorkspaceCleared}
          onWorkspaceRestored={handleWorkspaceRestored}
        />
      );
    }

    if (isLoadingProjects) {
      return (
        <section className="content-card placeholder">
          <h3>Loading projects</h3>
        </section>
      );
    }

    if (projectLoadError) {
      return (
        <section className="content-card placeholder">
          <h3>Unable to load projects</h3>
          <p>{projectLoadError}</p>
        </section>
      );
    }

    if (!hasProjects) {
      return (
        <section
          className="first-project-welcome"
          aria-labelledby="first-project-welcome-title"
        >
          <div className="first-project-welcome-copy">
            <div className="first-project-welcome-lockup">
              <img
                className="first-project-welcome-logo first-project-welcome-logo-light"
                src={firstProjectLogo}
                alt=""
                aria-hidden="true"
              />
              <img
                className="first-project-welcome-logo first-project-welcome-logo-dark"
                src={firstProjectDarkLogo}
                alt=""
                aria-hidden="true"
              />
              <h2 id="first-project-welcome-title">Welcome!</h2>
            </div>
            <h3>To begin with, create your first project.</h3>
          </div>
          <button
            className="primary-button"
            type="button"
            onClick={() => setIsCreateProjectOpen(true)}
          >
            Create project
          </button>
        </section>
      );
    }

    switch (activePage) {
      case "Home":
        return (
          <HomePage
            currentOperatorName={reportingIdentity.operatorName}
            continueWorkingItem={continueWorkingItem}
            onContinueWorking={handleContinueWorking}
            onOpenProject={handleOpenProject}
            onOpenDeliverables={handleOpenDeliverables}
            onOpenMetric={handleOpenWorkspaceMetric}
          />
        );
      case "Workspace metric":
        return (
          <WorkspaceMetricPage
            key={`${workspaceMetricSelection.kind}:${workspaceMetricSelection.project?.id ?? "workspace"}:${workspaceMetricSelection.filter}`}
            {...workspaceMetricSelection}
            onBack={() => {
              if (workspaceMetricSelection.project) {
                handleOpenProject(workspaceMetricSelection.project.id);
              } else {
                handleNavigation("Home");
              }
            }}
            onOpenEntry={handleOpenWorkspaceMetricEntry}
          />
        );
      case "Deliverables":
        return (
          <WorkspaceDeliverablesPage
            key={`${deliverableKind}:${deliverablesProject?.id ?? "workspace"}`}
            kind={deliverableKind}
            project={deliverablesProject}
            onBack={() => {
              if (deliverablesProject) {
                handleOpenProject(deliverablesProject.id);
              } else {
                handleNavigation("Home");
              }
            }}
            onOpenItem={handleOpenDeliverable}
          />
        );
      case "Projects":
        return (
          <ProjectsPage
            projects={projects}
            currentProjectId={currentProjectId}
            changingProjectStatusId={changingProjectStatusId}
            actionError={projectStatusActionError}
            onCreateProject={() => setIsCreateProjectOpen(true)}
            onSelectProject={handleOpenProject}
            onEditProject={setEditingProject}
            onArchiveProject={(project) => {
              void handleProjectStatusAction(project, "archive");
            }}
            onRestoreProject={(project) => {
              void handleProjectStatusAction(project, "restore");
            }}
            onDeleteProject={handleRequestDeleteProject}
          />
        );

      case "Overview":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before viewing its commissioning overview.",
          );
        }

        return (
          <ProjectOverviewPage
            currentProject={currentProject}
            onNavigate={handleOverviewNavigation}
            onOpenDeliverables={(kind) =>
              handleOpenDeliverables(kind, currentProject)
            }
            onOpenMetric={(kind) =>
              handleOpenProjectMetric(kind, currentProject)
            }
            onOpenFilteredList={handleOpenFilteredList}
            onEditProject={() => setEditingProject(currentProject)}
          />
        );

      case "Systems":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before managing systems.",
          );
        }

        return (
          <SystemManagementPage
            key={currentProject.id}
            currentProject={currentProject}
            selectedSystemId={selectedSystemId}
            onSelectSystem={setSelectedSystemId}
            onViewAssets={handleViewStructureAssets}
            onNavigate={handleOverviewNavigation}
          />
        );

      case "Assets":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before managing assets.",
          );
        }

        return (
          <AssetsPage
            key={currentProject.id}
            currentProject={currentProject}
            attentionItem={
              attentionNavigation?.page === "Assets"
                ? attentionNavigation.item
                : null
            }
            structureNavigation={assetStructureNavigation}
            filterPreset={
              listFilterPreset?.page === "Assets" ? listFilterPreset : null
            }
            onOpenSystem={handleOpenSystem}
          />
        );

      case "Checklists & Tests":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before managing checklists and tests.",
          );
        }

        return (
          <ChecklistsTestsPage
            currentProject={currentProject}
            filterPreset={
              listFilterPreset?.page === "Checklists & Tests"
                ? listFilterPreset
                : null
            }
          />
        );

      case "Issues":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before managing issues.",
          );
        }

        return (
          <IssuesPage
            currentProject={currentProject}
            filterPreset={
              listFilterPreset?.page === "Issues" ? listFilterPreset : null
            }
          />
        );

      case "Documents":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before managing documents.",
          );
        }

        return (
          <DocumentsPage
            key={currentProject.id}
            currentProject={currentProject}
          />
        );
      case "Record reports":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before generating reports.",
          );
        }

        return (
          <ReportsPage
            key="record-reports"
            currentProject={currentProject}
            reportingIdentity={reportingIdentity}
            view="records"
          />
        );

      case "Turnover packages":
        if (!currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before managing turnover packages.",
          );
        }

        return (
          <ReportsPage
            key="turnover-packages"
            currentProject={currentProject}
            reportingIdentity={reportingIdentity}
            view="turnover"
            navigationItem={
              attentionNavigation?.page === "Turnover packages"
                ? attentionNavigation.item
                : null
            }
          />
        );

      default:
        if (isProjectPage(activePage) && !currentProject) {
          return renderNoProjectSelected(
            "Open or create a project before accessing this project module.",
          );
        }

        return (
          <section className="content-card placeholder">
            <h3>{activePage}</h3>
            <p>
              {isProjectPage(activePage) && currentProject
                ? `${activePage} for ${currentProject.name} will be implemented in a later version.`
                : "This module will be implemented in a later version."}
            </p>
          </section>
        );
    }
  }

  return (
    <>
      <div
        className={isSidebarCollapsed ? "app-shell sidebar-collapsed" : "app-shell"}
      >
        <div
          className="window-drag-region"
          data-tauri-drag-region
          aria-hidden="true"
          onMouseDown={handleWindowDrag}
        />
        <aside id="app-sidebar" className="sidebar" inert={isSidebarCollapsed}>
          <div className="sidebar-logo" data-tauri-drag-region>
            <img
              className="sidebar-logo-light"
              src={commissioningWorkspaceLogo}
              alt="Commissioning Workspace"
            />
            <img
              className="sidebar-logo-dark"
              src={commissioningWorkspaceDarkLogo}
              alt="Commissioning Workspace"
            />
          </div>
          <div className="sidebar-body">
            <nav className="navigation">
              {globalPages
                .filter((page) => page !== "Projects" || hasProjects)
                .map((page) => (
                  <button
                    key={page}
                    type="button"
                    className={
                      activePage === page ||
                      (page === "Home" &&
                        ((activePage === "Workspace metric" &&
                          !workspaceMetricSelection.project) ||
                          (activePage === "Deliverables" && !deliverablesProject)))
                        ? "nav-item active"
                        : "nav-item"
                    }
                    onClick={() => handleNavigation(page)}
                  >
                    {page}
                  </button>
                ))}
            </nav>

            {currentProject && (
              <section className="project-navigation-section">
                <label className="navigation-label" htmlFor="current-project">
                  Current project
                </label>
                <select
                  id="current-project"
                  className="project-switcher"
                  value={currentProjectId ?? ""}
                  onChange={(event: React.ChangeEvent<HTMLSelectElement>) =>
                    handleOpenProject(event.target.value)
                  }
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                <nav className="navigation project-navigation">
                  {projectPages.map((page) => (
                    <button
                      key={page}
                      type="button"
                      className={
                        activePage === page ||
                        (page === "Overview" &&
                          ((activePage === "Deliverables" && deliverablesProject) ||
                            (activePage === "Workspace metric" &&
                              workspaceMetricSelection.project)))
                          ? "nav-item active"
                          : "nav-item"
                      }
                      onClick={() => handleNavigation(page)}
                    >
                      {page}
                    </button>
                  ))}
                </nav>
              </section>
            )}

            <div className="sidebar-spacer" />

            <nav className="navigation utility-navigation">
              {utilityPages.map((page) => (
                <button
                  key={page}
                  type="button"
                  className={
                    activePage === page ? "nav-item active" : "nav-item"
                  }
                  onClick={() => handleNavigation(page)}
                >
                  {page}
                </button>
              ))}
            </nav>
          </div>
        </aside>

        <SidebarToggle
          isCollapsed={isSidebarCollapsed}
          sidebarId="app-sidebar"
          onToggle={() => setIsSidebarCollapsed((isCollapsed) => !isCollapsed)}
        />

        <main className="main-content">
          <div className="page-content">{renderPage()}</div>
          <AttentionFocusManager
            activePage={activePage}
            target={attentionNavigation}
            onComplete={handleAttentionFocusComplete}
          />
        </main>
      </div>

      <CreateProjectModal
        isOpen={isCreateProjectOpen}
        onClose={() => setIsCreateProjectOpen(false)}
        onCreate={handleCreateProject}
      />

      <EditProjectModal
        project={editingProject}
        onClose={() => setEditingProject(null)}
        onSave={handleUpdateProject}
      />

      <DeleteConfirmationModal
        isOpen={projectToDelete !== null}
        title="Delete project"
        message={
          projectToDelete ? (
            <>
              Delete <strong>{projectToDelete.name}</strong>? All assets
              belonging to this project will also be permanently deleted. This
              action cannot be undone.
            </>
          ) : null
        }
        confirmLabel="Delete project"
        submittingLabel="Deleting project..."
        isSubmitting={isDeletingProject}
        error={projectDeleteError}
        onClose={handleCloseDeleteProject}
        onConfirm={() => {
          void handleConfirmDeleteProject();
        }}
      />
    </>
  );
}

export default App;
