import { invoke } from "@tauri-apps/api/core";
import type {
  BoardInfo,
  NotificationRecord,
  PinRecord,
  SearchHit,
  SemanticPair,
  TaskDetail,
  TreeAnswer,
} from "./types";

// Outside Tauri (`bun run dev` in a plain browser) the same UI runs on an
// exported board snapshot, loaded dynamically so the desktop build never bundles it.
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function mock() {
  const { mockApi } = await import("./dev/mock");
  return mockApi;
}

export const isDesktopRuntime = () => inTauri;

/** The desktop app, or a dev page opened with `?live`, to watch a re-read in the browser. */
export const isLiveRuntime = () =>
  inTauri || (import.meta.env.DEV && new URLSearchParams(window.location.search).has("live"));

export const openBoard = async (path: string): Promise<BoardInfo> =>
  inTauri ? invoke<BoardInfo>("open_board", { path }) : (await mock()).openBoard(path);

export const startupBoard = async (): Promise<string | null> =>
  inTauri ? invoke<string | null>("startup_board") : null;

export const openDemoBoard = async (): Promise<BoardInfo> =>
  inTauri ? invoke<BoardInfo>("open_demo_board") : (await mock()).openDemoBoard();

export const getTree = async (): Promise<TreeAnswer> =>
  inTauri ? invoke<TreeAnswer>("get_tree") : (await mock()).getTree();

export const getTask = async (id: string): Promise<TaskDetail> =>
  inTauri ? invoke<TaskDetail>("get_task", { id }) : (await mock()).getTask(id);

export const getPins = async (): Promise<PinRecord[]> =>
  inTauri ? invoke<PinRecord[]>("get_pins") : (await mock()).getPins();

export const getNotifications = async (limit = 60): Promise<NotificationRecord[]> =>
  inTauri
    ? invoke<NotificationRecord[]>("get_notifications", { limit })
    : (await mock()).getNotifications(limit);

export const search = async (query: string): Promise<SearchHit[]> =>
  inTauri ? invoke<SearchHit[]>("search", { query }) : (await mock()).search(query);

export const getBoardRevision = async (): Promise<string> =>
  inTauri ? invoke<string>("get_board_revision") : (await mock()).getBoardRevision();

export const reloadBoard = async (): Promise<BoardInfo> =>
  inTauri ? invoke<BoardInfo>("reload_board") : (await mock()).reloadBoard();

export const getSemanticPairs = async (
  minCos = 0.44,
  topK = 4,
): Promise<SemanticPair[]> =>
  inTauri
    ? invoke<SemanticPair[]>("get_semantic_pairs", { minCos, topK }).catch(() => [])
    : (await mock()).getSemanticPairs();
