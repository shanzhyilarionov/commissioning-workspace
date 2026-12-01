import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { closeDatabase, getDatabase } from "./database";
import { chooseSavePath, fileNameTimestamp } from "./exportFiles";
import type {
  ProjectPackageImportSummary,
  ProjectPackageInspection,
  ProjectPackageSummary,
} from "../types/projectTransfer";

export async function chooseAndCreateProjectPackage(
  projectIds: string[],
): Promise<ProjectPackageSummary | null> {
  const label =
    projectIds.length === 1 ? "Project" : `${projectIds.length} Projects`;
  const outputPath = await chooseSavePath({
    title: "Export projects",
    defaultFileName: `Commissioning Workspace - ${label} - ${fileNameTimestamp()}.cwp`,
    filterName: "Commissioning Workspace project package",
    extension: "cwp",
  });

  if (!outputPath) {
    return null;
  }

  await closeDatabase();

  try {
    const result = await invoke<ProjectPackageSummary>("create_project_package", {
      outputPath,
      projectIds,
    });
    await getDatabase();
    return result;
  } catch (error) {
    await getDatabase().catch(() => undefined);
    throw error;
  }
}

export async function chooseAndInspectProjectPackage(): Promise<
  ProjectPackageInspection | null
> {
  const selectedPath = await open({
    title: "Import projects",
    multiple: false,
    directory: false,
    filters: [
      {
        name: "Commissioning Workspace project package",
        extensions: ["cwp"],
      },
    ],
  });

  if (!selectedPath) {
    return null;
  }

  return invoke<ProjectPackageInspection>("inspect_project_package", {
    path: selectedPath,
  });
}

export async function importProjectPackage(
  inspection: ProjectPackageInspection,
): Promise<ProjectPackageImportSummary> {
  await closeDatabase();

  try {
    const result = await invoke<ProjectPackageImportSummary>(
      "import_project_package",
      {
        path: inspection.path,
      },
    );
    await getDatabase();
    return result;
  } catch (error) {
    await getDatabase().catch(() => undefined);
    throw error;
  }
}

export async function revealProjectPackage(path: string): Promise<void> {
  await revealItemInDir(path);
}
