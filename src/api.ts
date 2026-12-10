import { invoke } from "@tauri-apps/api/core";
import type { BoardInfo, SearchHit, TaskDetail, TreeAnswer } from "./types";

// Outside Tauri (`bun run dev` in a plain browser) the same UI runs on an
// exported demo board, loaded dynamically so the desktop build never uses it.
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function mock() {
  const { mockApi } = await import("./dev/mock");
  return mockApi;
}

export const openBoard = async (path: string): Promise<BoardInfo> =>
  inTauri ? invoke<BoardInfo>("open_board", { path }) : (await mock()).openBoard(path);

export const openDemoBoard = async (): Promise<BoardInfo> =>
  inTauri ? invoke<BoardInfo>("open_demo_board") : (await mock()).openDemoBoard();

export const getTree = async (): Promise<TreeAnswer> =>
  inTauri ? invoke<TreeAnswer>("get_tree") : (await mock()).getTree();

export const getTask = async (id: string): Promise<TaskDetail> =>
  inTauri ? invoke<TaskDetail>("get_task", { id }) : (await mock()).getTask(id);

export const search = async (query: string): Promise<SearchHit[]> =>
  inTauri ? invoke<SearchHit[]>("search", { query }) : (await mock()).search(query);
