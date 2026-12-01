export type ProjectStatus = "active" | "completed" | "archived";

export const projectStatusLabels: Record<ProjectStatus, string> = {
  active: "Active",
  completed: "Completed",
  archived: "Archived",
};

export interface Project {
  id: string;
  name: string;
  client: string;
  location: string;
  description: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  name: string;
  client: string;
  location: string;
  description: string;
}

export interface UpdateProjectInput {
  name: string;
  client: string;
  location: string;
  description: string;
  status: ProjectStatus;
}