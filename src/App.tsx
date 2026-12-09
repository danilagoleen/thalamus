import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import type { BoardInfo, TaskDetail, TaskNode } from "./types";
import { visibleRows } from "./tree";

const STATUS_COLOR: Record<string, string> = {
  pending: "#8b93a7",
  recon_done: "#6aa9ff",
  scout_recon: "#5c8dbf",
  queued: "#a78bfa",
  claimed: "#fbbf24",
  in_progress: "#fbbf24",
  running: "#fbbf24",
  hold: "#94a3b8",
  blocked: "#f87171",
  needs_fix: "#fb7185",
  verified: "#34d399",
  done_worktree: "#2dd4bf",
  done_main: "#22c55e",
  done: "#22c55e",
  cancelled: "#64748b",
  superseded: "#64748b",
  failed: "#ef4444",
};

const colorOf = (status: string) => STATUS_COLOR[status] ?? "#8b93a7";

const fmt = (value: unknown): string => {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

function Fields({ data, keys }: { data: Record<string, unknown>; keys?: string[] }) {
  const names = keys ?? Object.keys(data);
  return (
    <dl className="fields">
      {names.map((k) =>
        data[k] === undefined ? null : (
          <div className="field" key={k}>
            <dt>{k}</dt>
            <dd>{fmt(data[k])}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

function Details({ detail }: { detail: TaskDetail }) {
  const t = detail.task;
  const pin = detail.pin;
  return (
    <div className="details-body">
      <h2>{fmt(t.title)}</h2>
      <div className="idline">
        <span className="pill" style={{ borderColor: colorOf(fmt(t.status)) }}>
          <span className="dot" style={{ background: colorOf(fmt(t.status)) }} />
          {fmt(t.status)}
        </span>
        <code>{fmt(t.id)}</code>
      </div>

      <p className="description">{fmt(t.description)}</p>

      <h3>Identity</h3>
      <Fields
        data={t}
        keys={["priority", "phase_type", "complexity", "project_id", "domain", "created_by"]}
      />

      <h3>People</h3>
      <Fields data={t} keys={["assigned_to", "agent_type", "assigned_at"]} />

      <h3>Time</h3>
      <Fields
        data={t}
        keys={["created_at", "started_at", "completed_at", "closed_at", "updated_at"]}
      />

      <h3>Landing</h3>
      <Fields data={t} keys={["commit_hash", "commit_message"]} />

      {Object.keys(detail.extra).length > 0 && (
        <>
          <h3>Extra</h3>
          <Fields data={detail.extra} />
        </>
      )}

      {pin && (
        <>
          <h3>Active pin</h3>
          <Fields data={pin} keys={["role_id", "pinned_at", "context_summary", "next_steps"]} />
        </>
      )}

      {detail.notifications.length > 0 && (
        <>
          <h3>Notifications ({detail.notifications.length})</h3>
          {detail.notifications.map((n, i) => (
            <div className="letter" key={i}>
              <div className="letter-head">
                {fmt(n.source_role)} · {fmt(n.ntype)} · {fmt(n.created_at)}
                {n.read_at ? "" : " · unread"}
              </div>
              <div>{fmt(n.message)}</div>
            </div>
          ))}
        </>
      )}

      {detail.debrief && (
        <>
          <h3>Debrief</h3>
          <Fields data={detail.debrief} />
        </>
      )}

      <h3>Subtree</h3>
      <div className="muted">{detail.children} direct children</div>
    </div>
  );
}

export default function App() {
  const [info, setInfo] = useState<BoardInfo | null>(null);
  const [nodes, setNodes] = useState<TaskNode[]>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<TaskDetail | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const loadBoard = useCallback(async (path: string) => {
    setLoading(true);
    setError("");
    try {
      const board = await api.openBoard(path);
      setInfo(board);
      const tree = await api.getTree();
      setNodes(tree.nodes);
      setSelected(null);
      localStorage.setItem("thalamus-beta:last-board", path);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDemo = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const board = await api.openDemoBoard();
      setInfo(board);
      const tree = await api.getTree();
      setNodes(tree.nodes);
      setSelected(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const last = localStorage.getItem("thalamus-beta:last-board");
    if (last) void loadBoard(last);
    else void loadDemo();
  }, [loadBoard, loadDemo]);

  const pickBoard = async () => {
    const path = await open({
      multiple: false,
      filters: [{ name: "SQLite board", extensions: ["db", "sqlite", "sqlite3"] }],
    });
    if (typeof path === "string") await loadBoard(path);
  };

  const rows = useMemo(
    () => visibleRows(nodes, collapsed, query, status),
    [nodes, collapsed, query, status],
  );

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const select = async (id: string) => {
    try {
      setSelected(await api.getTask(id));
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="app">
      <header>
        <div className="brand">
          THALAMUS <span className="beta">β</span> <span className="zeta">· Zeta</span>
        </div>
        <div className="board-path" title={info?.path ?? ""}>
          {info ? info.path : "no board open"}
        </div>
        <span className="ro" title="The app never writes to the board">
          read-only
        </span>
        <button onClick={pickBoard}>Open board…</button>
      </header>

      <div className="toolbar">
        <input
          placeholder="Search title or id…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">all statuses</option>
          {Object.keys(info?.statuses ?? {})
            .sort()
            .map((s) => (
              <option key={s} value={s}>
                {s} ({info?.statuses[s]})
              </option>
            ))}
        </select>
        {info && (
          <span className="muted">
            {info.tasks} tasks · {info.projects.length} projects · {info.pins} pins ·{" "}
            {info.notifications} notifications
          </span>
        )}
        {loading && <span className="muted">loading…</span>}
        {error && <span className="error">{error}</span>}
      </div>

      <main>
        <section className="tree">
          {!info && (
            <div className="empty">
              <p>Open a task_board.db to see its task hierarchy.</p>
              <div className="actions">
                <button onClick={pickBoard}>Open board…</button>
                <button onClick={loadDemo}>Open demo board</button>
              </div>
            </div>
          )}
          {rows.map(({ node, depth, hasChildren }) => (
            <div
              key={node.id}
              className={"row" + (selected && fmt(selected.task.id) === node.id ? " active" : "")}
              style={{ paddingLeft: 8 + depth * 16 }}
              onClick={() => select(node.id)}
            >
              <span
                className={"chev" + (hasChildren ? "" : " ghost")}
                onClick={(e) => {
                  e.stopPropagation();
                  if (hasChildren) toggle(node.id);
                }}
              >
                {hasChildren ? (collapsed.has(node.id) ? "▸" : "▾") : "·"}
              </span>
              <span className="dot" style={{ background: colorOf(node.status) }} />
              <span className="row-title">{node.title}</span>
              <span className="row-meta">
                {node.project_id} · {node.created_at.slice(0, 10)}
              </span>
            </div>
          ))}
        </section>

        <aside className="details">
          {selected ? (
            <Details detail={selected} />
          ) : (
            <div className="muted pad">Select a task to see the whole record.</div>
          )}
        </aside>
      </main>
    </div>
  );
}
