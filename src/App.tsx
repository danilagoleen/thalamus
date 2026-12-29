import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import BranchRail from "./components/BranchRail";
import BranchesWindow from "./components/BranchesWindow";
import {
  IconActiveRadar,
  IconBack,
  IconBranches,
  IconEdges,
  IconFolder,
  IconHelp,
  IconMap,
  IconFar,
  IconOrder,
  IconPins,
  IconProject,
  IconPulse,
  IconRole,
  IconSearch,
  IconTable,
  IconTimeDown,
  IconTimeUp,
  IconTrees,
  ThalamusLogo,
} from "./components/Icons";
import FarView from "./components/FarView";
import MaceCanvas, { type AreaRequest, MAX_ZOOM, MIN_ZOOM, type Sideways } from "./components/MaceCanvas";
import PulseWindow from "./components/PulseWindow";
import TableView from "./components/TableView";
import TaskWindow, { type OpenWindowState } from "./components/TaskWindow";
import TimeSliceWindow from "./components/TimeSliceWindow";
import { BoardReads, edgeKey, mergeRows, needsPairs, nodeKey, pairKey } from "./engine/liveMap";
import {
  buildMaceLayout,
  collectBranchTimestamps,
  collectLineageTimestamps,
  getNodeSiblings,
  type GroupMode,
  type LayoutNode,
  type MaceLayout,
  type SelectedEdge,
} from "./engine/maceLayout";
import { startWith } from "./engine/startup";
import type { TimeDirection } from "./engine/time";
import { colorOf, priorityMeta } from "./status";
import StatusMark from "./components/StatusMark";
import type {
  BoardInfo,
  Edge,
  NotificationRecord,
  PinRecord,
  SemanticPair,
  TaskNode,
} from "./types";

