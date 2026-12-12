import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collectBranchIds,
  computeEdgeLineage,
  computeLineage,
  tierOf,
  type BranchSummary,
  type LayoutNode,
  type MaceLayout,
  type SelectedEdge,
  type ZoomTier,
} from "../engine/maceLayout";
import {
  buildRulerTicks,
  formatDateTime,
  formatDuration,
  formatGapLabel,
  formatShortDate,
  HOUR_MS,
} from "../engine/time";
import { colorOf, glyphOf, priorityMeta } from "../status";
import type { Edge } from "../types";

export type Camera = {
  x: number; // world X at viewport center
  y: number; // world Y at viewport center
  zoom: number; // isotropic Google-Maps zoom
  yStretch: number; // independent Y time-axis scale multiplier
};

type Props = {
  layout: MaceLayout;
  selectedId: string | null;
  selectedEdge: SelectedEdge | null;
  searchMatches: Set<string> | null;
  visibleProjects: Set<string> | null;
  statusFilter: string;
  domainFilter: string;
  phaseFilter: string;
  treesOnly: boolean;
  isolatedBranchRootId: string | null;
  showEdges: boolean;
  unfoldedIds: Set<string>;
  foldedIds: Set<string>;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (edge: SelectedEdge | null) => void;
  onToggleMatryoshka: (id: string) => void;
  onOpenWindow: (id: string) => void;
  onSelectBranch?: (rootId: string) => void;
  onCameraChange?: (tier: ZoomTier, zoom: number, effectivePxPerDay: number) => void;
  playheadMs?: number | null;
  playheadWindowHours?: number;
  onSetPlayheadMs?: (ms: number | null) => void;
  focusRequest?: { id: string; seq: number } | null;
  resetSeq?: number;
  zoomRequest?: { zoom: number; seq: number } | null;
  fitLineageSeq?: number;
  fitBranchReq?: { rootId: string; seq: number } | null;
};

type NodeHit =
  | { id: string; kind: "circle"; sx: number; sy: number; r: number }
  | { id: string; kind: "rect"; x0: number; y0: number; x1: number; y1: number };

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

const RULER_W = 64;
export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 5.0;
const MIN_YSTRETCH = 0.18;
const MAX_YSTRETCH = 12.0;
export const Y_ZOOM_EXP = 0.52;

export function yScaleOf(cam: Camera): number {
  return Math.pow(Math.max(MIN_ZOOM, cam.zoom), Y_ZOOM_EXP) * cam.yStretch;
}

function domainRgb(domain: string): string {
  switch ((domain || "").toLowerCase()) {
    case "architect":
      return "170, 198, 224";
    case "harness":
      return "160, 202, 194";
    case "media":
      return "194, 182, 214";
    case "engine":
      return "210, 190, 158";
    case "knowledge":
      return "176, 204, 178";
    default:
      return "174, 194, 212";
  }
}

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

function sampleQuad(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  steps = 6,
): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push([mt * mt * x0 + 2 * mt * t * cx + t * t * x1, mt * mt * y0 + 2 * mt * t * cy + t * t * y1]);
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

