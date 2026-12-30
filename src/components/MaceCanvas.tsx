import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createLabelHysteresisState,
  runLabelChampionship,
  type LabelCandidate,
} from "../engine/labelChampionship";
import {
  collectBranchIds,
  computeEdgeLineage,
  computeFocusBloomTargets,
  computeLineage,
  tierOf,
  type BranchSummary,
  type FocusBloomResult,
  type LayoutNode,
  type MaceLayout,
  type SelectedEdge,
  type ZoomTier,
} from "../engine/maceLayout";
import {
  buildVascularPath,
  sampleVascularPath,
  type VascularPathGeometry,
} from "../engine/spectral";
import {
  computeFocusOrderTargets,
  settleOrder,
  stepsOf,
  titleInView,
  viewProjectOf,
  type FocusOrderResult,
  type OrderEdge,
} from "../engine/focusOrder";
import {
  anchorFocusBloomToCanopy,
  computeCanopyBloomShiftX,
  sameFocusComposition,
  stabilizeFocusBloom,
} from "../engine/focusStability";
import {
  buildRulerTicks,
  formatDateTime,
  formatDuration,
  formatGapLabel,
  formatShortDate,
  HOUR_MS,
} from "../engine/time";
import { anchorOf, carryOver, sameMap, settleBloom } from "../engine/liveMap";
import { placeNames } from "../engine/nameRail";
import { territoryBands } from "../engine/scaleGroups";
import {
  buildCanopyPlan,
  canopyEase,
  makeMaceEdgeBezier,
  type CanopyPlan,
} from "../engine/canopyUnfold";
import { colorOf, haloOf, isGoingOn, metaOf, priorityMeta } from "../status";
import { drawArrow, drawContour, drawMark, kindOf, kindWords, markLayers, markRadius, nodeLight, PIN_TIP, pointBefore, roomAround, searchIsOpen, wearsPin } from "../engine/nodeMark";
import { peopleOf } from "../engine/people";
import { pressMemory } from "../engine/pressMemory";
import {
  buildHitIndex,
  HIT_LAYER,
  queryNodeHit,
  RECT_PRIORITY,
  resolvePressTarget,
  type HitIndex,
  type NodeHit,
} from "../engine/hitTest";
import StatusMark from "./StatusMark";
import type { Edge } from "../types";
import { IconChevronLeft, IconChevronRight } from "./Icons";

import {
  computeFocusCamera,
  computeFramedCamera,
  MAX_YSTRETCH,
  MAX_ZOOM,
  MIN_YSTRETCH,
  MIN_ZOOM,
  RULER_W,
  stepCameraGlide,
  stepWheelZoom,
  worldToScreenX,
  worldToScreenY,
  Y_ZOOM_EXP,
  yScaleOf,
  type Camera,
} from "../engine/cameraGlide";
export { MAX_ZOOM, MIN_ZOOM, RULER_W, Y_ZOOM_EXP, yScaleOf, type Camera };

type Props = {
  layout: MaceLayout;
  /** Changes when the user changes the view; a live re-read of the board leaves it as it is. */
  viewKey: string;
  selectedId: string | null;
  selectedEdge: SelectedEdge | null;
  searchMatches: Set<string> | null;
  visibleProjects: Set<string> | null;
  openedProject?: string | null;
  statusFilter: string;
  domainFilter: string;
  phaseFilter: string;
  treesOnly: boolean;
  isolatedBranchRootId: string | null;
  showEdges: boolean;
  orderView: boolean;
  /** Another view lies over the map: it stays as it is, but is not drawn. */
  covered?: boolean;
  /** Show the place of a project, or of its tasks in a stretch of time, choosing none of them. */
  areaRequest?: AreaRequest | null;
  /** Where the map stands sideways, for the view that lies over it. */
  sideways?: MutableRefObject<Sideways>;
  unfoldedIds: Set<string>;
  foldedIds: Set<string>;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (edge: SelectedEdge | null) => void;
  onToggleMatryoshka: (id: string) => void;
  onOpenWindow: (id: string) => void;
  onSelectBranch?: (rootId: string) => void;
  onCameraChange?: (tier: ZoomTier, zoom: number, effectivePxPerDay: number) => void;
  onToggleGap?: (gapKey: string) => void;
  onFoldAllGaps?: () => void;
  hasExpandedGaps?: boolean;
  onToggleProject?: (project: string) => void;
  onToggleOpenedProject?: (project: string | null) => void;
  onClearProjects?: () => void;
  playheadMs?: number | null;
  playheadProject?: string | null;
  playheadWindowHours?: number;
  onSetPlayheadMs?: (ms: number | null, project?: string | null) => void;
  focusRequest?: { id: string; seq: number } | null;
  resetSeq?: number;
  exitFocusSeq?: number;
  zoomRequest?: { zoom: number; seq: number } | null;
  fitLineageSeq?: number;
  fitBranchReq?: { rootId: string; seq: number } | null;
};

type CanopyHit = {
  rootId: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

type EdgeHit = {
  sel: SelectedEdge;
  pts: [number, number][];
};

type SpineHit = {
  project: string;
  sx: number;
  y0: number;
  y1: number;
  x0: number;
  x1: number;
};

type GapHit = {
  key: string;
  gapMs: number;
  expanded: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  yMid: number;
};

/** `from`, `to`: the stretch of time; without them the whole project is shown. */
export type AreaRequest = { project: string; ids: string[]; from?: number; to?: number; seq: number };
export type Sideways = { x: number; zoom: number; pan: (px: number) => void; onChange: (() => void) | null };
/** How long the frame around the place stays after the camera has come */
const AREA_MARK_MS = 5200;

/**
 * Leonardo / Fibonacci tapered botanical trunk curve:
 * Renders a smooth cubic Bezier ribbon tapering from `wStart` (parent/root) to `wEnd` (child/twig).
 */
function drawTaperedBezier(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x1: number,
  y1: number,
  wStart: number,
  wEnd: number,
  fillStyle: string,
  steps = 11,
) {
  const leftPts: [number, number][] = [];
  const rightPts: [number, number][] = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const px =
      mt * mt * mt * x0 + 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t * x1;
    const py =
      mt * mt * mt * y0 + 3 * mt * mt * t * cy1 + 3 * mt * t * t * cy2 + t * t * t * y1;

    // Analytical derivative for crisp perpendicular normals
    let dx =
      3 * mt * mt * (cx1 - x0) + 6 * mt * t * (cx2 - cx1) + 3 * t * t * (x1 - cx2);
    let dy =
      3 * mt * mt * (cy1 - y0) + 6 * mt * t * (cy2 - cy1) + 3 * t * t * (y1 - cy2);
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) {
      dx = x1 - x0;
      dy = y1 - y0;
    }
    const nLen = Math.hypot(dx, dy) || 1;
    const nx = -dy / nLen;
    const ny = dx / nLen;
    // Slight Fibonacci curve in tapering so base flares organically into slender twigs
    const taper = Math.pow(1 - t, 0.85);
    const halfW = (wEnd + (wStart - wEnd) * taper) * 0.5;
    leftPts.push([px + nx * halfW, py + ny * halfW]);
    rightPts.push([px - nx * halfW, py - ny * halfW]);
  }

  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  ctx.moveTo(leftPts[0][0], leftPts[0][1]);
  for (let i = 1; i <= steps; i++) ctx.lineTo(leftPts[i][0], leftPts[i][1]);
  for (let i = steps; i >= 0; i--) ctx.lineTo(rightPts[i][0], rightPts[i][1]);
  ctx.closePath();
  ctx.fill();
}

/**
 * Stroke a flowing organic braided Bezier path (shared by Pass 4 folded hubs).
 */
function strokeVascularPath(ctx: CanvasRenderingContext2D, geom: VascularPathGeometry) {
  ctx.beginPath();
  ctx.moveTo(geom.x0, geom.y0);
  ctx.bezierCurveTo(geom.c1x, geom.c1y, geom.c2x, geom.c2y, geom.x1, geom.y1);
  ctx.stroke();
}

/**
 * Sample a CountryRegion's real winding weighted centerline cx(y) from its data-driven profile
 * (used gently for cross-project / hovered task_edges — never draws a fake decorative trunk!).
 */
function sampleProjectSpineX(
  profile: { y: number; cx: number }[],
  worldY: number,
  fallbackX: number,
): number {
  const n = profile.length;
  if (n === 0) return fallbackX;
  if (n === 1) return profile[0].cx;
  const y0 = profile[0].y;
  const yLast = profile[n - 1].y;
  const span = yLast - y0;
  if (Math.abs(span) < 1e-4) return profile[0].cx;
  const t = Math.max(0, Math.min(1, (worldY - y0) / span));
  const f = t * (n - 1);
  const i0 = Math.min(n - 2, Math.floor(f));
  const frac = f - i0;
  return profile[i0].cx + (profile[i0 + 1].cx - profile[i0].cx) * frac;
}

/** Ring of a task with children: one quiet tone, so that a waiting parent is not taken for work under way. */
const HUB_RING = "rgba(176, 180, 190, 0.42)";

function clipLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(1, maxChars - 1)) + "…";
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function sampleCubic(
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x1: number,
  y1: number,
  steps = 6,
): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * x0 + 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t * x1;
    const y =
      mt * mt * mt * y0 + 3 * mt * mt * t * cy1 + 3 * mt * t * t * cy2 + t * t * t * y1;
    pts.push([x, y]);
  }
  return pts;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

// Edge texture grammar: communicate relation kind via LINE TEXTURE & DASH GEOMETRY,
// keeping neutral monochrome alabaster/silver (except muted terracotta for regression_of).
function edgeStyle(predicate: string): { rgb: string; dash: number[]; width: number } {
  switch (predicate) {
    case "regression_of":
      return { rgb: "200, 116, 120", dash: [6, 2, 2, 2], width: 1.2 };
    case "depends_on":
      return { rgb: "224, 226, 232", dash: [2, 3], width: 1.1 };
    case "next_after":
      return { rgb: "212, 214, 222", dash: [1.5, 3], width: 1.05 };
    case "supersedes":
    case "duplicate_of":
      return { rgb: "224, 226, 234", dash: [5, 4], width: 1.0 };
    default:
      // related_to: refined long-dash lateral arc for clear X-direction legibility
      return { rgb: "194, 198, 206", dash: [9, 5], width: 0.95 };
  }
}

function edgeEquals(a: SelectedEdge | null, b: SelectedEdge | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "parent" && b.kind === "parent") {
    return a.parentId === b.parentId && a.childId === b.childId;
  }
  if (a.kind === "edge" && b.kind === "edge") {
    return (
      a.edge.source_id === b.edge.source_id &&
      a.edge.target_id === b.edge.target_id &&
      a.edge.predicate === b.edge.predicate
    );
  }
  return false;
}

function fitCameraToLayout(layout: MaceLayout, w: number, h: number): Camera {
  const { minX, maxX, minY, maxY } = layout.bounds;
  const spanX = Math.max(240, maxX - minX);
  const spanY = Math.max(240, maxY - minY);
  const usableW = Math.max(300, w - RULER_W - 110);
  const usableH = Math.max(260, h - 140);
  const zx = usableW / spanX;
  const zoom = Math.max(MIN_ZOOM, Math.min(0.95, zx));
  const yZoomTerm = Math.pow(zoom, Y_ZOOM_EXP);
  const naturalYStretch = Math.max(MIN_YSTRETCH, Math.min(3.2, usableH / (spanY * yZoomTerm)));
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    zoom,
    yStretch: naturalYStretch,
  };
}