// Up to 1.2.5 the path was kept here, apart for every build; now the desktop side keeps it.
const LAST_BOARD = "thalamus:last-board";
const RETRY_MS = 5000;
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
  const [isDemo, setIsDemo] = useState(false);
  // The board the window starts with, until something is shown; reason: why it could not be read.
  const [starting, setStarting] = useState<{ path: string; reason: string } | null>(null);
  const [liveSyncPulse, setLiveSyncPulse] = useState(false);
  const lastRevRef = useRef<string>("");
  // The rows on the screen, the number of the opened board, and whether a re-read is under way
  const shownRef = useRef<{ nodes: TaskNode[]; edges: Edge[]; pairs: SemanticPair[] }>({
    nodes: [],
    edges: [],
    pairs: [],
  });
  const [boardSeq, setBoardSeq] = useState(0);
  const readsRef = useRef(new BoardReads());

  // Map view, grouping & temporal controls
  const [viewMode, setViewMode] = useState<"map" | "table">("map");
  const [groupBy, setGroupBy] = useState<GroupMode>("project");
  const [direction, setDirection] = useState<TimeDirection>("up");
  const [foldGaps, setFoldGaps] = useState(true);
  const [unfoldedGapKeys, setUnfoldedGapKeys] = useState<Set<string>>(() => new Set());
  const [focusFold, setFocusFold] = useState(false);
  const [showEdges, setShowEdges] = useState(true);
  const [treesOnly, setTreesOnly] = useState(false);
  const [orderView, setOrderView] = useState(false); // prototype, off by default
  const [farView, setFarView] = useState(false); // prototype, off by default
  const [areaReq, setAreaReq] = useState<AreaRequest | null>(null);
  const sidewaysRef = useRef<Sideways>({ x: 0, zoom: 1, pan: () => {}, onChange: null });
  const [zoomVal, setZoomVal] = useState(0.35);
  const [resetSeq, setResetSeq] = useState(0);
  const [exitFocusSeq, setExitFocusSeq] = useState(0);
  const [zoomReq, setZoomReq] = useState<{ zoom: number; seq: number } | null>(null);
  const [fitLineageSeq, setFitLineageSeq] = useState(0);
  const [fitBranchReq, setFitBranchReq] = useState<{ rootId: string; seq: number } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  // Filters, Scope Lenses & search
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [domainFilter, setDomainFilter] = useState("");
  const [phaseFilter, setPhaseFilter] = useState("");
  const [visibleGroups, setVisibleGroups] = useState<Set<string> | null>(null);
  const [openedProject, setOpenedProject] = useState<string | null>(null);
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

  // Everything of one read goes to the screen in one step; equal rows keep their objects, so a
  // write that changed nothing on the map does not lay it out again.
  const hydrateBoard = useCallback(async (board: BoardInfo, ticket: number, revision?: string) => {
    const silent = revision !== undefined; // a live re-read, not a newly opened board
    const [tree, pinRows, notifRows, rev] = await Promise.all([
      api.getTree(),
      api.getPins().catch(() => [] as PinRecord[]),
      api.getNotifications(80).catch(() => [] as NotificationRecord[]),
      revision ?? api.getBoardRevision().catch(() => ""),
    ]);
    const was = silent ? shownRef.current : { nodes: [], edges: [], pairs: [] };
    const nextNodes = mergeRows(was.nodes, tree.nodes, nodeKey);
    const nextEdges = mergeRows(was.edges, tree.edges ?? [], edgeKey);
    let nextPairs = was.pairs;
    if (tree.semantic_pairs && tree.semantic_pairs.length > 0) {
      nextPairs = mergeRows(was.pairs, tree.semantic_pairs, pairKey);
    } else if (needsPairs(was.nodes, nextNodes)) {
      const pairs = await api.getSemanticPairs(0.44, 4).catch(() => null);
      if (pairs) nextPairs = mergeRows(was.pairs, pairs, pairKey);
    }
    if (!readsRef.current.isCurrent(ticket)) return; // another board was opened meanwhile
    shownRef.current = { nodes: nextNodes, edges: nextEdges, pairs: nextPairs };
    lastRevRef.current = rev;
    setInfo(board);
    setNodes(nextNodes);
    setEdges(nextEdges);
    setSemanticPairs(nextPairs);
    setPins(pinRows);
    setNotifications(notifRows);
    if (!silent) {
      setBoardSeq(ticket);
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
      setUnfoldedGapKeys(new Set());
      setFoldGaps(true);
      setVisibleGroups(null);
      setOpenedProject(null);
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
      const ticket = readsRef.current.open();
      try {
        const board = await api.openBoard(path);
        await hydrateBoard(board, ticket);
        setIsDemo(false);
        setStarting(null);
        return null;
      } catch (e) {
        if (!readsRef.current.isCurrent(ticket)) return null; // the user has opened another one
        setError(String(e));
        return String(e);
      } finally {
        setLoading(false);
      }
    },
    [hydrateBoard],
  );

  const loadDemo = useCallback(async () => {
    setLoading(true);
    try {
      const ticket = readsRef.current.open();
      const board = await api.openDemoBoard();
      await hydrateBoard(board, ticket);
      setIsDemo(api.isDesktopRuntime());
      setStarting(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [hydrateBoard]);

  useEffect(() => {
    void (async () => {
      const saved = api.isDesktopRuntime() ? localStorage.getItem(LAST_BOARD) : null;
      const first = (await api.startupBoard()) ?? saved;
      if (first) setStarting({ path: first, reason: "" });
      const start = await startWith(first, loadBoard, loadDemo);
      if (start.shown === "failure") setStarting({ path: start.path, reason: start.reason });
    })();
  }, [loadBoard, loadDemo]);

  // A board that could not be read is tried again until it opens or the user chooses something else.
  const retryPath = starting?.reason && !loading ? starting.path : null;
  useEffect(() => {
    if (!retryPath) return;
    const timer = window.setTimeout(() => {
      void loadBoard(retryPath).then((reason) => {
        if (reason) setStarting((s) => (s?.path === retryPath ? { ...s, reason } : s));
      });
    }, RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [retryPath, loadBoard]);

  // Live Read-Only SQLite Watcher (Tauri desktop): polls db + wal mtime/size every 3s without locking
  // One re-read at a time. The revision is taken before the read: a write during it is seen on the next tick.
  const boardOpen = info !== null;
  useEffect(() => {
    if (!api.isLiveRuntime() || !boardOpen) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      const reads = readsRef.current;
      void reads
        .reread(async (ticket) => {
          const rev = await api.getBoardRevision();
          if (cancelled || !rev || !lastRevRef.current || rev === lastRevRef.current) return;
          const fresh = await api.reloadBoard();
          if (!cancelled && reads.isCurrent(ticket)) await hydrateBoard(fresh, ticket, rev);
        })
        .catch(() => {
          // Silent retry on next tick if writer is mid-rename
        });
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [boardOpen, hydrateBoard]);

  const pickBoard = async () => {
    if (!api.isDesktopRuntime()) return;
    const path = await open({
      multiple: false,
      filters: [{ name: "SQLite board", extensions: ["db", "sqlite", "sqlite3"] }],
    });
    if (typeof path === "string") await loadBoard(path);
  };

  // File menu and a board file dropped on the window
  useEffect(() => {
    if (!api.isDesktopRuntime()) return;
    const off = [
      listen<string>("menu", ({ payload }) => {
        if (payload === "open-board") void pickBoard();
        if (payload === "demo-board") {
          setError("");
          void loadDemo();
        }
      }),
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === "drop" && payload.paths[0]) void loadBoard(payload.paths[0]);
      }),
    ];
    return () => off.forEach((p) => void p.then((stop) => stop()));
  }, [loadBoard, loadDemo]);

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
  // While the user has not changed the view, a re-read continues the layout on the screen.
  const viewKey = JSON.stringify([
    boardSeq,
    groupBy,
    direction,
    foldGaps,
    [...unfoldedGapKeys],
    isolatedBranchRootId,
    focusFold ? activeFocusIds : null,
  ]);
  const settledRef = useRef<{ boardSeq: number; viewKey: string; layout: MaceLayout } | null>(null);
  const layout = useMemo(() => {
    const last = settledRef.current;
    const next = buildMaceLayout(nodes, edges, {
      direction,
      foldGaps,
      unfoldedGapKeys,
      focusFoldTimestampsMs,
      groupBy,
      semanticPairs,
      previous: last?.boardSeq === boardSeq ? last.layout : undefined,
      sameView: last?.viewKey === viewKey,
    });
    settledRef.current = { boardSeq, viewKey, layout: next };
    return next;
  }, [nodes, edges, direction, foldGaps, unfoldedGapKeys, focusFoldTimestampsMs, groupBy, semanticPairs, boardSeq, viewKey]);

  // Per-gap toggle on canvas zigzag seam click (v0.10 Direct Manipulation)
  const handleToggleGap = useCallback(
    (gapKey: string) => {
      if (!foldGaps) {
        // Currently all gaps are unfolded: clicking a specific gap folds all EXCEPT the rest (or folds all cleanly)
        setFoldGaps(true);
        setUnfoldedGapKeys(new Set());
        return;
      }
      setUnfoldedGapKeys((prev) => {
        const next = new Set(prev);
        if (next.has(gapKey)) next.delete(gapKey);
        else next.add(gapKey);
        return next;
      });
    },
    [foldGaps],
  );

  const hasExpandedGaps = !foldGaps || unfoldedGapKeys.size > 0;

  const handleFoldAllGaps = useCallback(() => {
    setFoldGaps(true);
    setUnfoldedGapKeys(new Set());
  }, []);

  const handleToggleAllGaps = useCallback(() => {
    if (hasExpandedGaps) {
      setFoldGaps(true);
      setUnfoldedGapKeys(new Set());
    } else {
      setFoldGaps(false);
      setUnfoldedGapKeys(new Set());
    }
  }, [hasExpandedGaps]);

  // Logo Home action: clears focus, filters, branch isolation & returns to full map overview
  const handleHomeReset = useCallback(() => {
    setViewMode("map");
    setSelectedId(null);
    setSelectedEdge(null);
    setIsolatedBranchRootId(null);
    setFocusFold(false);
    setVisibleGroups(null);
    setOpenedProject(null);
    setStatusFilter("");
    setDomainFilter("");
    setPhaseFilter("");
    setTreesOnly(false);
    setQuery("");
    setPlayheadMs(null);
    setPlayheadProject(null);
    setHelpOpen(false);
    setResetSeq((s) => s + 1);
  }, []);

  const switchGroupBy = (next: GroupMode) => {
    setGroupBy(next);
    setVisibleGroups(null);
    setOpenedProject(null);
    setIsolatedBranchRootId(null);
  };

  const focusBranch = useCallback((rootId: string) => {
    setSelectedEdge(null);
    setSelectedId(rootId);
    setViewMode("map");
    setFarView(false);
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
      setFarView(false);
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

  // Real explicit exit out of branch/edge focus (Breadcrumb ×, Edge ×, Esc):
  // clears selection and glides cleanly back to overview while preserving `openedProject`
  // so expanded -> expanded and collapsed -> collapsed restore faithfully in Temporal & Order.
  const exitFocus = useCallback(
    (clearIsolated = false) => {
      if (clearIsolated && isolatedBranchRootId) {
        setIsolatedBranchRootId(null);
      }
      setFocusFold(false);
      setSelectedId(null);
      setSelectedEdge(null);
      setExitFocusSeq((s) => s + 1);
    },
    [isolatedBranchRootId],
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

  // A request for a zoom is a request for the map
  const zoomTo = useCallback((zoom: number) => {
    setFarView(false);
    setZoomReq((r) => ({ zoom, seq: (r?.seq ?? 0) + 1 }));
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
      setFarView(false);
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
      setFarView(false);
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

  const farShown = farView && viewMode === "map";
  const farFilter = useCallback(
    (ln: LayoutNode) =>
      (!visibleGroups || visibleGroups.has(ln.groupKey)) &&
      (!statusFilter || ln.node.status === statusFilter) &&
      (!isolatedBranchRootId || ln.rootId === isolatedBranchRootId),
    [visibleGroups, statusFilter, isolatedBranchRootId],
  );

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
        if (helpOpen) {
          setHelpOpen(false);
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
        if (farShown) {
          setFarView(false);
          return;
        }
        if (isolatedBranchRootId) {
          setIsolatedBranchRootId(null);
          setResetSeq((s) => s + 1);
          return;
        }
        if (selectedId || selectedEdge) {
          exitFocus(false);
          return;
        }
        if (openedProject) {
          setOpenedProject(null);
          return;
        }
        return;
      }
      if (inInput) return;

      if (e.key === "0") {
        handleHomeReset();
      } else if (e.key === "1") {
        zoomTo(0.25);
      } else if (e.key === "2") {
        zoomTo(0.78);
      } else if (e.key === "3") {
        zoomTo(1.65);
      } else if (e.key.toLowerCase() === "g") {
        handleToggleAllGaps();
      } else if (e.key.toLowerCase() === "t") {
        setDirection((d) => (d === "up" ? "down" : "up"));
      } else if (e.key.toLowerCase() === "e") {
        setShowEdges((v) => !v);
      } else if (e.key.toLowerCase() === "v") {
        setTreesOnly((v) => !v);
      } else if (e.key.toLowerCase() === "o") {
        setOrderView((v) => !v);
      } else if (e.key.toLowerCase() === "s" && viewMode === "map") {
        setFarView((v) => !v);
      } else if (e.key.toLowerCase() === "a") {
        cycleActiveAgent();
      } else if (e.key.toLowerCase() === "p") {
        const nextZ = ++zCounterRef.current;
        setPulsePos((p) => ({
          x: Math.max(80, Math.min(p.x, window.innerWidth - 390)),
          y: p.y,
          z: nextZ,
        }));
        setPulseOpen((v) => !v);
      } else if (e.key.toLowerCase() === "m") {
        setViewMode((m) => (m === "map" ? "table" : "map"));
      } else if (e.key === "?") {
        setHelpOpen((v) => !v);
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
    helpOpen,
    branchesOpen,
    pulseOpen,
    isolatedBranchRootId,
    selectedId,
    selectedEdge,
    openedProject,
    layout,
    closeWindow,
    stepBackTrail,
    hasSelection,
    toggleFocusFold,
    exitFocus,
    toggleIsolateBranch,
    jumpToNode,
    openTaskWindow,
    handleHomeReset,
    handleToggleAllGaps,
    cycleActiveAgent,
    farShown,
    viewMode,
  ]);

  const toggleGroupChip = (key: string) => {
    setOpenedProject(null);
    setVisibleGroups((prev) => {
      if (!prev) return new Set([key]);
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next.size === 0 ? null : next;
    });
  };

  const handleToggleOpenedProject = useCallback((project: string | null) => {
    setSelectedId(null);
    setSelectedEdge(null);
    setIsolatedBranchRootId(null);
    setVisibleGroups(null);
    setOpenedProject((prev) => (project === null || prev === project ? null : project));
  }, []);

  // Top territories for TableView filter chips
  const topGroups = useMemo(
    () => [...layout.countries].sort((a, b) => b.count - a.count).slice(0, 8),
    [layout.countries],
  );

  // Compute zoom slider tick percentages matching tierOf thresholds (0.48 and 1.15)
  const citiesTickPct = (zoomToSlider(0.48) / 1000) * 100;
  const streetsTickPct = (zoomToSlider(1.15) / 1000) * 100;

  const handleSliderChange = (raw: number) => {
    const z = sliderToZoom(raw);
    setZoomVal(z);
    zoomTo(z);
  };

  return (
    <div className="app-root">
      {/* Full-bleed 100% Canvas or Table */}
      {farShown && (
        <FarView
          layout={layout}
          shown={farFilter}
          searchMatches={searchMatches}
          chosen={visibleGroups}
          sideways={sidewaysRef}
          onOpenGroup={(area) => {
            setFarView(false);
            setSelectedEdge(null);
            setSelectedId(null);
            setAreaReq((r) => ({ ...area, seq: (r?.seq ?? 0) + 1 }));
          }}
        />
      )}
      {viewMode === "map" ? (
        <MaceCanvas
          covered={farShown}
          areaRequest={areaReq}
          sideways={sidewaysRef}
          layout={layout}
          viewKey={viewKey}
          selectedId={selectedId}
          selectedEdge={selectedEdge}
          searchMatches={searchMatches}
          visibleProjects={visibleGroups}
          openedProject={openedProject}
          statusFilter={statusFilter}
          domainFilter={domainFilter}
          phaseFilter={phaseFilter}
          treesOnly={treesOnly}
          isolatedBranchRootId={isolatedBranchRootId}
          showEdges={showEdges}
          orderView={orderView}
          unfoldedIds={unfoldedIds}
          foldedIds={foldedIds}
          onSelectNode={setSelectedId}
          onSelectEdge={setSelectedEdge}
          onToggleMatryoshka={toggleMatryoshka}
          onOpenWindow={openTaskWindow}
          onSelectBranch={focusBranch}
          onCameraChange={(_t, z) => {
            setZoomVal(z);
          }}
          onToggleGap={handleToggleGap}
          onFoldAllGaps={handleFoldAllGaps}
          hasExpandedGaps={hasExpandedGaps}
          onToggleProject={toggleGroupChip}
          onToggleOpenedProject={handleToggleOpenedProject}
          onClearProjects={() => {
            setVisibleGroups(null);
            setOpenedProject(null);
            setSelectedId(null);
            setSelectedEdge(null);
            setIsolatedBranchRootId(null);
            setFocusFold(false);
            setResetSeq((n) => n + 1);
          }}
          playheadMs={playheadMs}
          playheadProject={playheadProject}
          playheadWindowHours={playheadWindowHours}
          onSetPlayheadMs={handleSetPlayhead}
          focusRequest={focusReq}
          resetSeq={resetSeq}
          exitFocusSeq={exitFocusSeq}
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

      {/* Minimal Single-Row Floating Top Glass HUD (v0.10: Linear White SVG Icons + Premiere Tooltips) */}
      <div className="hud-top">
        <div className="hud-pill brand-pill">
          <button
            className={"brand-home-btn tip-wrap tip-left" + (liveSyncPulse ? " sync" : "")}
            onClick={handleHomeReset}
            aria-label="THALAMUS Home Overview"
          >
            <ThalamusLogo size={20} />
            <span className="brand-name">THALAMUS</span>
            <span className="hud-tip">
              <span>
                Home Overview · {api.isDesktopRuntime() ? "live read-only" : "read-only"}
              </span>
              <kbd>0</kbd>
            </span>
          </button>
          {layout.activeAgents.length > 0 && (
            <button
              className="hud-btn active-radar-btn tip-wrap"
              onClick={cycleActiveAgent}
              aria-label={`${layout.activeAgents.length} active agents`}
            >
              <IconActiveRadar size={13} />
              <span>{layout.activeAgents.length}</span>
              <span className="hud-tip">
                <span>
                  Locate active: {layout.activeAgents.map((a) => a.node.assigned_to || a.id).join(", ")}
                </span>
                <kbd>A</kbd>
              </span>
            </button>
          )}
          {api.isDesktopRuntime() && (
            <button
              className="hud-btn hud-svg-btn tip-wrap"
              onClick={pickBoard}
              aria-label="Open SQLite board"
            >
              <IconFolder size={14} />
              <span className="hud-tip">
                <span>Open SQLite board…</span>
                <kbd>⌘O</kbd>
              </span>
            </button>
          )}
        </div>

        {/* Instant Search Pill */}
        <div className="hud-pill search-pill">
          <IconSearch size={13} className="search-icon" />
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
            placeholder="Search…"
            aria-label="Search tasks"
          />
          {!query && <kbd className="search-kbd">⌘K</kbd>}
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
                      <StatusMark status={ln.node.status} node={ln.node} />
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

        {/* X-Axis Regrouping Pill: Project | Role | Pins (Linear SVG Icons) */}
        {viewMode === "map" && (
          <div className="hud-pill seg-pill" role="group" aria-label="Group map along X">
            <button
              className={"hud-seg hud-svg-btn tip-wrap" + (groupBy === "project" ? " on" : "")}
              onClick={() => switchGroupBy("project")}
              aria-label="Group by Project"
            >
              <IconProject size={15} />
              <span className="hud-tip">
                <span>Group by Project</span>
              </span>
            </button>
            <button
              className={"hud-seg hud-svg-btn tip-wrap" + (groupBy === "role" ? " on" : "")}
              onClick={() => switchGroupBy("role")}
              aria-label="Group by Role"
            >
              <IconRole size={15} />
              <span className="hud-tip">
                <span>Group by executor; where none is named, by author</span>
              </span>
            </button>
            <button
              className={"hud-seg hud-svg-btn tip-wrap" + (groupBy === "pins" ? " on" : "")}
              onClick={() => switchGroupBy("pins")}
              aria-label="Group by Pins"
            >
              <IconPins size={15} />
              <span className="hud-tip">
                <span>Pinned Lineages</span>
              </span>
            </button>
          </div>
        )}

        {/* Smooth Zoom Slider Pill (Zero tier text noise — 3 subtle geometric LOD ticks on track) */}
        {viewMode === "map" && (
          <div className="hud-pill zoom-pill tip-wrap">
            <button
              className="hud-icon-btn"
              onClick={() => handleSliderChange(Math.max(0, zoomToSlider(zoomVal) - 140))}
              aria-label="Zoom out"
            >
              −
            </button>
            <div className="zoom-track-wrap">
              <span className="zoom-tick" style={{ left: `${citiesTickPct}%` }} />
              <span className="zoom-tick" style={{ left: `${streetsTickPct}%` }} />
              <input
                type="range"
                className="zoom-slider"
                min={0}
                max={1000}
                value={zoomToSlider(zoomVal)}
                onChange={(e) => handleSliderChange(Number(e.target.value))}
                aria-label="Map zoom"
              />
            </div>
            <button
              className="hud-icon-btn"
              onClick={() => handleSliderChange(Math.min(1000, zoomToSlider(zoomVal) + 140))}
              aria-label="Zoom in"
            >
              +
            </button>
            <span className="hud-tip">
              <span>Zoom Scale (Overview · Mid · Detail)</span>
              <kbd>1 · 2 · 3</kbd>
            </span>
          </div>
        )}

        {/* Y = Time & Layer Toggles (Pure Linear SVG Icons — Gaps moved to Y-axis seams, Fit merged into Logo Home) */}
        {viewMode === "map" && (
          <div className="hud-pill icon-group-pill">
            <button
              className="hud-btn hud-svg-btn tip-wrap"
              onClick={() => setDirection((d) => (d === "up" ? "down" : "up"))}
              aria-label="Invert time direction"
            >
              {direction === "up" ? <IconTimeUp size={15} /> : <IconTimeDown size={15} />}
              <span className="hud-tip">
                <span>
                  {direction === "up"
                    ? "Time flows UP (oldest at bottom)"
                    : "Time flows DOWN (oldest at top)"}
                </span>
                <kbd>T</kbd>
              </span>
            </button>
            <button
              className={"hud-btn hud-svg-btn tip-wrap" + (showEdges ? " on" : "")}
              onClick={() => setShowEdges((v) => !v)}
              aria-label="Toggle relation edges"
            >
              <IconEdges size={15} />
              <span className="hud-tip">
                <span>Relation Edges Overlay</span>
                <kbd>E</kbd>
              </span>
            </button>
            <button
              className={"hud-btn hud-svg-btn tip-wrap" + (treesOnly ? " on" : "")}
              onClick={() => setTreesOnly((v) => !v)}
              aria-label="Trees only"
            >
              <IconTrees size={15} />
              <span className="hud-tip">
                <span>
                  Trees Only (hide {layout.isolatedSingleCount} singles)
                </span>
                <kbd>V</kbd>
              </span>
            </button>
            <button
              className={"hud-btn hud-svg-btn tip-wrap" + (orderView ? " on" : "")}
              onClick={() => setOrderView((v) => !v)}
              aria-label="Order view"
              aria-pressed={orderView}
            >
              <IconOrder size={15} />
              <span className="hud-tip">
                <span>Order View (in focus, height is order, not date)</span>
                <kbd>O</kbd>
              </span>
            </button>
            <button
              className={"hud-btn hud-svg-btn tip-wrap" + (farView ? " on" : "")}
              onClick={() => setFarView((v) => !v)}
              aria-label="Statistics view"
              aria-pressed={farView}
            >
              <IconFar size={15} />
              <span className="hud-tip">
                <span>Statistics (tasks of a project over a stretch of time)</span>
                <kbd>S</kbd>
              </span>
            </button>
          </div>
        )}

        {/* Right Controls: Trail Back, Branches Atlas, Pulse Beacon, Map/Table */}
        <div className="hud-pill hud-right icon-group-pill">
          {trail.length > 0 && (
            <button
              className="hud-btn hud-svg-count-btn tip-wrap tip-right"
              onClick={stepBackTrail}
              aria-label="Back in navigation trail"
            >
              <IconBack size={13} />
              <span className="mono-sm">{trail.length}</span>
              <span className="hud-tip">
                <span>Back in Trail</span>
                <kbd>←</kbd>
              </span>
            </button>
          )}
          <button
            className={
              "hud-btn hud-svg-btn tip-wrap tip-right" +
              (branchesOpen || domainFilter || phaseFilter ? " on" : "")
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
            aria-label="Branches Atlas and Scope Lenses"
          >
            <IconBranches size={15} />
            {(domainFilter || phaseFilter) && <span className="hud-pip" />}
            <span className="hud-tip">
              <span>Branches Atlas &amp; Scope Lenses</span>
              <kbd>B</kbd>
            </span>
          </button>
          <button
            className={"hud-btn hud-svg-count-btn pulse-beacon-btn tip-wrap tip-right" + (pulseOpen ? " on" : "")}
            onClick={() => {
              const nextZ = ++zCounterRef.current;
              setPulsePos((p) => ({
                x: Math.max(80, Math.min(p.x, window.innerWidth - 390)),
                y: p.y,
                z: nextZ,
              }));
              setPulseOpen((v) => !v);
            }}
            aria-label={`Pulse and Pins (${pins.length})`}
          >
            <IconPulse size={15} />
            <span className="mono-sm">{pins.length}</span>
            <span className="hud-tip">
              <span>Pulse · Pins &amp; Board Health ({pins.length})</span>
              <kbd>P</kbd>
            </span>
          </button>
          <button
            className={"hud-btn hud-svg-btn tip-wrap tip-right" + (viewMode === "table" ? " on" : "")}
            onClick={() => setViewMode((m) => (m === "map" ? "table" : "map"))}
            aria-label={viewMode === "map" ? "Switch to Table view" : "Switch to Map view"}
          >
            {viewMode === "map" ? <IconTable size={15} /> : <IconMap size={15} />}
            <span className="hud-tip">
              <span>{viewMode === "map" ? "Table View" : "DAG Map View"}</span>
              <kbd>M</kbd>
            </span>
          </button>
        </div>
      </div>

      {/* Ephemeral Active Scope Tags (ONLY shown when a secondary filter is active — zero duplicate Trees/Project chips!) */}
      {(statusFilter || domainFilter || phaseFilter || isolatedBranchRootId) && (
        <div className="active-filters-strip">
          {statusFilter && (
            <button className="chip on" onClick={() => setStatusFilter("")}>
              <StatusMark status={statusFilter} size={11} /> {statusFilter} ×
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
      )}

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
          onClear={() => exitFocus(true)}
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
            onClick={() => exitFocus(false)}
            aria-label="Clear selected edge"
          >
            ×
          </button>
        </div>
      )}

      {/* Table-only project filter strip (Map mode uses the unified X-synced Territory Horizon Rail!) */}
      {viewMode === "table" && (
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
          </div>
        </div>
      )}

      {isDemo && !loading && (
        <div className="demo-note" role="status">
          <span>
            <b>Demo board.</b> These tasks are invented.
          </span>
          <button className="demo-open" onClick={() => void pickBoard()}>
            Open your board…
          </button>
        </div>
      )}

      {starting && !info && (
        <div className="start-note" role={starting.reason ? "alert" : "status"}>
          <b>{starting.reason ? "The board could not be opened" : "Opening the board…"}</b>
          <code>{starting.path}</code>
          {starting.reason ? (
            <span>{starting.reason}</span>
          ) : (
            <span>If macOS asks for access to the folder, allow it: the board is only read.</span>
          )}
          {starting.reason && <span>The app tries again every {RETRY_MS / 1000} seconds.</span>}
          <div className="start-actions">
            <button className="demo-open" onClick={() => void pickBoard()}>
              Open another board…
            </button>
            {starting.reason && (
              <button className="start-demo" onClick={() => void loadDemo()}>
                Look at the demo
              </button>
            )}
          </div>
        </div>
      )}

      {/* Subtle status pill ONLY when loading or error occurs */}
      {(loading || error) && !(starting && !info) && (
        <div className="hud-status-pill">{loading ? "Loading board…" : error}</div>
      )}

      {/* Quiet Bottom-Right Canvas Gestures & Hotkey Cheatsheet Button (?) */}
      <div className="help-dock">
        {helpOpen && (
          <div className="help-popover" role="dialog" aria-label="Canvas gestures and shortcuts">
            <div className="help-pop-head">
              <span>Canvas &amp; Shortcuts</span>
              <button className="hud-x" onClick={() => setHelpOpen(false)} aria-label="Close help">
                ×
              </button>
            </div>
            <div className="help-grid">
              <span>Focus Bloom tree</span><kbd>1× click</kbd>
              <span>Open task window</span><kbd>2× click</kbd>
              <span>Time slice (all / project)</span><kbd>Click ruler / spine</kbd>
              <span>Expand / fold single gap</span><kbd>Click 〰 seam</kbd>
              <span>Filter / focus project</span><kbd>1× / 2× Horizon</kbd>
              <div className="help-div" />
              <span>Open board (or drop the file)</span><kbd>⌘O</kbd>
              <span>Home overview reset</span><kbd>0</kbd>
              <span>Zoom overview / mid / detail</span><kbd>1 · 2 · 3</kbd>
              <span>Fold / unfold all gaps</span><kbd>G</kbd>
              <span>Invert time direction</span><kbd>T</kbd>
              <span>Edges / Trees only / Order view</span><kbd>E · V · O</kbd>
              <span>Branches / Pulse / Table</span><kbd>B · P · M</kbd>
              <span>Locate active agent</span><kbd>A</kbd>
              <span>Search</span><kbd>⌘K · /</kbd>
              <span>Step back / Close</span><kbd>Esc</kbd>
            </div>
          </div>
        )}
        <button
          className={"help-btn tip-wrap tip-top tip-right" + (helpOpen ? " on" : "")}
          onClick={() => setHelpOpen((v) => !v)}
          aria-label="Canvas gestures and shortcuts"
        >
          <IconHelp size={14} />
          <span className="hud-tip">
            <span>Canvas Gestures &amp; Shortcuts</span>
            <kbd>?</kbd>
          </span>
        </button>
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
