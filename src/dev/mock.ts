import payload from "./mock-board.json";
import type { BoardInfo, SearchHit, TaskDetail, TreeAnswer } from "../types";

const data = payload as unknown as {
  info: BoardInfo;
  tree: TreeAnswer;
  details: Record<string, TaskDetail>;
};

/** Same surface as api.ts, backed by the exported demo board. */
export const mockApi = {
  openBoard: async (_path: string): Promise<BoardInfo> => data.info,
  openDemoBoard: async (): Promise<BoardInfo> => data.info,
  getTree: async (): Promise<TreeAnswer> => data.tree,
  getTask: async (id: string): Promise<TaskDetail> => {
    const detail = data.details[id];
    if (!detail) throw new Error(`task not found: ${id}`);
    return detail;
  },
  search: async (query: string): Promise<SearchHit[]> => {
    const q = query.toLowerCase();
    return data.tree.nodes
      .filter((n) => n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q))
      .slice(0, 200)
      .map((n) => ({
        id: n.id,
        title: n.title,
        status: n.status,
        priority: n.priority,
        project_id: n.project_id,
        created_at: n.created_at,
      }));
  },
};
