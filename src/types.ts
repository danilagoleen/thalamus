export type TaskNode = {
  id: string;
  title: string;
  status: string;
  priority: number;
  project_id: string;
  created_at: string;
  updated_at: string;
  completed_at: string;
  parent_id: string | null;
};

export type Edge = { source_id: string; target_id: string; predicate: string };

export type ProjectCount = { project_id: string; count: number };

export type BoardInfo = {
  path: string;
  tasks: number;
  projects: ProjectCount[];
  statuses: Record<string, number>;
  pins: number;
  notifications: number;
};

export type TreeAnswer = { nodes: TaskNode[]; edges: Edge[] };

export type TaskDetail = {
  task: Record<string, unknown>;
  extra: Record<string, unknown>;
  pin: Record<string, unknown> | null;
  notifications: Record<string, unknown>[];
  debrief: Record<string, unknown> | null;
  children: number;
};

export type SearchHit = {
  id: string;
  title: string;
  status: string;
  priority: number;
  project_id: string;
  created_at: string;
};