export default function MaceCanvas({
  layout,
  viewKey,
  selectedId,
  selectedEdge,
  searchMatches,
  visibleProjects,
  openedProject = null,
  statusFilter,
  domainFilter,
  phaseFilter,
  treesOnly,
  isolatedBranchRootId,
  showEdges,
  orderView,
  covered = false,
  areaRequest,
  sideways,
  unfoldedIds,
  foldedIds,
  onSelectNode,
  onSelectEdge,
  onToggleMatryoshka,
  onOpenWindow,
  onSelectBranch,
  onCameraChange,
  onToggleGap,
  onFoldAllGaps,
  hasExpandedGaps = false,
  onToggleProject,
  onToggleOpenedProject,
  onClearProjects,
  playheadMs = null,
  playheadProject = null,
  playheadWindowHours = 24,
  onSetPlayheadMs,
  focusRequest,
  resetSeq,
  exitFocusSeq,
  zoomRequest,
  fitLineageSeq,
  fitBranchReq,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 1200, h: 760 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const hoverIdRef = useRef<string | null>(null);
  const updateHoverId = useCallback((id: string | null) => {
    hoverIdRef.current = id;
    setHoverId((prev) => (prev === id ? prev : id));
  }, []);
  const [hoverEdge, setHoverEdge] = useState<SelectedEdge | null>(null);
  const [hoverBranchId, setHoverBranchId] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [cursorStyle, setCursorStyle] = useState<string>("grab");

  const camRef = useRef<Camera>({ x: 500, y: 400, zoom: 0.4, yStretch: 1 });
  const targetCamRef = useRef<Camera | null>(null);
  const initializedRef = useRef(false);
  const prevResetSeqRef = useRef(resetSeq ?? 0);
  const prevExitFocusSeqRef = useRef(exitFocusSeq ?? 0);
  const rafRef = useRef<number>(0);

  // Measure container
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        setSize({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Initial fit-to-layout (or explicit overview reset when resetSeq actually increments)
  useEffect(() => {
    if (size.w < 50 || size.h < 50) return;
    const seq = resetSeq ?? 0;
    if (!initializedRef.current) {
      camRef.current = fitCameraToLayout(layout, size.w, size.h);
      initializedRef.current = true;
      prevResetSeqRef.current = seq;
    } else if (seq !== prevResetSeqRef.current) {
      prevResetSeqRef.current = seq;
      targetCamRef.current = fitCameraToLayout(layout, size.w, size.h);
    }
  }, [layout, size.w, size.h, resetSeq]);

  // Explicit focus exit (Breadcrumb ×, Edge ×, Esc): glide smoothly back to overview while
  // preserving `openedProject` intact so expanded -> expanded and collapsed -> collapsed
  // restore faithfully in both Temporal and Order views.
  useEffect(() => {
    const seq = exitFocusSeq ?? 0;
    if (seq === prevExitFocusSeqRef.current) return;
    prevExitFocusSeqRef.current = seq;
    if (size.w >= 50 && size.h >= 50) {
      targetCamRef.current = fitCameraToLayout(layout, size.w, size.h);
    }
  }, [exitFocusSeq, layout, size.w, size.h]);

  // Refit when Y-direction flips or X-grouping mode changes
  const prevDirRef = useRef(layout.timeScale.direction);
  const prevGroupRef = useRef(layout.groupBy);
  useEffect(() => {
    if (
      prevDirRef.current !== layout.timeScale.direction ||
      prevGroupRef.current !== layout.groupBy
    ) {
      prevDirRef.current = layout.timeScale.direction;
      prevGroupRef.current = layout.groupBy;
      targetCamRef.current = fitCameraToLayout(layout, size.w, size.h);
    }
  }, [layout, size.w, size.h]);

  // Smooth zoom from HUD Zoom Slider
  useEffect(() => {
    if (!zoomRequest) return;
    const cur = camRef.current;
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoomRequest.zoom));
    targetCamRef.current = { ...cur, zoom: z };
  }, [zoomRequest]);

  // EXPLICIT CLICK-ONLY lineage (drives X-ray dimming & Focus Bloom — hover NEVER dims the map!)
  const activeEdge = selectedEdge;
  const activeFocusId = selectedEdge ? null : selectedId;
  const lineage = useMemo(() => {
    if (selectedEdge) return computeEdgeLineage(layout, selectedEdge);
    if (selectedId) return computeLineage(layout, selectedId);
    return null;
  }, [layout, selectedEdge, selectedId]);

  // THALAMUS 1.5.x Far-View Canopy animation + live-reread stable plan cache.
  // Declared before Focus Bloom so an already-expanded canopy stays spatially open & dimmed
  // in focus and Focus Bloom anchors cleanly onto the branch's live unfolded canopy X.
  const canopyAnimRef = useRef<{ renderedProject: string | null; rawT: number }>({
    renderedProject: null,
    rawT: 0,
  });
  const canopyCacheRef = useRef<{
    layout: MaceLayout | null;
    viewKey: string;
    wBucket: number;
    hBucket: number;
    plans: Map<string, CanopyPlan>;
    prevByProject: Map<string, CanopyPlan>;
  }>({
    layout: null,
    viewKey: "",
    wBucket: 0,
    hBucket: 0,
    plans: new Map(),
    prevByProject: new Map(),
  });
  const originHitsRef = useRef<{ project: string; sx: number; sy: number }[]>([]);

  const getCanopyPlan = useCallback(
    (project: string): CanopyPlan | null => {
      const cache = canopyCacheRef.current;
      const wBucket = Math.max(640, Math.round(size.w / 32) * 32);
      const hBucket = Math.max(480, Math.round(size.h / 32) * 32);
      if (cache.layout !== layout || cache.wBucket !== wBucket || cache.hBucket !== hBucket) {
        const carryMemory = Boolean(cache.layout && sameMap(cache.viewKey, viewKey));
        if (carryMemory) {
          for (const [k, p] of cache.plans) cache.prevByProject.set(k, p);
        } else {
          cache.prevByProject.clear();
        }
        cache.plans.clear();
        cache.layout = layout;
        cache.viewKey = viewKey;
        cache.wBucket = wBucket;
        cache.hBucket = hBucket;
      }
      const hit = cache.plans.get(project);
      if (hit) return hit;
      const plan = buildCanopyPlan(layout, project, {
        viewportW: size.w,
        viewportH: size.h,
        previous: cache.prevByProject.get(project) ?? null,
      });
      if (plan) cache.plans.set(project, plan);
      return plan;
    },
    [layout, viewKey, size.w, size.h],
  );

  const activeCanopyPlan = useMemo(
    () =>
      !visibleProjects && !isolatedBranchRootId && openedProject
        ? getCanopyPlan(openedProject)
        : null,
    [visibleProjects, isolatedBranchRootId, openedProject, getCanopyPlan],
  );

  /** Where the group of a picked task unfolds (anchored in open canopy X when active); the camera asks for it on a click. */
  const bloomFor = useCallback(
    (ids: string[], edge: SelectedEdge | null) => {
      const raw = orderView
        ? computeFocusOrderTargets(layout, ids, edge)
        : computeFocusBloomTargets(layout, ids, edge);
      if (!raw || !activeCanopyPlan) return raw;
      const dx = computeCanopyBloomShiftX(layout, ids, edge, activeCanopyPlan);
      return anchorFocusBloomToCanopy(raw, dx, orderView);
    },
    [layout, orderView, activeCanopyPlan],
  );

  // 1-Click Spring Focus Bloom: widens focused tree & pulls distant task_edges relatives to its flanks
  // (order view: height inside the focused group becomes order, see engine/focusOrder.ts).
  // On a live re-read the branch that is already open keeps its places (settleBloom, settleOrder).
  // On same-branch child/sibling selection with unchanged composition, preserve exact coordinates
  // so clicking inside an already-focused branch produces 0.000 px tree and camera jitter.
  // When a project canopy is already expanded, anchor the bloom cleanly to the branch's live canopy X
  // so the background canopy never collapses on focus entry or snaps sideways.
  const bloomRef = useRef<{
    key: string;
    viewKey: string;
    orderView: boolean;
    openedProject: string | null;
    layout: MaceLayout;
    rawBloom: FocusBloomResult;
    bloom: FocusBloomResult;
  } | null>(null);
  const lastBloomUnchangedRef = useRef(false);
  const focusBloom = useMemo(() => {
    const ids = selectedEdge
      ? selectedEdge.kind === "parent"
        ? [selectedEdge.parentId, selectedEdge.childId]
        : [selectedEdge.edge.source_id, selectedEdge.edge.target_id]
      : selectedId
        ? [selectedId]
        : [];
    const canopyKey = activeCanopyPlan ? activeCanopyPlan.project : null;
    const key = JSON.stringify([viewKey, orderView, canopyKey, ids]);
    const last = bloomRef.current;
    const isLiveReread =
      last?.key === key &&
      last.layout !== layout &&
      last.layout.byId.has(ids[0]) &&
      layout.byId.has(ids[0]);
    const isSameViewLayout = Boolean(
      last &&
        last.layout === layout &&
        last.viewKey === viewKey &&
        last.orderView === orderView &&
        last.openedProject === canopyKey,
    );
    const dx = activeCanopyPlan ? computeCanopyBloomShiftX(layout, ids, selectedEdge, activeCanopyPlan) : 0;
    let rawBloom: FocusBloomResult | null = null;
    let bloom: FocusBloomResult | null = null;
    let unchanged = false;
    if (ids.length && orderView) {
      const fresh = computeFocusOrderTargets(layout, ids, selectedEdge);
      if (fresh && isLiveReread) {
        rawBloom = settleOrder(
          { layout: last!.layout, order: last!.rawBloom as FocusOrderResult },
          layout,
          fresh,
          ids[0],
        );
        bloom = anchorFocusBloomToCanopy(rawBloom, dx, true);
      } else if (fresh && isSameViewLayout) {
        const anchored = anchorFocusBloomToCanopy(fresh, dx, true);
        const res = stabilizeFocusBloom(last!.bloom, anchored, true);
        bloom = res.bloom;
        unchanged = res.unchanged;
        rawBloom = unchanged ? last!.rawBloom : fresh;
      } else {
        rawBloom = fresh;
        bloom = anchorFocusBloomToCanopy(fresh, dx, true);
      }
    } else if (ids.length) {
      const fresh = computeFocusBloomTargets(layout, ids, selectedEdge);
      if (fresh && isLiveReread) {
        rawBloom = settleBloom({ layout: last!.layout, bloom: last!.rawBloom }, layout, fresh, ids[0]);
        bloom = anchorFocusBloomToCanopy(rawBloom, dx, false);
      } else if (fresh && isSameViewLayout) {
        const anchored = anchorFocusBloomToCanopy(fresh, dx, false);
        const res = stabilizeFocusBloom(last!.bloom, anchored, false);
        bloom = res.bloom;
        unchanged = res.unchanged;
        rawBloom = unchanged ? last!.rawBloom : fresh;
      } else {
        rawBloom = fresh;
        bloom = anchorFocusBloomToCanopy(fresh, dx, false);
      }
    }
    lastBloomUnchangedRef.current = unchanged;
    bloomRef.current =
      bloom && rawBloom
        ? { key, viewKey, orderView, openedProject: canopyKey, layout, rawBloom, bloom }
        : null;
    return bloom;
  }, [layout, viewKey, orderView, selectedId, selectedEdge, activeCanopyPlan]);
  const orderBloom = orderView ? (focusBloom as FocusOrderResult | null) : null;
  const orderSteps = useMemo(() => (orderBloom ? stepsOf(layout, orderBloom) : null), [layout, orderBloom]);

  // Smooth fly-to a specific node, once per request: a new layout does not repeat the flight.
  // When stepping within the SAME already-framed branch (e.g. Breadcrumb click or ↑/↓/[/]) and
  // the target node is already comfortably inside the viewport, keep the camera rock-steady.
  const flownSeqRef = useRef(0);
  useEffect(() => {
    if (!focusRequest || focusRequest.seq === flownSeqRef.current) return;
    const ln = layout.byId.get(focusRequest.id);
    if (!ln) return;
    flownSeqRef.current = focusRequest.seq;
    const cur = camRef.current;
    const bloomPos = focusBloom?.targets.get(focusRequest.id);
    if (lastBloomUnchangedRef.current && bloomPos) {
      const sx = worldToScreenX(bloomPos.x, cur, size.w);
      const sy = worldToScreenY(bloomPos.y, cur, size.h);
      if (sx >= RULER_W + 32 && sx <= size.w - 32 && sy >= 104 && sy <= size.h - 48) {
        return;
      }
      targetCamRef.current = {
        x: bloomPos.x,
        y: bloomPos.y,
        zoom: Math.max(cur.zoom, 1.35),
        yStretch: cur.yStretch,
      };
      return;
    }
    targetCamRef.current = {
      x: bloomPos?.x ?? (activeCanopyPlan ? activeCanopyPlan.nodeWorldXAt(ln, 1) : ln.x),
      y: bloomPos?.y ?? ln.y,
      zoom: Math.max(cur.zoom, 1.35),
      yStretch: cur.yStretch,
    };
  }, [focusRequest, layout, focusBloom, activeCanopyPlan, size.w, size.h]);

  // Turning the order view on or off with a task in focus frames the group again
  const prevOrderViewRef = useRef(orderView);

  // Title for the map and the preview: the order view drops a tag that only repeats the tree's project
  const titleOf = useCallback(
    (ln: LayoutNode): string =>
      orderView
        ? titleInView(ln.node.title, ln.project, viewProjectOf(layout, ln, selectedId))
        : ln.node.title,
    [layout, orderView, selectedId],
  );

  // Calm Hover state: lightweight direct neighborhood illuminated smoothly without dimming background
  const hoverTargets = useMemo(() => {
    const ids = new Set<string>();
    const edgeKeys = new Set<string>();
    if (hoverId) {
      ids.add(hoverId);
      const ln = layout.byId.get(hoverId);
      if (ln) {
        if (ln.parentId) {
          ids.add(ln.parentId);
          edgeKeys.add(`p:${ln.parentId}|${ln.id}`);
        }
        for (const cid of ln.childrenIds) {
          ids.add(cid);
          edgeKeys.add(`p:${ln.id}|${cid}`);
        }
        for (const e of layout.edgesByNode.get(ln.id) ?? []) {
          const other = e.source_id === ln.id ? e.target_id : e.source_id;
          ids.add(other);
          edgeKeys.add(`e:${e.source_id}|${e.target_id}|${e.predicate}`);
        }
      }
    } else if (hoverEdge) {
      if (hoverEdge.kind === "parent") {
        ids.add(hoverEdge.parentId);
        ids.add(hoverEdge.childId);
        edgeKeys.add(`p:${hoverEdge.parentId}|${hoverEdge.childId}`);
      } else {
        ids.add(hoverEdge.edge.source_id);
        ids.add(hoverEdge.edge.target_id);
        edgeKeys.add(`e:${hoverEdge.edge.source_id}|${hoverEdge.edge.target_id}|${hoverEdge.edge.predicate}`);
      }
    } else if (hoverBranchId) {
      const br = layout.branchByRoot.get(hoverBranchId);
      if (br) {
        for (const mid of br.memberIds) ids.add(mid);
      }
    }
    return { ids, edgeKeys, active: ids.size > 0 };
  }, [layout, hoverId, hoverEdge, hoverBranchId]);

  // Smooth rAF spring positions for Focus Bloom + calm hover glow + smooth focus dim + VETKA Label Championship hysteresis
  const displayPosRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const hoverGlowRef = useRef<{ ids: Set<string>; edgeKeys: Set<string>; alpha: number }>({
    ids: new Set(),
    edgeKeys: new Set(),
    alpha: 0,
  });
  const focusDimRef = useRef<number>(0);
  const bloomStartMsRef = useRef<number>(0);
  const lastFrameMsRef = useRef<number>(0);
  const rulerHoverYRef = useRef<number | null>(null);
  const spineHoverRef = useRef<{
    project: string;
    sx: number;
    sy: number;
    x0: number;
    x1: number;
    ms: number;
  } | null>(null);
  const hysteresisRef = useRef(createLabelHysteresisState());
  const labelStatsRef = useRef({ cap: 8, drawn: 0 });
  const trunkHuggingRef = useRef<number>(0);
  const gapHitsRef = useRef<GapHit[]>([]);
  const hoverGapKeyRef = useRef<string | null>(null);
  const rulerFoldAllHitRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const hoverRulerFoldRef = useRef<boolean>(false);
  const railBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const railEdgeMapRef = useRef<Map<string, "left" | "in" | "right">>(new Map());
  const hoverRailProjectRef = useRef<string | null>(null);

  // When opening a project canopy from a deeply zoomed-in view (or when the project sits off-screen),
  // glide smoothly back to the full overview frame so the living map and folding neighbors stay in sight.
  const prevOpenedProjRef = useRef<string | null>(null);
  useEffect(() => {
    if (openedProject && openedProject !== prevOpenedProjRef.current) {
      const overview = fitCameraToLayout(layout, size.w, size.h);
      const cur = camRef.current;
      const plan = getCanopyPlan(openedProject);
      const [cL, cR] = plan ? plan.corridorAt(1) : [layout.bounds.minX, layout.bounds.maxX];
      const scL = (cL - cur.x) * cur.zoom + (size.w + RULER_W) / 2;
      const scR = (cR - cur.x) * cur.zoom + (size.w + RULER_W) / 2;
      const zoomedIn = cur.zoom > overview.zoom * 1.28;
      const clipped = scL < RULER_W + 4 || scR > size.w - 4;
      if (zoomedIn || clipped) {
        targetCamRef.current = overview;
      }
    }
    prevOpenedProjRef.current = openedProject;
  }, [openedProject, layout, size.w, size.h, getCanopyPlan]);

  // Another view starts from its own places. A live re-read of the same view continues from what
  // is shown: the picked task (or the one in the middle) stays under the eye, changed ones glide.
  const settledRef = useRef<{ layout: MaceLayout; viewKey: string } | null>(null);
  useEffect(() => {
    const last = settledRef.current;
    settledRef.current = { layout, viewKey };
    if (last?.layout === layout) return;
    const pickedId = selectedEdge
      ? selectedEdge.kind === "parent"
        ? selectedEdge.parentId
        : selectedEdge.edge.source_id
      : selectedId;
    if (last && last.viewKey === viewKey) {
      const cam = camRef.current;
      const shift = carryOver(
        last.layout,
        layout,
        displayPosRef.current,
        anchorOf(last.layout, layout, pickedId, cam),
      );
      if (shift.x || shift.y) {
        camRef.current = { ...cam, x: cam.x + shift.x, y: cam.y + shift.y };
        const target = targetCamRef.current;
        if (target) targetCamRef.current = { ...target, x: target.x + shift.x, y: target.y + shift.y };
      }
      return;
    }
    // Same board, grouping and direction (a time fold or one branch opened or closed): the map is laid
    // out anew and may be narrower or wider, so the camera goes along with the task under the eye.
    if (last && sameMap(last.viewKey, viewKey)) {
      const cam = camRef.current;
      const shift = carryOver(last.layout, layout, new Map(), anchorOf(last.layout, layout, pickedId, cam));
      camRef.current = { ...cam, x: cam.x + shift.x, y: cam.y + shift.y };
    }
    displayPosRef.current.clear();
    hysteresisRef.current = createLabelHysteresisState();
  }, [layout, viewKey, selectedId, selectedEdge]);

  // Record lead-in start timestamp ONLY when a genuinely new Focus Bloom activates (different
  // branch, Order/Temporal switch, or expanded membership). Clicking a child/sibling inside the
  // same unchanged focused branch keeps `bloomStartMsRef` and `displayPosRef` untouched (0 jitter).
  const prevBloomStateRef = useRef<{ viewOrderKey: string; bloom: FocusBloomResult } | null>(null);
  useEffect(() => {
    const viewOrderKey = `${viewKey}|${orderView ? "1" : "0"}`;
    const prev = prevBloomStateRef.current;
    const isUnchangedFocus = Boolean(
      focusBloom &&
        prev &&
        prev.viewOrderKey === viewOrderKey &&
        sameFocusComposition(prev.bloom, focusBloom, orderView),
    );
    if (focusBloom && !isUnchangedFocus) {
      const cAnim = canopyAnimRef.current;
      const fromOpenCanopy = Boolean(cAnim.renderedProject && cAnim.rawT > 0.01);
      if (fromOpenCanopy) {
        const plan = getCanopyPlan(cAnim.renderedProject!);
        if (plan) {
          const tNow = canopyEase(cAnim.rawT);
          const disp = displayPosRef.current;
          for (const id of focusBloom.targets.keys()) {
            if (disp.has(id)) continue;
            const ln = layout.byId.get(id);
            if (!ln) continue;
            disp.set(id, { x: plan.nodeWorldXAt(ln, tNow), y: ln.y });
          }
        }
        // Skip the 220ms lead-in pause: morph directly out of the already-unfolded canopy pose.
        bloomStartMsRef.current = performance.now() - 250;
      } else {
        bloomStartMsRef.current = performance.now();
      }
    }
    prevBloomStateRef.current = focusBloom ? { viewOrderKey, bloom: focusBloom } : null;
  }, [focusBloom, viewKey, orderView, layout, getCanopyPlan]);

  // Update retained hover glow targets whenever hover changes (retains last target during smooth fade-out)
  useEffect(() => {
    if (hoverTargets.active) {
      hoverGlowRef.current.ids = hoverTargets.ids;
      hoverGlowRef.current.edgeKeys = hoverTargets.edgeKeys;
    }
  }, [hoverTargets]);

  // Isolated branch node set (tree members + 1-hop task_edges neighbors)
  const isolatedSet = useMemo(() => {
    if (!isolatedBranchRootId) return null;
    return collectBranchIds(layout, isolatedBranchRootId, true);
  }, [layout, isolatedBranchRootId]);

  // Helper to frame a bounding box smoothly inside the asymmetric safe viewport box
  // (clears Top HUD, Breadcrumb Rail, Canopy Header, left Time Ruler, and bottom Horizon Rail)
  const frameBounds = useCallback(
    (
      b: { minX: number; maxX: number; minY: number; maxY: number },
      minZoom = MIN_ZOOM,
      maxZoom = 1.05,
    ) => {
      targetCamRef.current = computeFramedCamera(b, size.w, size.h, minZoom, maxZoom, 3.8);
    },
    [size.w, size.h],
  );

  // Adaptive focus framing for a clicked/focused branch bloom (readable Streets scale on small
  // 1..5 node branches without card collisions, exact 1.5.1 framing on medium/large branches >= 9).
  const frameBloom = useCallback(
    (bloom: FocusBloomResult, minZoom = 0.36, baseLargeMaxZoom = 0.96) => {
      targetCamRef.current = computeFocusCamera(
        bloom.bloomBounds,
        [...bloom.targets.values()],
        size.w,
        size.h,
        minZoom,
        baseLargeMaxZoom,
      );
    },
    [size.w, size.h],
  );

  // Helper to frame a set of node IDs into the viewport smoothly using sublinear Y-zoom
  const frameIds = useCallback(
    (ids: Iterable<string>, maxZoom = 1.55) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const id of ids) {
        const bloomP = focusBloom?.targets.get(id);
        const ln = layout.byId.get(id);
        const px = bloomP?.x ?? (ln ? (activeCanopyPlan ? activeCanopyPlan.nodeWorldXAt(ln, 1) : ln.x) : undefined);
        const py = bloomP?.y ?? ln?.y;
        if (px === undefined || py === undefined) continue;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      if (!Number.isFinite(minX)) return;
      frameBounds({ minX, maxX, minY, maxY }, MIN_ZOOM, maxZoom);
    },
    [layout, focusBloom, activeCanopyPlan, frameBounds],
  );

  // When Focus Gap-Fold activates (fitLineageSeq increments), frame the bloomed/highlighted lineage
  const prevFitLineageSeqRef = useRef(fitLineageSeq ?? 0);
  useEffect(() => {
    const seq = fitLineageSeq ?? 0;
    if (seq === prevFitLineageSeqRef.current) return;
    prevFitLineageSeqRef.current = seq;
    if (focusBloom) {
      frameBloom(focusBloom, 0.45, 1.48);
    } else if (lineage && lineage.allHighlighted.size > 0) {
      frameIds(lineage.allHighlighted, 1.45);
    }
  }, [fitLineageSeq, focusBloom, lineage, frameBloom, frameIds]);

  useEffect(() => {
    if (prevOrderViewRef.current === orderView) return;
    prevOrderViewRef.current = orderView;
    if (focusBloom) frameBloom(focusBloom, 0.36, 0.96);
  }, [orderView, focusBloom, frameBloom]);

  // When a branch is flown to or isolated (fitBranchReq.seq increments), frame the bloomed CORE branch cleanly
  const prevFitBranchSeqRef = useRef(fitBranchReq?.seq ?? 0);
  useEffect(() => {
    const seq = fitBranchReq?.seq ?? 0;
    if (!fitBranchReq || seq === prevFitBranchSeqRef.current) return;
    prevFitBranchSeqRef.current = seq;
    if (focusBloom) {
      frameBloom(focusBloom, 0.52, 1.5);
    } else {
      const ids = collectBranchIds(layout, fitBranchReq.rootId, false);
      if (ids.size > 0) frameIds(ids, 1.48);
    }
  }, [fitBranchReq, layout, focusBloom, frameBloom, frameIds]);

  const hasScopeLens = Boolean(domainFilter || phaseFilter);

  const matchesScopeLens = useCallback(
    (ln: LayoutNode): boolean => {
      if (domainFilter && (ln.node.domain ?? "").trim().toLowerCase() !== domainFilter) return false;
      if (phaseFilter && (ln.node.phase_type ?? "").trim().toLowerCase() !== phaseFilter) return false;
      return true;
    },
    [domainFilter, phaseFilter],
  );

  // Filter predicate (uses active groupKey so chips work in Project, Role, and Pins modes!)
  const isNodeFilteredIn = useCallback(
    (ln: LayoutNode): boolean => {
      if (isolatedSet && !isolatedSet.has(ln.id)) return false;
      if (!isolatedSet && visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(ln.groupKey)) {
        return false;
      }
      if (statusFilter && ln.node.status !== statusFilter) return false;
      if (
        treesOnly &&
        !isolatedSet &&
        ln.parentId === null &&
        ln.subtreeSize === 1 &&
        ln.edgeCount === 0 &&
        !ln.isActiveAgent &&
        !ln.capsuleIsFuture &&
        !(searchMatches?.has(ln.id)) &&
        ln.id !== selectedId &&
        !(focusBloom?.targets.has(ln.id))
      ) {
        return false;
      }
      return true;
    },
    [isolatedSet, visibleProjects, statusFilter, treesOnly, searchMatches, selectedId, focusBloom],
  );

  // World <-> screen converters (Sublinear Y-Zoom keeps vertical time span legible while zooming X!)
  const toScreenX = (wx: number, cam: Camera, w: number) =>
    (wx - cam.x) * cam.zoom + (w + RULER_W) / 2;
  const toScreenY = (wy: number, cam: Camera, h: number) =>
    (wy - cam.y) * yScaleOf(cam) + h / 2;
  const toWorldY = (sy: number, cam: Camera, h: number) =>
    (sy - h / 2) / yScaleOf(cam) + cam.y;

  // Visibility resolver across zoom tiers, Focus Bloom, Opened Project Canopy & Matryoshka state
  const buildVisibility = useCallback(
    (cam: Camera, canopyProject: string | null = null, canopyT = 0) => {
      const tier = tierOf(cam.zoom);
      const visible = new Set<string>();
      const foldedHubs = new Set<string>();
      const canopyOpen = Boolean(canopyProject && canopyT > 0.02);

      for (const ln of layout.nodes) {
        if (!isNodeFilteredIn(ln)) continue;

        // When a branch is isolated or bloomed on 1-click, unfold every member cleanly
        if (isolatedSet?.has(ln.id) || focusBloom?.targets.has(ln.id)) {
          visible.add(ln.id);
          continue;
        }

        const inLineage = lineage?.allHighlighted.has(ln.id) ?? false;
        const isSearchHit = searchMatches?.has(ln.id) ?? false;
        const parentUnfolded = ln.parentId ? unfoldedIds.has(ln.parentId) : false;

        let hiddenByFold = false;
        let curP = ln.parentId;
        while (curP) {
          if (foldedIds.has(curP) && !unfoldedIds.has(curP)) {
            hiddenByFold = true;
            break;
          }
          curP = layout.byId.get(curP)?.parentId ?? null;
        }
        if (hiddenByFold && !inLineage && !isSearchHit) continue;

        // When a project canopy unfolds in far view, reveal its real parent->child hierarchy directly
        // instead of collapsing hubs behind +N fan badges.
        if (canopyOpen && ln.groupKey === canopyProject) {
          visible.add(ln.id);
          continue;
        }

        if (inLineage || isSearchHit || parentUnfolded || ln.isActiveAgent || ln.capsuleIsFuture) {
          visible.add(ln.id);
          continue;
        }

        if (tier === "countries") {
          if (
            (ln.depth === 0 && (ln.directChildrenCount > 0 || ln.node.has_pin || ln.isMajor || ln.edgeCount > 0)) ||
            (ln.isHub && ln.subtreeSize >= 5)
          ) {
            visible.add(ln.id);
            if (ln.isHub && !unfoldedIds.has(ln.id)) foldedHubs.add(ln.id);
          }
        } else if (tier === "cities") {
          if (ln.depth === 0 || ln.isHub || ln.isMajor || ln.edgeCount > 0) {
            visible.add(ln.id);
            if (ln.isHub && !unfoldedIds.has(ln.id)) foldedHubs.add(ln.id);
          }
        } else {
          visible.add(ln.id);
          if (ln.isHub && foldedIds.has(ln.id) && !unfoldedIds.has(ln.id)) {
            foldedHubs.add(ln.id);
          }
        }
      }
      return { tier, visible, foldedHubs };
    },
    [layout, isNodeFilteredIn, isolatedSet, focusBloom, lineage, searchMatches, unfoldedIds, foldedIds],
  );

  // Helper to smoothly frame or glide to a project territory from the Horizon Rail (2× click or off-screen arrow click)
  // The animation loop sleeps when nothing moves: a glide asked for by a name wakes it
  const [glideSeq, setGlideSeq] = useState(0);
  const frameCountry = useCallback(
    (project: string, preserveZoom = false) => {
      const reg = layout.countryByProject.get(project);
      if (!reg) return;
      setGlideSeq((n) => n + 1);
      if (preserveZoom) {
        const cur = camRef.current;
        targetCamRef.current = {
          ...cur,
          x: reg.trunkX,
          y: (reg.yMin + reg.yMax) * 0.5,
        };
      } else {
        frameBounds(
          { minX: reg.x0, maxX: reg.x1, minY: reg.yMin, maxY: reg.yMax },
          0.34,
          0.92,
        );
      }
    },
    [layout, frameBounds],
  );

  // The place of a group: the strip of its project between its two dates, framed for a few seconds
  const areaSeqRef = useRef(areaRequest?.seq ?? 0);
  const areaMarkRef = useRef<{ x0: number; x1: number; from: number; to: number; at: number } | null>(null);
  useEffect(() => {
    if (!areaRequest || areaRequest.seq === areaSeqRef.current) return;
    areaSeqRef.current = areaRequest.seq;
    areaMarkRef.current = null;
    const { project, ids, from, to } = areaRequest;
    const band = territoryBands(layout.countries, visibleProjects).find((b) => b.country.project === project);
    if (!band) return;
    const whole = from === undefined || to === undefined;
    const xs = ids.map((id) => layout.byId.get(id)?.x).filter((x): x is number => x !== undefined);
    const minX = whole || !xs.length ? band.country.x0 : Math.min(...xs);
    const maxX = whole || !xs.length ? band.country.x1 : Math.max(...xs);
    const y0 = whole ? band.country.yMin : layout.timeScale.timeToY(from);
    const y1 = whole ? band.country.yMax : layout.timeScale.timeToY(to);
    const spanY = Math.max(40, Math.abs(y1 - y0));
    const usableH = Math.max(200, size.h - 190);
    const fitX = Math.min(0.92, (size.w - RULER_W - 140) / Math.max(320, maxX - minX + 120));
    // A stretch: not below the zoom at which the map draws single tasks. A whole project: all its dates in the window.
    const zoom = whole
      ? Math.max(MIN_ZOOM, Math.min(fitX, Math.pow(usableH / (spanY * MIN_YSTRETCH), 1 / Y_ZOOM_EXP)))
      : Math.max(0.5, fitX);
    const yStretch = usableH / (spanY * Math.pow(zoom, Y_ZOOM_EXP));
    targetCamRef.current = {
      x: (minX + maxX) / 2,
      y: (y0 + y1) / 2,
      zoom,
      yStretch: Math.max(MIN_YSTRETCH, Math.min(whole ? 3.8 : MAX_YSTRETCH, yStretch)),
    };
    if (!whole) areaMarkRef.current = { x0: band.x0, x1: band.x1, from, to, at: performance.now() };
  }, [areaRequest, layout, visibleProjects, size.w, size.h]);

  // Sync the single-line Territory Horizon Rail at 60/120fps via refs (zero React re-renders during pan/zoom!)
  const hasAllResetBtn =
    visibleProjects !== null ||
    openedProject !== null ||
    selectedId !== null ||
    selectedEdge !== null ||
    isolatedBranchRootId !== null;
  const syncHorizonRail = useCallback(
    (cam: Camera, w: number, canopy: { plan: CanopyPlan; t: number } | null = null) => {
      const railW = Math.max(200, w - RULER_W - 64);
      const leftReserve = hasAllResetBtn ? 52 : 0;
      const countries = layout.countries;

      type RailEntry = {
        project: string;
        count: number;
        scx: number;
        btnW: number;
        el: HTMLButtonElement;
      };

      const offLeft: RailEntry[] = [];
      const offRight: RailEntry[] = [];
      const inView: RailEntry[] = [];

      for (const c of countries) {
        const el = railBtnRefs.current.get(c.project);
        if (!el) continue;
        let wx0 = c.x0;
        let wx1 = c.x1;
        let wTrunk = c.trunkX;
        if (canopy && canopy.t > 0) {
          if (c.project === canopy.plan.project) {
            const [cL, cR] = canopy.plan.corridorAt(canopy.t);
            wx0 = cL;
            wx1 = cR;
            wTrunk = canopy.plan.spineXAt(canopy.t);
          } else {
            wx0 = canopy.plan.place1D(c.x0, canopy.t);
            wx1 = canopy.plan.place1D(c.x1, canopy.t);
            wTrunk = canopy.plan.place1D(c.trunkX, canopy.t);
          }
        }
        const sx0 = toScreenX(wx0, cam, w) - RULER_W;
        const sx1 = toScreenX(wx1, cam, w) - RULER_W;
        const scx = toScreenX(wTrunk, cam, w) - RULER_W;
        const edge: "left" | "in" | "right" = sx1 < 14 ? "left" : sx0 > railW - 14 ? "right" : "in";
        // Apply edge attribute BEFORE measuring offsetWidth so ‹ / › chevron width is included!
        if (el.dataset.edge !== edge) el.dataset.edge = edge;
        const btnW = Math.max(48, el.offsetWidth || 84);
        const entry: RailEntry = { project: c.project, count: c.count, scx, btnW, el };
        if (edge === "left") offLeft.push(entry);
        else if (edge === "right") offRight.push(entry);
        else inView.push(entry);
      }

      const put = (e: RailEntry, x: number | undefined) => {
        e.el.style.opacity = x === undefined ? "0" : "";
        e.el.style.pointerEvents = x === undefined ? "none" : "auto";
        if (x !== undefined) e.el.style.transform = `translate3d(${Math.round(x)}px, 0, 0)`;
        // The notch on the name stands exactly under its trunk.
        if (x !== undefined) e.el.style.setProperty("--trunk", `${Math.round(e.scx) - Math.round(x)}px`);
      };

      // Trees on the screen come first: each name covers the tick of its own trunk or is left out.
      const places = placeNames(
        inView.map((e) => ({
          key: e.project,
          count: e.count,
          trunk: e.scx,
          width: e.btnW,
          picked: visibleProjects?.has(e.project) || openedProject === e.project,
        })),
        leftReserve + 4,
        railW - 4,
      );
      let firstX = railW;
      let lastX = leftReserve;
      for (const e of inView) {
        railEdgeMapRef.current.set(e.project, "in");
        const x = places.get(e.project);
        put(e, x);
        if (x === undefined) continue;
        firstX = Math.min(firstX, x);
        lastX = Math.max(lastX, x + e.btnW);
      }

      // Up to 2-3 of the largest projects off the screen take what is left at the ends, with ‹ › arrows.
      const maxEdge = w < 1340 ? 2 : 3;
      const fitEdge = (off: RailEntry[], room: number): Set<string> => {
        const shown = new Set<string>();
        for (const e of [...off].sort((a, b) => b.count - a.count).slice(0, maxEdge)) {
          if (e.btnW + 6 > room) break;
          room -= e.btnW + 6;
          shown.add(e.project);
        }
        return shown;
      };
      const shownLeft = fitEdge(offLeft, firstX - leftReserve);
      let x = leftReserve;
      for (const e of offLeft) {
        railEdgeMapRef.current.set(e.project, "left");
        const shown = shownLeft.has(e.project);
        put(e, shown ? x : undefined);
        if (shown) x += e.btnW + 6;
      }
      const shownRight = fitEdge(offRight, railW - Math.max(lastX, x));
      x = railW;
      for (const e of [...offRight].reverse()) {
        railEdgeMapRef.current.set(e.project, "right");
        const shown = shownRight.has(e.project);
        if (shown) x -= e.btnW;
        put(e, shown ? x : undefined);
        if (shown) x -= 6;
      }
    },
    [layout, visibleProjects, openedProject, hasAllResetBtn],
  );

  // Hit tables rebuilt every frame
  const hitIndexRef = useRef<HitIndex>(buildHitIndex([]));
  const edgeHitsRef = useRef<EdgeHit[]>([]);
  const canopyHitsRef = useRef<CanopyHit[]>([]);
  const spineHitsRef = useRef<SpineHit[]>([]);
  const lastCamReportRef = useRef<string>("");

  const renderFrame = useCallback(() => {
    const canvas = canvasRef.current;
    const cam = camRef.current;
    const { w, h } = size;
    if (sideways) {
      const s = sideways.current;
      const moved = s.x !== cam.x || s.zoom !== cam.zoom;
      s.x = cam.x;
      s.zoom = cam.zoom;
      if (moved) s.onChange?.();
    }
    // Active THALAMUS 1.5.x Far-View Canopy state (stays spatially open & dimmed during focus)
    const animCanopy = canopyAnimRef.current;
    const rawCanopyT = animCanopy.renderedProject ? animCanopy.rawT : 0;
    const canopyEasedT = rawCanopyT > 0.0005 ? canopyEase(rawCanopyT) : 0;
    const canopyPlanObj =
      !visibleProjects && !isolatedBranchRootId && animCanopy.renderedProject && canopyEasedT > 0
        ? getCanopyPlan(animCanopy.renderedProject)
        : null;
    const canopy = canopyPlanObj ? { plan: canopyPlanObj, t: canopyEasedT } : null;

    // Under another view only the row of names lives on: it is the same row in both
    if (covered) syncHorizonRail(cam, w, canopy);
    if (!canvas || covered) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Neutral deep graphite-obsidian radial backdrop (zero blue cast — Itten monochrome restraint)
    const bgGrad = ctx.createRadialGradient(
      (w + RULER_W) * 0.5,
      h * 0.48,
      40,
      (w + RULER_W) * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.8,
    );
    bgGrad.addColorStop(0, "#0b0c0f");
    bgGrad.addColorStop(1, "#050507");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Live spring-interpolated world position helper (exact Y = time always preserved; 0.00 px diff when t = 0)
    const worldPosOf = (ln: LayoutNode): { x: number; y: number } => {
      const bloomPos = displayPosRef.current.get(ln.id);
      if (bloomPos) return bloomPos;
      if (canopy) return { x: canopy.plan.nodeWorldXAt(ln, canopy.t), y: ln.y };
      return { x: ln.x, y: ln.y };
    };

    const effectivePxPerDay = layout.timeScale.basePxPerDay * yScaleOf(cam);
    const { tier, visible, foldedHubs } = buildVisibility(cam, canopy?.plan.project ?? null, canopy?.t ?? 0);

    const camSig = `${tier}:${cam.zoom.toFixed(2)}:${Math.round(effectivePxPerDay)}`;
    if (onCameraChange && camSig !== lastCamReportRef.current) {
      lastCamReportRef.current = camSig;
      onCameraChange(tier, cam.zoom, effectivePxPerDay);
    }

    const wyTop = toWorldY(0, cam, h);
    const wyBot = toWorldY(h, cam, h);
    const ticks = buildRulerTicks(layout.timeScale, effectivePxPerDay, wyTop, wyBot);

    // CRITICAL v0.5: hasFocus is TRUE ONLY on explicit click (selectedId / selectedEdge), NEVER on hover!
    // focusDim smoothly eases 0 -> 1 over ~600ms so clicking never feels like a jarring strobe blackout.
    const hasFocus = Boolean(lineage);
    const focusDim = focusDimRef.current;
    const hasSearch = Boolean(searchMatches && searchMatches.size > 0);
    const hGlow = hoverGlowRef.current;
    const hoverAlpha = hGlow.alpha;
    const focusedProject =
      selectedId
        ? layout.byId.get(selectedId)?.groupKey ?? null
        : selectedEdge
          ? layout.byId.get(
              selectedEdge.kind === "parent" ? selectedEdge.parentId : selectedEdge.edge.source_id,
            )?.groupKey ?? null
          : null;
    const edgeHits: EdgeHit[] = [];

    // 2. Subtle horizontal time gridlines & quiet X territory bands
    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER_W, 0, w - RULER_W, h);
    ctx.clip();

    // 2a. Quiet alternating vertical graphite territory bands & hairline X dividers (zero extra HUD bars!)
    const bands = territoryBands(layout.countries, visibleProjects);
    const visibleCountries = bands.map((b) => b.country);
    for (let i = 0; i < bands.length; i++) {
      const { country: c, x0: rawBandX0, x1: rawBandX1 } = bands[i];
      let bandWorldX0 = rawBandX0;
      let bandWorldX1 = rawBandX1;
      if (canopy) {
        if (c.project === canopy.plan.project) {
          [bandWorldX0, bandWorldX1] = canopy.plan.corridorAt(canopy.t);
        } else {
          bandWorldX0 = canopy.plan.place1D(rawBandX0, canopy.t);
          bandWorldX1 = canopy.plan.place1D(rawBandX1, canopy.t);
        }
      }
      const bx0 = Math.max(RULER_W, toScreenX(bandWorldX0, cam, w));
      const bx1 = Math.min(w, toScreenX(bandWorldX1, cam, w));
      if (bx1 <= bx0) continue;

      const isFocusedProj = hasFocus ? focusedProject === c.project : canopy?.plan.project === c.project;
      const bandFill = hasFocus
        ? isFocusedProj
          ? "rgba(255, 255, 255, 0.022)"
          : "rgba(0, 0, 0, 0.14)"
        : canopy && c.project === canopy.plan.project
          ? "rgba(0, 0, 0, 0)"
          : i % 2 === 0
            ? "rgba(255, 255, 255, 0.017)"
            : "rgba(0, 0, 0, 0)";
      if (bandFill !== "rgba(0, 0, 0, 0)") {
        ctx.fillStyle = bandFill;
        ctx.fillRect(bx0, 0, bx1 - bx0, h);
      }

      // Delicate vertical hairline territory border between adjacent projects
      if (i > 0) {
        const divX = Math.round(toScreenX(bandWorldX0, cam, w)) + 0.5;
        if (divX > RULER_W + 4 && divX < w - 4) {
          ctx.save();
          ctx.strokeStyle = hasFocus
            ? "rgba(210, 212, 218, 0.045)"
            : canopy
              ? `rgba(210, 212, 218, ${0.085 * (1 - 0.35 * canopy.t)})`
              : "rgba(210, 212, 218, 0.085)";
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 6]);
          ctx.beginPath();
          ctx.moveTo(divX, 46);
          ctx.lineTo(divX, h - 38);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }
    }

    // 2a-ii. Concept 3 Optical Aperture Corridor — pure achromatic graphite lift against obsidian #07080b
    const corridorAlpha = canopy ? canopy.t * (1 - focusDim) : 0;
    if (canopy && corridorAlpha > 0.01) {
      const [cLWorld, cRWorld] = canopy.plan.corridorAt(canopy.t);
      const cL = toScreenX(cLWorld, cam, w);
      const cR = toScreenX(cRWorld, cam, w);
      const sY0 = toScreenY(canopy.plan.yMin, cam, h);
      const sY1 = toScreenY(canopy.plan.yMax, cam, h);
      const topBand = Math.max(46, Math.min(sY0, sY1) - 24);
      const botBand = Math.min(h - 38, Math.max(sY0, sY1) + 38);
      const padX = 20;
      if (cR + padX > RULER_W && cL - padX < w && botBand > topBand) {
        ctx.save();
        const hGrad = ctx.createLinearGradient(cL - padX, 0, cR + padX, 0);
        hGrad.addColorStop(0, "rgba(26, 26, 28, 0)");
        hGrad.addColorStop(0.11, `rgba(26, 26, 28, ${(0.40 * corridorAlpha).toFixed(3)})`);
        hGrad.addColorStop(0.5, `rgba(33, 33, 35, ${(0.52 * corridorAlpha).toFixed(3)})`);
        hGrad.addColorStop(0.89, `rgba(26, 26, 28, ${(0.40 * corridorAlpha).toFixed(3)})`);
        hGrad.addColorStop(1, "rgba(26, 26, 28, 0)");
        ctx.fillStyle = hGrad;
        ctx.fillRect(cL - padX, topBand, cR - cL + padX * 2, botBand - topBand);

        // Feather smoothly below project birth date so younger projects never cast an empty dark shaft
        const dirUp = layout.timeScale.direction === "up";
        if (dirUp && botBand < h - 46) {
          const fH = Math.min(64, botBand - topBand);
          const vFade = ctx.createLinearGradient(0, botBand - fH, 0, botBand);
          vFade.addColorStop(0, "rgba(7, 8, 11, 0)");
          vFade.addColorStop(1, "rgba(7, 8, 11, 1)");
          ctx.fillStyle = vFade;
          ctx.fillRect(cL - padX, botBand - fH, cR - cL + padX * 2, fH + 2);
        } else if (!dirUp && topBand > 56) {
          const fH = Math.min(64, botBand - topBand);
          const vFade = ctx.createLinearGradient(0, topBand, 0, topBand + fH);
          vFade.addColorStop(0, "rgba(7, 8, 11, 1)");
          vFade.addColorStop(1, "rgba(7, 8, 11, 0)");
          ctx.fillStyle = vFade;
          ctx.fillRect(cL - padX, topBand - 2, cR - cL + padX * 2, fH + 2);
        }

        // Ultra-subtle neutral achromatic aperture bracket ticks right above the bottom Horizon Rail
        ctx.strokeStyle = `rgba(170, 170, 174, ${(0.26 * corridorAlpha).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (cL >= RULER_W && cL <= w) {
          ctx.moveTo(Math.round(cL) + 0.5, h - 46);
          ctx.lineTo(Math.round(cL) + 0.5, h - 37);
        }
        if (cR >= RULER_W && cR <= w) {
          ctx.moveTo(Math.round(cR) + 0.5, h - 46);
          ctx.lineTo(Math.round(cR) + 0.5, h - 37);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    const localTicks = !orderBloom && focusBloom?.yDecompressed ? focusBloom.localTimeTicks ?? [] : null;
    for (const tk of orderBloom ? [] : localTicks ? [] : ticks) {
      const sy = toScreenY(tk.y, cam, h);
      if (sy < -10 || sy > h + 10) continue;
      ctx.fillStyle = tk.major ? "rgba(210, 212, 218, 0.05)" : "rgba(210, 212, 218, 0.022)";
      ctx.fillRect(RULER_W, Math.round(sy), w - RULER_W, 1);
    }
    if (localTicks) {
      for (const tk of localTicks) {
        const sy = toScreenY(tk.y, cam, h);
        if (sy < -10 || sy > h + 10) continue;
        ctx.fillStyle = "rgba(210, 212, 218, 0.042)";
        ctx.fillRect(RULER_W, Math.round(sy), w - RULER_W, 1);
      }
    }

    // In a focused order view nothing on the canvas may read height as time: no NOW, gaps or slice band.
    // 2b. Future Horizon zone & NOW timeline (extends to latest capsule reveal_at!)
    const sNowY = toScreenY(layout.timeScale.nowY, cam, h);
    if (layout.timeScale.hasFuture && !orderBloom) {
      const futY0 = layout.timeScale.direction === "up" ? 0 : Math.max(0, sNowY);
      const futY1 = layout.timeScale.direction === "up" ? Math.min(h, sNowY) : h;
      if (futY1 > futY0) {
        const futGrad = ctx.createLinearGradient(0, futY0, 0, futY1);
        if (layout.timeScale.direction === "up") {
          futGrad.addColorStop(0, "rgba(210, 212, 220, 0.065)");
          futGrad.addColorStop(1, "rgba(210, 212, 220, 0.018)");
        } else {
          futGrad.addColorStop(0, "rgba(210, 212, 220, 0.018)");
          futGrad.addColorStop(1, "rgba(210, 212, 220, 0.065)");
        }
        ctx.fillStyle = futGrad;
        ctx.fillRect(RULER_W, futY0, w - RULER_W, futY1 - futY0);

        // Whisper-subtle diagonal hatching inside Future Horizon
        ctx.save();
        ctx.beginPath();
        ctx.rect(RULER_W, futY0, w - RULER_W, futY1 - futY0);
        ctx.clip();
        ctx.strokeStyle = "rgba(212, 214, 220, 0.035)";
        ctx.lineWidth = 1;
        for (let x = RULER_W - (futY1 - futY0); x < w; x += 28) {
          ctx.beginPath();
          ctx.moveTo(x, futY1);
          ctx.lineTo(x + (futY1 - futY0), futY0);
          ctx.stroke();
        }
        ctx.restore();

        const nowVisible = sNowY >= 40 && sNowY <= h - 30;
        const hzY =
          layout.timeScale.direction === "up"
            ? Math.max(58, Math.min(futY1 - 20, futY0 + 58))
            : Math.min(h - 54, Math.max(futY0 + 24, futY1 - 24));
        const collidesWithNow = nowVisible && Math.abs(hzY - (sNowY - 8)) < 16;
        const hzX = collidesWithNow ? w - 128 : w - 18;
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = "rgba(206, 208, 216, 0.56)";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(
          `⧗ FUTURE HORIZON · ${layout.futureCapsuleCount} capsule${layout.futureCapsuleCount === 1 ? "" : "s"}`,
          hzX,
          hzY,
        );
      }
    }

    if (!orderBloom && sNowY >= 40 && sNowY <= h - 30) {
      ctx.save();
      ctx.strokeStyle = "rgba(236, 238, 246, 0.44)";
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(RULER_W, sNowY);
      ctx.lineTo(w, sNowY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = "rgba(236, 238, 246, 0.78)";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(`NOW · ${formatShortDate(layout.timeScale.nowMs)}`, w - 18, sNowY - 3);
      ctx.restore();
    }

    // 2c. Interactive Playhead Time Slice Band (global across board OR scoped strictly to one Project Territory!)
    if (playheadMs !== null && !orderBloom) {
      const halfMs = playheadWindowHours * HOUR_MS;
      const pyCenter = toScreenY(layout.timeScale.timeToY(playheadMs), cam, h);
      const pyA = toScreenY(layout.timeScale.timeToY(playheadMs - halfMs), cam, h);
      const pyB = toScreenY(layout.timeScale.timeToY(playheadMs + halfMs), cam, h);
      const bandTop = Math.min(pyA, pyB);
      const bandH = Math.max(4, Math.abs(pyB - pyA));

      const scopedReg = playheadProject ? layout.countryByProject.get(playheadProject) : undefined;
      const bandX0 = scopedReg ? Math.max(RULER_W, toScreenX(scopedReg.x0, cam, w) - 10) : RULER_W;
      const bandX1 = scopedReg ? Math.min(w, toScreenX(scopedReg.x1, cam, w) + 10) : w;

      if (bandX1 > bandX0) {
        ctx.save();
        ctx.fillStyle = scopedReg ? "rgba(232, 236, 248, 0.085)" : "rgba(220, 222, 228, 0.065)";
        ctx.fillRect(bandX0, bandTop, bandX1 - bandX0, bandH);
        ctx.strokeStyle = scopedReg ? "rgba(242, 244, 252, 0.78)" : "rgba(232, 234, 240, 0.52)";
        ctx.lineWidth = scopedReg ? 1.25 : 1.1;
        ctx.beginPath();
        ctx.moveTo(bandX0, pyCenter);
        ctx.lineTo(bandX1, pyCenter);
        ctx.stroke();

        // Crisp bracket ticks on project territory edges + bright crosshair pip on its timeline spine
        if (scopedReg) {
          ctx.strokeStyle = "rgba(234, 238, 248, 0.42)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(bandX0 + 0.5, bandTop);
          ctx.lineTo(bandX0 + 0.5, bandTop + bandH);
          ctx.moveTo(bandX1 - 0.5, bandTop);
          ctx.lineTo(bandX1 - 0.5, bandTop + bandH);
          ctx.stroke();

          const spineX = toScreenX(scopedReg.trunkX, cam, w);
          if (spineX >= RULER_W && spineX <= w) {
            ctx.fillStyle = "#f8f9fc";
            ctx.beginPath();
            ctx.arc(spineX, pyCenter, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    // Interactive Gap-Fold Seams (v0.10 Direct Manipulation):
    // - Folded gaps render as subtle zigzag seams + clickable `[~ 3d]` pills near the left Y-ruler.
    //   Clicking a folded seam unfolds THAT individual gap!
    // - Individually expanded gaps render a quiet vertical bracket along RULER_W + 6 + `[↕ 3d]` refold pill.
    //   Clicking folds that gap back in; hotkey G / Y-ruler footer folds all gaps back.
    const gapHits: GapHit[] = [];
    const hoveredGapKey = hoverGapKeyRef.current;
    let lastFoldScreenY = -1e9;
    const sortedGaps = (orderBloom ? [] : layout.timeScale.gaps)
      .map((g) => ({
        gap: g,
        yA: toScreenY(g.yStart, cam, h),
        yB: toScreenY(g.yEnd, cam, h),
      }))
      .sort((a, b) => (a.yA + a.yB) / 2 - (b.yA + b.yB) / 2);

    for (const { gap, yA, yB } of sortedGaps) {
      const yTop = Math.min(yA, yB);
      const yBot = Math.max(yA, yB);
      const yMid = (yA + yB) / 2;
      const isHovGap = hoveredGapKey === gap.key;
      const shortDur = formatGapLabel(gap.gapMs).replace(/^gap\s+/, "");

      if (!gap.expanded) {
        if (yMid < 52 || yMid > h - 48) continue;
        if (!isHovGap && yMid - lastFoldScreenY < 24) continue;
        lastFoldScreenY = yMid;

        const amp = Math.min(4, Math.max(1.8, Math.abs(yB - yA) * 0.18));
        ctx.strokeStyle = isHovGap
          ? "rgba(242, 244, 252, 0.56)"
          : layout.timeScale.focusMode
            ? "rgba(224, 226, 232, 0.28)"
            : "rgba(196, 198, 206, 0.13)";
        ctx.lineWidth = isHovGap ? 1.2 : layout.timeScale.focusMode ? 0.95 : 0.75;
        ctx.beginPath();
        for (let x = RULER_W; x <= w; x += 12) {
          const yOff = ((x / 12) | 0) % 2 === 0 ? -amp : amp;
          if (x === RULER_W) ctx.moveTo(x, yMid + yOff);
          else ctx.lineTo(x, yMid + yOff);
        }
        ctx.stroke();

        // Crisp interactive zigzag seam pill right beside the timeline ruler
        ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const durW = ctx.measureText(shortDur).width;
        const pillX = RULER_W + 7;
        const pillW = 20 + durW + 8;
        const pillH = 16;
        const pillY = yMid - pillH / 2;

        drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
        ctx.fillStyle = isHovGap ? "rgba(22, 24, 30, 0.96)" : "rgba(10, 10, 13, 0.90)";
        ctx.fill();
        ctx.strokeStyle = isHovGap
          ? "rgba(242, 244, 252, 0.78)"
          : layout.timeScale.focusMode
            ? "rgba(224, 226, 232, 0.36)"
            : "rgba(196, 198, 206, 0.22)";
        ctx.lineWidth = isHovGap ? 1.0 : 0.75;
        ctx.stroke();

        // Mini crisp vector zigzag icon inside the pill
        ctx.save();
        ctx.strokeStyle = isHovGap ? "#f8f9fc" : "rgba(196, 200, 210, 0.72)";
        ctx.lineWidth = 1.05;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(pillX + 5.5, yMid);
        ctx.lineTo(pillX + 7.7, yMid - 2.4);
        ctx.lineTo(pillX + 10.1, yMid + 2.4);
        ctx.lineTo(pillX + 12.5, yMid - 2.4);
        ctx.lineTo(pillX + 14.7, yMid);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = isHovGap
          ? "#f8f9fc"
          : layout.timeScale.focusMode
            ? "rgba(232, 234, 240, 0.86)"
            : "rgba(186, 188, 196, 0.70)";
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillText(shortDur, pillX + 19, yMid + 0.3);

        // Hover hint pill beside it
        if (isHovGap) {
          const hint = "expand gap · G all";
          ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
          const hw = ctx.measureText(hint).width + 12;
          const hx = pillX + pillW + 6;
          drawRoundedRect(ctx, hx, pillY, hw, pillH, 4);
          ctx.fillStyle = "rgba(14, 15, 19, 0.96)";
          ctx.fill();
          ctx.strokeStyle = "rgba(226, 230, 242, 0.38)";
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = "rgba(226, 230, 242, 0.88)";
          ctx.fillText(hint, hx + 6, yMid + 0.3);
        }

        if (!layout.timeScale.focusMode) {
          gapHits.push({
            key: gap.key,
            gapMs: gap.gapMs,
            expanded: false,
            x0: RULER_W - 14,
            y0: pillY - 5,
            x1: pillX + pillW + 8,
            y1: pillY + pillH + 5,
            yMid,
          });
        }
      } else {
        // Expanded gap span: draw a whisper-light vertical bracket along RULER_W + 6 with a clickable refold pill
        const visTop = Math.max(52, yTop);
        const visBot = Math.min(h - 48, yBot);
        if (visBot - visTop < 16) continue;
        const midVis = (visTop + visBot) * 0.5;

        ctx.save();
        ctx.strokeStyle = isHovGap ? "rgba(242, 244, 252, 0.65)" : "rgba(202, 206, 218, 0.22)";
        ctx.lineWidth = isHovGap ? 1.1 : 0.85;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(RULER_W + 6.5, visTop + 2);
        ctx.lineTo(RULER_W + 6.5, visBot - 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
        const lbl = `↕ ${shortDur}`;
        const pillX = RULER_W + 10;
        const pillW = ctx.measureText(lbl).width + 12;
        const pillH = 15;
        const pillY = midVis - pillH / 2;

        drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
        ctx.fillStyle = isHovGap ? "rgba(22, 24, 30, 0.96)" : "rgba(10, 10, 13, 0.86)";
        ctx.fill();
        ctx.strokeStyle = isHovGap ? "rgba(242, 244, 252, 0.78)" : "rgba(204, 208, 220, 0.26)";
        ctx.lineWidth = isHovGap ? 1.0 : 0.75;
        ctx.stroke();
        ctx.fillStyle = isHovGap ? "#f8f9fc" : "rgba(196, 200, 212, 0.74)";
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillText(lbl, pillX + 6, midVis + 0.3);

        if (isHovGap) {
          const hint = "fold back · G all";
          const hw = ctx.measureText(hint).width + 12;
          const hx = pillX + pillW + 6;
          drawRoundedRect(ctx, hx, pillY, hw, pillH, 4);
          ctx.fillStyle = "rgba(14, 15, 19, 0.96)";
          ctx.fill();
          ctx.strokeStyle = "rgba(226, 230, 242, 0.38)";
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = "rgba(226, 230, 242, 0.88)";
          ctx.fillText(hint, hx + 6, midVis + 0.3);
        }

        gapHits.push({
          key: gap.key,
          gapMs: gap.gapMs,
          expanded: true,
          x0: RULER_W - 4,
          y0: pillY - 3,
          x1: pillX + pillW + 6,
          y1: pillY + pillH + 3,
          yMid: midVis,
        });
      }
    }
    gapHitsRef.current = gapHits;

    // 3. v0.9 Calibrated 1px Per-Project Timeline Spines + Tufte Rug-Plot Event Ticks
    //    + Honest Horizontal Epic Birth Leaders (ZERO fake glowing trunk column!)
    const placedBoxes: [number, number, number, number][] = [];
    // Separate box list for UI text labels (landmarks, crown pills, beacons, winning labels)
    // so Label Championship winners never get blocked by tiny background dots while staying 100% collision-free!
    const textBoxes: [number, number, number, number][] = [];
    const placedBeaconBadges: { role: string; sx: number; sy: number }[] = [];
    const spineHits: SpineHit[] = [];
    const originHits: { project: string; sx: number; sy: number }[] = [];
    const deferredSpineDates: {
      sx: number;
      sy: number;
      label: string;
      alpha: number;
    }[] = [];
    const dir = layout.timeScale.direction;
    const hoveredSpine = spineHoverRef.current;
    const hoveredRailProj = hoverRailProjectRef.current;

    for (const c of visibleCountries) {
      const isCanopyProj = canopy?.plan.project === c.project;
      const neighborDimMul = canopy && !isCanopyProj ? 1 - 0.36 * canopy.t : 1;
      let cWorldX0 = c.x0;
      let cWorldX1 = c.x1;
      let cWorldTrunkX = c.trunkX;
      if (canopy) {
        if (isCanopyProj) {
          [cWorldX0, cWorldX1] = canopy.plan.corridorAt(canopy.t);
          cWorldTrunkX = canopy.plan.spineXAt(canopy.t);
        } else {
          cWorldX0 = canopy.plan.place1D(c.x0, canopy.t);
          cWorldX1 = canopy.plan.place1D(c.x1, canopy.t);
          cWorldTrunkX = canopy.plan.place1D(c.trunkX, canopy.t);
        }
      }
      const sx0 = toScreenX(cWorldX0, cam, w);
      const sx1 = toScreenX(cWorldX1, cam, w);
      if (sx1 < RULER_W - 140 || sx0 > w + 140) continue;

      const isMultiEpic = c.epicIds.length >= 2;
      const originNode = !isMultiEpic && c.originTaskId ? layout.byId.get(c.originTaskId) : undefined;
      const originPos = originNode
        ? worldPosOf(originNode)
        : {
            x: canopy ? canopy.plan.trunkWorldXAt(c.project, c.originX, canopy.t) : c.originX,
            y: c.originY,
          };
      const sOriginX = toScreenX(originPos.x, cam, w);
      const sOriginY = toScreenY(originPos.y, cam, h);
      const scx = toScreenX(cWorldTrunkX, cam, w);
      const sLatestY = toScreenY(c.latestY, cam, h);
      const isFocusedProj =
        focusedProject === c.project ||
        hoveredRailProj === c.project ||
        (!hasFocus && isCanopyProj);
      const isSpineHovered = hoveredSpine?.project === c.project || hoveredRailProj === c.project;
      const isPlayheadProj = playheadMs !== null && playheadProject === c.project;

      // v0.9 CALIBRATED 1px PER-PROJECT TIMELINE SPINE + TUFTE RUG-PLOT:
      // - Strictly on multi-epic projects (>= 2 independent roots), OR on the currently unfolded project
      //   in 1.5.0 Far-View Canopy Opening (Concept 3 optical spine + disciplined Concept 2 density ticks).
      const trunkSpan = Math.abs(sLatestY - sOriginY);
      if ((isMultiEpic || isCanopyProj) && trunkSpan > 8 && !orderBloom) {
        const yTop = Math.min(sOriginY, sLatestY);
        const yBot = Math.max(sOriginY, sLatestY);
        const spineX = Math.round(scx) + 0.5;

        // Register clickable hit zone along this project's timeline spine
        if (scx >= RULER_W - 8 && scx <= w + 8 && yBot >= 44 && yTop <= h - 36) {
          spineHits.push({
            project: c.project,
            sx: scx,
            y0: yTop,
            y1: yBot,
            x0: sx0,
            x1: sx1,
          });
        }

        const baseAxisAlpha = isCanopyProj
          ? 0.30 + 0.34 * canopy.t
          : isSpineHovered || isPlayheadProj
            ? 0.66
            : tier === "streets"
              ? 0.24
              : 0.30;
        const focusAxisTarget = isCanopyProj
          ? 0.14
          : isFocusedProj || isSpineHovered || isPlayheadProj
            ? 0.52
            : 0.08;
        const axisAlpha =
          (baseAxisAlpha * (1 - focusDim) + focusAxisTarget * focusDim) *
          neighborDimMul;

        ctx.save();
        // 1px architectural timeline hairline (Concept 3 crisp neutral achromatic spine when unfolded)
        ctx.strokeStyle = isCanopyProj
          ? `rgba(176, 176, 180, ${Math.min(0.88, axisAlpha + 0.14 * (1 - focusDim))})`
          : `rgba(218, 222, 234, ${axisAlpha})`;
        ctx.lineWidth = isCanopyProj ? 1.0 + 0.35 * canopy.t : isSpineHovered || isPlayheadProj ? 1.25 : 0.9;
        ctx.beginPath();
        ctx.moveTo(spineX, yTop - (isCanopyProj ? 6 * canopy.t : 0));
        ctx.lineTo(spineX, yBot + (isCanopyProj ? 6 * canopy.t : 0));
        ctx.stroke();

        // Calibrated end-caps (reads unmistakably as a precision ruler/timeline, never a tree pole!)
        const capW = isCanopyProj ? 4.5 : isSpineHovered || isPlayheadProj ? 5 : 3.5;
        ctx.strokeStyle = isCanopyProj
          ? `rgba(216, 216, 220, ${Math.min(0.85, axisAlpha * 1.45)})`
          : `rgba(224, 228, 240, ${Math.min(0.85, axisAlpha * 1.45)})`;
        ctx.lineWidth = 0.95;
        ctx.beginPath();
        ctx.moveTo(spineX - capW, Math.round(sOriginY) + 0.5);
        ctx.lineTo(spineX + capW, Math.round(sOriginY) + 0.5);
        ctx.moveTo(spineX - capW, Math.round(sLatestY) + 0.5);
        ctx.lineTo(spineX + capW, Math.round(sLatestY) + 0.5);
        ctx.stroke();

        // Disciplined Concept 2 Spine Density Ticks (±2..9px calibrated Tufte rug-plot for lone finished volume)
        if (isCanopyProj && canopy && canopy.t > 0.04) {
          const spineFocusFade = 1 - focusDim * 0.85;
          ctx.strokeStyle = `rgba(150, 150, 154, ${(0.48 * canopy.t * spineFocusFade).toFixed(3)})`;
          ctx.lineWidth = 1;
          for (const tk of canopy.plan.spineTicks) {
            const sy = toScreenY(tk.y, cam, h);
            if (sy < 46 || sy > h - 40) continue;
            const yCrisp = Math.round(sy) + 0.5;
            ctx.beginPath();
            ctx.moveTo(spineX - tk.halfLenPx, yCrisp);
            ctx.lineTo(spineX + tk.halfLenPx, yCrisp);
            ctx.stroke();
          }
          // Subtle architectural calibration notches along the optical spine (Concept 3)
          ctx.strokeStyle = `rgba(166, 166, 170, ${(0.28 * canopy.t * spineFocusFade).toFixed(3)})`;
          ctx.lineWidth = 0.8;
          for (let ty = Math.min(h - 42, yBot); ty >= Math.max(48, yTop); ty -= 28) {
            const yCrisp = Math.round(ty) + 0.5;
            ctx.beginPath();
            ctx.moveTo(spineX - 3, yCrisp);
            ctx.lineTo(spineX + 3, yCrisp);
            ctx.stroke();
          }
          // Delicate birth ticks for unfinished lone tasks beside the optical spine
          if (canopy.t > 0.08) {
            ctx.strokeStyle = `rgba(144, 144, 148, ${(0.34 * canopy.t * spineFocusFade).toFixed(3)})`;
            ctx.lineWidth = 0.6;
            for (const item of canopy.plan.loneLive) {
              if (!visible.has(item.node.id)) continue;
              const lp = worldPosOf(item.node);
              const mx = toScreenX(lp.x, cam, w);
              const my = toScreenY(lp.y, cam, h);
              if (my < 44 || my > h - 38) continue;
              ctx.beginPath();
              ctx.moveTo(spineX, my);
              ctx.lineTo(mx, my);
              ctx.stroke();
            }
          }
        }

        // Edward Tufte (1983) Rug-Plot Micro-Ticks — strictly THIS project's own task timestamps!
        let lastTickScreenY = -1e9;
        let lastDateStampY = -1e9;
        const sortedTicks =
          dir === "up"
            ? [...c.eventTicks].sort((a, b) => toScreenY(a.y, cam, h) - toScreenY(b.y, cam, h))
            : c.eventTicks;
        if (!localTicks && (!isCanopyProj || (canopy && canopy.t < 0.75))) {
          const restTickFade = isCanopyProj && canopy ? 1 - canopy.t : 1;
          for (const tk of sortedTicks) {
            const sy = toScreenY(tk.y, cam, h);
            if (sy < 46 || sy > h - 40) continue;
            const isImportant = tk.epicBirthCount > 0 || tk.hasActive || tk.hasAlert || tk.count >= 3;
            if (!isImportant && Math.abs(sy - lastTickScreenY) < 2.2) continue;
            lastTickScreenY = sy;

            const baseLen = tk.epicBirthCount > 0
              ? 4.8
              : Math.min(4.2, 2.0 + Math.sqrt(tk.count) * 0.72);
            const leftLen = tk.dominantSide === 1 ? baseLen * 0.55 : baseLen;
            const rightLen = tk.dominantSide === -1 ? baseLen * 0.55 : baseLen;
            const strength = Math.min(1, 0.30 + Math.sqrt(tk.count) * 0.14 + (tk.epicBirthCount > 0 ? 0.24 : 0));
            const tickAlpha =
              (strength * (isSpineHovered || isPlayheadProj ? 0.95 : 0.78) * (1 - focusDim) +
                (isFocusedProj || isSpineHovered || isPlayheadProj ? strength * 0.85 : 0.08) * focusDim) *
              neighborDimMul *
              restTickFade;

            const yCrisp = Math.round(sy) + 0.5;
            ctx.strokeStyle = tk.hasActive
              ? `rgba(248, 250, 255, ${Math.min(0.95, tickAlpha + 0.2)})`
              : tk.hasAlert
                ? `rgba(200, 116, 120, ${Math.min(0.88, tickAlpha + 0.14)})`
                : `rgba(222, 226, 238, ${tickAlpha})`;
            ctx.lineWidth = tk.epicBirthCount > 0 || tk.hasActive ? 1.05 : 0.85;
            ctx.beginPath();
            ctx.moveTo(spineX - leftLen, yCrisp);
            ctx.lineTo(spineX + rightLen, yCrisp);
            ctx.stroke();

            // Whisper-quiet per-project burst date stamps in Cities/Streets (collision-checked later against textBoxes!)
            if (
              tier !== "countries" &&
              (tk.epicBirthCount > 0 || tk.count >= 4) &&
              Math.abs(sy - lastDateStampY) >= 96 &&
              sy >= 68 &&
              sy <= h - 64 &&
              (!hasFocus || isFocusedProj)
            ) {
              lastDateStampY = sy;
              deferredSpineDates.push({
                sx: spineX,
                sy,
                label: formatShortDate(tk.ms),
                alpha: (isSpineHovered || isPlayheadProj ? 0.72 : tier === "streets" ? 0.42 : 0.48) * neighborDimMul,
              });
            }
          }
        }

        // Honest Trunk-to-Root Birth Leaders:
        // - When unfolded in Far-View Canopy mode: tapered organic MACE Bezier birth leaders visibly grow every
        //   real branch directly out of the Concept 3 timeline spine!
        // - At rest: horizontal birth leaders anchor independent epic roots onto their project's timeline axis.
        if (isCanopyProj && canopy && canopy.t > 0.02) {
          const birthShiftSign = dir === "up" ? 1 : -1;
          for (const br of canopy.plan.branches) {
            const rNode = layout.byId.get(br.rootId);
            if (!rNode || !visible.has(rNode.id)) continue;
            const rp = worldPosOf(rNode);
            const rx = toScreenX(rp.x, cam, w);
            const ry = toScreenY(rp.y, cam, h);
            if (ry < 36 || ry > h - 28 || Math.abs(rx - spineX) < 1.5) continue;
            const startY = Math.max(yTop, Math.min(yBot, ry + birthShiftSign * 10 * canopy.t));
            const bez = makeMaceEdgeBezier(spineX, startY, rx, ry, true);
            const wRoot = Math.min(3.1, 0.75 + Math.sqrt(br.members.length) * 0.3);
            const inLin = lineage?.allHighlighted.has(rNode.id) ?? false;
            const alBase = !br.isLive
              ? 0.36 * canopy.t
              : br.isMajor
                ? (0.48 + 0.44 * br.doi) * Math.min(1, canopy.t * 1.3)
                : 0.42 * canopy.t;
            const al = alBase * (inLin ? 1 - focusDim * 0.72 : 1 - focusDim * 0.88);
            const rgb = !br.isLive
              ? "84, 84, 88"
              : br.handCount > 0
                ? "207, 184, 168"
                : br.isMajor
                  ? "184, 184, 188"
                  : "136, 136, 140";
            drawTaperedBezier(
              ctx,
              bez.x0,
              bez.y0,
              bez.c1x,
              bez.c1y,
              bez.c2x,
              bez.c2y,
              bez.x1,
              bez.y1,
              wRoot,
              Math.max(0.55, wRoot * 0.75),
              `rgba(${rgb}, ${al.toFixed(3)})`,
              10,
            );
          }
        } else {
          const baseLeader = tier === "countries" ? 0.20 : 0.16;
          for (const eid of c.epicIds) {
            const en = layout.byId.get(eid);
            if (!en || !visible.has(eid)) continue;
            const ep = worldPosOf(en);
            const ex = toScreenX(ep.x, cam, w);
            const ey = toScreenY(ep.y, cam, h);
            if (ey < 40 || ey > h - 32) continue;

            const inLin = lineage?.allHighlighted.has(eid) ?? false;
            const isHov = hoverAlpha > 0.02 && hGlow.ids.has(eid);
            const lAlpha =
              (inLin
                ? baseLeader * (1 - focusDim) + 0.64 * focusDim
                : isHov
                  ? baseLeader + hoverAlpha * 0.42
                  : isSpineHovered
                    ? baseLeader * 1.45
                    : baseLeader * (1 - focusDim) + 0.03 * focusDim) * neighborDimMul;

            const yCrisp = Math.round(ey) + 0.5;
            ctx.strokeStyle = `rgba(218, 222, 234, ${lAlpha})`;
            ctx.lineWidth = inLin ? 1.15 : isHov ? 1.05 : 0.8;
            ctx.beginPath();
            ctx.moveTo(spineX, yCrisp);
            ctx.lineTo(ex, yCrisp);
            ctx.stroke();

            // Calibrated birth pip on the timeline axis right at this epic's birth date
            ctx.fillStyle = `rgba(232, 236, 246, ${Math.min(0.92, lAlpha * 1.65)})`;
            ctx.beginPath();
            ctx.arc(spineX, yCrisp, inLin || isHov ? 2.1 : 1.45, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }

      // Real Project Origin Root Anchor at the ACTUAL origin task (sOriginX, sOriginY)
      const anchorVisible = sOriginY >= 46 && sOriginY <= h - 46;
      const showMinor = tier !== "countries" || c.count >= 4 || sx1 - sx0 >= 56 || isCanopyProj;

      if (anchorVisible && showMinor) {
        originHits.push({ project: c.project, sx: sOriginX, sy: sOriginY });
        const anchorAlpha =
          (hasFocus ? (isFocusedProj ? 0.85 : 0.22) : tier === "countries" ? 0.88 : 0.64) * neighborDimMul;
        ctx.save();
        ctx.fillStyle = `rgba(226, 228, 234, ${anchorAlpha * 0.78})`;
        ctx.strokeStyle = `rgba(236, 238, 244, ${anchorAlpha})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sOriginX, sOriginY - 4.2);
        ctx.lineTo(sOriginX + 4.2, sOriginY);
        ctx.lineTo(sOriginX, sOriginY + 4.2);
        ctx.lineTo(sOriginX - 4.2, sOriginY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Quiet birth date micro-stamp right below/above the diamond (no duplicate project name!)
        const dateLbl = orderBloom ? "" : formatShortDate(c.originMs);
        const dateY = dir === "up" ? Math.min(h - 48, sOriginY + 14) : Math.max(58, sOriginY - 14);
        ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = `rgba(164, 168, 178, ${anchorAlpha * 0.78})`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(dateLbl, sOriginX, dateY);
        ctx.restore();
      }

      // Whisper-light 6px architectural plumb-tick connecting this territory's spine X to the bottom Horizon Rail
      if (scx >= RULER_W + 6 && scx <= w - 58) {
        ctx.save();
        ctx.strokeStyle = isFocusedProj
          ? "rgba(238, 242, 252, 0.58)"
          : `rgba(206, 210, 222, ${(0.20 * neighborDimMul).toFixed(3)})`;
        ctx.lineWidth = isFocusedProj ? 1.15 : 0.85;
        ctx.beginPath();
        ctx.moveTo(Math.round(scx) + 0.5, h - 43);
        ctx.lineTo(Math.round(scx) + 0.5, h - 36);
        ctx.stroke();
        ctx.restore();
      }
    }
    spineHitsRef.current = spineHits;
    originHitsRef.current = originHits;

    // 3b. Subtle Open Botanical Crown Arches (NO narrow glass test-tube boxes!)
    // Only wide genuinely branching crowns (`subtreeSize >= 6 && bw >= 36`) or the active bloomed branch get a whisper-light open arch.
    const canopyHits: CanopyHit[] = [];
    const deferredCanopyHeaders: {
      rootId: string;
      sx0: number;
      sx1: number;
      sy0: number;
      bw: number;
      label: string;
      subtreeSize: number;
      isActiveBranch: boolean;
    }[] = [];
    const selectedRootId = selectedId ? layout.byId.get(selectedId)?.rootId ?? null : null;

    const drawCrownArch = (b: BranchSummary) => {
      if (isolatedBranchRootId && b.rootId !== isolatedBranchRootId) return;
      if (!isolatedBranchRootId && visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(b.groupKey)) {
        return;
      }
      const isIsolated = b.rootId === isolatedBranchRootId;
      const isActiveBranch = isIsolated || b.rootId === selectedRootId;
      // Inside an unfolded Far-View project canopy, keep non-focused branches free of box-arch clutter
      // both at rest and while another branch is focused over the dimmed open canopy.
      if (canopy && canopy.t > 0.25 && b.groupKey === canopy.plan.project && !isActiveBranch) return;
      if (!isActiveBranch && b.subtreeSize < 6) return;
      if (tier === "streets" && !isActiveBranch) return;

      // Compute live animated bounds strictly within this branch's own project territory
      // (prevents 1-2 cross-project children from stretching a crown arch 1000px across neighboring projects!)
      const projReg = layout.countryByProject.get(b.groupKey);
      let bMinX = Infinity;
      let bMaxX = -Infinity;
      let bMinY = Infinity;
      let bMaxY = -Infinity;
      for (const mid of b.memberIds) {
        const m = layout.byId.get(mid);
        if (!m) continue;
        if (!isActiveBranch && m.groupKey !== b.groupKey) continue;
        const p = worldPosOf(m);
        if (p.x < bMinX) bMinX = p.x;
        if (p.x > bMaxX) bMaxX = p.x;
        if (p.y < bMinY) bMinY = p.y;
        if (p.y > bMaxY) bMaxY = p.y;
      }
      if (!Number.isFinite(bMinX)) return;
      if (!isActiveBranch && projReg) {
        bMinX = Math.max(bMinX, projReg.x0 - 14);
        bMaxX = Math.min(bMaxX, projReg.x1 + 14);
      }

      const streetsCardHalfW =
        isActiveBranch && tier === "streets" ? (cam.zoom >= 1.85 ? 111 : 89) : 0;
      const streetsCardHalfH =
        isActiveBranch && tier === "streets" ? (cam.zoom >= 1.85 ? 29 : 20) : 0;
      const padX = Math.max(12, Math.min(24, 14 * Math.sqrt(cam.zoom) + 5)) + streetsCardHalfW;
      const padY = 10 + streetsCardHalfH;
      const sx0 = toScreenX(bMinX, cam, w) - padX;
      const sx1 = toScreenX(bMaxX, cam, w) + padX;
      const rawY0 = toScreenY(bMinY, cam, h);
      const rawY1 = toScreenY(bMaxY, cam, h);
      const sy0 = Math.min(rawY0, rawY1) - padY;
      const sy1 = Math.max(rawY0, rawY1) + padY;
      if (sx1 < RULER_W || sx0 > w || sy1 < 44 || sy0 > h) return;

      const bw = sx1 - sx0;
      // Reject narrow vertical sticks (eliminates test-tube clutter completely!)
      if (!isActiveBranch && bw < 36) return;

      const bScopeMatch =
        (!domainFilter || b.dominantDomain === domainFilter) &&
        (!phaseFilter || b.dominantPhase === phaseFilter);
      const isHoveredBranch = b.rootId === hoverBranchId && hoverAlpha > 0.02;
      const dimmed =
        (hasFocus && !isActiveBranch) ||
        (hasScopeLens && !bScopeMatch && !isActiveBranch);

      // Draw a delicate open top crown arch + 2px progress bar (NO tall side boxes!)
      const archAlpha = isActiveBranch
        ? 0.42
        : isHoveredBranch
          ? 0.18 + hoverAlpha * 0.24
          : dimmed
            ? 0.04
            : hasScopeLens && bScopeMatch
              ? 0.34
              : 0.16;

      ctx.save();
      ctx.strokeStyle = isActiveBranch
        ? `rgba(232, 234, 240, ${archAlpha})`
        : `rgba(200, 204, 212, ${archAlpha})`;
      ctx.lineWidth = isActiveBranch ? 1.15 : 0.8;
      const wing = Math.min(14, (sy1 - sy0) * 0.14);
      ctx.beginPath();
      ctx.moveTo(sx0, sy0 + wing);
      ctx.quadraticCurveTo(sx0, sy0, sx0 + Math.min(12, bw * 0.2), sy0);
      ctx.lineTo(sx1 - Math.min(12, bw * 0.2), sy0);
      ctx.quadraticCurveTo(sx1, sy0, sx1, sy0 + wing);
      ctx.stroke();

      // Delicate 1.5px completion filament along top arch
      const pct = b.subtreeSize > 0 ? b.doneCount / b.subtreeSize : 0;
      if (bw >= 30 && !dimmed) {
        const barW = Math.max(12, bw - 16);
        const barX = sx0 + 8;
        ctx.fillStyle = "rgba(210, 212, 220, 0.10)";
        ctx.fillRect(barX, sy0 + 3, barW, 1.5);
        ctx.fillStyle =
          b.activeCount > 0
            ? "rgba(246, 248, 252, 0.82)"
            : `rgba(220, 222, 228, ${isActiveBranch ? 0.65 : 0.36})`;
        ctx.fillRect(barX, sy0 + 3, Math.round(barW * pct), 1.5);
      }

      if (isActiveBranch || (b.subtreeSize >= 10 && !dimmed && bw >= 42)) {
        const pctInt = Math.round(pct * 100);
        const showTitle = bw >= 140 || isActiveBranch;
        const root = layout.byId.get(b.rootId);
        const tagShown = !orderView || !root || titleOf(root) === root.node.title;
        const label = showTitle
          ? `${tagShown ? `${b.scopeTag} · ` : ""}${clipLabel(b.cleanTitle, 20)} · ${b.subtreeSize} (${pctInt}%)`
          : `${b.scopeTag} · ${b.subtreeSize}`;
        deferredCanopyHeaders.push({
          rootId: b.rootId,
          sx0,
          sx1,
          sy0,
          bw,
          label,
          subtreeSize: b.subtreeSize,
          isActiveBranch,
        });
      }
      ctx.restore();
    };

    for (const b of layout.branches) drawCrownArch(b);

    // 4. v0.9 Unified Pure Outward-Swelling MACE Bezier Solver (shared identically by Pass 4
    //    folded hubs & Pass 5 parent -> child -> ZERO curve snap across Countries / Cities / Streets,
    //    and ZERO inward-vs-outward Bernstein crossing conflict!):
    const resolveVascularGeom = (
      fromNode: LayoutNode,
      toNode: LayoutNode,
      fx: number,
      fy: number,
      tx: number,
      ty: number,
      _inLin: boolean,
    ): { geom: VascularPathGeometry; isBraided: boolean } => {
      const isCross = fromNode.groupKey !== toNode.groupKey;
      const geom = buildVascularPath({
        x0: fx,
        y0: fy,
        x1: tx,
        y1: ty,
        crossProject: isCross,
      });
      return { geom, isBraided: false };
    };

    for (const hubId of foldedHubs) {
      const hub = layout.byId.get(hubId);
      if (!hub) continue;
      const hp = worldPosOf(hub);
      const hx = toScreenX(hp.x, cam, w);
      const hy = toScreenY(hp.y, cam, h);
      if (hx < RULER_W - 220 || hx > w + 220 || hy < -260 || hy > h + 260) continue;

      const hubHighlighted = lineage?.allHighlighted.has(hubId) ?? false;
      const hubHovered = hoverAlpha > 0.02 && hGlow.ids.has(hubId);
      const baseFan = 0.24;
      const fanAlpha =
        hasSearch && !hasFocus && !searchMatches?.has(hubId)
          ? 0.04
          : hubHighlighted
            ? baseFan * (1 - focusDim) + 0.48 * focusDim
            : hubHovered
              ? baseFan + hoverAlpha * 0.28
              : baseFan * (1 - focusDim) + (orderBloom ? 0.006 : 0.04) * focusDim;

      const desc: LayoutNode[] = [];
      const inSubtree = new Set<string>([hubId]);
      const q = [...hub.childrenIds];
      while (q.length && desc.length < 44) {
        const cid = q.shift()!;
        const cn = layout.byId.get(cid);
        if (!cn) continue;
        inSubtree.add(cid);
        desc.push(cn);
        for (const gc of cn.childrenIds) q.push(gc);
      }

      ctx.strokeStyle = `rgba(218, 222, 232, ${fanAlpha})`;
      for (const d of desc) {
        // Keep cross-project descendant rays quiet until hovered or focused (prevents horizontal streaks across forest!)
        if (d.groupKey !== hub.groupKey && !hubHighlighted && !hubHovered) continue;
        // Skip edges already rendered in Pass 5 (when both parent and child are visible)
        const realParent = d.parentId && inSubtree.has(d.parentId) ? layout.byId.get(d.parentId) ?? hub : hub;
        if (visible.has(d.id) && visible.has(realParent.id)) continue;

        const fp = worldPosOf(realParent);
        const fx = toScreenX(fp.x, cam, w);
        const fy = toScreenY(fp.y, cam, h);
        const dp = worldPosOf(d);
        const dx = toScreenX(dp.x, cam, w);
        const dy = toScreenY(dp.y, cam, h);

        ctx.lineWidth = Math.min(1.65, 0.72 + Math.sqrt(realParent.subtreeSize) * 0.14);
        const { geom } = resolveVascularGeom(realParent, d, fx, fy, dx, dy, hubHighlighted);
        strokeVascularPath(ctx, geom);

        ctx.fillStyle = `rgba(226, 228, 236, ${Math.min(0.85, fanAlpha * 1.45)})`;
        ctx.beginPath();
        ctx.arc(dx, dy, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Honest Leonardo da Vinci Tapered Braided Bezier Trunks (100% Real `parent -> child` Edges!):
    //    - Multiple children leaving the same parent naturally braid into a luminous, curving,
    //      area-preserving living trunk — zero decorative poles, zero synthetic geometry!
    //    - Inside an unfolded Far-View Canopy, draw dormant/completed edges first and living/alert lineages on top
    //      using tangent-departing MACE Beziers with Da Vinci tapering and Furnas DOI luminance.
    let braidedEdgesDrawn = 0;
    const drawParentEdge = (parent: LayoutNode, ln: LayoutNode, canopyEdge?: { isLiveBranch: boolean; isLiveEdge: boolean; hasHand: boolean; doi: number }) => {
      const pp = worldPosOf(parent);
      const cp = worldPosOf(ln);
      const px = toScreenX(pp.x, cam, w);
      const py = toScreenY(pp.y, cam, h);
      const cx = toScreenX(cp.x, cam, w);
      const cy = toScreenY(cp.y, cam, h);
      if (
        Math.max(px, cx) < RULER_W - 40 ||
        Math.min(px, cx) > w + 40 ||
        Math.max(py, cy) < -40 ||
        Math.min(py, cy) > h + 40
      ) {
        return;
      }

      const selObj: SelectedEdge = { kind: "parent", parentId: parent.id, childId: ln.id };
      const isSelectedBranch = edgeEquals(activeEdge, selObj);
      const inLin =
        (lineage?.allHighlighted.has(ln.id) && lineage?.allHighlighted.has(parent.id)) ?? false;
      const isHoveredBranch =
        hoverAlpha > 0.02 && hGlow.edgeKeys.has(`p:${parent.id}|${ln.id}`);

      const isCrossProject = parent.groupKey !== ln.groupKey;
      const inCanopy = Boolean(canopy && canopyEdge && canopy.t > 0.01 && !orderBloom && !inLin);
      const neighborMul = canopy && !inCanopy ? 1 - 0.36 * canopy.t : 1;

      if (inCanopy && canopy && canopyEdge) {
        const bez = makeMaceEdgeBezier(px, py, cx, cy, false);
        const wStartBase = Math.min(2.8, 0.55 + Math.sqrt(Math.max(1, parent.subtreeSize)) * 0.24);
        const wEndBase = Math.min(2.1, 0.45 + Math.sqrt(Math.max(1, ln.subtreeSize)) * 0.18);
        const wStart = (0.7 + (wStartBase - 0.7) * canopy.t) * (isSelectedBranch ? 1.35 : isHoveredBranch ? 1.25 : 1);
        const wEnd = (0.65 + (wEndBase - 0.65) * canopy.t) * (isSelectedBranch ? 1.35 : isHoveredBranch ? 1.25 : 1);

        let rgb = "82, 82, 86";
        let al = 0.45 + (0.34 - 0.45) * canopy.t;
        if (canopyEdge.isLiveBranch) {
          if (canopyEdge.hasHand) {
            rgb = "207, 184, 168";
            al = 0.55 + (0.82 - 0.55) * canopy.t;
          } else if (canopyEdge.isLiveEdge) {
            rgb = "174, 174, 178";
            al = 0.5 + (0.5 + 0.38 * canopyEdge.doi - 0.5) * canopy.t;
          } else {
            rgb = "96, 96, 100";
            al = 0.42 + (0.38 - 0.42) * canopy.t;
          }
        }
        const finalAlpha = isSelectedBranch
          ? 0.96
          : isHoveredBranch
            ? Math.min(0.92, al + hoverAlpha * 0.38)
            : inLin
              ? Math.max(al, 0.78 * focusDim)
              : al * (1 - focusDim * 0.86);

        drawTaperedBezier(
          ctx,
          bez.x0,
          bez.y0,
          bez.c1x,
          bez.c1y,
          bez.c2x,
          bez.c2y,
          bez.x1,
          bez.y1,
          wStart,
          wEnd,
          isSelectedBranch ? "#f4f5fa" : `rgba(${rgb}, ${finalAlpha.toFixed(3)})`,
          11,
        );
        edgeHits.push({
          sel: selObj,
          pts: sampleCubic(bez.x0, bez.y0, bez.c1x, bez.c1y, bez.c2x, bez.c2y, bez.x1, bez.y1, 7),
        });
        return;
      }

      const massLumBoost = Math.min(0.20, Math.sqrt(parent.subtreeSize) * 0.032);
      const restAlpha = isCrossProject
        ? 0.035
        : Math.min(0.46, (tier === "countries" ? 0.22 : 0.26) + massLumBoost);
      const alpha =
        (isSelectedBranch
          ? 0.94
          : hasSearch && !hasFocus
            ? 0.10
            : inLin
              ? restAlpha * (1 - focusDim) + 0.78 * focusDim
              : isHoveredBranch
                ? Math.min(0.84, restAlpha + hoverAlpha * 0.44)
                : restAlpha * (1 - focusDim) + (orderBloom ? 0.01 : isCrossProject ? 0.015 : 0.04) * focusDim) *
        neighborMul;

      // Leonardo da Vinci area-preserving tapering: heavy real lineages naturally read as living trunks!
      const wStartRest = Math.min(3.4, 0.95 + Math.sqrt(parent.subtreeSize) * 0.34);
      const wEndRest = Math.min(1.85, 0.58 + Math.sqrt(ln.subtreeSize) * 0.19);
      const wStartBloom = Math.min(4.0, 1.25 + Math.sqrt(parent.subtreeSize) * 0.38);
      const wEndBloom = Math.min(2.15, 0.75 + Math.sqrt(ln.subtreeSize) * 0.22);

      const bloomMix = inLin ? focusDim : 0;
      const hoverBoost = isHoveredBranch ? 1 + hoverAlpha * 0.34 : 1;
      const wStart = (wStartRest + (wStartBloom - wStartRest) * bloomMix) * (isSelectedBranch ? 1.25 : hoverBoost);
      const wEnd = (wEndRest + (wEndBloom - wEndRest) * bloomMix) * (isSelectedBranch ? 1.25 : hoverBoost);

      const { geom, isBraided } = resolveVascularGeom(parent, ln, px, py, cx, cy, inLin);
      if (isBraided) braidedEdgesDrawn++;

      const fillCol = isSelectedBranch
        ? "#f4f5fa"
        : inLin
          ? `rgba(234, 237, 244, ${alpha})`
          : isHoveredBranch
            ? `rgba(240, 242, 248, ${alpha})`
            : `rgba(208, 212, 224, ${alpha})`;

      drawTaperedBezier(
        ctx,
        geom.x0,
        geom.y0,
        geom.c1x,
        geom.c1y,
        geom.c2x,
        geom.c2y,
        geom.x1,
        geom.y1,
        wStart,
        wEnd,
        fillCol,
        12,
      );
      edgeHits.push({
        sel: selObj,
        pts: sampleVascularPath(geom, 7),
      });
    };

    const deferredCanopyEdges: { parent: LayoutNode; child: LayoutNode; ce: NonNullable<ReturnType<CanopyPlan["edgeByKey"]["get"]>> }[] = [];
    for (const ln of layout.nodes) {
      if (!ln.parentId || !visible.has(ln.id) || !visible.has(ln.parentId)) continue;
      const parent = layout.byId.get(ln.parentId);
      if (!parent) continue;
      if (orderBloom?.coreSet.has(ln.id) && orderBloom.coreSet.has(parent.id)) continue; // drawn in 5c
      if (canopy && parent.groupKey === canopy.plan.project && ln.groupKey === canopy.plan.project) {
        const ce = canopy.plan.edgeByKey.get(`${parent.id}|${ln.id}`);
        if (ce) {
          deferredCanopyEdges.push({ parent, child: ln, ce });
          continue;
        }
      }
      drawParentEdge(parent, ln);
    }
    if (deferredCanopyEdges.length > 0) {
      deferredCanopyEdges.sort(
        (a, b) =>
          (a.ce.isLiveBranch ? 1 : 0) - (b.ce.isLiveBranch ? 1 : 0) ||
          (a.ce.isLiveEdge ? 1 : 0) - (b.ce.isLiveEdge ? 1 : 0) ||
          a.ce.doi - b.ce.doi,
      );
      for (const item of deferredCanopyEdges) {
        drawParentEdge(item.parent, item.child, item.ce);
      }
    }
    trunkHuggingRef.current = braidedEdgesDrawn;

    // 5b. Focus Bloom Glide Tethers: whisper-fine horizontal dashed trail for distant relatives pulled to the flanks
    if (focusBloom && !orderBloom && focusBloom.pulledSet.size > 0) {
      ctx.save();
      ctx.setLineDash([2, 5]);
      ctx.lineWidth = 0.85;
      for (const rid of focusBloom.pulledSet) {
        const rel = layout.byId.get(rid);
        if (!rel) continue;
        const p = worldPosOf(rel);
        const sxCur = toScreenX(p.x, cam, w);
        const syCur = toScreenY(p.y, cam, h);
        const origX = canopy ? canopy.plan.nodeWorldXAt(rel, canopy.t) : rel.x;
        const sxOrig = toScreenX(origX, cam, w);
        const dirSign = sxOrig >= sxCur ? 1 : -1;
        const tailLen = Math.min(72, Math.abs(sxOrig - sxCur));
        if (tailLen < 12) continue;
        const grad = ctx.createLinearGradient(sxCur, syCur, sxCur + dirSign * tailLen, syCur);
        grad.addColorStop(0, "rgba(220, 222, 228, 0.28)");
        grad.addColorStop(1, "rgba(220, 222, 228, 0)");
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(sxCur, syCur);
        ctx.lineTo(sxCur + dirSign * tailLen, syCur);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 5c. Order view: links of the group follow the bends the layout kept free for them.
    // World points from task `a` to task `b`, whichever of them is the lower one.
    const routeOf = (a: LayoutNode, b: LayoutNode): [number, number][] => {
      const straight = orderBloom?.routes.get(`${a.id}|${b.id}`);
      const bends = straight ?? [...(orderBloom?.routes.get(`${b.id}|${a.id}`) ?? [])].reverse();
      return [worldPosOf(a), ...bends, worldPosOf(b)].map((p) => [toScreenX(p.x, cam, w), toScreenY(p.y, cam, h)]);
    };
    const traceRoute = (pts: [number, number][]) => {
      const sampled: [number, number][] = [];
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) {
        const [x0, y0] = pts[i - 1];
        const [x1, y1] = pts[i];
        // Leaves and enters tasks upright, passes a bend along the way it already goes
        const lean = (k: number) =>
          k > 0 && k < pts.length - 1 ? (pts[k + 1][0] - pts[k - 1][0]) / (pts[k + 1][1] - pts[k - 1][1] || 1) : 0;
        const reach = (y1 - y0) * 0.42;
        const c0x = x0 + lean(i - 1) * reach;
        const c1x = x1 - lean(i) * reach;
        ctx.bezierCurveTo(c0x, y0 + reach, c1x, y1 - reach, x1, y1);
        sampled.push(...sampleCubic(x0, y0, c0x, y0 + reach, c1x, y1 - reach, x1, y1, 6));
      }
      return sampled;
    };
    for (const { parentId, childId } of orderBloom?.nesting ?? []) {
      const parent = layout.byId.get(parentId)!;
      const child = layout.byId.get(childId)!;
      const sel: SelectedEdge = { kind: "parent", parentId, childId };
      const exact = edgeEquals(activeEdge, sel);
      // Nesting is not order: no arrow, and as strong as the subtree it carries
      const mass = Math.log2(1 + child.subtreeSize);
      const lit = hGlow.edgeKeys.has(`p:${parentId}|${childId}`) ? hoverAlpha * 0.4 : 0;
      ctx.strokeStyle = exact
        ? "#f4f5fa"
        : `rgba(196, 201, 214, ${Math.min(0.85, 0.17 + mass * 0.052 + lit) * Math.max(focusDim, 0.3)})`;
      ctx.lineWidth = exact ? 2.2 : Math.min(4, 0.35 + mass * 0.5);
      const pts = traceRoute(routeOf(parent, child));
      ctx.stroke();
      edgeHits.push({ sel, pts });
    }

    // 6. Hierarchical Trunk-Bundled `task_edges` (Danny Holten style along Project Trunks!):
    //    - At rest: ZERO direct dashed cobweb cutting across branches & Streets cards!
    //    - On Calm Hover or 1-Click Focus Bloom: connected relations glow smoothly THROUGH the Project Trunk(s)
    //      like luminous vascular impulses (source -> trunkA -> trunkB -> target).
    const drawBundledTaskEdge = (
      e: Edge,
      highlighted: boolean,
      isExactSelected: boolean,
      hoverBoost = 0,
    ) => {
      if (!highlighted && hoverBoost <= 0.02) return;
      const a = layout.byId.get(e.source_id);
      const b = layout.byId.get(e.target_id);
      if (!a || !b) return;

      const pa = worldPosOf(a);
      const pb = worldPosOf(b);
      const ax = toScreenX(pa.x, cam, w);
      const ay = toScreenY(pa.y, cam, h);
      const bx = toScreenX(pb.x, cam, w);
      const by = toScreenY(pb.y, cam, h);
      if (
        Math.max(ax, bx) < RULER_W - 80 ||
        Math.min(ax, bx) > w + 80 ||
        Math.max(ay, by) < -80 ||
        Math.min(ay, by) > h + 80
      ) {
        return;
      }

      const regA = layout.countryByProject.get(a.groupKey);
      const regB = layout.countryByProject.get(b.groupKey);
      const txA = regA
        ? toScreenX(sampleProjectSpineX(regA.trunkProfile, a.y, regA.cx), cam, w)
        : (ax + bx) * 0.5;
      const txB = regB
        ? toScreenX(sampleProjectSpineX(regB.trunkProfile, b.y, regB.cx), cam, w)
        : (ax + bx) * 0.5;

      // Soft organic Bezier arc gently guided by the real winding project centerline (never snaps to a straight pipe!)
      const beta = 0.42;
      let c1x: number;
      let c1y: number;
      let c2x: number;
      let c2y: number;
      if (orderBloom) {
        // Order view: side relations bow over the row instead of running through its tasks
        const lift = 22 + Math.min(46, Math.abs(bx - ax) * 0.09);
        c1x = ax + (bx - ax) * 0.28;
        c2x = ax + (bx - ax) * 0.72;
        c1y = ay + (by - ay) * 0.2 - lift;
        c2y = ay + (by - ay) * 0.8 - lift;
      } else if (a.groupKey === b.groupKey) {
        c1x = ax + (txA - ax) * beta;
        c1y = ay + (by - ay) * 0.24;
        c2x = bx + (txB - bx) * beta;
        c2y = by - (by - ay) * 0.24;
      } else {
        const midY = (ay + by) * 0.5;
        c1x = ax + (txA - ax) * 0.55;
        c1y = ay + (midY - ay) * 0.6;
        c2x = bx + (txB - bx) * 0.55;
        c2y = by + (midY - by) * 0.6;
      }

      const st = edgeStyle(e.predicate);
      const alpha = isExactSelected
        ? 0.96
        : highlighted
          ? Math.max(0.25, (orderBloom ? 0.5 : 0.84) * Math.max(focusDim, 0.45))
          : Math.min(0.86, hoverBoost * 0.82);

      ctx.save();
      ctx.strokeStyle = isExactSelected ? "#ffffff" : `rgba(${st.rgb}, ${alpha})`;
      ctx.lineWidth = isExactSelected
        ? 2.1
        : highlighted
          ? st.width * 1.35
          : st.width * (0.95 + hoverBoost * 0.45);
      ctx.setLineDash(st.dash);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      // Directional arrowhead near target endpoint
      const ang = Math.atan2(by - c2y, bx - c2x);
      const aLen = isExactSelected ? 7 : 6;
      const tipX = bx - Math.cos(ang) * 9;
      const tipY = by - Math.sin(ang) * 9;
      drawArrow(ctx, [tipX, tipY], ang, aLen, isExactSelected ? "#ffffff" : `rgba(${st.rgb}, ${Math.min(0.96, alpha * 1.25)})`);

      // Form-over-Text: ONLY show tiny predicate badge on the exact clicked/hovered edge
      const isExactHovered =
        hoverEdge?.kind === "edge" &&
        hoverEdge.edge.source_id === e.source_id &&
        hoverEdge.edge.target_id === e.target_id &&
        hoverEdge.edge.predicate === e.predicate;
      if (isExactSelected || isExactHovered) {
        const labelX = 0.125 * ax + 0.375 * c1x + 0.375 * c2x + 0.125 * bx;
        const labelY = 0.125 * ay + 0.375 * c1y + 0.375 * c2y + 0.125 * by;
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(e.predicate).width + 10;
        ctx.fillStyle = "rgba(10, 10, 13, 0.94)";
        ctx.fillRect(labelX - tw / 2, labelY - 8, tw, 16);
        ctx.strokeStyle = isExactSelected ? "rgba(255,255,255,0.75)" : `rgba(${st.rgb}, 0.55)`;
        ctx.lineWidth = 0.85;
        ctx.strokeRect(labelX - tw / 2 + 0.5, labelY - 7.5, tw - 1, 15);
        ctx.fillStyle = "rgba(238, 240, 246, 0.94)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(e.predicate, labelX, labelY);
        textBoxes.push([labelX - tw / 2 - 4, labelY - 10, labelX + tw / 2 + 4, labelY + 10]);
      }
      ctx.restore();

      edgeHits.push({
        sel: { kind: "edge", edge: e },
        pts: sampleCubic(ax, ay, c1x, c1y, c2x, c2y, bx, by, 8),
      });
    };

    // Order view: one solid line from what comes first (below) to what waits for it (above).
    // The arrow always points at the later task, whichever way the predicate is written.
    const ringScale = Math.max(0.55, Math.min(1.3, Math.sqrt(cam.zoom)));
    const drawOrderEdge = (o: OrderEdge) => {
      const a = layout.byId.get(o.before);
      const b = layout.byId.get(o.after);
      if (!a || !b) return;
      const route = routeOf(a, b);
      const [ax, ay] = route[0];
      const [bx, by] = route[route.length - 1];
      const qy = route[route.length - 2][1];
      const sel: SelectedEdge = { kind: "edge", edge: o.edge };
      const exact = edgeEquals(activeEdge, sel);
      // Ties inside a cycle bow down so that both directions stay visible
      const sag = o.inCycle ? 34 + Math.abs(bx - ax) * 0.12 : 0;
      const c1x = ax + (bx - ax) * 0.3;
      const c1y = ay + (bx > ax ? sag : -sag);
      const c2x = o.inCycle ? ax + (bx - ax) * 0.7 : bx;
      const c2y = o.inCycle ? by + (bx > ax ? sag : -sag) : by - (by - qy) * 0.45;
      const rgb = o.inCycle ? "200, 116, 120" : "240, 242, 248";
      // The way already walked is quiet, the way ahead leads the eye
      const walked = ["done", "closed"].includes(metaOf(b.node.status).group);
      const ahead = orderSteps?.next.has(b.id) ?? false;
      const alpha = (walked && !o.inCycle ? 0.5 : 0.95) * Math.max(focusDim, 0.4);
      ctx.save();
      ctx.strokeStyle = exact ? "#ffffff" : `rgba(${rgb}, ${alpha})`;
      ctx.lineWidth = exact || ahead ? 2.4 : walked ? 1.3 : 1.9;
      let pts: [number, number][];
      if (o.inCycle) {
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, bx, by);
        pts = sampleCubic(ax, ay, c1x, c1y, c2x, c2y, bx, by, 8);
      } else {
        pts = traceRoute(route);
      }
      ctx.stroke();
      // The arrow stops before the point of a pin, on the line itself
      const pinned = wearsPin(b.node);
      let ang = Math.atan2(by - c2y, bx - c2x);
      let tipX = bx - Math.cos(ang) * 9;
      let tipY = by - Math.sin(ang) * 9;
      if (pinned) {
        const ring = b.directChildrenCount > 0 ? Math.max(10.5, b.ringRadius * ringScale) : 0;
        const outer = ring > 0 && b.subtreeSize > b.directChildrenCount + 1 ? ring + 4 : ring;
        const tip = pointBefore(pts, Math.max(17, outer * PIN_TIP + 3));
        [tipX, tipY] = tip.at;
        ang = tip.angle;
      }
      drawArrow(ctx, [tipX, tipY], ang, 8, exact ? "#ffffff" : `rgba(${rgb}, ${alpha})`);
      ctx.restore();
      edgeHits.push({ sel, pts });
    };

    const focusedEdgeKeys = new Set<string>();
    for (const o of orderBloom?.orderEdges ?? []) {
      focusedEdgeKeys.add(`${o.edge.source_id}|${o.edge.target_id}|${o.edge.predicate}`);
    }
    for (const e of orderBloom?.sideEdges ?? []) {
      focusedEdgeKeys.add(`${e.source_id}|${e.target_id}|${e.predicate}`);
    }
    if (lineage) {
      for (const e of lineage.relatedEdges) {
        focusedEdgeKeys.add(`${e.source_id}|${e.target_id}|${e.predicate}`);
      }
    }

    // 6a. At rest: ZERO resting intra-project task_edges cobweb!
    //     When a project canopy is open, surface cross-project order links (`depends_on` / `next_after` / `blocks`)
    //     quietly as whisper-thin dashed arcs curving gently out of the corridor without slicing through branches.
    if (canopy && canopy.t > 0.25 && showEdges && !orderBloom && canopy.plan.crossOrderEdges.length > 0) {
      const crossAlpha = 0.14 * canopy.t * (1 - focusDim * 0.78);
      if (crossAlpha > 0.015) {
        const [cLWorld, cRWorld] = canopy.plan.corridorAt(canopy.t);
        const cL = toScreenX(cLWorld, cam, w);
        const cR = toScreenX(cRWorld, cam, w);
        ctx.save();
        ctx.lineWidth = 0.75;
        ctx.setLineDash([3, 4]);
        for (const item of canopy.plan.crossOrderEdges) {
          const e = item.edge;
          const k = `${e.source_id}|${e.target_id}|${e.predicate}`;
          if (focusedEdgeKeys.has(k) || (hoverAlpha > 0.02 && hGlow.edgeKeys.has(`e:${k}`))) continue;
          const a = layout.byId.get(e.source_id);
          const b = layout.byId.get(e.target_id);
          if (!a || !b) continue;
          const pa = worldPosOf(a);
          const pb = worldPosOf(b);
          const ax = toScreenX(pa.x, cam, w);
          const ay = toScreenY(pa.y, cam, h);
          const bx = toScreenX(pb.x, cam, w);
          const by = toScreenY(pb.y, cam, h);
          if (Math.max(ax, bx) < RULER_W - 60 || Math.min(ax, bx) > w + 60) continue;
          if (Math.max(ay, by) < -60 || Math.min(ay, by) > h + 60) continue;
          // Guide the arc cleanly through the corridor's near wall so it never slashes through active clusters
          const goingRight = bx >= ax;
          const wallX = goingRight ? cR : cL;
          const c1x = item.localIsSource ? wallX : ax + (bx - ax) * 0.35;
          const c2x = item.localIsSource ? bx - (bx - wallX) * 0.45 : wallX;
          const c1y = ay + (by - ay) * 0.22;
          const c2y = ay + (by - ay) * 0.78;
          ctx.strokeStyle = `rgba(186, 194, 214, ${crossAlpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.bezierCurveTo(c1x, c1y, c2x, c2y, bx, by);
          ctx.stroke();
          const ang = Math.atan2(by - c2y, bx - c2x);
          drawArrow(ctx, [bx - Math.cos(ang) * 7, by - Math.sin(ang) * 7], ang, 4.5, `rgba(186, 194, 214, ${(crossAlpha * 1.4).toFixed(3)})`);
          edgeHits.push({
            sel: { kind: "edge", edge: e },
            pts: sampleCubic(ax, ay, c1x, c1y, c2x, c2y, bx, by, 7),
          });
        }
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // Hover-revealed trunk-bundled task_edges (full predicate texture & arrowheads on hover!)
    if (showEdges && hoverAlpha > 0.02) {
      for (const e of layout.edges) {
        const k = `${e.source_id}|${e.target_id}|${e.predicate}`;
        if (focusedEdgeKeys.has(k)) continue;
        if (orderBloom && !(orderBloom.targets.has(e.source_id) && orderBloom.targets.has(e.target_id))) continue;
        if (hGlow.edgeKeys.has(`e:${k}`)) {
          drawBundledTaskEdge(e, false, false, hoverAlpha);
        }
      }
    }

    // Focus time hairline + trunk-bundled highlighted task_edges on explicit click
    if (lineage) {
      const focusNode = layout.byId.get(lineage.focusId);
      if (focusNode && !orderBloom) {
        const fy = toScreenY(focusNode.y, cam, h);
        if (fy >= 0 && fy <= h) {
          ctx.strokeStyle = "rgba(226, 228, 234, 0.20)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(RULER_W, fy);
          ctx.lineTo(w, fy);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      if (showEdges) {
        if (orderBloom) {
          for (const o of orderBloom.orderEdges) drawOrderEdge(o);
          for (const e of orderBloom.sideEdges) {
            drawBundledTaskEdge(e, true, edgeEquals(activeEdge, { kind: "edge", edge: e }), 0);
          }
        }
        for (const e of orderBloom ? [] : lineage.relatedEdges) {
          const isExact = edgeEquals(activeEdge, { kind: "edge", edge: e });
          drawBundledTaskEdge(e, true, isExact, 0);
        }
      }
    }

    edgeHitsRef.current = edgeHits;

    // 7. Nodes: Form-over-Color Geometry + MACE Direct-Child Rings + Calm Hover Glow
    const hits: NodeHit[] = [];
    const champCandidates: LabelCandidate[] = [];
    const nodeByChampId = new Map<string, { ln: LayoutNode; sx: number; sy: number; r: number }>();

    const isStreets = tier === "streets";
    const showPreviewLine = cam.zoom >= 1.85;
    const deferredStreetsCards: {
      ln: LayoutNode;
      sx: number;
      sy: number;
      isFocus: boolean;
      isSelected: boolean;
      isHit: boolean;
      isPulled: boolean;
    }[] = [];

    // Brightness means status only: priority keeps its marks but does not fade a task
    const priorityOf = (ln: LayoutNode) => ({ ...priorityMeta(ln.node.priority), alpha: 1 });
    const nowMs = Date.now();

    const renderNodes: LayoutNode[] = [];
    for (const ln of layout.nodes) {
      if (!visible.has(ln.id)) continue;
      const p = worldPosOf(ln);
      const sx = toScreenX(p.x, cam, w);
      const sy = toScreenY(p.y, cam, h);
      if (sx < RULER_W - 140 || sx > w + 140 || sy < -80 || sy > h + 80) continue;
      renderNodes.push(ln);
    }

    // Marks grow only as far as their neighbours let them; the background does not press on an open group
    const roomOf = roomAround(
      (focusBloom || cam.zoom >= 0.55 ? renderNodes : [])
        .filter((ln) => !focusBloom || focusBloom.targets.has(ln.id))
        .map((ln) => {
          const p = worldPosOf(ln);
          return { id: ln.id, x: toScreenX(p.x, cam, w), y: toScreenY(p.y, cam, h) };
        }),
    );

    const pinPoints: { id: string; box: [number, number, number, number] }[] = [];
    // Open work lies on top of the finished
    if (!isStreets) renderNodes.sort((a, b) => haloOf(a.node.status) - haloOf(b.node.status));
    if (isStreets) {
      renderNodes.sort((a, b) => {
        const score = (n: LayoutNode) => {
          if (n.id === activeFocusId || n.id === selectedId) return 10000;
          if (lineage?.focusIds.has(n.id)) return 9000;
          if (focusBloom?.targets.has(n.id)) return 6500;
          if (lineage?.allHighlighted.has(n.id)) return 5000;
          if (searchMatches?.has(n.id)) return 4000;
          return n.directChildrenCount * 40 + (n.node.has_pin ? 200 : 0) + (6 - n.node.priority) * 20;
        };
        return score(b) - score(a);
      });
    }

    for (const ln of renderNodes) {
      const p = worldPosOf(ln);
      const sx = toScreenX(p.x, cam, w);
      const sy = toScreenY(p.y, cam, h);

      const isFocus = ln.id === activeFocusId || Boolean(lineage?.focusIds.has(ln.id));
      const isSelected = ln.id === selectedId;
      const inBloom = focusBloom?.targets.has(ln.id) ?? false;
      const isPulled = focusBloom?.pulledSet.has(ln.id) ?? false;
      // Order view: the ends of folded relations stay in the background with everybody else
      const inLin = inBloom || (!orderBloom && (lineage?.allHighlighted.has(ln.id) ?? false));
      const isHit = searchMatches?.has(ln.id) ?? false;
      const isHovered = ln.id === hoverId;
      const isHoverNeighbor = hoverAlpha > 0.02 && hGlow.ids.has(ln.id);
      const inScope = !hasScopeLens || matchesScopeLens(ln);

      // Inside an unfolded Far-View Canopy, lone finished tasks dissolve cleanly into the Concept 2 Spine Density
      // Ticks (±2..9px) unless hovered, focused, searched, or zoomed all the way into Streets cards.
      let canopyNodeMul = 1;
      if (canopy && canopy.t > 0.05) {
        if (ln.groupKey === canopy.plan.project) {
          if (
            canopy.plan.loneDoneSet.has(ln.id) &&
            !isFocus &&
            !isSelected &&
            !isHovered &&
            !isHit &&
            (!isStreets || (hasFocus && !inLin))
          ) {
            if (canopy.t >= 0.9) continue;
            canopyNodeMul = (1 - canopy.t) * 0.78;
          }
        } else if (!hasFocus && !isHovered && !isHit) {
          canopyNodeMul = 1 - 0.32 * canopy.t;
        }
      }

      // CRITICAL: dim NEVER triggers from hover! Only explicit click focus, search, or scope lens.
      const { dim, alpha: rawLight } = nodeLight({
        isPicked: isFocus || isSelected,
        isHovered,
        hasFocus,
        inGroup: inLin,
        hasSearch: searchIsOpen(searchMatches, activeFocusId),
        isHit,
        over: ["done", "closed"].includes(metaOf(ln.node.status).group),
        outOfScope: hasScopeLens && !inScope,
        focusDim,
        rest: orderBloom ? 0.07 : 0.16,
      });
      const light = rawLight * canopyNodeMul;
      const halo = haloOf(ln.node.status);
      const goesOn = ln.isActiveAgent && isGoingOn(ln.node.status, ln.node.updated_at, nowMs);

      // Subtle vertical lifespan fiber
      if (ln.endY !== null && !(orderBloom && inBloom) && (isFocus || isSelected || (isStreets && !dim))) {
        const sEndY = toScreenY(ln.endY, cam, h);
        if (Math.abs(sEndY - sy) > 3) {
          ctx.strokeStyle = isFocus
            ? "rgba(238, 240, 246, 0.52)"
            : "rgba(196, 198, 206, 0.16)";
          ctx.lineWidth = isFocus ? 1.35 : 0.9;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx, sEndY);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(sx - 3, sEndY);
          ctx.lineTo(sx + 3, sEndY);
          ctx.stroke();
        }
      }

      // Close-up Streets Zoom: defer inline glass preview cards to foreground pass
      if (isStreets && !dim) {
        const cardW = showPreviewLine ? 222 : 178;
        const cardH = showPreviewLine ? 58 : 40;
        const cx0 = sx - cardW / 2;
        const cy0 = sy - cardH / 2;
        const cx1 = cx0 + cardW;
        const cy1 = cy0 + cardH;

        const collides =
          !isFocus &&
          placedBoxes.some(
            ([ox0, oy0, ox1, oy1]) => cx0 - 3 < ox1 && cx1 + 3 > ox0 && cy0 - 3 < oy1 && cy1 + 3 > oy0,
          );

        if (!collides && cx0 >= RULER_W + 2 && cx1 <= w - 4 && cy0 >= 50 && cy1 <= h - 40) {
          placedBoxes.push([cx0 - 2, cy0 - 2, cx1 + 2, cy1 + 2]);
          // Reserve card footprint in textBoxes too so Pass 8 hub labels NEVER overlap Streets cards!
          textBoxes.push([cx0 - 4, cy0 - 4, cx1 + 4, cy1 + 4]);
          deferredStreetsCards.push({ ln, sx, sy, isFocus, isSelected, isHit, isPulled });
          hits.push({
            id: ln.id,
            kind: "rect",
            x0: cx0,
            y0: cy0,
            x1: cx1,
            y1: cy1,
            priority: RECT_PRIORITY.CARD,
          });
          continue;
        }
      }

      const coreR = markRadius({
        children: ln.directChildrenCount,
        priority: ln.node.priority,
        over: ["done", "closed"].includes(metaOf(ln.node.status).group),
        opened: inBloom || isFocus || isSelected,
        zoom: cam.zoom,
        room: roomOf.get(ln.id) ?? 0,
      });
      // The ring of children keeps off the mark, or it would read as one more step of the work
      const ringR = ln.directChildrenCount > 0 ? Math.max(coreR + 4, ln.ringRadius * ringScale) : 0;

      // Every line around a task repeats its form: a circle would say "media" about any of them
      const kind = kindOf(ln.node);
      const pinned = wearsPin(ln.node);
      const contour = (r: number, stroke: string, width: number, dash?: [number, number]) =>
        drawContour(ctx, sx, sy, kind, r, stroke, width, dash, pinned);

      ctx.save();
      ctx.globalAlpha = light;

      const coreAlpha = ctx.globalAlpha;
      // Calm Hover smooth luminous halo (zero strobe — illuminates hovered node + direct neighbors softly!)
      if (isHoverNeighbor && !dim) {
        const haloR = Math.max(coreR + 10, ringR * 1.48 + 4);
        const hStrength = isHovered ? hoverAlpha * 0.34 : hoverAlpha * 0.16;
        const glow = ctx.createRadialGradient(sx, sy, coreR * 0.6, sx, sy, haloR);
        glow.addColorStop(0, `rgba(242, 244, 248, ${hStrength})`);
        glow.addColorStop(1, "rgba(242, 244, 248, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sx, sy, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      // From far away the rings of hundreds of finished tasks would add up to white
      ctx.globalAlpha = coreAlpha * (isHovered ? 1 : tier === "countries" ? halo * halo : halo);

      // Hub ring strictly scaled by directChildrenCount
      if (isHit) {
        // What the search found has its light, with children or without
        const hitGlowR = Math.max(ringR * 1.55, coreR + 10);
        const glow = ctx.createRadialGradient(sx, sy, coreR, sx, sy, hitGlowR);
        glow.addColorStop(0, "rgba(238, 240, 246, 0.26)");
        glow.addColorStop(1, "rgba(238, 240, 246, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sx, sy, hitGlowR, 0, Math.PI * 2);
        ctx.fill();
      }
      if (ringR > 0) {
        const ringLight = isHovered
          ? `rgba(244, 245, 250, ${0.55 + hoverAlpha * 0.4})`
          : isHit
            ? "rgba(236, 238, 244, 0.85)"
            : unfoldedIds.has(ln.id) || inBloom
              ? "rgba(222, 224, 232, 0.66)"
              : HUB_RING;
        // A pin is seen first by its outer line: it stands at the full light of the task, also of a finished one
        if (pinned) ctx.globalAlpha = coreAlpha;
        contour(ringR, ringLight, pinned ? 1.7 : 0.95);

        // Outer delicate dashed depth halo if subtree has nested grandchildren
        if (ln.subtreeSize > ln.directChildrenCount + 1 && !dim) {
          contour(ringR + 4, "rgba(198, 200, 208, 0.22)", 0.75, [2, 3]);
        }

        if (foldedHubs.has(ln.id) && ringR >= 8 && !dim) {
          ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = "rgba(224, 226, 234, 0.82)";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(`+${ln.directChildrenCount}`, sx, sy - ringR - 6.5);
        }
      }

      // Summoned flank relative ring cue during Focus Bloom
      if (isPulled && !dim) {
        contour(Math.max(coreR + 5.5, ringR + 4), "rgba(226, 228, 236, 0.56)", 0.9, [2, 2]);
      }

      // The task itself: kind, state and pin in one mark
      ctx.globalAlpha = coreAlpha;
      drawMark(ctx, sx, sy, markLayers(kind, ln.node.status, pinned, coreR));
      // The picked task gets its own static mark (corners), never the light of live work
      if (isFocus || isSelected) {
        const m = Math.max(coreR, ringR) + 7;
        ctx.strokeStyle = "rgba(248, 249, 252, 0.95)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.moveTo(sx + cx * m, sy + cy * (m - 5));
          ctx.lineTo(sx + cx * m, sy + cy * m);
          ctx.lineTo(sx + cx * (m - 5), sy + cy * m);
        }
        ctx.stroke();
      }
      ctx.restore();

      // Slow Breathing Luminous White Pulse for active agents (motion > color; zero yellow!)
      if (goesOn && !dim) {
        ctx.save();
        const breath = 0.5 + 0.5 * Math.sin(performance.now() * 0.0022);
        const beaconR = Math.max(coreR + 6.5, ringR + 4.5);

        // Soft ambient white breathing aura
        const auraR = beaconR + 10 + breath * 6;
        const aura = ctx.createRadialGradient(sx, sy, coreR * 0.5, sx, sy, auraR);
        aura.addColorStop(0, `rgba(255, 255, 255, ${0.14 + breath * 0.16})`);
        aura.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(sx, sy, auraR, 0, Math.PI * 2);
        ctx.fill();

        // Steady breathing inner white ring
        contour(beaconR, `rgba(250, 252, 255, ${0.42 + breath * 0.48})`, 1.25);

        // Gently expanding & fading gossamer white sonar ring
        contour(beaconR + 2 + breath * 9, `rgba(255, 255, 255, ${(1 - breath) * 0.44})`, 0.9);

        const callsign = `◉ ${ln.node.assigned_to || "active"}`;
        const nearbySameRole = placedBeaconBadges.some(
          (b) => b.role === callsign && Math.hypot(b.sx - sx, b.sy - sy) < 46,
        );
        if (!nearbySameRole) {
          ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          const bw = ctx.measureText(callsign).width + 10;
          const bh = 16;
          const bx = Math.max(RULER_W + 6, Math.min(w - bw - 8, sx - bw / 2));
          let by = sy - beaconR - bh - 4;
          const overlapsBeacon = (yTry: number) =>
            textBoxes.some(
              ([ox0, oy0, ox1, oy1]) => bx < ox1 && bx + bw > ox0 && yTry < oy1 && yTry + bh > oy0,
            );
          if (overlapsBeacon(by)) by = sy + beaconR + 4;
          if (by >= 48 && by + bh <= h - 36 && !overlapsBeacon(by)) {
            drawRoundedRect(ctx, bx, by, bw, bh, 4);
            ctx.fillStyle = "rgba(14, 15, 19, 0.94)";
            ctx.fill();
            ctx.strokeStyle = `rgba(246, 248, 252, ${0.42 + breath * 0.36})`;
            ctx.lineWidth = 0.9;
            ctx.stroke();
            ctx.fillStyle = `rgba(250, 252, 255, ${0.84 + breath * 0.16})`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(callsign, bx + bw / 2, by + bh / 2);
            placedBoxes.push([bx - 2, by - 2, bx + bw + 2, by + bh + 2]);
            textBoxes.push([bx - 3, by - 3, bx + bw + 3, by + bh + 3]);
            placedBeaconBadges.push({ role: callsign, sx, sy });
            hits.push({
              id: ln.id,
              kind: "rect",
              x0: bx - 2,
              y0: by - 2,
              x1: bx + bw + 2,
              y1: by + bh + 2,
              priority: RECT_PRIORITY.BEACON,
            });
          }
        }
        ctx.restore();
      }

      const statusGroup = metaOf(ln.node.status).group;
      const hitLayer =
        isFocus || isSelected || isHit
          ? HIT_LAYER.FOCUS
          : goesOn || ln.isActiveAgent
            ? HIT_LAYER.ACTIVE
            : dim
              ? HIT_LAYER.DIM
              : statusGroup === "done" || statusGroup === "closed"
                ? HIT_LAYER.DONE
                : HIT_LAYER.OPEN;
      const visualR = Math.max(coreR, ringR);
      const hitR = Math.max(9, Math.min(26, ringR || coreR + 6));
      hits.push({ id: ln.id, kind: "circle", sx, sy, visualR, hitR, layer: hitLayer });
      if (!dim) {
        const nr = Math.max(coreR + 2, ringR * 0.7);
        placedBoxes.push([sx - nr, sy - nr, sx + nr, sy + nr]);
        if (pinned) {
          // Titles keep off the point of a pin
          const outer = Math.max(coreR, ringR);
          const point: [number, number, number, number] = [sx - outer * 0.6, sy + nr, sx + outer * 0.6, sy + outer * PIN_TIP + 2];
          placedBoxes.push(point);
          pinPoints.push({ id: ln.id, box: point });
        }
      }

      // Register candidate for VETKA 3D Label Championship
      // Order view: a finished leaf has no title of its own until it is hovered or picked
      const isOpen = !["done", "closed"].includes(metaOf(ln.node.status).group);
      const isQuiet = Boolean(orderBloom) && !isOpen && ln.directChildrenCount === 0 && !isFocus && !isSelected && !isHovered;
      const isStep = orderSteps ? orderSteps.now.has(ln.id) || orderSteps.ahead.has(ln.id) : false;
      if ((!dim && !isQuiet) || isFocus || isSelected || isHovered) {
        const isAlert =
          ln.node.status === "needs_fix" ||
          ln.node.status === "blocked" ||
          ln.node.status === "failed";
        const rMax = Math.max(ringR, coreR);
        champCandidates.push({
          id: ln.id,
          // Order view: titles look for their own free place below, the contest only ranks them
          sx: orderBloom ? sx : sx + rMax + 72,
          sy,
          width: orderBloom ? 16 : isFocus ? 220 : 175,
          height: isFocus ? 30 : 18,
          directChildrenCount: ln.directChildrenCount,
          subtreeSize: ln.subtreeSize,
          priority: ln.node.priority,
          hasPin: Boolean(ln.node.has_pin),
          isActiveAgent: ln.isActiveAgent,
          isAlert: isAlert || (Boolean(orderBloom) && isOpen),
          isFocused: orderBloom
            ? isFocus || isSelected || isStep || isPulled || isAlert
            : isFocus || isSelected || isPulled || (hasFocus && inLin && ln.directChildrenCount >= 1),
          isHovered,
        });
        // A title keeps clear of everything drawn around the task, the light of live work included
        nodeByChampId.set(ln.id, { ln, sx, sy, r: Math.max(rMax, goesOn || isPulled ? coreR + 6.5 : 0) });
      }
    }

    // 7a-fg. Render deferred Streets Glass Preview Cards cleanly ON TOP of sibling rings (neutral obsidian)
    for (const c of deferredStreetsCards) {
      const { ln, sx, sy, isFocus, isSelected, isHit, isPulled } = c;
      const pMeta = priorityOf(ln);
      const stColor = colorOf(ln.node.status);
      const cardW = showPreviewLine ? 222 : 178;
      const cardH = showPreviewLine ? 58 : 40;
      const cx0 = sx - cardW / 2;
      const cy0 = sy - cardH / 2;

      ctx.save();
      ctx.globalAlpha = isFocus ? 1 : pMeta.alpha * (0.5 + 0.5 * haloOf(ln.node.status));
      drawRoundedRect(ctx, cx0, cy0, cardW, cardH, 6);
      ctx.fillStyle = isFocus || isSelected ? "rgba(18, 19, 24, 0.97)" : "rgba(12, 12, 16, 0.94)";
      ctx.fill();
      ctx.strokeStyle =
        isFocus || isSelected
          ? "rgba(248, 249, 252, 0.92)"
          : isHit
            ? "rgba(232, 234, 240, 0.8)"
            : isPulled
              ? "rgba(222, 224, 232, 0.56)"
              : pMeta.stroke;
      ctx.lineWidth = isFocus || isSelected ? 1.5 : pMeta.borderWidth;
      if (isPulled && !isFocus) ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Monochrome accent edge (warm gold active / terracotta alert / matte silver otherwise)
      ctx.fillStyle = stColor;
      ctx.fillRect(cx0 + 1, cy0 + 6, 2, cardH - 12);

      const padL = cx0 + 9;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = pMeta.text;
      const pTag = `${pMeta.mark ? pMeta.mark : ""}${pMeta.label}`;
      ctx.fillText(pTag, padL, cy0 + 12.5);
      const pTagW = ctx.measureText(pTag).width + 5;

      ctx.fillStyle = stColor;
      drawMark(ctx, padL + pTagW + 4, cy0 + 12, markLayers(kindOf(ln.node), ln.node.status, false, 5));

      ctx.font = `${isFocus || ln.node.priority <= 1 ? 600 : 500} 11px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
      ctx.fillStyle = isFocus ? "#ffffff" : colorOf(ln.node.status);
      const titleMax = showPreviewLine ? 27 : 21;
      ctx.fillText(clipLabel(titleOf(ln), titleMax), padL + pTagW + 12, cy0 + 12.5);

      const metaParts: string[] = [];
      if (isPulled) metaParts.push("⇄");
      if (ln.node.assigned_to) metaParts.push(ln.node.assigned_to);
      metaParts.push(formatShortDate(ln.createdMs));
      if (ln.directChildrenCount > 0) metaParts.push(`↳${ln.directChildrenCount}`);
      if (ln.edgeCount > 0) metaParts.push(`⇄${ln.edgeCount}`);
      if (ln.node.has_pin) metaParts.push("◈");
      ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = "rgba(156, 160, 168, 0.84)";
      ctx.fillText(clipLabel(metaParts.join(" · "), showPreviewLine ? 34 : 27), padL, cy0 + 28);

      if (showPreviewLine) {
        const prev = (ln.node.preview ?? "").trim() || `${ln.project} · ${ln.node.status}`;
        ctx.font = '10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
        ctx.fillStyle = "rgba(182, 185, 194, 0.72)";
        ctx.fillText(clipLabel(prev, 34), padL, cy0 + 44.5);
      }
      ctx.restore();
    }

    // 7a-landmarks: removed in v0.10 (all project names live on the unified single-line Territory Horizon Rail)
    const landmarkBoxes: [number, number, number, number][] = [];

    // 7a-canopy. Render quiet Crown Header Pills ON TOP (only for wide crowns / focused branch, collision-checked)
    const canopyHeaderBoxes: [number, number, number, number][] = [...landmarkBoxes];
    deferredCanopyHeaders.sort(
      (a, b) => (b.isActiveBranch ? 1 : 0) - (a.isActiveBranch ? 1 : 0) || b.subtreeSize - a.subtreeSize,
    );
    const maxCrownPills = tier === "countries" ? 6 : 10;
    let drawnCrownPills = 0;
    for (const ch of deferredCanopyHeaders) {
      if (!ch.isActiveBranch && drawnCrownPills >= maxCrownPills) continue;
      ctx.save();
      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      const pillW = Math.min(248, ctx.measureText(ch.label).width + 12);
      const pillH = 15;
      const px = Math.max(RULER_W + 4, Math.min(w - pillW - 6, (ch.sx0 + ch.sx1) * 0.5 - pillW * 0.5));
      let py = Math.max(52, Math.min(h - 46, ch.sy0 - pillH - 2));

      // Even for the active branch pill, nudge cleanly past any Project Landmark box so they never collide!
      if (ch.isActiveBranch) {
        for (const [ax0, ay0, ax1, ay1] of landmarkBoxes) {
          if (px < ax1 && px + pillW > ax0 && py < ay1 && py + pillH > ay0) {
            const below = ay1 + 4;
            const above = ay0 - pillH - 4;
            py = below + pillH <= h - 46 ? below : Math.max(52, above);
          }
        }
      }

      const overlaps =
        !ch.isActiveBranch &&
        canopyHeaderBoxes.some(
          ([ax0, ay0, ax1, ay1]) => px < ax1 && px + pillW > ax0 && py < ay1 && py + pillH > ay0,
        );
      if (!overlaps) {
        canopyHeaderBoxes.push([px - 3, py - 3, px + pillW + 3, py + pillH + 3]);
        placedBoxes.push([px - 1, py - 1, px + pillW + 1, py + pillH + 1]);
        textBoxes.push([px - 3, py - 3, px + pillW + 3, py + pillH + 3]);
        drawRoundedRect(ctx, px, py, pillW, pillH, 4);
        ctx.fillStyle = ch.isActiveBranch ? "rgba(18, 18, 22, 0.96)" : "rgba(11, 11, 14, 0.90)";
        ctx.fill();
        ctx.strokeStyle = ch.isActiveBranch
          ? "rgba(238, 240, 246, 0.62)"
          : "rgba(206, 208, 216, 0.28)";
        ctx.lineWidth = 0.8;
        ctx.stroke();

        ctx.fillStyle = ch.isActiveBranch ? "#f2f3f7" : "rgba(216, 218, 226, 0.86)";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(ch.label, px + 6, py + pillH / 2 + 0.2);

        canopyHits.push({ rootId: ch.rootId, x0: px, y0: py, x1: px + pillW, y1: py + pillH });
        drawnCrownPills++;
      }
      ctx.restore();
    }
    // 7a-canopy-unfold. Calm corridor landmark labels strictly inside [cL, cR] for major living branches
    if (canopy && canopy.t > 0.82 && !isStreets && !hasFocus) {
      const [cLWorld, cRWorld] = canopy.plan.corridorAt(canopy.t);
      const cL = Math.max(RULER_W + 6, toScreenX(cLWorld, cam, w));
      const cR = Math.min(w - 8, toScreenX(cRWorld, cam, w));
      const spineSX = toScreenX(canopy.plan.spineXAt(canopy.t), cam, w);
      const labelFade = Math.min(1, (canopy.t - 0.82) / 0.18);
      const majorCandidates = canopy.plan.branches
        .filter((b) => b.isLive && b.isMajor)
        .sort((a, b) => b.doi - a.doi || b.members.length - a.members.length);
      let drawnCorridorLabels = 0;
      ctx.save();
      ctx.font = '500 10px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif';
      for (const br of majorCandidates) {
        if (drawnCorridorLabels >= 8) break;
        const anchorNode = layout.byId.get(br.anchorNodeId) ?? layout.byId.get(br.rootId);
        if (!anchorNode) continue;
        const ap = worldPosOf(anchorNode);
        const ax = toScreenX(ap.x, cam, w);
        const ay = toScreenY(ap.y, cam, h);
        if (ay < 54 || ay > h - 52 || ax < RULER_W || ax > w) continue;
        const tw = ctx.measureText(br.label).width + 10;
        const lx =
          br.side < 0
            ? Math.max(cL + 6, Math.min(spineSX - tw - 8, ax - tw * 0.35))
            : Math.max(spineSX + 8, Math.min(cR - tw - 6, ax - tw * 0.65));
        if (lx + tw > w - 8 || lx < RULER_W + 4) continue;
        const ly = Math.max(54, Math.min(h - 52, ay - 10));
        const bx0 = lx;
        const by0 = ly - 7.5;
        const bx1 = lx + tw;
        const by1 = ly + 7.5;
        if (textBoxes.some(([ox0, oy0, ox1, oy1]) => bx0 < ox1 + 5 && bx1 > ox0 - 5 && by0 < oy1 + 4 && by1 > oy0 - 4)) {
          continue;
        }
        textBoxes.push([bx0 - 2, by0 - 2, bx1 + 2, by1 + 2]);
        canopyHits.push({ rootId: br.rootId, x0: bx0, y0: by0, x1: bx1, y1: by1 });
        ctx.globalAlpha = labelFade;
        drawRoundedRect(ctx, bx0, by0, tw, 15, 3);
        ctx.fillStyle = "rgba(7, 8, 11, 0.88)";
        ctx.fill();
        ctx.strokeStyle = br.handCount > 0 ? "rgba(207, 184, 168, 0.38)" : "rgba(182, 192, 214, 0.22)";
        ctx.lineWidth = 0.75;
        ctx.stroke();
        ctx.fillStyle = "#d8dce6";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(br.label, bx0 + 5, ly + 0.2);
        drawnCorridorLabels++;
      }
      ctx.restore();
    }
    canopyHitsRef.current = canopyHits;

    // 7b. Time Capsules: dashed beam from created_at -> reveal_at + clickable Capsule Pill!
    for (const ln of layout.capsuleNodes) {
      if (!isNodeFilteredIn(ln)) continue;
      if (ln.capsuleRevealY === null || ln.capsuleRevealMs === null) continue;
      const p = worldPosOf(ln);
      const sx = toScreenX(p.x, cam, w);
      const sy = toScreenY(p.y, cam, h);
      const ry = toScreenY(ln.capsuleRevealY, cam, h);
      if (orderBloom?.targets.has(ln.id)) continue; // the beam runs along dates
      if (sx < RULER_W - 80 || sx > w + 80) continue;
      if (Math.max(sy, ry) < -40 || Math.min(sy, ry) > h + 40) continue;

      const isFocus = ln.id === activeFocusId || ln.id === selectedId || Boolean(lineage?.allHighlighted.has(ln.id));
      const dim = hasFocus && !isFocus;
      const future = ln.capsuleIsFuture;
      const alpha = dim ? 0.12 : future ? 0.92 : isFocus ? 0.85 : 0.42;

      ctx.save();
      ctx.strokeStyle = future
        ? `rgba(220, 222, 230, ${alpha * 0.72})`
        : `rgba(166, 168, 176, ${alpha * 0.5})`;
      ctx.lineWidth = future || isFocus ? 1.15 : 0.8;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, ry);
      ctx.stroke();
      ctx.setLineDash([]);

      if ((future || isFocus || tier !== "countries") && ry >= 24 && ry <= h - 18) {
        const capLabel = `${future ? "⧗" : "✓"} ${formatShortDate(ln.capsuleRevealMs)}`;
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const pw = ctx.measureText(capLabel).width + 12;
        const ph = 16;
        let px = Math.max(RULER_W + 6, Math.min(w - pw - 8, sx - pw / 2));
        const py = Math.max(54, Math.min(h - 46 - ph, ry - ph / 2));
        // Nudge capsule pill cleanly beside any colliding Project Landmark pill (e.g. HARNESS crown)
        for (const [ax0, ay0, ax1, ay1] of landmarkBoxes) {
          if (px < ax1 && px + pw > ax0 && py < ay1 && py + ph > ay0) {
            px = ax1 + 6 + pw <= w - 8 ? ax1 + 6 : Math.max(RULER_W + 6, ax0 - pw - 6);
          }
        }
        drawRoundedRect(ctx, px, py, pw, ph, 8);
        ctx.fillStyle = future ? "rgba(16, 16, 20, 0.95)" : "rgba(12, 12, 15, 0.86)";
        ctx.fill();
        ctx.strokeStyle = future
          ? `rgba(232, 234, 242, ${alpha})`
          : `rgba(176, 178, 186, ${alpha * 0.65})`;
        ctx.lineWidth = future || isFocus ? 1.05 : 0.8;
        ctx.stroke();
        ctx.fillStyle = future ? "#eef0f5" : `rgba(186, 188, 196, ${alpha})`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(capLabel, px + pw / 2, py + ph / 2);
        placedBoxes.push([px - 2, py - 2, px + pw + 2, py + ph + 2]);
        textBoxes.push([px - 3, py - 3, px + pw + 3, py + ph + 3]);
        hits.push({
          id: ln.id,
          kind: "rect",
          x0: px,
          y0: py,
          x1: px + pw,
          y1: py + ph,
          priority: RECT_PRIORITY.CAPSULE,
        });
      }
      ctx.restore();
    }

    hitIndexRef.current = buildHitIndex(hits);

    // 8. VETKA 3D UI Label Championship (Hard Chain Gate + Inverse-Density Cap 6..24 + 10% Hysteresis + Foveated Spot)
    const { winners: champWinners, cap: champCap } = runLabelChampionship(champCandidates, {
      zoom: cam.zoom,
      vw: w,
      vh: h,
      visibleNodeCount: renderNodes.length,
      hysteresis: hysteresisRef.current,
      maxTaskLabelsOverride: orderBloom ? 30 : undefined,
    });
    let drawnLabels = 0;

    const [canopyGuardL, canopyGuardR] =
      canopy && canopy.t > 0.5 && !hasFocus
        ? canopy.plan.corridorAt(canopy.t).map((wx) => toScreenX(wx, cam, w))
        : [Infinity, -Infinity];

    for (const win of champWinners) {
      const entry = nodeByChampId.get(win.id);
      if (!entry) continue;
      const { ln, sx, sy, r } = entry;
      const isFocus = ln.id === activeFocusId || ln.id === selectedId || Boolean(lineage?.focusIds.has(ln.id));
      const isHovered = ln.id === hoverId;
      const isHub = ln.isHub;
      // Keep neighbor project labels cleanly outside the opened project's optical corridor
      if (
        canopy &&
        canopy.t > 0.5 &&
        !hasFocus &&
        !isHovered &&
        ln.groupKey !== canopy.plan.project &&
        sx + r + 90 > canopyGuardL &&
        sx - r - 12 < canopyGuardR
      ) {
        continue;
      }
      const pPrefix = ln.node.priority <= 1 ? `▲ ` : "";
      const pullPrefix = orderSteps?.next.has(ln.id) ? "next → " : focusBloom?.pulledSet.has(ln.id) ? `⇄ ` : "";
      const folded = orderBloom?.foldedSides.get(ln.id);
      const sideCount = folded ? ` ⇄${folded}` : "";

      const compose = (max: number) =>
        isHub && tier !== "streets"
          ? `${pullPrefix}${pPrefix}${clipLabel(titleOf(ln), Math.min(30, max))} · ↳${ln.directChildrenCount}${sideCount}`
          : `${pullPrefix}${pPrefix}${clipLabel(titleOf(ln), isFocus || isHovered ? 44 : Math.min(28, max))}${sideCount}`;
      let text = compose(44);

      const fontSize = isFocus || isHovered ? 12 : isHub ? 10.8 : 10.2;
      ctx.font = `${isFocus || isHovered || isHub ? 500 : 400} ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
      let tw = ctx.measureText(text).width;
      // Place label to the right, or flip cleanly to the left if close to right viewport edge (e.g. right-flank bloom relatives!)
      let preferLeft = sx + r + 7 + tw + 10 > w - 12;
      if (orderBloom && !isFocus && !isHovered) {
        // Order view: a title does not cover a task. Right, left, then the same with a short title.
        const free = (x0: number, x1: number) =>
          [...textBoxes, ...placedBoxes].every(
            ([ox0, oy0, ox1, oy1]) => x0 >= ox1 || x1 <= ox0 || sy - 8 >= oy1 || sy + 8 <= oy0,
          );
        let found = false;
        for (const max of [44, 18, 11]) {
          text = compose(max);
          tw = ctx.measureText(text).width;
          const side = [false, true].find((left) =>
            left
              ? sx - r - 11 - tw > RULER_W + 4 && free(sx - r - 11 - tw, sx - r - 5)
              : sx + r + tw + 17 < w - 10 && free(sx + r + 5, sx + r + tw + 13),
          );
          if (side !== undefined) {
            preferLeft = side;
            found = true;
            break;
          }
        }
        // The next step and what is stuck are named even when it is crowded
        const must = orderSteps?.next.has(ln.id) || metaOf(ln.node.status).group === "alert";
        if (!found && !must) continue;
      }
      if (isFocus || isHovered) {
        // The title of the picked task is always there: it goes to the side where it hides no pin
        const hides = (x0: number, x1: number) =>
          pinPoints.some(({ id, box }) => id !== ln.id && x0 < box[2] && x1 > box[0] && sy - 12 < box[3] && sy + 26 > box[1]);
        const right = hides(sx + r + 3, sx + r + tw + 17);
        const left = hides(sx - r - 13 - tw, sx - r - 2);
        if (!preferLeft && right && !left && sx - r - 13 - tw > RULER_W + 4) preferLeft = true;
        else if (preferLeft && left && !right && sx + r + tw + 17 < w - 10) preferLeft = false;
      }
      const lx = preferLeft ? sx - r - 7 - tw : sx + r + 7;
      const ly = sy;
      const bx0 = lx - 4;
      const by0 = ly - fontSize * 0.85;
      const bx1 = lx + tw + (preferLeft ? 3 : 8);
      const by1 = ly + fontSize * 0.85 + (isFocus ? 14 : 2);

      if (bx0 < RULER_W + 4 || bx1 > w - 10 || by0 < 54 || by1 > h - 46) continue;

      if (!isFocus && !isHovered) {
        let collides = false;
        for (const [ox0, oy0, ox1, oy1] of textBoxes) {
          if (bx0 < ox1 && bx1 > ox0 && by0 < oy1 && by1 > oy0) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
      }

      textBoxes.push([bx0 - 2, by0 - 2, bx1 + 2, by1 + 2]);
      drawnLabels++;

      if (!isFocus && !isHovered) ctx.globalAlpha = 0.5 + 0.5 * haloOf(ln.node.status);
      if (isFocus || isHovered || isHub || orderBloom || focusBloom?.pulledSet.has(ln.id)) {
        ctx.fillStyle = isFocus || isHovered ? "rgba(10, 10, 13, 0.94)" : "rgba(10, 10, 13, 0.84)";
        ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
      }

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle =
        isFocus || isHovered
          ? "#f8f9fc"
          : colorOf(ln.node.status);
      ctx.fillText(text, lx, ly);
      ctx.globalAlpha = 1;

      if (isFocus) {
        const waits = orderSteps?.waitsFor.get(ln.id)?.map((id) => layout.byId.get(id)!);
        const sub = waits
          ? `waits for: ${clipLabel(titleOf(waits[0]), 34)}${waits.length > 1 ? ` +${waits.length - 1}` : ""}`
          : `P${ln.node.priority} · ${ln.node.assigned_to || ln.node.status} · ${formatShortDate(ln.createdMs)}`;
        ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = "rgba(176, 180, 188, 0.86)";
        ctx.fillText(sub, lx, ly + fontSize + 1.5);
        textBoxes.push([bx0, by1, bx0 + ctx.measureText(sub).width + 6, by1 + 12]);
      }
    }
    labelStatsRef.current = { cap: champCap, drawn: drawnLabels };

    // 8b. Whisper-quiet Per-Project Spine Date Stamps (strictly collision-checked against all cards & labels!)
    if (deferredSpineDates.length > 0) {
      ctx.save();
      ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const sd of deferredSpineDates) {
        const tw = ctx.measureText(sd.label).width + 8;
        const bx0 = sd.sx - tw / 2;
        const by0 = sd.sy - 7;
        const bx1 = sd.sx + tw / 2;
        const by1 = sd.sy + 7;
        if (bx0 < RULER_W + 6 || bx1 > w - 8) continue;
        let collides = false;
        for (const [ox0, oy0, ox1, oy1] of textBoxes) {
          if (bx0 < ox1 && bx1 > ox0 && by0 < oy1 && by1 > oy0) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
        textBoxes.push([bx0 - 2, by0 - 2, bx1 + 2, by1 + 2]);
        drawRoundedRect(ctx, bx0, by0, tw, 14, 3);
        ctx.fillStyle = "rgba(8, 9, 12, 0.86)";
        ctx.fill();
        ctx.strokeStyle = `rgba(212, 216, 228, ${sd.alpha * 0.42})`;
        ctx.lineWidth = 0.7;
        ctx.stroke();
        ctx.fillStyle = `rgba(206, 210, 222, ${sd.alpha})`;
        ctx.fillText(sd.label, sd.sx, sd.sy);
      }
      ctx.restore();
    }

    // 8c. Live Interactive Hover Scrub Marker on a Project Timeline Spine
    if (hoveredSpine && hoveredSpine.sy >= 50 && hoveredSpine.sy <= h - 44) {
      ctx.save();
      const hx0 = Math.max(RULER_W, hoveredSpine.x0 - 6);
      const hx1 = Math.min(w, hoveredSpine.x1 + 6);
      const hy = Math.round(hoveredSpine.sy) + 0.5;
      ctx.strokeStyle = "rgba(232, 236, 246, 0.28)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(hx0, hy);
      ctx.lineTo(hx1, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Luminous pip on the project's timeline spine
      ctx.fillStyle = "#f8f9fc";
      ctx.beginPath();
      ctx.arc(hoveredSpine.sx, hy, 3.1, 0, Math.PI * 2);
      ctx.fill();

      // Compact floating scrub pill: "▶ HARNESS · Nov 12 · click to slice"
      const pillText = `▶ ${hoveredSpine.project} · ${formatShortDate(hoveredSpine.ms)} · slice`;
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const pw = ctx.measureText(pillText).width + 14;
      const ph = 18;
      const px =
        hoveredSpine.sx + 10 + pw < w - 10
          ? hoveredSpine.sx + 10
          : Math.max(RULER_W + 6, hoveredSpine.sx - 10 - pw);
      const py = Math.max(54, Math.min(h - 48 - ph, hoveredSpine.sy - ph / 2));
      drawRoundedRect(ctx, px, py, pw, ph, 4);
      ctx.fillStyle = "rgba(14, 15, 19, 0.96)";
      ctx.fill();
      ctx.strokeStyle = "rgba(236, 240, 250, 0.62)";
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.fillStyle = "#f4f6fb";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(pillText, px + 7, py + ph / 2);
      ctx.restore();
    }

    ctx.restore();

    // 9. Crisp Interactive Left Y Time Ruler (precision architectural timeline scale — always legible & tactile!)
    ctx.fillStyle = "rgba(15, 16, 20, 0.96)";
    ctx.fillRect(0, 0, RULER_W, h);
    ctx.fillStyle = "rgba(222, 224, 232, 0.24)";
    ctx.fillRect(RULER_W - 1, 0, 1, h);

    // Subtle live horizontal hover playhead line across the canvas when hovering the left timeline rail
    const rHoverY = rulerHoverYRef.current;
    if (rHoverY !== null && rHoverY >= 52 && rHoverY <= h - 42) {
      ctx.save();
      ctx.strokeStyle = "rgba(226, 228, 236, 0.24)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(RULER_W, rHoverY);
      ctx.lineTo(w, rHoverY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const rulerTickBottom = hasExpandedGaps && !layout.timeScale.focusMode ? h - 72 : h - 50;
    if (orderBloom) {
      // Dates do not apply to the focused group: the ruler says so instead of showing them
      ctx.save();
      ctx.translate(RULER_W / 2, h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center";
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = "rgba(238, 240, 246, 0.90)";
      const hasOrder = orderBloom.orderEdges.length > 0;
      ctx.fillText(hasOrder ? "height = order, not date  →" : "no order set: height = nesting", 0, -7);
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = "rgba(188, 192, 202, 0.80)";
      ctx.fillText(hasOrder ? "arrow: comes next · plain line: nesting · children of one parent: older is lower" : "plain line: nesting, not order · children of one parent: older is lower", 0, 10);
      ctx.restore();
    }
    for (const tk of orderBloom || localTicks ? [] : ticks) {
      const sy = toScreenY(tk.y, cam, h);
      if (sy < 52 || sy > rulerTickBottom) continue;
      ctx.fillStyle = tk.major ? "rgba(232, 234, 242, 0.78)" : "rgba(186, 190, 198, 0.42)";
      ctx.fillRect(RULER_W - (tk.major ? 9 : 5), Math.round(sy), tk.major ? 8 : 4, 1);
      ctx.fillStyle = tk.major ? "rgba(238, 240, 246, 0.90)" : "rgba(188, 192, 202, 0.68)";
      ctx.fillText(tk.label, RULER_W - 11, sy);
    }
    if (localTicks) {
      // Honest focused-branch date ticks aligned pixel-for-pixel with the decompressed temporal bloom
      let lastTickY = -1e9;
      const orderedLocal = [...localTicks]
        .map((tk) => ({ ms: tk.ms, sy: toScreenY(tk.y, cam, h) }))
        .filter((tk) => tk.sy >= 52 && tk.sy <= rulerTickBottom)
        .sort((a, b) => a.sy - b.sy);
      for (const tk of orderedLocal) {
        if (tk.sy - lastTickY < 22) continue;
        lastTickY = tk.sy;
        ctx.fillStyle = "rgba(232, 234, 242, 0.74)";
        ctx.fillRect(RULER_W - 8, Math.round(tk.sy), 7, 1);
        ctx.fillStyle = "rgba(234, 236, 242, 0.88)";
        ctx.fillText(formatShortDate(tk.ms), RULER_W - 11, tk.sy);
      }
    }

    // Live hover date chip on the left timeline rail
    if (!orderBloom && rHoverY !== null && rHoverY >= 52 && rHoverY <= h - 46) {
      const hMs = layout.timeScale.yToTime(toWorldY(rHoverY, cam, h));
      ctx.fillStyle = "rgba(24, 25, 31, 0.96)";
      ctx.fillRect(2, rHoverY - 8.5, RULER_W - 4, 17);
      ctx.strokeStyle = "rgba(228, 230, 238, 0.56)";
      ctx.lineWidth = 0.85;
      ctx.strokeRect(2.5, rHoverY - 8, RULER_W - 5, 16);
      ctx.fillStyle = "#f0f2f7";
      ctx.textAlign = "center";
      ctx.fillText(`▶ ${formatShortDate(hMs)}`, RULER_W / 2, rHoverY);
    }

    // NOW marker on the left ruler (pure monochrome alabaster-white)
    if (!orderBloom && !localTicks && sNowY >= 52 && sNowY <= h - 46) {
      ctx.fillStyle = "rgba(22, 23, 28, 0.96)";
      ctx.fillRect(3, sNowY - 8, RULER_W - 6, 16);
      ctx.strokeStyle = "rgba(240, 242, 250, 0.72)";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(3.5, sNowY - 7.5, RULER_W - 7, 15);
      ctx.fillStyle = "#f2f4fa";
      ctx.textAlign = "center";
      ctx.fillText("NOW", RULER_W / 2, sNowY);
    }

    // Active Playhead flag on the left ruler
    if (playheadMs !== null && !orderBloom) {
      const py = toScreenY(layout.timeScale.timeToY(playheadMs), cam, h);
      if (py >= 50 && py <= h - 46) {
        ctx.fillStyle = "rgba(26, 27, 34, 0.98)";
        ctx.fillRect(2, py - 9, RULER_W - 4, 18);
        ctx.strokeStyle = "rgba(242, 244, 250, 0.88)";
        ctx.lineWidth = 1;
        ctx.strokeRect(2.5, py - 8.5, RULER_W - 5, 17);
        ctx.fillStyle = "#f8f9fc";
        ctx.textAlign = "center";
        ctx.fillText(`▶ ${formatShortDate(playheadMs)}`, RULER_W / 2, py);
      }
    }

    if (lineage && !orderBloom) {
      const fn = layout.byId.get(lineage.focusId);
      if (fn) {
        const focusWorldY = focusBloom?.targets.get(fn.id)?.y ?? fn.y;
        const fy = toScreenY(focusWorldY, cam, h);
        if (fy >= 52 && fy <= h - 46) {
          ctx.fillStyle = "rgba(22, 23, 28, 0.96)";
          ctx.fillRect(2, fy - 9, RULER_W - 5, 18);
          ctx.strokeStyle = "rgba(232, 234, 242, 0.65)";
          ctx.lineWidth = 0.85;
          ctx.strokeRect(2.5, fy - 8.5, RULER_W - 6, 17);
          ctx.fillStyle = "#f2f4f9";
          ctx.textAlign = "center";
          ctx.fillText(formatShortDate(fn.createdMs), RULER_W / 2, fy);
        }
      }
    }

    // Y-Ruler footer fold-all micro-button (appears ONLY when >= 1 gap is currently expanded)
    if (hasExpandedGaps && !layout.timeScale.focusMode) {
      const fx = 4;
      const fy = h - 62;
      const fw = RULER_W - 9;
      const fh = 17;
      const hov = hoverRulerFoldRef.current;
      rulerFoldAllHitRef.current = { x0: fx, y0: fy, x1: fx + fw, y1: fy + fh };
      drawRoundedRect(ctx, fx, fy, fw, fh, 4);
      ctx.fillStyle = hov ? "rgba(30, 32, 40, 0.98)" : "rgba(18, 19, 24, 0.94)";
      ctx.fill();
      ctx.strokeStyle = hov ? "rgba(244, 246, 252, 0.82)" : "rgba(218, 222, 234, 0.36)";
      ctx.lineWidth = hov ? 1.0 : 0.8;
      ctx.stroke();
      ctx.fillStyle = hov ? "#ffffff" : "rgba(224, 228, 238, 0.88)";
      ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("〰 fold", RULER_W / 2, fy + fh / 2 + 0.3);
    } else {
      rulerFoldAllHitRef.current = null;
    }

    // Live Y-scale readout + drag grip badge at bottom-left of timeline rail (always visible even at 1280x800!)
    ctx.fillStyle = "rgba(182, 186, 196, 0.72)";
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "center";
    if (!orderBloom) {
      ctx.fillText(localTicks ? "local time" : `${Math.round(effectivePxPerDay)} px/d`, RULER_W / 2, h - 33);
    }

    ctx.fillStyle = "rgba(20, 21, 26, 0.96)";
    ctx.fillRect(4, h - 24, RULER_W - 9, 18);
    ctx.strokeStyle = "rgba(218, 220, 228, 0.30)";
    ctx.lineWidth = 0.85;
    ctx.strokeRect(4.5, h - 23.5, RULER_W - 10, 17);
    ctx.fillStyle = "rgba(222, 224, 232, 0.86)";
    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "center";
    ctx.fillText("↕ Y / ▶", RULER_W / 2, h - 15);

    // The frame of the place the far view led to
    const mark = areaMarkRef.current;
    if (mark) {
      const age = performance.now() - mark.at;
      if (age >= AREA_MARK_MS || hasFocus) areaMarkRef.current = null;
      else {
        const ys = [mark.from, mark.to].map((ms) => toScreenY(layout.timeScale.timeToY(ms), cam, h)).sort((a, b) => a - b);
        const mx0 = Math.max(RULER_W + 3, toScreenX(mark.x0, cam, w));
        const mx1 = Math.min(w - 3, toScreenX(mark.x1, cam, w));
        ctx.strokeStyle = `rgba(232, 235, 244, ${(0.6 * Math.min(1, (AREA_MARK_MS - age) / 1200)).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        if (mx1 > mx0) ctx.strokeRect(mx0, ys[0], mx1 - mx0, ys[1] - ys[0]);
      }
    }

    // Sync single-line Territory Horizon Rail positions & off-screen game-HUD edge arrows at 60fps
    syncHorizonRail(cam, w, canopy);
  }, [
    layout,
    size,
    buildVisibility,
    getCanopyPlan,
    openedProject,
    isNodeFilteredIn,
    matchesScopeLens,
    hasScopeLens,
    domainFilter,
    phaseFilter,
    treesOnly,
    isolatedBranchRootId,
    hoverId,
    hoverEdge,
    hoverBranchId,
    lineage,
    focusBloom,
    orderBloom,
    orderView,
    covered,
    titleOf,
    activeFocusId,
    activeEdge,
    selectedId,
    searchMatches,
    visibleProjects,
    showEdges,
    unfoldedIds,
    playheadMs,
    playheadProject,
    playheadWindowHours,
    hasExpandedGaps,
    onCameraChange,
    syncHorizonRail,
  ]);

  // Calm, Choreographed dt-based 60/120fps Animation Ticker (2.5-3x slower & frame-rate independent!):
  // Stage 1 (0..220ms): camera glides gently & background softly dims while clicked tree holds its original shape.
  // Stage 2 (220ms+): petals slowly unfurl around the anchored clicked node; Esc / empty click folds smoothly back.
  useEffect(() => {
    let alive = true;
    lastFrameMsRef.current = performance.now();

    const loop = (now: number) => {
      if (!alive) return;
      const dt = Math.max(0.004, Math.min(0.05, (now - lastFrameMsRef.current) / 1000));
      lastFrameMsRef.current = now;
      let needsMore = false;

      // 1. Calm screen-monotonic log-scale camera glide (zero mid-flight dive / off-screen overshoot!)
      const target = targetCamRef.current;
      if (target) {
        const stepped = stepCameraGlide(camRef.current, target, dt, 3.2);
        camRef.current = stepped.cam;
        if (stepped.done) {
          targetCamRef.current = null;
        } else {
          needsMore = true;
        }
      }

      // 2. Smooth background focus dim fade (~650ms dissolve — zero instant blackout!)
      const dimTarget = lineage ? 1 : 0;
      const dimDiff = dimTarget - focusDimRef.current;
      if (Math.abs(dimDiff) > 0.01) {
        focusDimRef.current += dimDiff * (1 - Math.exp(-dt * 3.4));
        needsMore = true;
      } else {
        focusDimRef.current = dimTarget;
      }

      // 3. Staged Focus Bloom spring unfurl (220ms lead-in, then slow botanical unfurl rate=2.6; fold-back rate=2.9)
      const disp = displayPosRef.current;
      const activeCanopyAnim = canopyAnimRef.current;
      const activeCanopyT =
        activeCanopyAnim.renderedProject && activeCanopyAnim.rawT > 0.001
          ? canopyEase(activeCanopyAnim.rawT)
          : 0;
      const activeCanopyPlanNow =
        activeCanopyT > 0 && activeCanopyAnim.renderedProject
          ? getCanopyPlan(activeCanopyAnim.renderedProject)
          : null;
      if (focusBloom) {
        const elapsedMs = now - bloomStartMsRef.current;
        if (elapsedMs < 220) {
          // Stage 1 lead-in: keep waiting cleanly so the eye locks onto the original tree before petals open
          needsMore = true;
        } else {
          const bloomK = 1 - Math.exp(-dt * 2.6);
          for (const [id, tgt] of focusBloom.targets.entries()) {
            const ln = layout.byId.get(id);
            if (!ln) continue;
            const cur =
              disp.get(id) ?? {
                x: activeCanopyPlanNow ? activeCanopyPlanNow.nodeWorldXAt(ln, activeCanopyT) : ln.x,
                y: ln.y,
              };
            const dx = tgt.x - cur.x;
            const dy = tgt.y - cur.y;
            if (Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35) {
              cur.x += dx * bloomK;
              cur.y += dy * bloomK;
              disp.set(id, cur);
              needsMore = true;
            } else {
              disp.set(id, { x: tgt.x, y: tgt.y });
            }
          }
          for (const [id, cur] of [...disp.entries()]) {
            if (focusBloom.targets.has(id)) continue;
            const ln = layout.byId.get(id);
            if (!ln) {
              disp.delete(id);
              continue;
            }
            const restX = activeCanopyPlanNow ? activeCanopyPlanNow.nodeWorldXAt(ln, activeCanopyT) : ln.x;
            const dx = restX - cur.x;
            const dy = ln.y - cur.y;
            if (Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35) {
              cur.x += dx * bloomK;
              cur.y += dy * bloomK;
              needsMore = true;
            } else {
              disp.delete(id);
            }
          }
        }
      } else if (disp.size > 0) {
        const foldK = 1 - Math.exp(-dt * 2.9);
        for (const [id, cur] of [...disp.entries()]) {
          const ln = layout.byId.get(id);
          if (!ln) {
            disp.delete(id);
            continue;
          }
          const restX = activeCanopyPlanNow ? activeCanopyPlanNow.nodeWorldXAt(ln, activeCanopyT) : ln.x;
          const dx = restX - cur.x;
          const dy = ln.y - cur.y;
          if (Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35) {
            cur.x += dx * foldK;
            cur.y += dy * foldK;
            needsMore = true;
          } else {
            disp.delete(id);
          }
        }
      }

      // 4. Calm Hover slow silky fade-in (~480ms) / fade-out (~780ms) — ~3x calmer!
      const hGlow = hoverGlowRef.current;
      const hTarget = hoverTargets.active ? 1 : 0;
      const hDiff = hTarget - hGlow.alpha;
      if (Math.abs(hDiff) > 0.012) {
        const hRate = hTarget > 0 ? 4.0 : 2.2;
        hGlow.alpha += hDiff * (1 - Math.exp(-dt * hRate));
        needsMore = true;
      } else {
        hGlow.alpha = hTarget;
        if (hTarget === 0) {
          hGlow.ids = new Set();
          hGlow.edgeKeys = new Set();
        }
      }

      // 5. THALAMUS 1.5.5 Far-View Canopy Opening animation (smooth breathing 0 <-> 1; fold-then-unfold on switch)
      // Entering branch focus keeps an already-expanded project canopy open in its exact spatial pose
      // (only dimming the background via `focusDim`), and never expands a collapsed project.
      const targetCanopyProj =
        visibleProjects || isolatedBranchRootId ? null : openedProject;
      const cAnim = canopyAnimRef.current;
      if (targetCanopyProj === cAnim.renderedProject) {
        if (targetCanopyProj !== null && cAnim.rawT < 1) {
          cAnim.rawT = Math.min(1, cAnim.rawT + dt * 1.55);
          needsMore = true;
        } else if (targetCanopyProj === null && cAnim.rawT > 0) {
          cAnim.rawT = 0;
        }
      } else if (cAnim.renderedProject !== null && cAnim.rawT > 0.001) {
        const foldSpeed = targetCanopyProj !== null ? 2.8 : 1.75;
        cAnim.rawT = Math.max(0, cAnim.rawT - dt * foldSpeed);
        if (cAnim.rawT <= 0.001) {
          cAnim.rawT = 0;
          cAnim.renderedProject = targetCanopyProj;
        }
        needsMore = true;
      } else {
        cAnim.renderedProject = targetCanopyProj;
        cAnim.rawT = 0;
        if (targetCanopyProj !== null) needsMore = true;
      }

      renderFrame();
      // Keep gently alive while active agents breathe with white pulse (or while motion settles)
      if (needsMore || (areaMarkRef.current && !covered) || (layout.activeAgents.length > 0 && !covered)) {
        rafRef.current = requestAnimationFrame(loop);
      }
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, [renderFrame, layout, lineage, focusBloom, hoverTargets, openedProject, focusRequest, resetSeq, exitFocusSeq, zoomRequest, fitLineageSeq, fitBranchReq, areaRequest, covered, glideSeq]);

  useEffect(() => {
    if (!sideways) return;
    sideways.current.pan = (px) => {
      targetCamRef.current = null;
      camRef.current = { ...camRef.current, x: camRef.current.x - px / camRef.current.zoom };
      renderFrame();
    };
  }, [sideways, renderFrame]);

  // Expose lightweight inspection hooks on window
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__THALAMUS__ = {
      getState: () => {
        const cam = camRef.current;
        return {
          nodes: layout.nodes.length,
          edges: layout.edges.length,
          branches: layout.branches.length,
          majorBranches: layout.branches.filter((b) => b.subtreeSize >= 4).length,
          isolatedSingleCount: layout.isolatedSingleCount,
          semanticSource: layout.semanticSource,
          semanticPairCount: layout.semanticPairCount,
          bloomActive: Boolean(focusBloom),
          bloomCoreCount: focusBloom?.coreSet.size ?? 0,
          bloomPulledCount: focusBloom?.pulledSet.size ?? 0,
          orderView,
          order: orderBloom
            ? {
                orderEdges: orderBloom.orderEdges.length,
                sideEdges: orderBloom.sideEdges.length,
                cycles: orderBloom.cycles.length,
                rows: new Set(orderBloom.rankOf.values()).size,
              }
            : null,
          displacedCount: displayPosRef.current.size,
          hoverGlowAlpha: +hoverGlowRef.current.alpha.toFixed(3),
          hasClickFocus: Boolean(lineage),
          labelCap: labelStatsRef.current.cap,
          labelsDrawn: labelStatsRef.current.drawn,
          longSpanParentCount: layout.longSpanParentCount,
          trunkHuggingDrawn: trunkHuggingRef.current,
          spineCount: spineHitsRef.current.length,
          playheadProject,
          countries: layout.countries.map((c) => {
            const widths = c.trunkProfile.map((s) => s.halfWidth);
            return {
              project: c.project,
              count: c.count,
              originMs: c.originMs,
              originY: Math.round(c.originY),
              epicIds: c.epicIds,
              eventTickCount: c.eventTicks.length,
              leftPoleLabel: c.leftPoleLabel,
              rightPoleLabel: c.rightPoleLabel,
              leftEpicCount: c.leftEpicCount,
              rightEpicCount: c.rightEpicCount,
              isOneSided: c.isOneSided,
              algebraicConnectivity: +c.algebraicConnectivity.toFixed(3),
              trunkWidthMin: widths.length ? Math.min(...widths) : 0,
              trunkWidthMax: widths.length ? Math.max(...widths) : 0,
            };
          }),
          tier: tierOf(cam.zoom),
          zoom: +cam.zoom.toFixed(3),
          yStretch: +cam.yStretch.toFixed(3),
          yScale: +yScaleOf(cam).toFixed(3),
          effectivePxPerDay: +(layout.timeScale.basePxPerDay * yScaleOf(cam)).toFixed(1),
          direction: layout.timeScale.direction,
          focusMode: layout.timeScale.focusMode,
          folds: layout.timeScale.folds.length,
          unfoldedCount: unfoldedIds.size,
          groupBy: layout.groupBy,
          treesOnly,
          domainFilter,
          phaseFilter,
          isolatedBranchRootId,
          capsules: layout.capsuleNodes.length,
          futureCapsules: layout.futureCapsuleCount,
          activeAgents: layout.activeAgents.map((a) => ({
            id: a.id,
            role: a.node.assigned_to,
            project: a.project,
          })),
        };
      },
      getProjectEpics: (project: string) => {
        const reg = layout.countryByProject.get(project);
        if (!reg) return [];
        return reg.epicIds.map((id) => {
          const ln = layout.byId.get(id);
          return {
            id,
            title: ln?.node.title ?? "",
            x: Math.round(ln?.x ?? 0),
            subtreeSize: ln?.subtreeSize ?? 1,
          };
        });
      },
      getProjectSpine: (project: string) => {
        const hit = spineHitsRef.current.find((s) => s.project === project);
        const reg = layout.countryByProject.get(project);
        if (!hit || !reg) return null;
        return {
          project: hit.project,
          sx: Math.round(hit.sx),
          y0: Math.round(hit.y0),
          y1: Math.round(hit.y1),
          midY: Math.round((hit.y0 + hit.y1) * 0.5),
          tickCount: reg.eventTicks.length,
        };
      },
      getGapSeams: () =>
        gapHitsRef.current.map((g) => ({
          key: g.key,
          expanded: g.expanded,
          cx: Math.round((g.x0 + g.x1) * 0.5),
          cy: Math.round(g.yMid),
          gapDays: +(g.gapMs / 86_400_000).toFixed(1),
        })),
      getHorizonRail: () =>
        layout.countries.map((c) => {
          const el = railBtnRefs.current.get(c.project);
          const r = el?.getBoundingClientRect();
          return {
            project: c.project,
            count: c.count,
            edge: railEdgeMapRef.current.get(c.project) ?? "in",
            x: r ? Math.round(r.left) : -1,
            y: r ? Math.round(r.top) : -1,
            visible: el ? el.style.opacity !== "0" : false,
          };
        }),
      setPlayhead: (ms: number | null, project?: string | null) => onSetPlayheadMs?.(ms, project ?? null),
      findFutureCapsule: () => {
        const cap = layout.capsuleNodes.find((n) => n.capsuleIsFuture);
        return cap
          ? { id: cap.id, title: cap.node.title, reveal_at: cap.node.capsule?.reveal_at }
          : null;
      },
      getCamera: () => ({ ...camRef.current, gliding: targetCamRef.current !== null }),
      setCamera: (patch: Partial<Camera>) => {
        targetCamRef.current = null;
        camRef.current = { ...camRef.current, ...patch };
        renderFrame();
      },
      focusNode: (id: string, zoom = 1.6) => {
        const ln = layout.byId.get(id);
        if (!ln) return false;
        targetCamRef.current = null;
        camRef.current = { ...camRef.current, x: ln.x, y: ln.y, zoom };
        onSelectEdge(null);
        onSelectNode(id);
        renderFrame();
        return true;
      },
      bloomNode: (id: string) => {
        const ln = layout.byId.get(id);
        if (!ln) return false;
        const bloom = bloomFor([id], null);
        const sameBranch = sameFocusComposition(focusBloom, bloom, orderView);
        onSelectEdge(null);
        onSelectNode(id);
        if (!sameBranch && bloom) frameBloom(bloom, 0.36, 0.96);
        return true;
      },
      getNodeDisplayPos: (id: string) => {
        const ln = layout.byId.get(id);
        if (!ln) return null;
        const disp = displayPosRef.current.get(id);
        let wx = ln.x;
        let wy = ln.y;
        if (disp) {
          wx = disp.x;
          wy = disp.y;
        } else {
          const anim = canopyAnimRef.current;
          const t = anim.renderedProject && anim.rawT > 0.0005 ? canopyEase(anim.rawT) : 0;
          const plan = t > 0 && anim.renderedProject ? getCanopyPlan(anim.renderedProject) : null;
          if (plan) wx = plan.nodeWorldXAt(ln, t);
        }
        const cam = camRef.current;
        return {
          wx: +wx.toFixed(4),
          wy: +wy.toFixed(4),
          sx: +worldToScreenX(wx, cam, size.w).toFixed(4),
          sy: +worldToScreenY(wy, cam, size.h).toFixed(4),
        };
      },
      selectEdgeByIndex: (idx = 0) => {
        const e = layout.edges[idx];
        if (!e) return null;
        onSelectNode(null);
        onSelectEdge({ kind: "edge", edge: e });
        const bloom = bloomFor([e.source_id, e.target_id], { kind: "edge", edge: e });
        if (bloom) frameBounds(bloom.bloomBounds, 0.5, 1.45);
        return e;
      },
      openProject: (project: string | null) => {
        onToggleOpenedProject?.(project);
      },
      getCanopyState: () => {
        const anim = canopyAnimRef.current;
        const t = anim.renderedProject ? canopyEase(anim.rawT) : 0;
        const plan = anim.renderedProject ? getCanopyPlan(anim.renderedProject) : null;
        if (!plan) {
          return {
            openedProject,
            renderedProject: anim.renderedProject,
            canopyT: 0,
            canopySuspended: false,
            corridorWidthFrac: 0,
            projectsOnScreen: layout.countries.length,
            totalProjects: layout.countries.length,
            orderBroken: 0,
            maxNeighborBendPx: 0,
            realEdgesDrawn: 0,
            spineTickCount: 0,
            crossOrderCount: 0,
            closedDiffMaxPx: 0,
          };
        }
        const cam = camRef.current;
        const { w } = size;
        const ordered = layout.countries
          .map((c) => ({
            base: c.trunkX,
            now: plan.trunkWorldXAt(c.project, c.trunkX, t),
          }))
          .sort((a, b) => a.base - b.base);
        let orderBroken = 0;
        for (let i = 1; i < ordered.length; i++) {
          if (ordered[i].now < ordered[i - 1].now - 1e-6) orderBroken++;
        }
        let projectsOnScreen = 0;
        for (const c of layout.countries) {
          const sx = toScreenX(plan.trunkWorldXAt(c.project, c.trunkX, t), cam, w);
          if (sx >= RULER_W - 8 && sx <= w + 8) projectsOnScreen++;
        }
        let closedDiffMax = 0;
        for (const n of layout.nodes) {
          closedDiffMax = Math.max(closedDiffMax, Math.abs(plan.nodeWorldXAt(n, 0) - n.x));
        }
        return {
          openedProject,
          renderedProject: anim.renderedProject,
          canopyT: +t.toFixed(3),
          canopySuspended: false,
          corridorWidthFrac: +plan.corridorWidthFrac.toFixed(3),
          projectsOnScreen,
          totalProjects: layout.countries.length,
          orderBroken,
          maxNeighborBendPx: 0,
          realEdgesDrawn: plan.edges.length,
          spineTickCount: plan.spineTicks.length,
          crossOrderCount: plan.crossOrderEdges.length,
          closedDiffMaxPx: +closedDiffMax.toFixed(4),
        };
      },
      openWindow: (id: string) => onOpenWindow(id),
      unfoldNode: (id: string) => onToggleMatryoshka(id),
      findBiggestHub: () => {
        const best = [...layout.nodes].sort((a, b) => b.directChildrenCount - a.directChildrenCount)[0];
        return best
          ? {
              id: best.id,
              title: best.node.title,
              directChildrenCount: best.directChildrenCount,
              subtreeSize: best.subtreeSize,
            }
          : null;
      },
      findBiggestBranch: () => {
        const best = layout.branches[0];
        return best
          ? {
              rootId: best.rootId,
              title: best.title,
              scopeTag: best.scopeTag,
              subtreeSize: best.subtreeSize,
              doneCount: best.doneCount,
              dominantDomain: best.dominantDomain,
            }
          : null;
      },
      findBranchWithEdgeRelatives: () => {
        for (const b of layout.branches) {
          const bloom = bloomFor([b.rootId], null);
          if (bloom && bloom.pulledSet.size > 0) {
            return {
              rootId: b.rootId,
              title: b.title,
              subtreeSize: b.subtreeSize,
              pulledCount: bloom.pulledSet.size,
            };
          }
        }
        return null;
      },
      getSelectedId: () => selectedId,
      getHoverId: () => hoverIdRef.current,
      hitTestAt: (sx: number, sy: number) =>
        sx < RULER_W ? null : queryNodeHit(hitIndexRef.current, sx, sy, { hoveredId: null }),
      getNodeHitBox: (id: string) => {
        const idx = hitIndexRef.current;
        const c = idx.byIdCircle.get(id) ?? null;
        const rects = idx.byIdRects.get(id) ?? [];
        return {
          circle: c
            ? {
                sx: +c.sx.toFixed(2),
                sy: +c.sy.toFixed(2),
                visualR: +c.visualR.toFixed(2),
                coreCaptureR: +c.coreCaptureR.toFixed(2),
                effectiveR: +c.effectiveR.toFixed(2),
                layer: c.layer,
                nearestPeerDist: Number.isFinite(c.nearestPeerDist) ? +c.nearestPeerDist.toFixed(2) : null,
              }
            : null,
          rects: rects.map((r) => ({
            x0: +r.x0.toFixed(2),
            y0: +r.y0.toFixed(2),
            x1: +r.x1.toFixed(2),
            y1: +r.y1.toFixed(2),
            priority: r.priority,
          })),
        };
      },
      findCrossProjectEdgeNode: () => {
        for (const e of layout.edges) {
          const a = layout.byId.get(e.source_id);
          const b = layout.byId.get(e.target_id);
          if (a && b && a.project !== b.project) {
            return { id: a.id, title: a.node.title, predicate: e.predicate, target: b.id, edge: e };
          }
        }
        return null;
      },
    };
  }, [
    layout,
    lineage,
    focusBloom,
    orderBloom,
    orderView,
    bloomFor,
    unfoldedIds,
    treesOnly,
    domainFilter,
    phaseFilter,
    isolatedBranchRootId,
    playheadProject,
    frameBounds,
    frameBloom,
    renderFrame,
    onSelectNode,
    onSelectEdge,
    onOpenWindow,
    onToggleMatryoshka,
    onSetPlayheadMs,
    onToggleOpenedProject,
    openedProject,
    selectedId,
    getCanopyPlan,
    size,
  ]);

  // Unified screen hit-testing (exact animated frame coordinates, density-bounded radii, painter priority)
  const hitTestNode = useCallback((sx: number, sy: number, useHoverHysteresis = false): string | null => {
    if (sx < RULER_W) return null;
    return queryNodeHit(hitIndexRef.current, sx, sy, {
      hoveredId: useHoverHysteresis ? hoverIdRef.current : null,
    });
  }, []);

  // Edge hit-testing along rendered Bezier polylines
  const hitTestEdge = useCallback((sx: number, sy: number): SelectedEdge | null => {
    if (sx < RULER_W) return null;
    let best: SelectedEdge | null = null;
    let bestDist = 7.5;
    for (const eh of edgeHitsRef.current) {
      const pts = eh.pts;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = distToSegment(sx, sy, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
        if (d < bestDist) {
          bestDist = d;
          best = eh.sel;
        }
      }
    }
    return best;
  }, []);

  // Canopy header hit-testing (checked after nodes so clicking a node inside a canopy wins)
  const hitTestCanopy = useCallback((sx: number, sy: number): string | null => {
    if (sx < RULER_W) return null;
    for (const ch of canopyHitsRef.current) {
      if (sx >= ch.x0 && sx <= ch.x1 && sy >= ch.y0 && sy <= ch.y1) {
        return ch.rootId;
      }
    }
    return null;
  }, []);

  // Gap seam hit-testing (zigzag pill on folded gap OR ↕ refold pill on expanded gap)
  const hitTestGap = useCallback((sx: number, sy: number): GapHit | null => {
    for (const g of gapHitsRef.current) {
      if (sx >= g.x0 && sx <= g.x1 && sy >= g.y0 && sy <= g.y1) {
        return g;
      }
    }
    return null;
  }, []);

  // Y-ruler footer `〰 fold` hit-testing
  const hitTestRulerFoldAll = useCallback((sx: number, sy: number): boolean => {
    const r = rulerFoldAllHitRef.current;
    if (!r) return false;
    return sx >= r.x0 && sx <= r.x1 && sy >= r.y0 && sy <= r.y1;
  }, []);

  // Per-Project Timeline Spine hit-testing (checked after nodes & canopies, before background edges!)
  const hitTestSpine = useCallback((sx: number, sy: number): SpineHit | null => {
    if (sx < RULER_W) return null;
    let best: SpineHit | null = null;
    let bestDist = 8.5;
    for (const sp of spineHitsRef.current) {
      if (sy < sp.y0 - 4 || sy > sp.y1 + 4) continue;
      const d = Math.abs(sx - sp.sx);
      if (d <= bestDist) {
        bestDist = d;
        best = sp;
      }
    }
    return best;
  }, []);

  const dragRef = useRef<{
    kind: "pan" | "ruler";
    startX: number;
    startY: number;
    startCam: Camera;
    moved: boolean;
    downHitNode: string | null;
  } | null>(null);

  // Attach non-passive wheel listener natively so preventDefault() never triggers Chromium passive warnings
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      targetCamRef.current = null;
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      // Responsive trackpad pinch-zoom on macOS sends ctrlKey=true with small deltaY (~1-5);
      // scale sensitivity cleanly while capping single-event step so zoom never jumps.
      const sens = e.ctrlKey ? 0.01 : 0.0022;
      const clampedDelta = Math.max(-180, Math.min(180, e.deltaY));
      const factor = Math.exp(-clampedDelta * sens);
      camRef.current = stepWheelZoom(
        camRef.current,
        sx,
        sy,
        size.w,
        size.h,
        factor,
        e.shiftKey || sx < RULER_W,
      );
      renderFrame();
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleWheel);
  }, [size.w, size.h, renderFrame]);

  // The task the first click of a double click hit, and the framing its second press must not stop.
  const [press] = useState(pressMemory);
  const heldCamRef = useRef<typeof targetCamRef.current>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    heldCamRef.current = targetCamRef.current;
    targetCamRef.current = null;
    e.currentTarget.setPointerCapture(e.pointerId);
    const downHitNode =
      sx < RULER_W ? null : resolvePressTarget(hitIndexRef.current, sx, sy, hoverIdRef.current);
    dragRef.current = {
      kind: sx < RULER_W ? "ruler" : "pan",
      startX: sx,
      startY: sy,
      startCam: { ...camRef.current },
      moved: false,
      downHitNode,
    };
    setCursorStyle(sx < RULER_W ? "ns-resize" : "grabbing");
  };

  // Comes right after pointerdown and, unlike it, carries the click count.
  const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    press.press(e.detail);
    if (press.repeats()) targetCamRef.current = heldCamRef.current;
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const d = dragRef.current;

    if (d) {
      const dx = sx - d.startX;
      const dy = sy - d.startY;
      if (!d.moved && Math.hypot(dx, dy) > 3) {
        d.moved = true;
        press.drag();
        targetCamRef.current = null;
      }
      if (d.moved) {
        if (d.kind === "ruler") {
          const factor = Math.exp(dy * 0.007);
          camRef.current.yStretch = Math.max(
            MIN_YSTRETCH,
            Math.min(MAX_YSTRETCH, d.startCam.yStretch * factor),
          );
        } else {
          camRef.current.x = d.startCam.x - dx / d.startCam.zoom;
          camRef.current.y = d.startCam.y - dy / yScaleOf(d.startCam);
        }
        renderFrame();
      }
      return;
    }

    if (sx < RULER_W) {
      if (hoverIdRef.current !== null) updateHoverId(null);
      if (hoverEdge !== null) setHoverEdge(null);
      if (hoverBranchId !== null) setHoverBranchId(null);
      if (spineHoverRef.current !== null) spineHoverRef.current = null;
      const overFoldAll = hitTestRulerFoldAll(sx, sy);
      const hitG = overFoldAll ? null : hitTestGap(sx, sy);
      hoverRulerFoldRef.current = overFoldAll;
      hoverGapKeyRef.current = hitG ? hitG.key : null;
      rulerHoverYRef.current = overFoldAll || hitG ? null : sy;
      setCursorStyle(overFoldAll || hitG ? "pointer" : "ns-resize");
      renderFrame();
      return;
    }
    if (rulerHoverYRef.current !== null || hoverRulerFoldRef.current) {
      rulerHoverYRef.current = null;
      hoverRulerFoldRef.current = false;
      renderFrame();
    }

    const hitNode = hitTestNode(sx, sy, true);
    if (hitNode) {
      if (spineHoverRef.current !== null || hoverGapKeyRef.current !== null) {
        spineHoverRef.current = null;
        hoverGapKeyRef.current = null;
        renderFrame();
      }
      setCursorStyle("pointer");
      if (hitNode !== hoverIdRef.current) updateHoverId(hitNode);
      if (hoverEdge !== null) setHoverEdge(null);
      if (hoverBranchId !== null) setHoverBranchId(null);
      setHoverPos({ x: e.clientX, y: e.clientY });
      return;
    }

    if (hoverIdRef.current !== null) updateHoverId(null);

    // Check interactive zigzag gap seam pill near the timeline edge
    const hitG = hitTestGap(sx, sy);
    if (hitG) {
      if (spineHoverRef.current !== null) spineHoverRef.current = null;
      if (hoverBranchId !== null) setHoverBranchId(null);
      if (hoverEdge !== null) setHoverEdge(null);
      setHoverPos(null);
      setCursorStyle("pointer");
      if (hoverGapKeyRef.current !== hitG.key) {
        hoverGapKeyRef.current = hitG.key;
        renderFrame();
      }
      return;
    }
    if (hoverGapKeyRef.current !== null) {
      hoverGapKeyRef.current = null;
      renderFrame();
    }

    const hitCanopy = hitTestCanopy(sx, sy);
    if (hitCanopy) {
      if (spineHoverRef.current !== null) {
        spineHoverRef.current = null;
        renderFrame();
      }
      setCursorStyle("pointer");
      if (hitCanopy !== hoverBranchId) setHoverBranchId(hitCanopy);
      if (hoverEdge !== null) setHoverEdge(null);
      setHoverPos({ x: e.clientX, y: e.clientY });
      return;
    }
    if (hoverBranchId !== null) setHoverBranchId(null);

    // Check Per-Project Timeline Spine hover (after nodes & canopies, before thin background edges!)
    const hitSp = hitTestSpine(sx, sy);
    if (hitSp) {
      if (hoverEdge !== null) setHoverEdge(null);
      const wy = toWorldY(sy, camRef.current, size.h);
      const ms = layout.timeScale.yToTime(wy);
      spineHoverRef.current = {
        project: hitSp.project,
        sx: hitSp.sx,
        sy,
        x0: hitSp.x0,
        x1: hitSp.x1,
        ms,
      };
      setCursorStyle("crosshair");
      setHoverPos(null);
      renderFrame();
      return;
    }
    if (spineHoverRef.current !== null) {
      spineHoverRef.current = null;
      renderFrame();
    }

    const hitE = hitTestEdge(sx, sy);
    if (hitE) {
      setCursorStyle("pointer");
      if (!edgeEquals(hitE, hoverEdge)) setHoverEdge(hitE);
      setHoverPos({ x: e.clientX, y: e.clientY });
      return;
    }
    if (hoverEdge !== null) setHoverEdge(null);
    setCursorStyle("grab");
    setHoverPos(null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const d = dragRef.current;
    dragRef.current = null;
    setCursorStyle(sx < RULER_W ? "ns-resize" : "grab");

    if (d && !d.moved && d.kind === "ruler") {
      // Check Y-ruler footer fold-all micro-button first
      if (hitTestRulerFoldAll(sx, sy)) {
        onFoldAllGaps?.();
        return;
      }
      // Check clicking a zigzag notch on the ruler edge
      const hitG = hitTestGap(sx, sy);
      if (hitG) {
        onToggleGap?.(hitG.key);
        return;
      }
      // Single click on left time ruler sets Global Interactive Playhead -> opens All-projects TimeSliceWindow!
      const wy = toWorldY(sy, camRef.current, size.h);
      const ms = layout.timeScale.yToTime(wy);
      onSetPlayheadMs?.(ms, null);
      return;
    }

    if (d && !d.moved && d.kind === "pan") {
      if (press.repeats()) return;
      const seedFromCanopy = (bloom: FocusBloomResult | null) => {
        if (!bloom) return;
        const cAnim = canopyAnimRef.current;
        if (!cAnim.renderedProject || cAnim.rawT <= 0.01) return;
        const plan = getCanopyPlan(cAnim.renderedProject);
        if (!plan) return;
        const tNow = canopyEase(cAnim.rawT);
        const disp = displayPosRef.current;
        for (const id of bloom.targets.keys()) {
          if (disp.has(id)) continue;
          const node = layout.byId.get(id);
          if (!node) continue;
          disp.set(id, { x: plan.nodeWorldXAt(node, tNow), y: node.y });
        }
        bloomStartMsRef.current = performance.now() - 250;
      };
      const clickX = d.startX;
      const clickY = d.startY;
      const hitNode = d.downHitNode ?? hitTestNode(clickX, clickY, false);
      press.hit(hitNode);
      if (hitNode) {
        const ln = layout.byId.get(hitNode);
        const bloom = bloomFor([hitNode], null);
        const sameBranch = sameFocusComposition(focusBloom, bloom, orderView);
        onSelectEdge(null);
        onSelectNode(hitNode);
        if (ln?.isHub && !unfoldedIds.has(hitNode)) onToggleMatryoshka(hitNode);
        if (!sameBranch) {
          // 1-Click Choreographed Focus Bloom: gentle context-preserving zoom while clicked node stays anchored!
          seedFromCanopy(bloom);
          if (bloom) frameBloom(bloom, 0.36, 0.96);
        }
        return;
      }
      // Single click on a zigzag gap seam pill unfolds/refolds THAT individual gap!
      const hitG = hitTestGap(clickX, clickY);
      if (hitG) {
        onToggleGap?.(hitG.key);
        return;
      }
      const hitCanopy = hitTestCanopy(clickX, clickY);
      if (hitCanopy) {
        onSelectEdge(null);
        if (onSelectBranch) onSelectBranch(hitCanopy);
        else onSelectNode(hitCanopy);
        const bloom = bloomFor([hitCanopy], null);
        seedFromCanopy(bloom);
        if (bloom) frameBloom(bloom, 0.36, 0.96);
        return;
      }
      // Single click on a Project Timeline Spine opens TimeSliceWindow scoped STRICTLY to that project!
      const hitSp = hitTestSpine(clickX, clickY);
      if (hitSp) {
        const wy = toWorldY(clickY, camRef.current, size.h);
        const ms = layout.timeScale.yToTime(wy);
        onSetPlayheadMs?.(ms, hitSp.project);
        return;
      }
      const hitE = hitTestEdge(clickX, clickY);
      if (hitE) {
        onSelectNode(null);
        onSelectEdge(hitE);
        const ids =
          hitE.kind === "parent"
            ? [hitE.parentId, hitE.childId]
            : [hitE.edge.source_id, hitE.edge.target_id];
        const bloom = bloomFor(ids, hitE);
        seedFromCanopy(bloom);
        if (bloom) frameBloom(bloom, 0.36, 0.96);
        return;
      }
      // Single click on a project Origin Diamond `◇` unfolds/folds that project's Far-View canopy!
      for (const oh of originHitsRef.current) {
        if (Math.hypot(clickX - oh.sx, clickY - oh.sy) <= 12) {
          onToggleOpenedProject?.(oh.project);
          return;
        }
      }
      // Single click on empty canvas ALWAYS preserves camera position, zoom, and open canopy context:
      // clears active selection in place without zooming out so neighboring branches stay directly clickable.
      // Explicit return to project canopy overview = click project name on Horizon Rail; full overview = All / THALAMUS.
      if (selectedId || selectedEdge) {
        onSelectNode(null);
        onSelectEdge(null);
      }
    }
  };

  const onDoubleClick = () => {
    const id = press.opens();
    if (id) {
      onSelectEdge(null);
      onSelectNode(id);
      onOpenWindow(id);
    }
  };

  const railClickTimerRef = useRef<number | null>(null);
  const hoveredNode = hoverId ? layout.byId.get(hoverId) ?? null : null;
  const hoveredPeople = hoveredNode ? peopleOf(hoveredNode.node) : null;

  return (
    <div className="mace-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="mace-canvas"
        style={{ width: size.w, height: size.h, cursor: cursorStyle }}
        onPointerDown={onPointerDown}
        onMouseDown={onMouseDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          rulerHoverYRef.current = null;
          hoverRulerFoldRef.current = false;
          if (spineHoverRef.current !== null || hoverGapKeyRef.current !== null) {
            spineHoverRef.current = null;
            hoverGapKeyRef.current = null;
            renderFrame();
          }
          updateHoverId(null);
          setHoverEdge(null);
          setHoverBranchId(null);
          setHoverPos(null);
        }}
        onDoubleClick={onDoubleClick}
      />

      {/* Unified Single-Line Territory Horizon Rail (v0.10):
          Syncs 1:1 with project X columns on canvas + game-HUD ‹ / › off-screen directional arrows. */}
      <div className="horizon-rail" role="navigation" aria-label="Project territories">
        {hasAllResetBtn && (
          <button
            className="hz-all-btn tip-wrap tip-top tip-left"
            onClick={() => onClearProjects?.()}
            aria-label="Show all territories"
          >
            All
            <span className="hud-tip">
              <span>Return to full overview</span>
            </span>
          </button>
        )}
        {layout.countries.map((c) => {
          const isMuted = visibleProjects !== null && !visibleProjects.has(c.project);
          const isActiveFilter =
            (visibleProjects !== null && visibleProjects.has(c.project)) ||
            openedProject === c.project;
          const pct = c.count > 0 ? Math.round((c.doneCount / c.count) * 100) : 0;
          const poleInfo =
            !c.isOneSided && c.leftPoleLabel && c.rightPoleLabel
              ? ` · ← ${c.leftPoleLabel} · ${c.rightPoleLabel} →`
              : c.isOneSided && (c.rightPoleLabel || c.leftPoleLabel)
                ? ` · ${c.rightPoleLabel || c.leftPoleLabel} →`
                : "";
          return (
            <button
              key={c.project}
              ref={(el) => {
                if (el) railBtnRefs.current.set(c.project, el);
                else railBtnRefs.current.delete(c.project);
              }}
              className={
                "hz-item tip-wrap tip-top" +
                (isActiveFilter ? " on" : "") +
                (isMuted ? " muted" : "")
              }
              data-project={c.project}
              data-edge="in"
              onMouseEnter={() => {
                hoverRailProjectRef.current = c.project;
                renderFrame();
              }}
              onMouseLeave={() => {
                if (hoverRailProjectRef.current === c.project) {
                  hoverRailProjectRef.current = null;
                  renderFrame();
                }
              }}
              onClick={(ev) => {
                if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
                  onToggleProject?.(c.project);
                  return;
                }
                const openOrReturnToProjectCanopy = () => {
                  const overview = fitCameraToLayout(layout, size.w, size.h);
                  const alreadyUnfoldedOverview =
                    openedProject === c.project &&
                    !selectedId &&
                    !selectedEdge &&
                    !isolatedBranchRootId &&
                    camRef.current.zoom <= overview.zoom * 1.28;
                  if (alreadyUnfoldedOverview) {
                    onToggleOpenedProject?.(null);
                    return;
                  }
                  if (openedProject === c.project) {
                    onSelectNode(null);
                    onSelectEdge(null);
                    targetCamRef.current = overview;
                    setGlideSeq((n) => n + 1);
                  } else if (onToggleOpenedProject) {
                    onToggleOpenedProject(c.project);
                  } else {
                    if (isMuted) onToggleProject?.(c.project);
                    frameCountry(c.project, true);
                  }
                };
                const edge = railEdgeMapRef.current.get(c.project) ?? "in";
                if (edge === "left" || edge === "right") {
                  // Off-screen game-HUD arrow: 1× click opens canopy & frames full living map!
                  openOrReturnToProjectCanopy();
                  return;
                }
                if (railClickTimerRef.current !== null) {
                  window.clearTimeout(railClickTimerRef.current);
                  railClickTimerRef.current = null;
                }
                railClickTimerRef.current = window.setTimeout(() => {
                  railClickTimerRef.current = null;
                  openOrReturnToProjectCanopy();
                }, 185);
              }}
              onDoubleClick={(ev) => {
                ev.preventDefault();
                if (railClickTimerRef.current !== null) {
                  window.clearTimeout(railClickTimerRef.current);
                  railClickTimerRef.current = null;
                }
                if (isMuted) onToggleProject?.(c.project);
                frameCountry(c.project, false);
              }}
              aria-label={`${c.project} (${c.count} tasks)`}
            >
              <span className="hz-chev hz-chev-l">
                <IconChevronLeft size={11} />
              </span>
              <span className="hz-name">{c.project}</span>
              <span className="hz-count">{c.count}</span>
              <span className="hz-chev hz-chev-r">
                <IconChevronRight size={11} />
              </span>
              <span className="hud-tip">
                <span>
                  {c.project} · {c.count} ({pct}%){poleInfo}
                </span>
                <kbd>1× unfold · 2× zoom</kbd>
              </span>
            </button>
          );
        })}
      </div>

      {!hoveredNode && hoverBranchId && hoverPos && (() => {
        const br = layout.branchByRoot.get(hoverBranchId);
        if (!br) return null;
        const pct = Math.round((br.doneCount / Math.max(1, br.subtreeSize)) * 100);
        return (
          <div
            className="hover-hud"
            style={{
              left: Math.min(window.innerWidth - 316, hoverPos.x + 16),
              top: Math.max(58, Math.min(window.innerHeight - 115, hoverPos.y - 12)),
            }}
          >
            <div className="hover-title">
              {orderView && layout.byId.has(br.rootId)
                ? titleOf(layout.byId.get(br.rootId)!)
                : `[${br.scopeTag}] ${br.cleanTitle}`}
            </div>
            <div className="hover-meta">
              <span>{br.subtreeSize} tasks</span>
              <span>· {br.doneCount}/{br.subtreeSize} done ({pct}%)</span>
              <span>· {br.dominantDomain}</span>
              <span>· {br.project}</span>
            </div>
            <div className="hover-meta">
              <span>{formatShortDate(br.minMs)} → {formatShortDate(br.maxMs)}</span>
              {br.activeCount > 0 && <span>· ◉ {br.activeCount} active</span>}
            </div>
            <div className="hover-hint">Click canopy header to focus &amp; frame this branch</div>
          </div>
        );
      })()}

      {hoveredNode && hoverPos && (
        <div
          className="hover-hud"
          style={{
            left: Math.min(window.innerWidth - 316, hoverPos.x + 16),
            top: Math.max(58, Math.min(window.innerHeight - 170, hoverPos.y - 12)),
          }}
        >
          <div className="hover-title">{titleOf(hoveredNode)}</div>
          <div className="hover-meta">
            <span style={{ color: priorityMeta(hoveredNode.node.priority).text }}>
              P{hoveredNode.node.priority}
            </span>
            <span style={{ color: colorOf(hoveredNode.node.status) }}>
              <StatusMark status={hoveredNode.node.status} node={hoveredNode.node} /> {hoveredNode.node.status}
            </span>
            <span>· {hoveredNode.project}</span>
            <span>· {kindWords(hoveredNode.node)}</span>
          </div>
          <div className="people">
            <span>author</span>
            <b>{hoveredPeople?.author}</b>
            <span>created {formatDateTime(hoveredNode.createdMs)}</span>
            <span>executor</span>
            <b>{hoveredPeople?.executor}</b>
            <span />
          </div>
          {hoveredNode.node.preview && (
            <div className="hover-preview">{clipLabel(hoveredNode.node.preview, 110)}</div>
          )}
          <div className="hover-hint">
            1× click: Focus Bloom
            {hoveredNode.directChildrenCount > 0
              ? ` (${hoveredNode.subtreeSize} tasks)`
              : ""}
            {" · 2× click: task window"}
            {hoveredNode.endMs ? ` · ${formatDuration(hoveredNode.endMs - hoveredNode.createdMs)}` : ""}
          </div>
        </div>
      )}

      {!hoveredNode && hoverEdge && hoverPos && (
        <div
          className="hover-hud"
          style={{
            left: Math.min(window.innerWidth - 316, hoverPos.x + 16),
            top: Math.max(58, Math.min(window.innerHeight - 105, hoverPos.y - 12)),
          }}
        >
          {hoverEdge.kind === "parent" ? (
            <>
              <div className="hover-title">parent → child</div>
              <div className="hover-meta">
                <span>{clipLabel(layout.byId.get(hoverEdge.parentId)?.node.title ?? hoverEdge.parentId, 34)}</span>
                <span>→</span>
                <span>{clipLabel(layout.byId.get(hoverEdge.childId)?.node.title ?? hoverEdge.childId, 34)}</span>
              </div>
              <div className="hover-hint">Click edge to focus full branch lineage</div>
            </>
          ) : (
            <>
              <div className="hover-title">{hoverEdge.edge.predicate}</div>
              <div className="hover-meta">
                <span>{clipLabel(layout.byId.get(hoverEdge.edge.source_id)?.node.title ?? hoverEdge.edge.source_id, 30)}</span>
                <span>→</span>
                <span>{clipLabel(layout.byId.get(hoverEdge.edge.target_id)?.node.title ?? hoverEdge.edge.target_id, 30)}</span>
              </div>
              {hoverEdge.edge.note && (
                <div className="hover-preview">{clipLabel(hoverEdge.edge.note, 110)}</div>
              )}
              <div className="hover-hint">Click edge to inspect both trees &amp; enable Focus Fold</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