function edgeStyle(predicate: string): { rgb: string; dash: number[] } {
  switch (predicate) {
    case "regression_of":
      return { rgb: "204, 142, 152", dash: [6, 3] };
    case "depends_on":
      return { rgb: "216, 234, 244", dash: [5, 3] };
    case "next_after":
      return { rgb: "184, 212, 226", dash: [2, 3] };
    case "supersedes":
    case "duplicate_of":
      return { rgb: "214, 198, 168", dash: [4, 4] };
    default:
      return { rgb: "168, 188, 204", dash: [2, 5] };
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
  selectedId,
  selectedEdge,
  searchMatches,
  visibleProjects,
  statusFilter,
  domainFilter,
  phaseFilter,
  treesOnly,
  isolatedBranchRootId,
  showEdges,
  unfoldedIds,
  foldedIds,
  onSelectNode,
  onSelectEdge,
  onToggleMatryoshka,
  onOpenWindow,
  onSelectBranch,
  onCameraChange,
  playheadMs = null,
  playheadWindowHours = 24,
  onSetPlayheadMs,
  focusRequest,
  resetSeq,
  zoomRequest,
  fitLineageSeq,
  fitBranchReq,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 1200, h: 760 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<SelectedEdge | null>(null);
  const [hoverBranchId, setHoverBranchId] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [cursorStyle, setCursorStyle] = useState<string>("grab");

  const camRef = useRef<Camera>({ x: 500, y: 400, zoom: 0.4, yStretch: 1 });
  const targetCamRef = useRef<Camera | null>(null);
  const initializedRef = useRef(false);
  const prevResetSeqRef = useRef(resetSeq ?? 0);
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

  // Smooth fly-to a specific node
  useEffect(() => {
    if (!focusRequest) return;
    const ln = layout.byId.get(focusRequest.id);
    if (!ln) return;
    const cur = camRef.current;
    targetCamRef.current = {
      x: ln.x,
      y: ln.y,
      zoom: Math.max(cur.zoom, 1.35),
      yStretch: cur.yStretch,
    };
  }, [focusRequest, layout]);

  // Smooth zoom from HUD Zoom Slider
  useEffect(() => {
    if (!zoomRequest) return;
    const cur = camRef.current;
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoomRequest.zoom));
    targetCamRef.current = { ...cur, zoom: z };
  }, [zoomRequest]);

  // Active lineage highlight (selected edge or selected node; hover previews on top)
  const activeEdge = hoverEdge ?? selectedEdge;
  const activeFocusId = hoverId ?? (activeEdge ? null : selectedId);
  const lineage = useMemo(() => {
    if (hoverId) return computeLineage(layout, hoverId);
    if (hoverEdge) return computeEdgeLineage(layout, hoverEdge);
    if (selectedEdge) return computeEdgeLineage(layout, selectedEdge);
    if (selectedId) return computeLineage(layout, selectedId);
    return null;
  }, [layout, hoverId, hoverEdge, selectedEdge, selectedId]);

  // Isolated branch node set (tree members + 1-hop task_edges neighbors)
  const isolatedSet = useMemo(() => {
    if (!isolatedBranchRootId) return null;
    return collectBranchIds(layout, isolatedBranchRootId, true);
  }, [layout, isolatedBranchRootId]);

  // Helper to frame a set of node IDs into the viewport smoothly using sublinear Y-zoom
  const frameIds = useCallback(
    (ids: Iterable<string>, maxZoom = 1.55) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const id of ids) {
        const ln = layout.byId.get(id);
        if (!ln) continue;
        if (ln.x < minX) minX = ln.x;
        if (ln.x > maxX) maxX = ln.x;
        if (ln.y < minY) minY = ln.y;
        if (ln.y > maxY) maxY = ln.y;
      }
      if (!Number.isFinite(minX)) return;
      const spanX = Math.max(240, maxX - minX + 180);
      const spanY = Math.max(180, maxY - minY + 160);
      const usableW = Math.max(320, size.w - RULER_W - 140);
      const usableH = Math.max(240, size.h - 200);
      const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, usableW / spanX));
      const yZoomTerm = Math.pow(zoom, Y_ZOOM_EXP);
      const yStretch = Math.max(MIN_YSTRETCH, Math.min(4.2, usableH / (spanY * yZoomTerm)));
      targetCamRef.current = {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        zoom,
        yStretch,
      };
    },
    [layout, size.w, size.h],
  );

  // When Focus Gap-Fold activates (fitLineageSeq increments), frame the highlighted lineage inside viewport
  const prevFitLineageSeqRef = useRef(fitLineageSeq ?? 0);
  useEffect(() => {
    const seq = fitLineageSeq ?? 0;
    if (seq === prevFitLineageSeqRef.current) return;
    prevFitLineageSeqRef.current = seq;
    if (!lineage || lineage.allHighlighted.size === 0) return;
    frameIds(lineage.allHighlighted, 1.45);
  }, [fitLineageSeq, lineage, frameIds]);

  // When a branch is flown to or isolated (fitBranchReq.seq increments), frame the CORE branch cleanly
  // (never zoomed out by a distant cross-project 1-hop edge outlier!)
  const prevFitBranchSeqRef = useRef(fitBranchReq?.seq ?? 0);
  useEffect(() => {
    const seq = fitBranchReq?.seq ?? 0;
    if (!fitBranchReq || seq === prevFitBranchSeqRef.current) return;
    prevFitBranchSeqRef.current = seq;
    const ids = collectBranchIds(layout, fitBranchReq.rootId, false);
    if (ids.size > 0) frameIds(ids, 1.48);
  }, [fitBranchReq, layout, frameIds]);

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
        ln.id !== selectedId
      ) {
        return false;
      }
      return true;
    },
    [isolatedSet, visibleProjects, statusFilter, treesOnly, searchMatches, selectedId],
  );

  // World <-> screen converters (Sublinear Y-Zoom keeps vertical time span legible while zooming X!)
  const toScreenX = (wx: number, cam: Camera, w: number) =>
    (wx - cam.x) * cam.zoom + (w + RULER_W) / 2;
  const toScreenY = (wy: number, cam: Camera, h: number) =>
    (wy - cam.y) * yScaleOf(cam) + h / 2;
  const toWorldX = (sx: number, cam: Camera, w: number) =>
    (sx - (w + RULER_W) / 2) / cam.zoom + cam.x;
  const toWorldY = (sy: number, cam: Camera, h: number) =>
    (sy - h / 2) / yScaleOf(cam) + cam.y;

  // Visibility resolver across zoom tiers & Matryoshka state
  const buildVisibility = useCallback(
    (cam: Camera) => {
      const tier = tierOf(cam.zoom);
      const visible = new Set<string>();
      const foldedHubs = new Set<string>();

      for (const ln of layout.nodes) {
        if (!isNodeFilteredIn(ln)) continue;

        // When a branch is isolated, unfold every member of that branch immediately
        if (isolatedSet?.has(ln.id)) {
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
    [layout, isNodeFilteredIn, isolatedSet, lineage, searchMatches, unfoldedIds, foldedIds],
  );

  // Hit tables rebuilt every frame
  const hitListRef = useRef<NodeHit[]>([]);
  const edgeHitsRef = useRef<EdgeHit[]>([]);
  const canopyHitsRef = useRef<CanopyHit[]>([]);
  const lastCamReportRef = useRef<string>("");

  const renderFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cam = camRef.current;
    const { w, h } = size;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Deep midnight-obsidian radial backdrop
    const bgGrad = ctx.createRadialGradient(
      (w + RULER_W) * 0.5,
      h * 0.48,
      40,
      (w + RULER_W) * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.78,
    );
    bgGrad.addColorStop(0, "#0a101b");
    bgGrad.addColorStop(1, "#04060b");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const effectivePxPerDay = layout.timeScale.basePxPerDay * yScaleOf(cam);
    const { tier, visible, foldedHubs } = buildVisibility(cam);

    const camSig = `${tier}:${cam.zoom.toFixed(2)}:${Math.round(effectivePxPerDay)}`;
    if (onCameraChange && camSig !== lastCamReportRef.current) {
      lastCamReportRef.current = camSig;
      onCameraChange(tier, cam.zoom, effectivePxPerDay);
    }

    const wyTop = toWorldY(0, cam, h);
    const wyBot = toWorldY(h, cam, h);
    const ticks = buildRulerTicks(layout.timeScale, effectivePxPerDay, wyTop, wyBot);

    const hasFocus = Boolean(lineage);
    const hasSearch = Boolean(searchMatches && searchMatches.size > 0);
    const edgeHits: EdgeHit[] = [];

    // 2. Subtle horizontal time gridlines & gap-fold seams
    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER_W, 0, w - RULER_W, h);
    ctx.clip();

    for (const tk of ticks) {
      const sy = toScreenY(tk.y, cam, h);
      if (sy < -10 || sy > h + 10) continue;
      ctx.fillStyle = tk.major ? "rgba(180, 200, 218, 0.055)" : "rgba(180, 200, 218, 0.025)";
      ctx.fillRect(RULER_W, Math.round(sy), w - RULER_W, 1);
    }

    // 2b. Future Horizon zone & NOW timeline (extends to latest capsule reveal_at!)
    const sNowY = toScreenY(layout.timeScale.nowY, cam, h);
    if (layout.timeScale.hasFuture) {
      const futY0 = layout.timeScale.direction === "up" ? 0 : Math.max(0, sNowY);
      const futY1 = layout.timeScale.direction === "up" ? Math.min(h, sNowY) : h;
      if (futY1 > futY0) {
        const futGrad = ctx.createLinearGradient(0, futY0, 0, futY1);
        if (layout.timeScale.direction === "up") {
          futGrad.addColorStop(0, "rgba(130, 168, 198, 0.09)");
          futGrad.addColorStop(1, "rgba(130, 168, 198, 0.025)");
        } else {
          futGrad.addColorStop(0, "rgba(130, 168, 198, 0.025)");
          futGrad.addColorStop(1, "rgba(130, 168, 198, 0.09)");
        }
        ctx.fillStyle = futGrad;
        ctx.fillRect(RULER_W, futY0, w - RULER_W, futY1 - futY0);

        // Whisper-subtle diagonal hatching inside Future Horizon
        ctx.save();
        ctx.beginPath();
        ctx.rect(RULER_W, futY0, w - RULER_W, futY1 - futY0);
        ctx.clip();
        ctx.strokeStyle = "rgba(168, 198, 222, 0.04)";
        ctx.lineWidth = 1;
        for (let x = RULER_W - (futY1 - futY0); x < w; x += 28) {
          ctx.beginPath();
          ctx.moveTo(x, futY1);
          ctx.lineTo(x + (futY1 - futY0), futY0);
          ctx.stroke();
        }
        ctx.restore();

        // Horizon label in clear upper-right (or lower-right when inverted) above NOW
        const hzY = layout.timeScale.direction === "up" ? Math.max(66, Math.min(futY1 - 28, futY0 + 68)) : Math.min(h - 54, Math.max(futY0 + 28, futY1 - 24));
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = "rgba(176, 206, 226, 0.56)";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(
          `⧗ FUTURE HORIZON · ${layout.futureCapsuleCount} capsule${layout.futureCapsuleCount === 1 ? "" : "s"}`,
          w - 18,
          hzY,
        );
      }
    }

    if (sNowY >= 40 && sNowY <= h - 30) {
      ctx.save();
      ctx.strokeStyle = "rgba(214, 190, 140, 0.44)";
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(RULER_W, sNowY);
      ctx.lineTo(w, sNowY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = "rgba(214, 190, 140, 0.78)";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(`NOW · ${formatShortDate(layout.timeScale.nowMs)}`, w - 18, sNowY - 3);
      ctx.restore();
    }

    // 2c. Interactive Playhead Time Slice Band
    if (playheadMs !== null) {
      const halfMs = playheadWindowHours * HOUR_MS;
      const pyCenter = toScreenY(layout.timeScale.timeToY(playheadMs), cam, h);
      const pyA = toScreenY(layout.timeScale.timeToY(playheadMs - halfMs), cam, h);
      const pyB = toScreenY(layout.timeScale.timeToY(playheadMs + halfMs), cam, h);
      const bandTop = Math.min(pyA, pyB);
      const bandH = Math.max(4, Math.abs(pyB - pyA));
      ctx.fillStyle = "rgba(210, 228, 244, 0.065)";
      ctx.fillRect(RULER_W, bandTop, w - RULER_W, bandH);
      ctx.strokeStyle = "rgba(226, 240, 252, 0.52)";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(RULER_W, pyCenter);
      ctx.lineTo(w, pyCenter);
      ctx.stroke();
    }

    // Gap-fold seams (anti-stacked)
    let lastFoldScreenY = -1e9;
    const sortedFolds = layout.timeScale.folds
      .map((f) => ({
        fold: f,
        yA: toScreenY(f.yStart, cam, h),
        yB: toScreenY(f.yEnd, cam, h),
      }))
      .sort((a, b) => (a.yA + a.yB) / 2 - (b.yA + b.yB) / 2);

    for (const { fold, yA, yB } of sortedFolds) {
      const yMid = (yA + yB) / 2;
      if (yMid < 52 || yMid > h - 46) continue;
      if (yMid - lastFoldScreenY < 26) continue;
      lastFoldScreenY = yMid;

      const amp = Math.min(4, Math.max(1.8, Math.abs(yB - yA) * 0.18));
      ctx.strokeStyle = layout.timeScale.focusMode
        ? "rgba(210, 228, 240, 0.28)"
        : "rgba(175, 195, 210, 0.14)";
      ctx.lineWidth = layout.timeScale.focusMode ? 0.95 : 0.75;
      ctx.beginPath();
      for (let x = RULER_W; x <= w; x += 12) {
        const yOff = ((x / 12) | 0) % 2 === 0 ? -amp : amp;
        if (x === RULER_W) ctx.moveTo(x, yMid + yOff);
        else ctx.lineTo(x, yMid + yOff);
      }
      ctx.stroke();

      const lbl = formatGapLabel(fold.gapMs);
      ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(lbl).width + 10;
      ctx.fillStyle = "rgba(7, 11, 18, 0.9)";
      ctx.fillRect(RULER_W + 10, yMid - 7.5, tw, 15);
      ctx.strokeStyle = layout.timeScale.focusMode
        ? "rgba(210, 228, 240, 0.36)"
        : "rgba(180, 200, 215, 0.2)";
      ctx.strokeRect(RULER_W + 10.5, yMid - 7, tw - 1, 14);
      ctx.fillStyle = layout.timeScale.focusMode
        ? "rgba(220, 234, 244, 0.85)"
        : "rgba(180, 198, 212, 0.62)";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(lbl, RULER_W + 15, yMid);
    }

    // 3. Real Per-Project Time Spines & Origin Root Anchors (NO fake shared bottom wires!)
    const placedBoxes: [number, number, number, number][] = [];
    const dir = layout.timeScale.direction;

    for (const c of layout.countries) {
      if (visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(c.project)) continue;
      if (c.count === 0) continue;

      const sx0 = toScreenX(c.x0, cam, w);
      const sx1 = toScreenX(c.x1, cam, w);
      if (sx1 < RULER_W - 140 || sx0 > w + 140) continue;

      const scx = toScreenX(c.cx, cam, w);
      const sOriginY = toScreenY(c.originY, cam, h);
      const sLatestY = toScreenY(c.latestY, cam, h);
      const spineAlpha = hasFocus ? 0.04 : tier === "countries" ? 0.16 : 0.09;

      // Subtle vertical timeline spine from each project's real originMs -> latestMs
      ctx.save();
      ctx.strokeStyle = `rgba(180, 200, 216, ${spineAlpha})`;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(scx, sOriginY);
      ctx.lineTo(scx, sLatestY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Delicate lateral feeder ticks only from the project's own spine (at the epic's height, NOT bottom!)
      if (c.epicIds.length > 0 && tier !== "streets") {
        ctx.strokeStyle = `rgba(176, 196, 212, ${hasFocus ? 0.035 : 0.11})`;
        ctx.lineWidth = 0.75;
        for (const eid of c.epicIds) {
          const en = layout.byId.get(eid);
          if (!en || !visible.has(eid)) continue;
          const ex = toScreenX(en.x, cam, w);
          const ey = toScreenY(en.y, cam, h);
          const spineAnchorY =
            dir === "up"
              ? Math.min(sOriginY, ey + 28)
              : Math.max(sOriginY, ey - 28);
          ctx.beginPath();
          ctx.moveTo(scx, spineAnchorY);
          ctx.quadraticCurveTo(scx, ey, ex, ey);
          ctx.stroke();
        }
      }

      // Real Project Origin Root Anchor at (scx, sOriginY) with `project_id` + start date!
      const anchorVisible = sOriginY >= 46 && sOriginY <= h - 40;
      const showMinor = tier !== "countries" || c.count >= 4 || sx1 - sx0 >= 60;

      if (anchorVisible && showMinor) {
        const anchorAlpha = hasFocus ? 0.25 : tier === "countries" ? 0.88 : 0.65;
        // Origin root diamond
        ctx.save();
        ctx.fillStyle = `rgba(218, 232, 242, ${anchorAlpha * 0.75})`;
        ctx.strokeStyle = `rgba(226, 238, 248, ${anchorAlpha})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(scx, sOriginY - 4.5);
        ctx.lineTo(scx + 4.5, sOriginY);
        ctx.lineTo(scx, sOriginY + 4.5);
        ctx.lineTo(scx - 4.5, sOriginY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Origin project_id badge right at the project's birth timestamp
        const rootText = `${c.project}`;
        const dateSub = `${formatShortDate(c.originMs)} · ${c.count}`;
        ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw1 = ctx.measureText(rootText).width;
        ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw2 = ctx.measureText(dateSub).width;
        const bw = Math.max(tw1, tw2) + 14;
        const bh = 28;
        const by = dir === "up" ? sOriginY + 8 : sOriginY - bh - 8;
        const bx = scx - bw / 2;

        const collides = placedBoxes.some(
          ([ax0, ay0, ax1, ay1]) => bx < ax1 && bx + bw > ax0 && by < ay1 && by + bh > ay0,
        );
        if (!collides && bx >= RULER_W + 4 && bx + bw <= w - 8 && by >= 48 && by + bh <= h - 38) {
          placedBoxes.push([bx - 2, by - 2, bx + bw + 2, by + bh + 2]);
          drawRoundedRect(ctx, bx, by, bw, bh, 5);
          ctx.fillStyle = `rgba(7, 12, 20, ${hasFocus ? 0.55 : 0.88})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(196, 214, 228, ${anchorAlpha * 0.42})`;
          ctx.lineWidth = 0.85;
          ctx.stroke();

          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = `rgba(232, 240, 248, ${anchorAlpha})`;
          ctx.fillText(rootText, scx, by + 9.5);
          ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = `rgba(148, 166, 182, ${anchorAlpha * 0.85})`;
          ctx.fillText(dateSub, scx, by + 20.5);
        }
        ctx.restore();
      }

      // Crown watermark title (skip if Origin Root badge is already right nearby so name never doubles)
      const originNearby = anchorVisible && Math.abs(sLatestY - sOriginY) < 130;
      if (showMinor && !originNearby && (tier === "countries" || !anchorVisible)) {
        const crownWorldY = dir === "up" ? c.yMin - 24 : c.yMax + 24;
        const sCrownY = Math.max(70, Math.min(h - 70, toScreenY(crownWorldY, cam, h)));
        const crownAlpha = tier === "countries" ? 0.65 : tier === "cities" ? 0.3 : 0.16;
        const fontSize = tier === "countries" ? (c.count >= 40 ? 14 : 12) : 11.5;
        ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
        const tw = ctx.measureText(c.project).width;
        const cbx0 = scx - tw / 2 - 8;
        const cbx1 = scx + tw / 2 + 8;
        const cby0 = sCrownY - 12;
        const cby1 = sCrownY + 20;
        const collides = placedBoxes.some(
          ([ax0, ay0, ax1, ay1]) => cbx0 < ax1 && cbx1 > ax0 && cby0 < ay1 && cby1 > ay0,
        );
        if (!collides && cbx0 >= RULER_W + 6 && cbx1 <= w - 10) {
          placedBoxes.push([cbx0, cby0, cbx1, cby1]);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = `rgba(222, 232, 240, ${hasFocus ? crownAlpha * 0.4 : crownAlpha})`;
          ctx.fillText(c.project, scx, sCrownY);
          const pct = c.count > 0 ? Math.round((c.doneCount / c.count) * 100) : 0;
          ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = `rgba(145, 162, 176, ${hasFocus ? crownAlpha * 0.3 : crownAlpha * 0.72})`;
          ctx.fillText(`${c.count} · ${pct}%`, scx, sCrownY + fontSize * 0.92);
        }
      }
    }

    // 3b. Branch Canopies (back layer: obsidian hulls & 2px progress bar; header pills deferred to crisp foreground pass)
    const canopyHits: CanopyHit[] = [];
    const deferredCanopyHeaders: {
      rootId: string;
      sx0: number;
      sy0: number;
      bw: number;
      label: string;
      rgb: string;
      isActiveBranch: boolean;
    }[] = [];
    const minCanopySize = isolatedBranchRootId ? 2 : treesOnly ? 3 : 4;
    const selectedRootId = selectedId ? layout.byId.get(selectedId)?.rootId ?? null : null;
    const drawCanopy = (b: BranchSummary) => {
      if (b.subtreeSize < minCanopySize && b.rootId !== isolatedBranchRootId) return;
      if (isolatedBranchRootId && b.rootId !== isolatedBranchRootId) return;
      if (!isolatedBranchRootId && visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(b.groupKey)) {
        return;
      }

      const bScopeMatch =
        (!domainFilter || b.dominantDomain === domainFilter) &&
        (!phaseFilter || b.dominantPhase === phaseFilter);
      const isIsolated = b.rootId === isolatedBranchRootId;
      const isActiveBranch =
        isIsolated || b.rootId === hoverBranchId || b.rootId === selectedRootId;

      // In Streets tier, only render the subtle frame of the isolated/active branch so cards stay crisp
      if (tier === "streets" && !isActiveBranch) return;

      const padX = Math.max(10, Math.min(22, 13 * Math.sqrt(cam.zoom) + 4));
      const padY = 12;
      const sx0 = toScreenX(b.bounds.minX, cam, w) - padX;
      const sx1 = toScreenX(b.bounds.maxX, cam, w) + padX;
      const rawY0 = toScreenY(b.bounds.minY, cam, h);
      const rawY1 = toScreenY(b.bounds.maxY, cam, h);
      const sy0 = Math.min(rawY0, rawY1) - padY;
      const sy1 = Math.max(rawY0, rawY1) + padY;

      if (sx1 < RULER_W || sx0 > w || sy1 < 44 || sy0 > h) return;
      const bw = sx1 - sx0;
      const bh = sy1 - sy0;
      if (!isActiveBranch && !bScopeMatch && bw < 16 && bh < 16 && b.subtreeSize < 10) return;

      const rgb = domainRgb(b.dominantDomain);
      const dimmed =
        (hasFocus && !isActiveBranch) ||
        (hasScopeLens && !bScopeMatch && !isActiveBranch);
      const fillAlpha = isActiveBranch
        ? 0.075
        : dimmed
          ? 0.012
          : hasScopeLens && bScopeMatch
            ? 0.068
            : tier === "cities"
              ? 0.036
              : 0.044;
      const strokeAlpha = isActiveBranch
        ? 0.44
        : dimmed
          ? 0.045
          : hasScopeLens && bScopeMatch
            ? 0.36
            : tier === "cities"
              ? 0.16
              : 0.18;

      ctx.save();
      drawRoundedRect(ctx, sx0, sy0, Math.max(12, bw), Math.max(12, bh), 8);
      ctx.fillStyle = `rgba(${rgb}, ${fillAlpha})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${rgb}, ${strokeAlpha})`;
      ctx.lineWidth = isActiveBranch ? 1.2 : 0.8;
      ctx.stroke();

      // Delicate 2px completion bar along top inner edge of canopy
      const pct = b.subtreeSize > 0 ? b.doneCount / b.subtreeSize : 0;
      if (bw >= 24 && !dimmed) {
        const barX = sx0 + 6;
        const barW = Math.max(10, bw - 12);
        const barY = sy0 + 3;
        ctx.fillStyle = "rgba(180, 200, 216, 0.1)";
        ctx.fillRect(barX, barY, barW, 2);
        ctx.fillStyle =
          b.activeCount > 0
            ? "rgba(222, 198, 146, 0.72)"
            : `rgba(${rgb}, ${isActiveBranch ? 0.65 : 0.42})`;
        ctx.fillRect(barX, barY, Math.round(barW * pct), 2);
      }

      const showHeader =
        isActiveBranch ||
        (b.subtreeSize >= (tier === "countries" ? 8 : 4) && !dimmed && bw >= 28);
      if (showHeader) {
        const pctInt = Math.round(pct * 100);
        const showTitle = bw >= 138 || isActiveBranch;
        const label = showTitle
          ? `${b.scopeTag} · ${clipLabel(b.cleanTitle, 20)} · ${b.subtreeSize} (${pctInt}%)`
          : `${b.scopeTag} · ${b.subtreeSize} · ${pctInt}%`;
        deferredCanopyHeaders.push({
          rootId: b.rootId,
          sx0,
          sy0,
          bw,
          label,
          rgb,
          isActiveBranch,
        });
      }
      ctx.restore();
    };

    for (const b of layout.branches) drawCanopy(b);

    // 4. MACE Geometric Filament Fans for folded hubs
    for (const hubId of foldedHubs) {
      const hub = layout.byId.get(hubId);
      if (!hub) continue;
      const hx = toScreenX(hub.x, cam, w);
      const hy = toScreenY(hub.y, cam, h);
      if (hx < RULER_W - 220 || hx > w + 220 || hy < -260 || hy > h + 260) continue;

      const hubHighlighted = lineage?.allHighlighted.has(hubId) ?? false;
      const dim = (hasFocus && !hubHighlighted) || (hasSearch && !searchMatches?.has(hubId));
      const fanAlpha = dim ? 0.04 : hubHighlighted ? 0.38 : 0.18;

      const desc: LayoutNode[] = [];
      const q = [...hub.childrenIds];
      while (q.length && desc.length < 44) {
        const cid = q.shift()!;
        const cn = layout.byId.get(cid);
        if (!cn) continue;
        desc.push(cn);
        for (const gc of cn.childrenIds) q.push(gc);
      }

      ctx.strokeStyle = `rgba(186, 206, 218, ${fanAlpha})`;
      ctx.lineWidth = 0.75;
      for (const d of desc) {
        const dx = toScreenX(d.x, cam, w);
        const dy = toScreenY(d.y, cam, h);
        const vSpan = dy - hy;
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.bezierCurveTo(hx, hy + vSpan * 0.52, dx, dy - vSpan * 0.38, dx, dy);
        ctx.stroke();

        ctx.fillStyle = `rgba(205, 220, 230, ${fanAlpha * 1.55})`;
        ctx.beginPath();
        ctx.arc(dx, dy, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Real Parent -> Child Bezier curves (interactive & clickable!)
    for (const ln of layout.nodes) {
      if (!ln.parentId || !visible.has(ln.id) || !visible.has(ln.parentId)) continue;
      const parent = layout.byId.get(ln.parentId);
      if (!parent) continue;

      const px = toScreenX(parent.x, cam, w);
      const py = toScreenY(parent.y, cam, h);
      const cx = toScreenX(ln.x, cam, w);
      const cy = toScreenY(ln.y, cam, h);
      if (
        Math.max(px, cx) < RULER_W - 40 ||
        Math.min(px, cx) > w + 40 ||
        Math.max(py, cy) < -40 ||
        Math.min(py, cy) > h + 40
      ) {
        continue;
      }

      const selObj: SelectedEdge = { kind: "parent", parentId: parent.id, childId: ln.id };
      const isSelectedBranch = edgeEquals(activeEdge, selObj);
      const inLin =
        (lineage?.allHighlighted.has(ln.id) && lineage?.allHighlighted.has(parent.id)) ?? false;
      const alpha = isSelectedBranch
        ? 0.96
        : hasFocus
          ? inLin
            ? 0.84
            : 0.055
          : hasSearch
            ? 0.11
            : 0.34;
      const lw = isSelectedBranch
        ? 2.6
        : inLin
          ? Math.min(2.4, 1.2 + Math.log2(ln.subtreeSize) * 0.42)
          : Math.min(2.0, 0.8 + Math.log2(ln.subtreeSize) * 0.32);

      const dy = cy - py;
      const c1x = px;
      const c1y = py + dy * 0.48;
      const c2x = cx;
      const c2y = cy - dy * 0.48;

      ctx.strokeStyle = isSelectedBranch
        ? "#ffffff"
        : inLin
          ? `rgba(232, 242, 248, ${alpha})`
          : `rgba(186, 206, 220, ${alpha})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, cx, cy);
      ctx.stroke();

      edgeHits.push({
        sel: selObj,
        pts: sampleCubic(px, py, c1x, c1y, c2x, c2y, cx, cy, 6),
      });
    }

    // 6. Named `task_edges` — ALWAYS subtly visible when `showEdges` is on, clickable, luminous on focus!
    const drawTaskEdge = (e: Edge, highlighted: boolean, isExactSelected: boolean) => {
      const a = layout.byId.get(e.source_id);
      const b = layout.byId.get(e.target_id);
      if (!a || !b) return;
      if (!highlighted && (!visible.has(a.id) || !visible.has(b.id))) return;

      const ax = toScreenX(a.x, cam, w);
      const ay = toScreenY(a.y, cam, h);
      const bx = toScreenX(b.x, cam, w);
      const by = toScreenY(b.y, cam, h);
      if (
        Math.max(ax, bx) < RULER_W - 60 ||
        Math.min(ax, bx) > w + 60 ||
        Math.max(ay, by) < -60 ||
        Math.min(ay, by) > h + 60
      ) {
        return;
      }

      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const dist = Math.hypot(bx - ax, by - ay);
      const lift = Math.min(105, Math.max(22, dist * 0.2));
      const cpx = mx;
      const cpy = my - lift;
      const st = edgeStyle(e.predicate);

      const alpha = isExactSelected
        ? 0.96
        : highlighted
          ? 0.8
          : hasFocus
            ? 0.03
            : tier === "countries"
              ? 0.13
              : 0.24;

      ctx.save();
      ctx.strokeStyle = isExactSelected ? "#ffffff" : `rgba(${st.rgb}, ${alpha})`;
      ctx.lineWidth = isExactSelected ? 2.1 : highlighted ? 1.35 : 0.85;
      ctx.setLineDash(st.dash);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(cpx, cpy, bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      // Tiny direction arrowhead near target endpoint
      if (highlighted || tier !== "countries") {
        const ang = Math.atan2(by - cpy, bx - cpx);
        const aLen = highlighted ? 6.5 : 4.5;
        const tx = bx - Math.cos(ang) * 7;
        const ty = by - Math.sin(ang) * 7;
        ctx.fillStyle = isExactSelected ? "#ffffff" : `rgba(${st.rgb}, ${Math.min(0.95, alpha * 1.4)})`;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - Math.cos(ang - 0.45) * aLen, ty - Math.sin(ang - 0.45) * aLen);
        ctx.lineTo(tx - Math.cos(ang + 0.45) * aLen, ty - Math.sin(ang + 0.45) * aLen);
        ctx.closePath();
        ctx.fill();
      }

      // Predicate pill when focused or hovered/selected edge
      if (highlighted || isExactSelected) {
        const labelX = 0.25 * ax + 0.5 * cpx + 0.25 * bx;
        const labelY = 0.25 * ay + 0.5 * cpy + 0.25 * by;
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(e.predicate).width + 10;
        ctx.fillStyle = "rgba(6, 10, 17, 0.94)";
        ctx.fillRect(labelX - tw / 2, labelY - 8, tw, 16);
        ctx.strokeStyle = isExactSelected ? "rgba(255,255,255,0.75)" : `rgba(${st.rgb}, 0.45)`;
        ctx.lineWidth = 0.85;
        ctx.strokeRect(labelX - tw / 2 + 0.5, labelY - 7.5, tw - 1, 15);
        ctx.fillStyle = "rgba(234, 242, 248, 0.94)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(e.predicate, labelX, labelY);
        placedBoxes.push([labelX - tw / 2 - 4, labelY - 10, labelX + tw / 2 + 4, labelY + 10]);
      }
      ctx.restore();

      edgeHits.push({
        sel: { kind: "edge", edge: e },
        pts: sampleQuad(ax, ay, cpx, cpy, bx, by, 6),
      });
    };

    const focusedEdgeKeys = new Set<string>();
    if (lineage) {
      for (const e of lineage.relatedEdges) {
        focusedEdgeKeys.add(`${e.source_id}|${e.target_id}|${e.predicate}`);
      }
    }

    if (showEdges) {
      for (const e of layout.edges) {
        const k = `${e.source_id}|${e.target_id}|${e.predicate}`;
        if (focusedEdgeKeys.has(k)) continue; // drawn luminous on top below
        drawTaskEdge(e, false, false);
      }
    }

    // Focus time hairline + highlighted task_edges on top
    if (lineage) {
      const focusNode = layout.byId.get(lineage.focusId);
      if (focusNode) {
        const fy = toScreenY(focusNode.y, cam, h);
        if (fy >= 0 && fy <= h) {
          ctx.strokeStyle = "rgba(225, 236, 245, 0.22)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(RULER_W, fy);
          ctx.lineTo(w, fy);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      for (const e of lineage.relatedEdges) {
        const isExact = edgeEquals(activeEdge, { kind: "edge", edge: e });
        drawTaskEdge(e, true, isExact);
      }
    }

    edgeHitsRef.current = edgeHits;

    // 7. Nodes: Streets Glass Preview Cards (zoom >= 1.15) OR MACE Concentric Direct-Child Rings (Countries/Cities)
    const hits: NodeHit[] = [];
    const labelCandidates: {
      ln: LayoutNode;
      sx: number;
      sy: number;
      r: number;
      priority: number;
    }[] = [];

    const isStreets = tier === "streets";
    const showPreviewLine = cam.zoom >= 1.85;
    const deferredStreetsCards: {
      ln: LayoutNode;
      sx: number;
      sy: number;
      isFocus: boolean;
      isSelected: boolean;
      isHit: boolean;
    }[] = [];

    // Sort visible nodes so highest-priority cards claim space first in Streets mode
    const renderNodes: LayoutNode[] = [];
    for (const ln of layout.nodes) {
      if (!visible.has(ln.id)) continue;
      const sx = toScreenX(ln.x, cam, w);
      const sy = toScreenY(ln.y, cam, h);
      if (sx < RULER_W - 140 || sx > w + 140 || sy < -80 || sy > h + 80) continue;
      renderNodes.push(ln);
    }

    if (isStreets) {
      renderNodes.sort((a, b) => {
        const score = (n: LayoutNode) => {
          if (n.id === activeFocusId || n.id === selectedId) return 10000;
          if (lineage?.focusIds.has(n.id)) return 9000;
          if (lineage?.allHighlighted.has(n.id)) return 5000;
          if (searchMatches?.has(n.id)) return 4000;
          return n.directChildrenCount * 40 + (n.node.has_pin ? 200 : 0) + (6 - n.node.priority) * 20;
        };
        return score(b) - score(a);
      });
    }

    for (const ln of renderNodes) {
      const sx = toScreenX(ln.x, cam, w);
      const sy = toScreenY(ln.y, cam, h);

      const isFocus = ln.id === activeFocusId || Boolean(lineage?.focusIds.has(ln.id));
      const isSelected = ln.id === selectedId;
      const inLin = lineage?.allHighlighted.has(ln.id) ?? false;
      const isHit = searchMatches?.has(ln.id) ?? false;
      const inScope = !hasScopeLens || matchesScopeLens(ln);
      const dim =
        (hasFocus && !inLin) ||
        (hasSearch && !isHit && !isFocus && !isSelected) ||
        (hasScopeLens && !inScope && !isFocus && !isSelected);
      const pMeta = priorityMeta(ln.node.priority);
      const stColor = colorOf(ln.node.status);

      // Subtle vertical lifespan fiber
      if (ln.endY !== null && (isFocus || isSelected || (isStreets && !dim))) {
        const sEndY = toScreenY(ln.endY, cam, h);
        if (Math.abs(sEndY - sy) > 3) {
          ctx.strokeStyle = isFocus
            ? "rgba(235, 244, 250, 0.55)"
            : "rgba(180, 200, 214, 0.16)";
          ctx.lineWidth = isFocus ? 1.4 : 0.95;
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

      // Close-up Streets Zoom: defer inline glass preview cards to foreground pass so rings never paint over card text!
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
          deferredStreetsCards.push({ ln, sx, sy, isFocus, isSelected, isHit });
          hits.push({ id: ln.id, kind: "rect", x0: cx0, y0: cy0, x1: cx1, y1: cy1 });
          continue;
        }
      }

      // Countries / Cities (or crowded Streets fallback): MACE concentric direct-children rings + priority grammar
      const scaleFactor = Math.max(0.55, Math.min(1.3, Math.sqrt(cam.zoom)));
      const ringR = ln.directChildrenCount > 0 ? ln.ringRadius * scaleFactor : 0;
      const coreR =
        ln.directChildrenCount > 0
          ? Math.max(3.2, Math.min(7.5, 2.9 + Math.sqrt(ln.directChildrenCount) * 1.05))
          : ln.node.has_pin || ln.node.priority <= 1
            ? 3.9
            : ln.node.priority >= 4
              ? 2.2
              : 2.8;

      ctx.save();
      ctx.globalAlpha = dim ? 0.18 : isFocus || isSelected ? 1 : pMeta.alpha;

      // Hub ring strictly scaled by directChildrenCount
      if (ringR > 0) {
        if (isFocus || isSelected || isHit) {
          const glow = ctx.createRadialGradient(sx, sy, coreR, sx, sy, ringR * 1.55);
          glow.addColorStop(0, "rgba(230, 242, 250, 0.28)");
          glow.addColorStop(1, "rgba(230, 242, 250, 0)");
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(sx, sy, ringR * 1.55, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.strokeStyle =
          isFocus || isSelected
            ? "rgba(246, 250, 255, 0.95)"
            : isHit
              ? "rgba(235, 242, 248, 0.85)"
              : unfoldedIds.has(ln.id)
                ? "rgba(218, 232, 242, 0.68)"
                : pMeta.stroke;
        ctx.lineWidth = isFocus || isSelected ? 1.6 : Math.max(0.95, pMeta.borderWidth);
        ctx.beginPath();
        ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        // Outer delicate dashed depth halo if subtree has nested grandchildren
        if (ln.subtreeSize > ln.directChildrenCount + 1 && !dim) {
          ctx.strokeStyle = "rgba(182, 202, 218, 0.24)";
          ctx.lineWidth = 0.75;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.arc(sx, sy, ringR + 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Direct children count micro-badge when folded
        if (foldedHubs.has(ln.id) && ringR >= 8 && !dim) {
          ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = "rgba(222, 234, 244, 0.82)";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(`+${ln.directChildrenCount}`, sx, sy - ringR - 6.5);
        }
      }

      // Priority P0/P1 crisp monochrome outer tick ring on leaves
      if (ringR === 0 && ln.node.priority <= 1 && !dim) {
        ctx.strokeStyle = pMeta.stroke;
        ctx.lineWidth = pMeta.borderWidth;
        ctx.beginPath();
        ctx.arc(sx, sy, coreR + 2.6, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Pinned task diamond halo
      if (ln.node.has_pin && !dim) {
        const dr = Math.max(coreR + 4.5, ringR + 4);
        ctx.strokeStyle = "rgba(226, 238, 246, 0.68)";
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(sx, sy - dr);
        ctx.lineTo(sx + dr, sy);
        ctx.lineTo(sx, sy + dr);
        ctx.lineTo(sx - dr, sy);
        ctx.closePath();
        ctx.stroke();
      }

      // Status core
      ctx.fillStyle = isFocus || isSelected ? "#ffffff" : stColor;
      ctx.beginPath();
      ctx.arc(sx, sy, isFocus || isSelected ? coreR + 1.4 : coreR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Live Active-Agent Radar Beacon on claimed / in_progress / running tasks
      if (ln.isActiveAgent && !dim) {
        ctx.save();
        const beaconR = Math.max(coreR + 7, ringR + 5);
        ctx.strokeStyle = "rgba(214, 190, 140, 0.72)";
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(sx, sy, beaconR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = "rgba(214, 190, 140, 0.28)";
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(sx, sy, beaconR + 5.5, 0, Math.PI * 2);
        ctx.stroke();

        const callsign = `◉ ${ln.node.assigned_to || "active"}`;
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const bw = ctx.measureText(callsign).width + 10;
        const bh = 16;
        const bx = sx - bw / 2;
        let by = sy - beaconR - bh - 4;
        // Avoid stacking two callsign badges on top of each other when parent & child are both claimed
        const overlapsBeacon = (yTry: number) =>
          placedBoxes.some(
            ([ox0, oy0, ox1, oy1]) => bx < ox1 && bx + bw > ox0 && yTry < oy1 && yTry + bh > oy0,
          );
        if (overlapsBeacon(by)) by = sy + beaconR + 4;
        if (by >= 48 && by + bh <= h - 36 && !overlapsBeacon(by)) {
          drawRoundedRect(ctx, bx, by, bw, bh, 4);
          ctx.fillStyle = "rgba(18, 16, 12, 0.92)";
          ctx.fill();
          ctx.strokeStyle = "rgba(214, 190, 140, 0.68)";
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.fillStyle = "#e6cfa0";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(callsign, sx, by + bh / 2);
          placedBoxes.push([bx - 2, by - 2, bx + bw + 2, by + bh + 2]);
        }
        ctx.restore();
      }

      const hitR = Math.max(9, Math.min(26, ringR || coreR + 6));
      hits.push({ id: ln.id, kind: "circle", sx, sy, r: hitR });
      // Reserve node footprint so non-focus labels never paint over sibling dots
      if (!dim) {
        const nr = Math.max(coreR + 2, ringR * 0.7);
        placedBoxes.push([sx - nr, sy - nr, sx + nr, sy + nr]);
      }

      // Label priority queue
      let prio = 0;
      if (isFocus || isSelected) prio = 1000;
      else if (isHit) prio = 800;
      else if (inLin) prio = 650;
      else if (!dim) {
        if (ln.isHub) prio = 300 + Math.min(200, ln.directChildrenCount * 14);
        else if (ln.node.has_pin) prio = 280;
        else if (isStreets) prio = 130 + (ln.node.priority <= 1 ? 50 : 0);
        else if (tier === "cities" && ln.isMajor) prio = 150 + (ln.node.priority <= 1 ? 30 : 0);
      }
      if (prio > 0) {
        labelCandidates.push({ ln, sx, sy, r: Math.max(ringR, coreR), priority: prio });
      }
    }

    // 7a-fg. Render deferred Streets Glass Preview Cards cleanly ON TOP of sibling circles/rings
    for (const c of deferredStreetsCards) {
      const { ln, sx, sy, isFocus, isSelected, isHit } = c;
      const pMeta = priorityMeta(ln.node.priority);
      const stColor = colorOf(ln.node.status);
      const cardW = showPreviewLine ? 222 : 178;
      const cardH = showPreviewLine ? 58 : 40;
      const cx0 = sx - cardW / 2;
      const cy0 = sy - cardH / 2;

      ctx.save();
      ctx.globalAlpha = isFocus ? 1 : pMeta.alpha;
      drawRoundedRect(ctx, cx0, cy0, cardW, cardH, 6);
      ctx.fillStyle = isFocus || isSelected ? "rgba(15, 22, 34, 0.97)" : "rgba(9, 14, 23, 0.93)";
      ctx.fill();
      ctx.strokeStyle =
        isFocus || isSelected
          ? "rgba(244, 249, 255, 0.92)"
          : isHit
            ? "rgba(230, 242, 250, 0.8)"
            : pMeta.stroke;
      ctx.lineWidth = isFocus || isSelected ? 1.5 : pMeta.borderWidth;
      ctx.stroke();

      ctx.fillStyle = stColor;
      ctx.fillRect(cx0 + 1, cy0 + 5, 2.5, cardH - 10);

      const padL = cx0 + 9;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = pMeta.text;
      const pTag = `${pMeta.mark ? pMeta.mark : ""}${pMeta.label}`;
      ctx.fillText(pTag, padL, cy0 + 12.5);
      const pTagW = ctx.measureText(pTag).width + 5;

      ctx.fillStyle = stColor;
      ctx.fillText(glyphOf(ln.node.status), padL + pTagW, cy0 + 12.5);

      ctx.font = `${isFocus || ln.node.priority <= 1 ? 600 : 500} 11px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
      ctx.fillStyle = isFocus ? "#ffffff" : "#e4edf5";
      const titleMax = showPreviewLine ? 27 : 21;
      ctx.fillText(clipLabel(ln.node.title, titleMax), padL + pTagW + 12, cy0 + 12.5);

      const metaParts: string[] = [];
      if (ln.node.assigned_to) metaParts.push(ln.node.assigned_to);
      metaParts.push(formatShortDate(ln.createdMs));
      if (ln.directChildrenCount > 0) metaParts.push(`↳${ln.directChildrenCount}`);
      if (ln.edgeCount > 0) metaParts.push(`⇄${ln.edgeCount}`);
      if (ln.node.has_pin) metaParts.push("◈");
      ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = "rgba(148, 166, 182, 0.82)";
      ctx.fillText(clipLabel(metaParts.join(" · "), showPreviewLine ? 34 : 27), padL, cy0 + 28);

      if (showPreviewLine) {
        const prev = (ln.node.preview ?? "").trim() || `${ln.project} · ${ln.node.status}`;
        ctx.font = '10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
        ctx.fillStyle = "rgba(176, 194, 208, 0.72)";
        ctx.fillText(clipLabel(prev, 34), padL, cy0 + 44.5);
      }
      ctx.restore();
    }

    // 7a-canopy. Render crisp Branch Canopy Header Pills ON TOP of rings (collision-checked)
    const canopyHeaderBoxes: [number, number, number, number][] = [];
    for (const ch of deferredCanopyHeaders) {
      ctx.save();
      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      const pillW = Math.min(248, ctx.measureText(ch.label).width + 12);
      const pillH = 15;
      const px = Math.max(RULER_W + 4, Math.min(w - pillW - 6, ch.sx0 + 4));
      const py = Math.max(52, Math.min(h - 46, ch.sy0 - pillH - 2));

      const overlaps =
        !ch.isActiveBranch &&
        canopyHeaderBoxes.some(
          ([ax0, ay0, ax1, ay1]) => px < ax1 && px + pillW > ax0 && py < ay1 && py + pillH > ay0,
        );
      if (!overlaps) {
        canopyHeaderBoxes.push([px - 2, py - 2, px + pillW + 2, py + pillH + 2]);
        placedBoxes.push([px - 1, py - 1, px + pillW + 1, py + pillH + 1]);
        drawRoundedRect(ctx, px, py, pillW, pillH, 4);
        ctx.fillStyle = ch.isActiveBranch ? "rgba(12, 19, 30, 0.96)" : "rgba(7, 12, 20, 0.92)";
        ctx.fill();
        ctx.strokeStyle = `rgba(${ch.rgb}, ${ch.isActiveBranch ? 0.68 : 0.36})`;
        ctx.lineWidth = 0.85;
        ctx.stroke();

        ctx.fillStyle = ch.isActiveBranch ? "#eef5fb" : `rgba(${ch.rgb}, 0.92)`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(ch.label, px + 6, py + pillH / 2 + 0.2);

        canopyHits.push({ rootId: ch.rootId, x0: px, y0: py, x1: px + pillW, y1: py + pillH });
      }
      ctx.restore();
    }
    canopyHitsRef.current = canopyHits;

    // 7b. Time Capsules: dashed beam from created_at -> reveal_at + clickable Capsule Pill!
    for (const ln of layout.capsuleNodes) {
      if (!isNodeFilteredIn(ln)) continue;
      if (ln.capsuleRevealY === null || ln.capsuleRevealMs === null) continue;
      const sx = toScreenX(ln.x, cam, w);
      const sy = toScreenY(ln.y, cam, h);
      const ry = toScreenY(ln.capsuleRevealY, cam, h);
      if (sx < RULER_W - 80 || sx > w + 80) continue;
      if (Math.max(sy, ry) < -40 || Math.min(sy, ry) > h + 40) continue;

      const isFocus = ln.id === activeFocusId || ln.id === selectedId || Boolean(lineage?.allHighlighted.has(ln.id));
      const dim = hasFocus && !isFocus;
      const future = ln.capsuleIsFuture;
      const alpha = dim ? 0.12 : future ? 0.92 : isFocus ? 0.85 : 0.42;

      ctx.save();
      ctx.strokeStyle = future
        ? `rgba(176, 212, 236, ${alpha * 0.78})`
        : `rgba(154, 174, 190, ${alpha * 0.55})`;
      ctx.lineWidth = future || isFocus ? 1.15 : 0.8;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, ry);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw pill marker at reveal_at (always for future capsules or focused; subtle diamond for past capsules)
      if (future || isFocus || tier !== "countries") {
        const capLabel = `${future ? "⧗" : "✓"} ${formatShortDate(ln.capsuleRevealMs)}`;
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const pw = ctx.measureText(capLabel).width + 12;
        const ph = 16;
        const px = sx - pw / 2;
        const py = ry - ph / 2;
        drawRoundedRect(ctx, px, py, pw, ph, 8);
        ctx.fillStyle = future ? "rgba(10, 18, 28, 0.94)" : "rgba(9, 13, 20, 0.84)";
        ctx.fill();
        ctx.strokeStyle = future
          ? `rgba(196, 224, 244, ${alpha})`
          : `rgba(162, 182, 198, ${alpha * 0.7})`;
        ctx.lineWidth = future || isFocus ? 1.1 : 0.8;
        ctx.stroke();
        ctx.fillStyle = future ? "#e6f2fa" : `rgba(182, 198, 212, ${alpha})`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(capLabel, sx, ry);
        placedBoxes.push([px - 2, py - 2, px + pw + 2, py + ph + 2]);
        hits.push({ id: ln.id, kind: "rect", x0: px, y0: py, x1: px + pw, y1: py + ph });
      }
      ctx.restore();
    }

    hitListRef.current = hits;

    // 8. Collision-Free Semantic Typography (for non-card nodes)
    labelCandidates.sort((a, b) => b.priority - a.priority);
    const maxLabels = tier === "countries" ? 24 : tier === "cities" ? 46 : 60;
    let drawnLabels = 0;

    for (const c of labelCandidates) {
      if (drawnLabels >= maxLabels && c.priority < 600) break;
      const isFocus = c.ln.id === activeFocusId || c.ln.id === selectedId || Boolean(lineage?.focusIds.has(c.ln.id));
      const isHub = c.ln.isHub;
      const pPrefix = c.ln.node.priority <= 1 ? `▲ ` : "";

      const text =
        isHub && tier !== "streets"
          ? `${pPrefix}${clipLabel(c.ln.node.title, 32)} · ↳${c.ln.directChildrenCount}`
          : `${pPrefix}${clipLabel(c.ln.node.title, isFocus ? 46 : 30)}`;

      const fontSize = isFocus ? 12 : isHub ? 11 : 10.5;
      ctx.font = `${isFocus || isHub ? 500 : 400} ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
      const tw = ctx.measureText(text).width;
      const lx = c.sx + c.r + 7;
      const ly = c.sy;
      const bx0 = lx - 4;
      const by0 = ly - fontSize * 0.85;
      const bx1 = lx + tw + 8;
      const by1 = ly + fontSize * 0.85 + (isFocus ? 14 : 2);

      if (bx1 > w - 12 || by0 < 56 || by1 > h - 46) continue;

      if (!isFocus) {
        let collides = false;
        for (const [ox0, oy0, ox1, oy1] of placedBoxes) {
          if (bx0 < ox1 && bx1 > ox0 && by0 < oy1 && by1 > oy0) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
      }

      placedBoxes.push([bx0, by0, bx1, by1]);
      drawnLabels++;

      if (isFocus || isHub) {
        ctx.fillStyle = isFocus ? "rgba(6, 10, 17, 0.92)" : "rgba(6, 10, 17, 0.68)";
        ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
      }

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = isFocus
        ? "#f4f8fb"
        : isHub
          ? "rgba(220, 232, 240, 0.88)"
          : "rgba(186, 200, 212, 0.76)";
      ctx.fillText(text, lx, ly);

      if (isFocus) {
        const sub = `P${c.ln.node.priority} · ${glyphOf(c.ln.node.status)} ${c.ln.node.assigned_to || c.ln.node.status} · ${formatShortDate(c.ln.createdMs)}`;
        ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = "rgba(176, 194, 208, 0.86)";
        ctx.fillText(sub, lx, ly + fontSize + 1.5);
        placedBoxes.push([bx0, by1, bx0 + ctx.measureText(sub).width + 6, by1 + 12]);
      }
    }

    ctx.restore();

    // 9. Minimal Interactive Left Y Time Ruler
    ctx.fillStyle = "rgba(5, 8, 15, 0.88)";
    ctx.fillRect(0, 0, RULER_W, h);
    ctx.fillStyle = "rgba(180, 200, 216, 0.12)";
    ctx.fillRect(RULER_W - 1, 0, 1, h);

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tk of ticks) {
      const sy = toScreenY(tk.y, cam, h);
      if (sy < 52 || sy > h - 28) continue;
      ctx.fillStyle = tk.major ? "rgba(195, 210, 222, 0.55)" : "rgba(155, 172, 186, 0.25)";
      ctx.fillRect(RULER_W - (tk.major ? 7 : 4), Math.round(sy), tk.major ? 6 : 3, 1);
      ctx.fillStyle = tk.major ? "rgba(198, 212, 224, 0.72)" : "rgba(148, 164, 178, 0.42)";
      ctx.fillText(tk.label, RULER_W - 10, sy);
    }

    // NOW marker on the left ruler
    if (sNowY >= 52 && sNowY <= h - 28) {
      ctx.fillStyle = "rgba(22, 19, 13, 0.94)";
      ctx.fillRect(3, sNowY - 8, RULER_W - 6, 16);
      ctx.strokeStyle = "rgba(214, 190, 140, 0.65)";
      ctx.lineWidth = 0.8;
      ctx.strokeRect(3.5, sNowY - 7.5, RULER_W - 7, 15);
      ctx.fillStyle = "#e6cfa0";
      ctx.textAlign = "center";
      ctx.fillText("NOW", RULER_W / 2, sNowY);
    }

    // Active Playhead flag on the left ruler
    if (playheadMs !== null) {
      const py = toScreenY(layout.timeScale.timeToY(playheadMs), cam, h);
      if (py >= 50 && py <= h - 28) {
        ctx.fillStyle = "rgba(20, 30, 44, 0.96)";
        ctx.fillRect(2, py - 9, RULER_W - 4, 18);
        ctx.strokeStyle = "rgba(232, 244, 255, 0.82)";
        ctx.lineWidth = 1;
        ctx.strokeRect(2.5, py - 8.5, RULER_W - 5, 17);
        ctx.fillStyle = "#f4f9ff";
        ctx.textAlign = "center";
        ctx.fillText(`▶ ${formatShortDate(playheadMs)}`, RULER_W / 2, py);
      }
    }

    if (lineage) {
      const fn = layout.byId.get(lineage.focusId);
      if (fn) {
        const fy = toScreenY(fn.y, cam, h);
        if (fy >= 52 && fy <= h - 28) {
          ctx.fillStyle = "rgba(16, 22, 32, 0.96)";
          ctx.fillRect(2, fy - 9, RULER_W - 5, 18);
          ctx.strokeStyle = "rgba(225, 238, 246, 0.55)";
          ctx.lineWidth = 0.8;
          ctx.strokeRect(2.5, fy - 8.5, RULER_W - 6, 17);
          ctx.fillStyle = "#eef4f8";
          ctx.textAlign = "center";
          ctx.fillText(formatShortDate(fn.createdMs), RULER_W / 2, fy);
        }
      }
    }

    // Y-scale drag grip badge at bottom-left
    ctx.fillStyle = "rgba(10, 15, 24, 0.94)";
    ctx.fillRect(4, h - 24, RULER_W - 9, 18);
    ctx.strokeStyle = "rgba(180, 200, 216, 0.22)";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(4.5, h - 23.5, RULER_W - 10, 17);
    ctx.fillStyle = "rgba(186, 202, 215, 0.72)";
    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "center";
    ctx.fillText("↕ Y / ▶", RULER_W / 2, h - 15);
  }, [
    layout,
    size,
    buildVisibility,
    isNodeFilteredIn,
    matchesScopeLens,
    hasScopeLens,
    domainFilter,
    phaseFilter,
    treesOnly,
    isolatedBranchRootId,
    hoverBranchId,
    lineage,
    activeFocusId,
    activeEdge,
    selectedId,
    searchMatches,
    visibleProjects,
    showEdges,
    unfoldedIds,
    playheadMs,
    playheadWindowHours,
    onCameraChange,
  ]);

  // Animation ticker
  useEffect(() => {
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const target = targetCamRef.current;
      if (target) {
        const cur = camRef.current;
        const k = 0.24;
        cur.x += (target.x - cur.x) * k;
        cur.y += (target.y - cur.y) * k;
        cur.zoom += (target.zoom - cur.zoom) * k;
        cur.yStretch += (target.yStretch - cur.yStretch) * k;
        if (
          Math.abs(target.x - cur.x) < 0.5 &&
          Math.abs(target.y - cur.y) < 0.5 &&
          Math.abs(target.zoom - cur.zoom) < 0.004 &&
          Math.abs(target.yStretch - cur.yStretch) < 0.004
        ) {
          camRef.current = { ...target };
          targetCamRef.current = null;
        }
        renderFrame();
        rafRef.current = requestAnimationFrame(loop);
      } else {
        renderFrame();
      }
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, [renderFrame, focusRequest, resetSeq, zoomRequest, fitLineageSeq, fitBranchReq]);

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
          countries: layout.countries.map((c) => ({
            project: c.project,
            count: c.count,
            originMs: c.originMs,
            originY: Math.round(c.originY),
          })),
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
      setPlayhead: (ms: number | null) => onSetPlayheadMs?.(ms),
      findFutureCapsule: () => {
        const cap = layout.capsuleNodes.find((n) => n.capsuleIsFuture);
        return cap
          ? { id: cap.id, title: cap.node.title, reveal_at: cap.node.capsule?.reveal_at }
          : null;
      },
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
      selectEdgeByIndex: (idx = 0) => {
        const e = layout.edges[idx];
        if (!e) return null;
        onSelectNode(null);
        onSelectEdge({ kind: "edge", edge: e });
        return e;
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
    unfoldedIds,
    treesOnly,
    domainFilter,
    phaseFilter,
    isolatedBranchRootId,
    renderFrame,
    onSelectNode,
    onSelectEdge,
    onOpenWindow,
    onToggleMatryoshka,
    onSetPlayheadMs,
  ]);

  // Node hit-testing (supports both Streets rect cards & circle nodes)
  const hitTestNode = useCallback((sx: number, sy: number): string | null => {
    if (sx < RULER_W) return null;
    // Check card rects first (in reverse or priority order: first drawn = highest priority)
    for (const h of hitListRef.current) {
      if (h.kind === "rect" && sx >= h.x0 && sx <= h.x1 && sy >= h.y0 && sy <= h.y1) {
        return h.id;
      }
    }
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const h of hitListRef.current) {
      if (h.kind !== "circle") continue;
      const d = Math.hypot(sx - h.sx, sy - h.sy);
      if (d <= h.r && d < bestDist) {
        bestDist = d;
        bestId = h.id;
      }
    }
    return bestId;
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

  const dragRef = useRef<{
    kind: "pan" | "ruler";
    startX: number;
    startY: number;
    startCam: Camera;
    moved: boolean;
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
      const cam = camRef.current;

      const factor = Math.exp(-e.deltaY * 0.0022);
      if (e.shiftKey || sx < RULER_W) {
        const wy = toWorldY(sy, cam, size.h);
        const nextStretch = Math.max(MIN_YSTRETCH, Math.min(MAX_YSTRETCH, cam.yStretch * factor));
        cam.yStretch = nextStretch;
        cam.y = wy - (sy - size.h / 2) / yScaleOf(cam);
      } else {
        const wx = toWorldX(sx, cam, size.w);
        const wy = toWorldY(sy, cam, size.h);
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom * factor));
        cam.zoom = nextZoom;
        cam.x = wx - (sx - (size.w + RULER_W) / 2) / cam.zoom;
        cam.y = wy - (sy - size.h / 2) / yScaleOf(cam);
      }
      renderFrame();
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleWheel);
  }, [size.w, size.h, renderFrame]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    targetCamRef.current = null;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: sx < RULER_W ? "ruler" : "pan",
      startX: sx,
      startY: sy,
      startCam: { ...camRef.current },
      moved: false,
    };
    setCursorStyle(sx < RULER_W ? "ns-resize" : "grabbing");
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const d = dragRef.current;

    if (d) {
      const dx = sx - d.startX;
      const dy = sy - d.startY;
      if (Math.hypot(dx, dy) > 3) d.moved = true;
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
      setCursorStyle("ns-resize");
      if (hoverId !== null) setHoverId(null);
      if (hoverEdge !== null) setHoverEdge(null);
      if (hoverBranchId !== null) setHoverBranchId(null);
      return;
    }

    const hitNode = hitTestNode(sx, sy);
    if (hitNode) {
      setCursorStyle("pointer");
      if (hitNode !== hoverId) setHoverId(hitNode);
      if (hoverEdge !== null) setHoverEdge(null);
      if (hoverBranchId !== null) setHoverBranchId(null);
      setHoverPos({ x: e.clientX, y: e.clientY });
      return;
    }

    if (hoverId !== null) setHoverId(null);
    const hitCanopy = hitTestCanopy(sx, sy);
    if (hitCanopy) {
      setCursorStyle("pointer");
      if (hitCanopy !== hoverBranchId) setHoverBranchId(hitCanopy);
      if (hoverEdge !== null) setHoverEdge(null);
      setHoverPos({ x: e.clientX, y: e.clientY });
      return;
    }
    if (hoverBranchId !== null) setHoverBranchId(null);

    const hitE = hitTestEdge(sx, sy);
    setCursorStyle(hitE ? "pointer" : "grab");
    if (!edgeEquals(hitE, hoverEdge)) setHoverEdge(hitE);
    setHoverPos(hitE ? { x: e.clientX, y: e.clientY } : null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const d = dragRef.current;
    dragRef.current = null;
    setCursorStyle(sx < RULER_W ? "ns-resize" : "grab");

    if (d && !d.moved && d.kind === "ruler") {
      // Single click on left time ruler sets Interactive Playhead -> opens TimeSliceWindow!
      const wy = toWorldY(sy, camRef.current, size.h);
      const ms = layout.timeScale.yToTime(wy);
      onSetPlayheadMs?.(ms);
      return;
    }

    if (d && !d.moved && d.kind === "pan") {
      const hitNode = hitTestNode(sx, sy);
      if (hitNode) {
        const ln = layout.byId.get(hitNode);
        onSelectEdge(null);
        onSelectNode(hitNode);
        if (ln?.isHub) onToggleMatryoshka(hitNode);
        return;
      }
      const hitCanopy = hitTestCanopy(sx, sy);
      if (hitCanopy) {
        onSelectEdge(null);
        if (onSelectBranch) onSelectBranch(hitCanopy);
        else onSelectNode(hitCanopy);
        return;
      }
      const hitE = hitTestEdge(sx, sy);
      if (hitE) {
        onSelectNode(null);
        onSelectEdge(hitE);
        return;
      }
      onSelectNode(null);
      onSelectEdge(null);
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTestNode(sx, sy);
    if (hit) {
      onSelectEdge(null);
      onSelectNode(hit);
      onOpenWindow(hit);
    }
  };

  const hoveredNode = hoverId ? layout.byId.get(hoverId) ?? null : null;

  return (
    <div className="mace-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="mace-canvas"
        style={{ width: size.w, height: size.h, cursor: cursorStyle }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          setHoverId(null);
          setHoverEdge(null);
          setHoverBranchId(null);
          setHoverPos(null);
        }}
        onDoubleClick={onDoubleClick}
      />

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
            <div className="hover-title">[{br.scopeTag}] {br.cleanTitle}</div>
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
            top: Math.max(58, Math.min(window.innerHeight - 120, hoverPos.y - 12)),
          }}
        >
          <div className="hover-title">{hoveredNode.node.title}</div>
          <div className="hover-meta">
            <span style={{ color: priorityMeta(hoveredNode.node.priority).text }}>
              P{hoveredNode.node.priority}
            </span>
            <span style={{ color: colorOf(hoveredNode.node.status) }}>
              {glyphOf(hoveredNode.node.status)} {hoveredNode.node.status}
            </span>
            <span>· {hoveredNode.project}</span>
            {hoveredNode.node.assigned_to && <span>· {hoveredNode.node.assigned_to}</span>}
            <span>· {formatDateTime(hoveredNode.createdMs)}</span>
          </div>
          {hoveredNode.node.preview && (
            <div className="hover-preview">{clipLabel(hoveredNode.node.preview, 110)}</div>
          )}
          <div className="hover-hint">
            {hoveredNode.directChildrenCount > 0
              ? `Click: toggle ${hoveredNode.directChildrenCount} children (${hoveredNode.subtreeSize} total) · `
              : ""}
            Double-click: open task window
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
