import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import BranchRail from "./components/BranchRail";
import BranchesWindow from "./components/BranchesWindow";
import MaceCanvas, { MAX_ZOOM, MIN_ZOOM } from "./components/MaceCanvas";
import PulseWindow from "./components/PulseWindow";
import TableView from "./components/TableView";
import TaskWindow, { type OpenWindowState } from "./components/TaskWindow";
import TimeSliceWindow from "./components/TimeSliceWindow";
import {
  buildMaceLayout,
  collectBranchTimestamps,
  collectLineageTimestamps,
  getNodeSiblings,
  tierLabel,
  type GroupMode,
  type SelectedEdge,
  type ZoomTier,
} from "./engine/maceLayout";
import type { TimeDirection } from "./engine/time";
import { colorOf, glyphOf, priorityMeta } from "./status";
import type {
  BoardInfo,
  Edge,
  NotificationRecord,
  PinRecord,
  SemanticPair,
  TaskNode,
} from "./types";

const LOG_MIN_ZOOM = Math.log(MIN_ZOOM);
const LOG_MAX_ZOOM = Math.log(MAX_ZOOM);

function zoomToSlider(z: number): number {
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  return Math.round(((Math.log(clamped) - LOG_MIN_ZOOM) / (LOG_MAX_ZOOM - LOG_MIN_ZOOM)) * 1000);
}

function sliderToZoom(val: number): number {
  const t = Math.max(0, Math.min(1, val / 1000));
  return Math.exp(LOG_MIN_ZOOM + t * (LOG_MAX_ZOOM - LOG_MIN_ZOOM));
}

