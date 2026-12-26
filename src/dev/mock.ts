import demoPayload from "./mock-board.json";
import type {
  BoardInfo,
  NotificationRecord,
  PinRecord,
  SearchHit,
  SemanticPair,
  TaskDetail,
  TreeAnswer,
} from "../types";

type MockDataset = {
  info: BoardInfo;
  tree: TreeAnswer;
  pins?: PinRecord[];
  notifications?: NotificationRecord[];
  semantic_pairs?: SemanticPair[];
  details: Record<string, TaskDetail>;
};

let cached: MockDataset | null = null;

async function getData(): Promise<MockDataset> {
  if (cached) return cached;
  // In Vite dev mode, fetch the gitignored local real-board snapshot served
  // directly by Vite middleware (zero JS AST overhead, never bundled into dist/).
  if (import.meta.env.DEV && typeof fetch === "function") {
    try {
      const res = await fetch("/__dev_real_board.json");
      if (res.ok) {
        const json = (await res.json()) as MockDataset;
        if (json?.tree?.nodes) {
          cached = json;
          return cached;
        }
      }
    } catch {
      // Fallback to demo board below
    }
  }
  const fallback = demoPayload as unknown as MockDataset;
  for (const n of fallback.tree.nodes) {
    if (!n.preview) {
      const desc = String(fallback.details[n.id]?.task?.description ?? "").trim();
      if (desc) n.preview = desc.replace(/\s+/g, " ").slice(0, 140);
    }
  }
  cached = fallback;
  return cached;
}

/** Same surface as api.ts, backed by real-board.json in dev or mock-board.json otherwise. */
export const mockApi = {
  openBoard: async (_path: string): Promise<BoardInfo> => (await getData()).info,
  openDemoBoard: async (): Promise<BoardInfo> => (await getData()).info,
  // With `?live` a page script plays the writer: it changes the snapshot and this revision.
  getBoardRevision: async (): Promise<string> =>
    String((window as unknown as Record<string, unknown>).__BOARD_REVISION__ ?? "dev-static"),
  reloadBoard: async (): Promise<BoardInfo> => {
    cached = null;
    return (await getData()).info;
  },
  getTree: async (): Promise<TreeAnswer> => (await getData()).tree,
  getPins: async (): Promise<PinRecord[]> => (await getData()).pins ?? [],
  getSemanticPairs: async (): Promise<SemanticPair[]> => {
    const data = await getData();
    return data.semantic_pairs ?? data.tree.semantic_pairs ?? [];
  },
  getNotifications: async (limit = 60): Promise<NotificationRecord[]> =>
    ((await getData()).notifications ?? []).slice(0, limit),
  getTask: async (id: string): Promise<TaskDetail> => {
    const detail = (await getData()).details[id];
    if (!detail) throw new Error(`task not found: ${id}`);
    return detail;
  },
  search: async (query: string): Promise<SearchHit[]> => {
    const data = await getData();
    const q = query.toLowerCase();
    return data.tree.nodes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.id.toLowerCase().includes(q) ||
          (n.assigned_to ?? "").toLowerCase().includes(q) ||
          (n.project_id ?? "").toLowerCase().includes(q),
      )
      .slice(0, 200)
      .map((n) => ({
        id: n.id,
        title: n.title,
        status: n.status,
        priority: n.priority,
        project_id: n.project_id,
        assigned_to: n.assigned_to ?? null,
        created_at: n.created_at,
      }));
  },
};
