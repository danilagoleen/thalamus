export type CapsuleMeta = {
  reveal_at: string;
  promise?: string | null;
  owner?: string | null;
  verdict?: string | null;
};

export type TaskNode = {
  id: string;
  title: string;
  status: string;
  priority: number;
  project_id: string;
  assigned_to?: string | null;
  created_by?: string | null;
  domain?: string | null;
  phase_type?: string | null;
  created_at: string;
  started_at?: string | null;
  updated_at: string;
  completed_at: string;
  closed_at?: string | null;
  commit_hash?: string | null;
  parent_id: string | null;
  result_class?: string | null;
  task_origin?: string | null;
  /** program source among the files the work changed, or, when none are recorded, among those it was given */
  source_files?: "changed" | "named" | null;
  work_kind?: string | null;
  /** only "explicit" is the author's choice */
  work_kind_source?: string | null;
  tags?: string[];
  has_pin?: boolean;
  preview?: string | null;
  capsule?: CapsuleMeta | null;
};

export type Edge = {
  source_id: string;
  target_id: string;
  predicate: string;
  created_by?: string | null;
  note?: string | null;
  created_at?: string | null;
};

export type ProjectCount = { project_id: string; count: number };

export type BoardInfo = {
  path: string;
  tasks: number;
  projects: ProjectCount[];
  statuses: Record<string, number>;
  pins: number;
  notifications: number;
  unread_notifications?: number;
  edges?: number;
};

export type SemanticPair = {
  a: string;
  b: string;
  sim: number;
};

export type TreeAnswer = {
  nodes: TaskNode[];
  edges: Edge[];
  semantic_pairs?: SemanticPair[];
};

export type PinRecord = {
  pin_id: string;
  role_id: string;
  task_id: string;
  context_summary?: string | null;
  files_modified?: string | null;
  next_steps?: string | null;
  pinned_at?: string | null;
};

export type NotificationRecord = {
  id: string;
  target_role?: string | null;
  source_role?: string | null;
  task_id?: string | null;
  message?: string | null;
  ntype?: string | null;
  created_at?: string | null;
  read_at?: string | null;
};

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
  assigned_to?: string | null;
  created_at: string;
};