export default function App() {
  const [info, setInfo] = useState<BoardInfo | null>(null);
  const [nodes, setNodes] = useState<TaskNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [semanticPairs, setSemanticPairs] = useState<SemanticPair[]>([]);
  const [pins, setPins] = useState<PinRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [liveSyncPulse, setLiveSyncPulse] = useState(false);
  const lastRevRef = useRef<string>("");

  // Map view, grouping & temporal controls
  const [viewMode, setViewMode] = useState<"map" | "table">("map");
  const [groupBy, setGroupBy] = useState<GroupMode>("project");
  const [direction, setDirection] = useState<TimeDirection>("up");
  const [foldGaps, setFoldGaps] = useState(true);
  const [focusFold, setFocusFold] = useState(false);
  const [showEdges, setShowEdges] = useState(true);
  const [treesOnly, setTreesOnly] = useState(false);
  const [tier, setTier] = useState<ZoomTier>("countries");
  const [zoomVal, setZoomVal] = useState(0.35);
  const [pxPerDay, setPxPerDay] = useState(24);
  const [resetSeq, setResetSeq] = useState(0);
  const [zoomReq, setZoomReq] = useState<{ zoom: number; seq: number } | null>(null);
  const [fitLineageSeq, setFitLineageSeq] = useState(0);
  const [fitBranchReq, setFitBranchReq] = useState<{ rootId: string; seq: number } | null>(null);

  // Filters, Scope Lenses & search
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [domainFilter, setDomainFilter] = useState("");
  const [phaseFilter, setPhaseFilter] = useState("");
  const [visibleGroups, setVisibleGroups] = useState<Set<string> | null>(null);
  const [isolatedBranchRootId, setIsolatedBranchRootId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Focus (node OR edge), Matryoshka unfold/fold state, and navigation trail
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<SelectedEdge | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [focusReq, setFocusReq] = useState<{ id: string; seq: number } | null>(null);
  const [unfoldedIds, setUnfoldedIds] = useState<Set<string>>(new Set());
  const [foldedIds, setFoldedIds] = useState<Set<string>>(new Set());
  const activeAgentIdxRef = useRef(0);

  // Interactive Playhead & floating TimeSliceWindow (global ruler OR per-project timeline spine)
  const [playheadMs, setPlayheadMs] = useState<number | null>(null);
  const [playheadProject, setPlayheadProject] = useState<string | null>(null);
  const [playheadWindowHours, setPlayheadWindowHours] = useState(24);
  const [slicePos, setSlicePos] = useState({ x: 84, y: 74, z: 22 });

  // Floating draggable Task Windows (double-click to open, × to close)
  const [windows, setWindows] = useState<OpenWindowState[]>([]);
  const zCounterRef = useRef(24);

  // Optional floating Pulse & Branches Atlas windows (both closed by default)
  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulsePos, setPulsePos] = useState({ x: 860, y: 74, z: 18 });
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [branchesPos, setBranchesPos] = useState({ x: 820, y: 74, z: 20 });

  const hydrateBoard = useCallback(async (board: BoardInfo, silent = false) => {
    setInfo(board);
    const [tree, pinRows, notifRows, rev] = await Promise.all([
      api.getTree(),
      api.getPins().catch(() => [] as PinRecord[]),
      api.getNotifications(80).catch(() => [] as NotificationRecord[]),
      api.getBoardRevision().catch(() => ""),
    ]);
    lastRevRef.current = rev;
    setNodes(tree.nodes);
    setEdges(tree.edges ?? []);
    if (tree.semantic_pairs && tree.semantic_pairs.length > 0) {
      setSemanticPairs(tree.semantic_pairs);
    } else {
      api
        .getSemanticPairs(0.44, 4)
        .then((pairs) => setSemanticPairs(pairs ?? []))
        .catch(() => setSemanticPairs([]));
    }
    setPins(pinRows);
    setNotifications(notifRows);
    if (!silent) {
      setSelectedId(null);
      setSelectedEdge(null);
      setIsolatedBranchRootId(null);
      setDomainFilter("");
      setPhaseFilter("");
      setFocusFold(false);
      setPlayheadMs(null);
      setPlayheadProject(null);
      setTrail([]);
      setWindows([]);
      setUnfoldedIds(new Set());
      setFoldedIds(new Set());
      setVisibleGroups(null);
      setResetSeq((s) => s + 1);
    } else {
      setLiveSyncPulse(true);
      setTimeout(() => setLiveSyncPulse(false), 900);
    }
  }, []);

  const loadBoard = useCallback(
    async (path: string) => {
      setLoading(true);
      setError("");
      try {
        const board = await api.openBoard(path);
        await hydrateBoard(board, false);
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
      await hydrateBoard(board, false);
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

  // Live Read-Only SQLite Watcher (Tauri desktop): polls db + wal mtime/size every 3s without locking
  useEffect(() => {
    if (!api.isDesktopRuntime() || !info) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const rev = await api.getBoardRevision();
        if (!cancelled && rev && lastRevRef.current && rev !== lastRevRef.current) {
          const fresh = await api.reloadBoard();
          if (!cancelled) await hydrateBoard(fresh, true);
        }
      } catch {
        // Silent retry on next tick if writer is mid-rename
      }
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [info, hydrateBoard]);

  const pickBoard = async () => {
    if (!api.isDesktopRuntime()) return;
    const path = await open({
      multiple: false,
      filters: [{ name: "SQLite board", extensions: ["db", "sqlite", "sqlite3"] }],
    });
    if (typeof path === "string") await loadBoard(path);
  };

  // Focus IDs driving Focus Gap-Fold when active
  const activeFocusIds = useMemo(() => {
    if (selectedEdge) {
      return selectedEdge.kind === "parent"
        ? [selectedEdge.parentId, selectedEdge.childId]
        : [selectedEdge.edge.source_id, selectedEdge.edge.target_id];
    }
    return selectedId ? [selectedId] : [];
  }, [selectedId, selectedEdge]);

  const hasSelection = activeFocusIds.length > 0;

  useEffect(() => {
    if (!hasSelection && focusFold) setFocusFold(false);
  }, [hasSelection, focusFold]);

  const focusFoldTimestampsMs = useMemo(() => {
    if (isolatedBranchRootId) {
      return collectBranchTimestamps(nodes, edges, isolatedBranchRootId);
    }
    if (!focusFold || activeFocusIds.length === 0) return undefined;
    return collectLineageTimestamps(nodes, edges, activeFocusIds);
  }, [isolatedBranchRootId, focusFold, activeFocusIds, nodes, edges]);

  // Build 2-Pass Weighted MACE x Y=Time layout (with Gemma Semantic X-Clustering, Capsules/Future Horizon + Role/Pin grouping)
  const layout = useMemo(
    () =>
      buildMaceLayout(nodes, edges, {
        direction,
        foldGaps,
        focusFoldTimestampsMs,
        groupBy,
        semanticPairs,
      }),
    [nodes, edges, direction, foldGaps, focusFoldTimestampsMs, groupBy, semanticPairs],
  );

  const switchGroupBy = (next: GroupMode) => {
    setGroupBy(next);
    setVisibleGroups(null);
    setIsolatedBranchRootId(null);
  };

  const focusBranch = useCallback((rootId: string) => {
    setSelectedEdge(null);
    setSelectedId(rootId);
    setViewMode("map");
    setUnfoldedIds((prev) => new Set(prev).add(rootId));
    setFitBranchReq((r) => ({ rootId, seq: (r?.seq ?? 0) + 1 }));
  }, []);

  const toggleIsolateBranch = useCallback((rootId: string) => {
    setSelectedEdge(null);
    setIsolatedBranchRootId((prev) => {
      if (prev === rootId) {
        setResetSeq((s) => s + 1);
        return null;
      }
      setSelectedId(rootId);
      setViewMode("map");
      setFitBranchReq((r) => ({ rootId, seq: (r?.seq ?? 0) + 1 }));
      return rootId;
    });
  }, []);

  const toggleFocusFold = useCallback(() => {
    if (!hasSelection) return;
    setFocusFold((prev) => {
      const next = !prev;
      if (next) setFitLineageSeq((s) => s + 1);
      else setResetSeq((s) => s + 1);
      return next;
    });
  }, [hasSelection]);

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
      setSelectedEdge(null);
      setSelectedId(id);
      setViewMode("map");
      setFocusReq((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 }));
    },
    [selectedId],
  );

  const cycleActiveAgent = useCallback(() => {
    if (layout.activeAgents.length === 0) return;
    const target = layout.activeAgents[activeAgentIdxRef.current % layout.activeAgents.length];
    activeAgentIdxRef.current += 1;
    jumpToNode(target.id);
  }, [layout.activeAgents, jumpToNode]);

  const stepBackTrail = useCallback(() => {
    setTrail((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      setSelectedEdge(null);
      setSelectedId(target);
      setFocusReq((r) => ({ id: target, seq: (r?.seq ?? 0) + 1 }));
      return prev.slice(0, -1);
    });
  }, []);

  // Floating draggable Task Windows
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

  const handleSetPlayhead = useCallback((ms: number | null, project: string | null = null) => {
    setPlayheadMs(ms);
    setPlayheadProject(ms === null ? null : project ?? null);
    if (ms !== null) {
      setSlicePos((p) => ({ ...p, z: ++zCounterRef.current }));
    }
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");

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
          (target as HTMLElement).blur();
          setSearchFocused(false);
          return;
        }
        if (windows.length > 0) {
          const topWin = [...windows].sort((a, b) => b.z - a.z)[0];
          closeWindow(topWin.id);
          return;
        }
        if (playheadMs !== null) {
          setPlayheadMs(null);
          setPlayheadProject(null);
          return;
        }
        if (branchesOpen) {
          setBranchesOpen(false);
          return;
        }
        if (pulseOpen) {
          setPulseOpen(false);
          return;
        }
        if (isolatedBranchRootId) {
          setIsolatedBranchRootId(null);
          setResetSeq((s) => s + 1);
          return;
        }
        setFocusFold(false);
        setSelectedId(null);
        setSelectedEdge(null);
        return;
      }
      if (inInput) return;

      if (e.key === "0") {
        setIsolatedBranchRootId(null);
        setFocusFold(false);
        setResetSeq((s) => s + 1);
      } else if (e.key === "1") {
        setZoomReq((r) => ({ zoom: 0.25, seq: (r?.seq ?? 0) + 1 }));
      } else if (e.key === "2") {
        setZoomReq((r) => ({ zoom: 0.78, seq: (r?.seq ?? 0) + 1 }));
      } else if (e.key === "3") {
        setZoomReq((r) => ({ zoom: 1.65, seq: (r?.seq ?? 0) + 1 }));
      } else if (e.key.toLowerCase() === "f" && hasSelection) {
        toggleFocusFold();
      } else if (e.key.toLowerCase() === "b") {
        const nextZ = ++zCounterRef.current;
        setBranchesPos((p) => ({
          x: Math.max(80, Math.min(p.x, window.innerWidth - 430)),
          y: p.y,
          z: nextZ,
        }));
        setBranchesOpen((v) => !v);
      } else if (e.key.toLowerCase() === "i" && selectedId) {
        const ln = layout.byId.get(selectedId);
        if (ln) toggleIsolateBranch(ln.rootId);
      } else if (e.key === "ArrowUp" && selectedId) {
        const ln = layout.byId.get(selectedId);
        if (ln?.parentId) {
          e.preventDefault();
          jumpToNode(ln.parentId);
        }
      } else if (e.key === "ArrowDown" && selectedId) {
        const ln = layout.byId.get(selectedId);
        if (ln && ln.childrenIds.length > 0) {
          e.preventDefault();
          const kids = ln.childrenIds
            .map((cid) => layout.byId.get(cid))
            .filter((x): x is NonNullable<typeof x> => Boolean(x))
            .sort((a, b) => a.x - b.x || a.createdMs - b.createdMs);
          if (kids[0]) jumpToNode(kids[0].id);
        }
      } else if ((e.key === "[" || e.key === "]") && selectedId) {
        const { siblings, index } = getNodeSiblings(layout, selectedId);
        if (siblings.length > 1 && index >= 0) {
          e.preventDefault();
          const nextIdx = e.key === "[" ? Math.max(0, index - 1) : Math.min(siblings.length - 1, index + 1);
          if (nextIdx !== index) jumpToNode(siblings[nextIdx].id);
        }
      } else if (e.key === "Enter" && selectedId) {
        openTaskWindow(selectedId);
      } else if (e.key === "ArrowLeft" || e.key === "Backspace") {
        stepBackTrail();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    windows,
    playheadMs,
    branchesOpen,
    pulseOpen,
    isolatedBranchRootId,
    selectedId,
    layout,
    closeWindow,
    stepBackTrail,
    hasSelection,
    toggleFocusFold,
    toggleIsolateBranch,
    jumpToNode,
    openTaskWindow,
  ]);

  const toggleGroupChip = (key: string) => {
    setVisibleGroups((prev) => {
      if (!prev) return new Set([key]);
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next.size === 0 ? null : next;
    });
  };

  // Top territories for bottom filter chips (adapts to Project / Role / Pins!)
  const topGroups = useMemo(
    () => [...layout.countries].sort((a, b) => b.count - a.count).slice(0, 7),
    [layout.countries],
  );

  const handleSliderChange = (raw: number) => {
    const z = sliderToZoom(raw);
    setZoomVal(z);
    setZoomReq((r) => ({ zoom: z, seq: (r?.seq ?? 0) + 1 }));
  };

  return (
    <div className="app-root">
      {/* Full-bleed 100% Canvas or Table */}
      {viewMode === "map" ? (
        <MaceCanvas
          layout={layout}
          selectedId={selectedId}
          selectedEdge={selectedEdge}
          searchMatches={searchMatches}
          visibleProjects={visibleGroups}
          statusFilter={statusFilter}
          domainFilter={domainFilter}
          phaseFilter={phaseFilter}
          treesOnly={treesOnly}
          isolatedBranchRootId={isolatedBranchRootId}
          showEdges={showEdges}
          unfoldedIds={unfoldedIds}
          foldedIds={foldedIds}
          onSelectNode={setSelectedId}
          onSelectEdge={setSelectedEdge}
          onToggleMatryoshka={toggleMatryoshka}
          onOpenWindow={openTaskWindow}
          onSelectBranch={focusBranch}
          onCameraChange={(t, z, ppd) => {
            setTier(t);
            setZoomVal(z);
            setPxPerDay(ppd);
          }}
          playheadMs={playheadMs}
          playheadProject={playheadProject}
          playheadWindowHours={playheadWindowHours}
          onSetPlayheadMs={handleSetPlayhead}
          focusRequest={focusReq}
          resetSeq={resetSeq}
          zoomRequest={zoomReq}
          fitLineageSeq={fitLineageSeq}
          fitBranchReq={fitBranchReq}
        />
      ) : (
        <TableView
          layout={layout}
          query={query}
          statusFilter={statusFilter}
          visibleProjects={visibleGroups}
          onOpenWindow={openTaskWindow}
          onJumpOnMap={jumpToNode}
        />
      )}

      {/* Minimal Single-Row Floating Top Glass HUD Pills (100% English, responsive at 1280x800) */}
      <div className="hud-top">
        <div className="hud-pill brand-pill">
          <span className={"brand-dot" + (liveSyncPulse ? " sync" : "")} />
          <span className="brand-name">THALAMUS β</span>
          <span className="hud-sep hide-compact">·</span>
          <span className="hud-dim hide-compact">{api.isDesktopRuntime() ? "live ro" : "read-only"}</span>
          {layout.activeAgents.length > 0 && (
            <button
              className="hud-btn active-radar-btn"
              onClick={cycleActiveAgent}
              title={`Active agents: ${layout.activeAgents.map((a) => a.node.assigned_to || a.id).join(", ")} (click to locate)`}
            >
              ◉ {layout.activeAgents.length}
              <span className="hide-compact"> active</span>
            </button>
          )}
          {api.isDesktopRuntime() && (
            <button className="hud-btn" onClick={pickBoard} title="Open task_board.db">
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
            placeholder="⌘K Search…"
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
                <div className="drop-empty">No matches</div>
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
                    <span className="drop-prio" style={{ color: priorityMeta(ln.node.priority).text }}>
                      P{ln.node.priority}
                    </span>
                    <span className="drop-title">{ln.node.title}</span>
                    <span className="drop-meta">{ln.project}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* X-Axis Regrouping Pill: Project | Role | Pins */}
        {viewMode === "map" && (
          <div className="hud-pill seg-pill" title="Regroup map territories & trees along X">
            {(
              [
                ["project", "Project"],
                ["role", "Role"],
                ["pins", "Pins"],
              ] as const
            ).map(([gKey, lbl]) => (
              <button
                key={gKey}
                className={"hud-seg" + (groupBy === gKey ? " on" : "")}
                onClick={() => switchGroupBy(gKey)}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}

        {/* Smooth Zoom Slider Pill */}
        {viewMode === "map" && (
          <div className="hud-pill zoom-pill" title="Zoom scale (1 Countries · 2 Cities · 3 Streets)">
            <button
              className="hud-icon-btn"
              onClick={() => handleSliderChange(Math.max(0, zoomToSlider(zoomVal) - 140))}
              aria-label="Zoom out"
            >
              −
            </button>
            <input
              type="range"
              className="zoom-slider"
              min={0}
              max={1000}
              value={zoomToSlider(zoomVal)}
              onChange={(e) => handleSliderChange(Number(e.target.value))}
              aria-label="Map zoom"
            />
            <button
              className="hud-icon-btn"
              onClick={() => handleSliderChange(Math.min(1000, zoomToSlider(zoomVal) + 140))}
              aria-label="Zoom in"
            >
              +
            </button>
            <span className="tier-badge">{tierLabel(tier)}</span>
          </div>
        )}

        {/* Y = Time & Tree Controls: ↑/↓ + Gaps + Edges + Trees + Fit */}
        {viewMode === "map" && (
          <div className="hud-pill">
            <button
              className="hud-btn arrow-btn"
              onClick={() => setDirection((d) => (d === "up" ? "down" : "up"))}
              title={
                direction === "up"
                  ? "Time flows UP (oldest at bottom) — click to invert"
                  : "Time flows DOWN (oldest at top) — click to invert"
              }
              aria-label="Invert time direction"
            >
              {direction === "up" ? "↑" : "↓"}
            </button>
            <button
              className={"hud-btn" + (foldGaps ? " on" : "")}
              onClick={() => setFoldGaps((f) => !f)}
              title="Fold empty time gaps between sprints"
            >
              Gaps
            </button>
            <button
              className={"hud-btn" + (showEdges ? " on" : "")}
              onClick={() => setShowEdges((v) => !v)}
              title="Show task_edges relations across the map"
            >
              Edges
            </button>
            <button
              className={"hud-btn" + (treesOnly ? " on" : "")}
              onClick={() => setTreesOnly((v) => !v)}
              title={`Hide ${layout.isolatedSingleCount} isolated single tasks to spotlight ${layout.branches.length} branching trees`}
            >
              Trees
            </button>
            <button
              className="hud-btn"
              onClick={() => {
                setIsolatedBranchRootId(null);
                setFocusFold(false);
                setResetSeq((s) => s + 1);
              }}
              title="Fit all territories (0)"
            >
              Fit
            </button>
            <span className="hud-dim mono-sm hide-compact">{Math.round(pxPerDay)} px/d</span>
          </div>
        )}

        {/* Trail back, Branches Atlas, Pulse toggle, Map/Table toggle */}
        <div className="hud-pill hud-right">
          {trail.length > 0 && (
            <button className="hud-btn" onClick={stepBackTrail} title="Back in trail (←)">
              ← {trail.length}
            </button>
          )}
          <button
            className={
              "hud-btn" + (branchesOpen || domainFilter || phaseFilter ? " on" : "")
            }
            onClick={() => {
              const nextZ = ++zCounterRef.current;
              setBranchesPos((p) => ({
                x: Math.max(80, Math.min(p.x, window.innerWidth - 430)),
                y: p.y,
                z: nextZ,
              }));
              setBranchesOpen((v) => !v);
            }}
            title="Open floating Branches Atlas & Scope Lenses (B)"
          >
            Branches
            {domainFilter || phaseFilter ? " · 1" : ""}
          </button>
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
            Pulse · {pins.length}
          </button>
          <button
            className={"hud-btn" + (viewMode === "table" ? " on" : "")}
            onClick={() => setViewMode((m) => (m === "map" ? "table" : "map"))}
          >
            {viewMode === "map" ? "Table" : "Map"}
          </button>
        </div>
      </div>

      {/* Floating Branch Breadcrumb & Tree Stepper when a node or isolated branch is focused */}
      {!selectedEdge && viewMode === "map" && (selectedId || isolatedBranchRootId) && (
        <BranchRail
          layout={layout}
          selectedId={selectedId}
          isolatedBranchRootId={isolatedBranchRootId}
          focusFold={focusFold}
          onJumpToNode={jumpToNode}
          onToggleIsolateBranch={toggleIsolateBranch}
          onToggleFocusFold={toggleFocusFold}
          onOpenWindow={openTaskWindow}
          onClear={() => {
            if (isolatedBranchRootId) {
              setIsolatedBranchRootId(null);
              setResetSeq((s) => s + 1);
            }
            setFocusFold(false);
            setSelectedId(null);
          }}
        />
      )}

      {/* Floating Edge Inspector Pill when an Edge is clicked */}
      {selectedEdge && viewMode === "map" && (
        <div className="edge-bar">
          <span className="edge-pred">
            {selectedEdge.kind === "parent" ? "parent → child" : selectedEdge.edge.predicate}
          </span>
          <button
            className="lk-chip"
            onClick={() =>
              openTaskWindow(
                selectedEdge.kind === "parent" ? selectedEdge.parentId : selectedEdge.edge.source_id,
              )
            }
          >
            {layout.byId.get(
              selectedEdge.kind === "parent" ? selectedEdge.parentId : selectedEdge.edge.source_id,
            )?.node.title ?? "Source"}
          </button>
          <span className="hud-dim">→</span>
          <button
            className="lk-chip"
            onClick={() =>
              openTaskWindow(
                selectedEdge.kind === "parent" ? selectedEdge.childId : selectedEdge.edge.target_id,
              )
            }
          >
            {layout.byId.get(
              selectedEdge.kind === "parent" ? selectedEdge.childId : selectedEdge.edge.target_id,
            )?.node.title ?? "Target"}
          </button>
          {selectedEdge.kind === "edge" && selectedEdge.edge.note && (
            <span className="edge-note" title={selectedEdge.edge.note}>
              “{selectedEdge.edge.note.slice(0, 64)}”
            </span>
          )}
          <button
            className={"hud-btn" + (focusFold ? " on" : "")}
            onClick={toggleFocusFold}
            title="Fold unrelated gaps around this edge (F)"
          >
            Focus Fold
          </button>
          <button
            className="hud-x"
            onClick={() => {
              setSelectedEdge(null);
              setFocusFold(false);
            }}
            aria-label="Clear selected edge"
          >
            ×
          </button>
        </div>
      )}

      {/* Bottom subtle floating Territory filter chips (adapts to Project / Role / Pins) */}
      <div className="hud-bottom">
        <div className="hud-pill chips-pill">
          <button
            className={"chip" + (!visibleGroups ? " on" : "")}
            onClick={() => setVisibleGroups(null)}
          >
            All ({layout.nodes.length})
          </button>
          {topGroups.map((g) => {
            const on = visibleGroups?.has(g.project) ?? false;
            return (
              <button
                key={g.project}
                className={"chip" + (on ? " on" : "")}
                onClick={() => toggleGroupChip(g.project)}
              >
                {g.project} <span className="hud-dim">{g.count}</span>
              </button>
            );
          })}
          {statusFilter && (
            <button className="chip on" onClick={() => setStatusFilter("")}>
              {glyphOf(statusFilter)} {statusFilter} ×
            </button>
          )}
          {domainFilter && (
            <button className="chip on" onClick={() => setDomainFilter("")}>
              domain:{domainFilter} ×
            </button>
          )}
          {phaseFilter && (
            <button className="chip on" onClick={() => setPhaseFilter("")}>
              phase:{phaseFilter} ×
            </button>
          )}
          {treesOnly && (
            <button className="chip on" onClick={() => setTreesOnly(false)}>
              Trees ({layout.branches.length}) ×
            </button>
          )}
          {isolatedBranchRootId && (
            <button
              className="chip on"
              onClick={() => {
                setIsolatedBranchRootId(null);
                setResetSeq((s) => s + 1);
              }}
            >
              ◉ Isolated branch ×
            </button>
          )}
        </div>

        <div className="hud-hint">
          {loading
            ? "Loading…"
            : error
              ? error
              : "1× click: Focus Bloom · 2× click: task window · click spine/ruler: time slice · Esc: fold back · B: atlas"}
        </div>
      </div>

      {/* Floating Draggable Branches Atlas & Scope Lenses Window */}
      {branchesOpen && (
        <BranchesWindow
          layout={layout}
          domainFilter={domainFilter}
          phaseFilter={phaseFilter}
          isolatedBranchRootId={isolatedBranchRootId}
          x={branchesPos.x}
          y={branchesPos.y}
          z={branchesPos.z}
          onDomainFilter={setDomainFilter}
          onPhaseFilter={setPhaseFilter}
          onFocusBranch={focusBranch}
          onIsolateBranch={toggleIsolateBranch}
          onFocus={() => setBranchesPos((p) => ({ ...p, z: ++zCounterRef.current }))}
          onMove={(x, y) => setBranchesPos((p) => ({ ...p, x, y }))}
          onClose={() => setBranchesOpen(false)}
        />
      )}

      {/* Floating Draggable Time Slice Window (opens when clicking the left ruler OR a Project Timeline Spine) */}
      {playheadMs !== null && (
        <TimeSliceWindow
          layout={layout}
          playheadMs={playheadMs}
          scopedProject={playheadProject}
          windowHours={playheadWindowHours}
          x={slicePos.x}
          y={slicePos.y}
          z={slicePos.z}
          onWindowHoursChange={setPlayheadWindowHours}
          onScopedProjectChange={setPlayheadProject}
          onFocus={() => setSlicePos((p) => ({ ...p, z: ++zCounterRef.current }))}
          onMove={(x, y) => setSlicePos((p) => ({ ...p, x, y }))}
          onClose={() => {
            setPlayheadMs(null);
            setPlayheadProject(null);
          }}
          onJumpToNode={jumpToNode}
          onOpenWindow={openTaskWindow}
        />
      )}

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

      {/* Floating Draggable Task Windows (double-click to open, multiple supported) */}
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
