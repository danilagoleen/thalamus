import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import MaceCanvas from "./components/MaceCanvas";
import PulseWindow from "./components/PulseWindow";
import TableView from "./components/TableView";
import TaskWindow, { type OpenWindowState } from "./components/TaskWindow";
import { buildMaceLayout, type ZoomTier } from "./engine/maceLayout";
import type { TimeDirection } from "./engine/time";
import { colorOf, glyphOf } from "./status";
import type {
  BoardInfo,
  Edge,
  NotificationRecord,
  PinRecord,
  TaskNode,
} from "./types";

export default function App() {
  const [info, setInfo] = useState<BoardInfo | null>(null);
  const [nodes, setNodes] = useState<TaskNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [pins, setPins] = useState<PinRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Map view & temporal controls
  const [viewMode, setViewMode] = useState<"map" | "table">("map");
  const [direction, setDirection] = useState<TimeDirection>("up");
  const [foldGaps, setFoldGaps] = useState(true);
  const [tier, setTier] = useState<ZoomTier>("countries");
  const [pxPerDay, setPxPerDay] = useState(24);
  const [resetSeq, setResetSeq] = useState(0);
  const [jumpTierReq, setJumpTierReq] = useState<{ tier: ZoomTier; seq: number } | null>(null);

  // Filters & search
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [visibleProjects, setVisibleProjects] = useState<Set<string> | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Focus, Matryoshka unfold/fold state, and navigation trail
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [focusReq, setFocusReq] = useState<{ id: string; seq: number } | null>(null);
  const [unfoldedIds, setUnfoldedIds] = useState<Set<string>>(new Set());
  const [foldedIds, setFoldedIds] = useState<Set<string>>(new Set());

  // Floating draggable Task Windows (double-click to open, × to close)
  const [windows, setWindows] = useState<OpenWindowState[]>([]);
  const zCounterRef = useRef(20);

  // Optional floating Pulse (Pins / Letters / Statuses) window
  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulsePos, setPulsePos] = useState({ x: 860, y: 74, z: 18 });

  const hydrateBoard = useCallback(async (board: BoardInfo) => {
    setInfo(board);
    const [tree, pinRows, notifRows] = await Promise.all([
      api.getTree(),
      api.getPins().catch(() => [] as PinRecord[]),
      api.getNotifications(80).catch(() => [] as NotificationRecord[]),
    ]);
    setNodes(tree.nodes);
    setEdges(tree.edges ?? []);
    setPins(pinRows);
    setNotifications(notifRows);
    setSelectedId(null);
    setTrail([]);
    setWindows([]);
    setUnfoldedIds(new Set());
    setFoldedIds(new Set());
    setVisibleProjects(null);
    setResetSeq((s) => s + 1);
  }, []);

  const loadBoard = useCallback(
    async (path: string) => {
      setLoading(true);
      setError("");
      try {
        const board = await api.openBoard(path);
        await hydrateBoard(board);
        localStorage.setItem("thalamus-beta:last-board", path);
      } catch (e) {
        setError(String(e));
      } finally {
        setLoading(false);
      }
    },
    [hydrateBoard],
  );

  const loadDemo = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const board = await api.openDemoBoard();
      await hydrateBoard(board);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [hydrateBoard]);

  useEffect(() => {
    const last = api.isDesktopRuntime() ? localStorage.getItem("thalamus-beta:last-board") : null;
    if (last) void loadBoard(last);
    else void loadDemo();
  }, [loadBoard, loadDemo]);

  const pickBoard = async () => {
    if (!api.isDesktopRuntime()) return;
    const path = await open({
      multiple: false,
      filters: [{ name: "SQLite board", extensions: ["db", "sqlite", "sqlite3"] }],
    });
    if (typeof path === "string") await loadBoard(path);
  };

  // Build pure MACE x Y=Time layout
  const layout = useMemo(
    () => buildMaceLayout(nodes, edges, { direction, foldGaps }),
    [nodes, edges, direction, foldGaps],
  );

  // Search matches (live instant narrowing)
  const searchList = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return layout.nodes
      .filter(
        (ln) =>
          ln.node.title.toLowerCase().includes(q) ||
          ln.id.toLowerCase().includes(q) ||
          ln.project.toLowerCase().includes(q) ||
          (ln.node.assigned_to ?? "").toLowerCase().includes(q),
      )
      .sort((a, b) => b.createdMs - a.createdMs);
  }, [layout, query]);

  const searchMatches = useMemo(() => {
    if (!query.trim()) return null;
    return new Set(searchList.map((x) => x.id));
  }, [query, searchList]);

  // Matryoshka single-click unfold / fold toggle
  const toggleMatryoshka = useCallback((id: string) => {
    setUnfoldedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        setFoldedIds((f) => new Set(f).add(id));
      } else {
        next.add(id);
        setFoldedIds((f) => {
          const nf = new Set(f);
          nf.delete(id);
          return nf;
        });
      }
      return next;
    });
  }, []);

  // Jump camera to a node and record trail
  const jumpToNode = useCallback(
    (id: string) => {
      if (selectedId && selectedId !== id) {
        setTrail((prev) => [...prev.slice(-19), selectedId]);
      }
      setSelectedId(id);
      setViewMode("map");
      setFocusReq((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 }));
    },
    [selectedId],
  );

  const stepBackTrail = useCallback(() => {
    setTrail((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      setSelectedId(target);
      setFocusReq((r) => ({ id: target, seq: (r?.seq ?? 0) + 1 }));
      return prev.slice(0, -1);
    });
  }, []);

  // Floating draggable Task Windows (double-click to open, multiple allowed!)
  const openTaskWindow = useCallback((id: string) => {
    const nextZ = ++zCounterRef.current;
    setWindows((prev) => {
      const existing = prev.find((w) => w.id === id);
      if (existing) {
        return prev.map((w) => (w.id === id ? { ...w, z: nextZ } : w));
      }
      const offset = (prev.length % 5) * 28;
      const x = Math.max(84, window.innerWidth - 436 - offset);
      const y = Math.min(window.innerHeight - 360, 74 + offset);
      return [...prev, { id, x, y, z: nextZ, detail: null, loading: true }];
    });

    api
      .getTask(id)
      .then((detail) => {
        setWindows((prev) =>
          prev.map((w) => (w.id === id ? { ...w, detail, loading: false, error: undefined } : w)),
        );
      })
      .catch((e) => {
        setWindows((prev) =>
          prev.map((w) => (w.id === id ? { ...w, loading: false, error: String(e) } : w)),
        );
      });
  }, []);

  const focusWindow = useCallback((id: string) => {
    const nextZ = ++zCounterRef.current;
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, z: nextZ } : w)));
  }, []);

  const moveWindow = useCallback((id: string, x: number, y: number) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, x, y } : w)));
  }, []);

  const closeWindow = useCallback((id: string) => {
    setWindows((prev) => prev.filter((w) => w.id !== id));
  }, []);

  // Global keyboard shortcuts (index_ui + Google Maps ergonomics)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (!inInput && e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === "Escape") {
        if (inInput) {
          (target as HTMLInputElement).blur();
          setSearchFocused(false);
          return;
        }
        if (windows.length > 0) {
          const topWin = [...windows].sort((a, b) => b.z - a.z)[0];
          closeWindow(topWin.id);
          return;
        }
        if (pulseOpen) {
          setPulseOpen(false);
          return;
        }
        setSelectedId(null);
        return;
      }
      if (inInput) return;

      if (e.key === "0") {
        setResetSeq((s) => s + 1);
      } else if (e.key === "1") {
        setJumpTierReq((r) => ({ tier: "countries", seq: (r?.seq ?? 0) + 1 }));
      } else if (e.key === "2") {
        setJumpTierReq((r) => ({ tier: "cities", seq: (r?.seq ?? 0) + 1 }));
      } else if (e.key === "3") {
        setJumpTierReq((r) => ({ tier: "streets", seq: (r?.seq ?? 0) + 1 }));
      } else if (e.key === "ArrowLeft" || e.key === "Backspace") {
        stepBackTrail();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [windows, pulseOpen, closeWindow, stepBackTrail]);

  const toggleProject = (proj: string) => {
    setVisibleProjects((prev) => {
      if (!prev) return new Set([proj]);
      const next = new Set(prev);
      if (next.has(proj)) next.delete(proj);
      else next.add(proj);
      return next.size === 0 ? null : next;
    });
  };

  const topProjects = useMemo(() => (info?.projects ?? []).slice(0, 7), [info]);

  return (
    <div className="app-root">
      {/* Full-bleed 100% Canvas or Table */}
      {viewMode === "map" ? (
        <MaceCanvas
          layout={layout}
          selectedId={selectedId}
          searchMatches={searchMatches}
          visibleProjects={visibleProjects}
          statusFilter={statusFilter}
          unfoldedIds={unfoldedIds}
          foldedIds={foldedIds}
          onSelectNode={setSelectedId}
          onToggleMatryoshka={toggleMatryoshka}
          onOpenWindow={openTaskWindow}
          onTierChange={(t, ppd) => {
            setTier(t);
            setPxPerDay(ppd);
          }}
          focusRequest={focusReq}
          resetSeq={resetSeq}
          jumpTierRequest={jumpTierReq}
        />
      ) : (
        <TableView
          layout={layout}
          query={query}
          statusFilter={statusFilter}
          visibleProjects={visibleProjects}
          onOpenWindow={openTaskWindow}
          onJumpOnMap={jumpToNode}
        />
      )}

      {/* Minimal Floating Top Glass HUD Pills (never a heavy opaque bar!) */}
      <div className="hud-top">
        <div className="hud-pill brand-pill">
          <span className="brand-dot" />
          <span className="brand-name">THALAMUS β</span>
          <span className="hud-sep">·</span>
          <span className="hud-dim">read-only</span>
          {api.isDesktopRuntime() && (
            <button className="hud-btn" onClick={pickBoard} title="Открыть task_board.db">
              Open…
            </button>
          )}
        </div>

        {/* Instant Search Pill */}
        <div className="hud-pill search-pill">
          <input
            ref={searchInputRef}
            value={query}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setTimeout(() => setSearchFocused(false), 160)}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && searchList[0]) {
                jumpToNode(searchList[0].id);
                setSearchFocused(false);
              }
            }}
            placeholder="⌘K Поиск задач, ID, агентов…"
          />
          {query && (
            <span className="hud-dim mono-sm" style={{ paddingRight: 4 }}>
              {searchList.length}
            </span>
          )}
          {query && (
            <button className="hud-x" onClick={() => setQuery("")} aria-label="Clear search">
              ×
            </button>
          )}

          {searchFocused && query.trim() && (
            <div className="search-drop">
              {searchList.length === 0 ? (
                <div className="drop-empty">Ничего не найдено</div>
              ) : (
                searchList.slice(0, 9).map((ln) => (
                  <button
                    key={ln.id}
                    className="drop-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      jumpToNode(ln.id);
                      setSearchFocused(false);
                    }}
                    onDoubleClick={() => openTaskWindow(ln.id)}
                  >
                    <span className="drop-glyph" style={{ color: colorOf(ln.node.status) }}>
                      {glyphOf(ln.node.status)}
                    </span>
                    <span className="drop-title">{ln.node.title}</span>
                    <span className="drop-meta">{ln.project}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Google Maps Semantic Tier Pill */}
        {viewMode === "map" && (
          <div className="hud-pill seg-pill">
            {(
              [
                ["countries", "Страны"],
                ["cities", "Города"],
                ["streets", "Улицы"],
              ] as const
            ).map(([tKey, lbl]) => (
              <button
                key={tKey}
                className={"hud-seg" + (tier === tKey ? " on" : "")}
                onClick={() =>
                  setJumpTierReq((r) => ({ tier: tKey, seq: (r?.seq ?? 0) + 1 }))
                }
              >
                {lbl}
              </button>
            ))}
          </div>
        )}

        {/* Y = Time Direction & Gap Fold Pill */}
        {viewMode === "map" && (
          <div className="hud-pill">
            <button
              className="hud-btn"
              onClick={() => setDirection((d) => (d === "up" ? "down" : "up"))}
              title="Перевернуть ось времени (старое внизу ↔ старое вверху)"
            >
              {direction === "up" ? "↑ Дерево" : "↓ Река"}
            </button>
            <button
              className={"hud-btn" + (foldGaps ? " on" : "")}
              onClick={() => setFoldGaps((f) => !f)}
              title="Складывать пустые паузы между спринтами"
            >
              Паузы
            </button>
            <button
              className="hud-btn"
              onClick={() => setResetSeq((s) => s + 1)}
              title="Общий обзор (0)"
            >
              Обзор
            </button>
            <span className="hud-dim mono-sm">{Math.round(pxPerDay)} px/d</span>
          </div>
        )}

        {/* Trail back, Pulse toggle, Map/Table toggle */}
        <div className="hud-pill hud-right">
          {trail.length > 0 && (
            <button className="hud-btn" onClick={stepBackTrail} title="Назад по тропе (←)">
              ← {trail.length}
            </button>
          )}
          <button
            className={"hud-btn" + (pulseOpen ? " on" : "")}
            onClick={() => {
              const nextZ = ++zCounterRef.current;
              setPulsePos((p) => ({
                x: Math.max(80, Math.min(p.x, window.innerWidth - 390)),
                y: p.y,
                z: nextZ,
              }));
              setPulseOpen((v) => !v);
            }}
          >
            Пульс · {pins.length}
          </button>
          <button
            className={"hud-btn" + (viewMode === "table" ? " on" : "")}
            onClick={() => setViewMode((m) => (m === "map" ? "table" : "map"))}
          >
            {viewMode === "map" ? "Таблица" : "Карта"}
          </button>
        </div>
      </div>

      {/* Bottom subtle floating Country filter chips + status hint */}
      <div className="hud-bottom">
        <div className="hud-pill chips-pill">
          <button
            className={"chip" + (!visibleProjects ? " on" : "")}
            onClick={() => setVisibleProjects(null)}
          >
            Все ({info?.tasks ?? 0})
          </button>
          {topProjects.map((p) => {
            const on = visibleProjects?.has(p.project_id) ?? false;
            return (
              <button
                key={p.project_id}
                className={"chip" + (on ? " on" : "")}
                onClick={() => toggleProject(p.project_id)}
              >
                {p.project_id} <span className="hud-dim">{p.count}</span>
              </button>
            );
          })}
          {statusFilter && (
            <button className="chip on" onClick={() => setStatusFilter("")}>
              {glyphOf(statusFilter)} {statusFilter} ×
            </button>
          )}
        </div>

        <div className="hud-hint">
          {loading
            ? "Загрузка…"
            : error
              ? error
              : "колёсико — зум · тяни шкалу слева / Shift+скролл — масштаб Y · клик — матрёшка · 2× клик — окно задачи"}
        </div>
      </div>

      {/* Floating Draggable Pulse Window (closed by default) */}
      {pulseOpen && info && (
        <PulseWindow
          info={info}
          pins={pins}
          notifications={notifications}
          x={pulsePos.x}
          y={pulsePos.y}
          z={pulsePos.z}
          onFocus={() => setPulsePos((p) => ({ ...p, z: ++zCounterRef.current }))}
          onMove={(x, y) => setPulsePos((p) => ({ ...p, x, y }))}
          onClose={() => setPulseOpen(false)}
          onJumpToNode={jumpToNode}
          onOpenWindow={openTaskWindow}
          onSelectStatus={setStatusFilter}
          activeStatus={statusFilter}
        />
      )}

      {/* Floating Draggable Task Windows (double-click to open, multiple supported!) */}
      {windows.map((win) => (
        <TaskWindow
          key={win.id}
          win={win}
          layout={layout}
          onFocus={focusWindow}
          onMove={moveWindow}
          onClose={closeWindow}
          onJumpToNode={jumpToNode}
          onOpenWindow={openTaskWindow}
        />
      ))}
    </div>
  );
}
