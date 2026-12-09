import { invoke } from "@tauri-apps/api/core";
import type { BoardInfo, SearchHit, TaskDetail, TreeAnswer } from "./types";

export const openBoard = (path: string) => invoke<BoardInfo>("open_board", { path });
export const openDemoBoard = () => invoke<BoardInfo>("open_demo_board");
export const getTree = () => invoke<TreeAnswer>("get_tree");
export const getTask = (id: string) => invoke<TaskDetail>("get_task", { id });
export const search = (query: string) => invoke<SearchHit[]>("search", { query });
