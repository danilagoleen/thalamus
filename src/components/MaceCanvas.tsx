import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computeLineage,
  tierOf,
  type LayoutNode,
  type MaceLayout,
  type ZoomTier,
} from "../engine/maceLayout";
import {
  buildRulerTicks,
  formatDateTime,
  formatDuration,
  formatGapLabel,
  formatShortDate,
} from "../engine/time";
import { colorOf, glyphOf } from "../status";

export type Camera = {
  x: number; // world X at viewport center
  y: number; // world Y at viewport center
  zoom: number; // isotropic Google-Maps zoom
  yStretch: number; // independent Y time-axis scale multiplier
};

type Props = {
  layout: MaceLayout;
  selectedId: string | null;
  searchMatches: Set<string> | null;
  visibleProjects: Set<string> | null;
  statusFilter: string;
  unfoldedIds: Set<string>;
  foldedIds: Set<string>;
  onSelectNode: (id: string | null) => void;
  onToggleMatryoshka: (id: string) => void;
  onOpenWindow: (id: string) => void;
  onTierChange?: (tier: ZoomTier, effectivePxPerDay: number) => void;
  focusRequest?: { id: string; seq: number } | null;
  resetSeq?: number;
  jumpTierRequest?: { tier: ZoomTier; seq: number } | null;
};

const RULER_W = 64;
const MIN_ZOOM = 0.04;
const MAX_ZOOM = 6.0;
const MIN_YSTRETCH = 0.18;
const MAX_YSTRETCH = 12.0;

function clipLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(1, maxChars - 1)) + "…";
}

function fitCameraToLayout(layout: MaceLayout, w: number, h: number): Camera {
  const { minX, maxX, minY, maxY } = layout.bounds;
  const spanX = Math.max(240, maxX - minX);
  const spanY = Math.max(240, maxY - minY);
  const usableW = Math.max(300, w - RULER_W - 110);
  const usableH = Math.max(260, h - 140);
  const zx = usableW / spanX;
  const zoom = Math.max(MIN_ZOOM, Math.min(0.95, zx));
  // Fit vertical timeline comfortably into viewport height via yStretch
  const naturalYStretch = Math.max(MIN_YSTRETCH, Math.min(3.2, usableH / (spanY * zoom)));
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
  searchMatches,
  visibleProjects,
  statusFilter,
  unfoldedIds,
  foldedIds,
  onSelectNode,
  onToggleMatryoshka,
  onOpenWindow,
  onTierChange,
  focusRequest,
  resetSeq,
  jumpTierRequest,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 1200, h: 760 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [cursorStyle, setCursorStyle] = useState<string>("grab");

  const camRef = useRef<Camera>({ x: 500, y: 400, zoom: 0.4, yStretch: 1 });
  const targetCamRef = useRef<Camera | null>(null);
  const initializedRef = useRef(false);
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

  // Initial fit-to-layout (or explicit overview reset)
  useEffect(() => {
    if (size.w < 50 || size.h < 50) return;
    const fitted = fitCameraToLayout(layout, size.w, size.h);
    if (!initializedRef.current) {
      camRef.current = fitted;
      initializedRef.current = true;
    } else if (resetSeq && resetSeq > 0) {
      targetCamRef.current = fitted;
    }
  }, [layout, size.w, size.h, resetSeq]);

  // Keep camera centered properly when Y-direction flips or layout changes
  const prevDirRef = useRef(layout.timeScale.direction);
  useEffect(() => {
    if (prevDirRef.current !== layout.timeScale.direction) {
      prevDirRef.current = layout.timeScale.direction;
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

  // Jump cleanly to a Google Maps semantic tier (Countries / Cities / Streets)
  useEffect(() => {
    if (!jumpTierRequest) return;
    const cur = camRef.current;
    if (jumpTierRequest.tier === "countries") {
      targetCamRef.current = fitCameraToLayout(layout, size.w, size.h);
      return;
    }
    const targetZoom = jumpTierRequest.tier === "cities" ? 0.78 : 1.65;
    // Aim at selected node or newest major hub
    let tx = cur.x;
    let ty = cur.y;
    if (selectedId && layout.byId.has(selectedId)) {
      const sel = layout.byId.get(selectedId)!;
      tx = sel.x;
      ty = sel.y;
    } else if (jumpTierRequest.tier === "streets") {
      const hubs = layout.nodes.filter((n) => n.isHub).sort((a, b) => b.createdMs - a.createdMs);
      if (hubs[0]) {
        tx = hubs[0].x;
        ty = hubs[0].y;
      }
    }
    targetCamRef.current = { x: tx, y: ty, zoom: targetZoom, yStretch: cur.yStretch };
  }, [jumpTierRequest, layout, selectedId, size.w, size.h]);

  // Active lineage highlight (selected takes priority, hover previews when nothing selected or on hover)
  const activeFocusId = hoverId ?? selectedId;
  const lineage = useMemo(
    () => (activeFocusId ? computeLineage(layout, activeFocusId) : null),
    [layout, activeFocusId],
  );

  // Filter predicate
  const isNodeFilteredIn = useCallback(
    (ln: LayoutNode): boolean => {
      if (visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(ln.project)) {
        return false;
      }
      if (statusFilter && ln.node.status !== statusFilter) return false;
      return true;
    },
    [visibleProjects, statusFilter],
  );

  // World <-> screen converters
  const toScreenX = (wx: number, cam: Camera, w: number) =>
    (wx - cam.x) * cam.zoom + (w + RULER_W) / 2;
  const toScreenY = (wy: number, cam: Camera, h: number) =>
    (wy - cam.y) * cam.zoom * cam.yStretch + h / 2;
  const toWorldX = (sx: number, cam: Camera, w: number) =>
    (sx - (w + RULER_W) / 2) / cam.zoom + cam.x;
  const toWorldY = (sy: number, cam: Camera, h: number) =>
    (sy - h / 2) / (cam.zoom * cam.yStretch) + cam.y;

  // Determine whether a node should be rendered as a full interactive node at current zoom & Matryoshka state
  const buildVisibility = useCallback(
    (cam: Camera) => {
      const tier = tierOf(cam.zoom);
      const visible = new Set<string>();
      const foldedHubs = new Set<string>();

      // Helper: is any ancestor explicitly folded (and not overridden)?
      for (const ln of layout.nodes) {
        if (!isNodeFilteredIn(ln)) continue;

        const inLineage = lineage?.allHighlighted.has(ln.id) ?? false;
        const isSearchHit = searchMatches?.has(ln.id) ?? false;
        const parentUnfolded = ln.parentId ? unfoldedIds.has(ln.parentId) : false;

        // Check if an ancestor is explicitly folded by user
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

        if (inLineage || isSearchHit || parentUnfolded) {
          visible.add(ln.id);
          continue;
        }

        if (tier === "countries") {
          // Countries: show major hubs (subtreeSize >= 4) + active/alert/pinned roots
          if (ln.depth === 0 && (ln.subtreeSize >= 4 || ln.node.has_pin || ln.isMajor)) {
            visible.add(ln.id);
            if (ln.isHub && !unfoldedIds.has(ln.id)) foldedHubs.add(ln.id);
          } else if (ln.isHub && ln.subtreeSize >= 6) {
            visible.add(ln.id);
            if (!unfoldedIds.has(ln.id)) foldedHubs.add(ln.id);
          }
        } else if (tier === "cities") {
          // Cities: show all roots, all hubs, major tasks; keep large hub children folded into MACE fans unless unfolded
          if (ln.depth === 0 || ln.isHub || ln.isMajor) {
            visible.add(ln.id);
            if (ln.isHub && !unfoldedIds.has(ln.id)) foldedHubs.add(ln.id);
          }
        } else {
          // Streets: show everything not explicitly folded
          visible.add(ln.id);
          if (ln.isHub && foldedIds.has(ln.id) && !unfoldedIds.has(ln.id)) {
            foldedHubs.add(ln.id);
          }
        }
      }
      return { tier, visible, foldedHubs };
    },
    [layout, isNodeFilteredIn, lineage, searchMatches, unfoldedIds, foldedIds],
  );

  // Store last rendered interactive screen positions for fast pointer hit-testing
  const hitListRef = useRef<{ id: string; sx: number; sy: number; r: number }[]>([]);
  const lastTierReportRef = useRef<string>("");

  // Main render loop (only runs when camera is animating or state changes)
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

    const effectivePxPerDay = layout.timeScale.basePxPerDay * cam.zoom * cam.yStretch;
    const { tier, visible, foldedHubs } = buildVisibility(cam);

    const tierSig = `${tier}:${Math.round(effectivePxPerDay)}`;
    if (onTierChange && tierSig !== lastTierReportRef.current) {
      lastTierReportRef.current = tierSig;
      onTierChange(tier, effectivePxPerDay);
    }

    const wyTop = toWorldY(0, cam, h);
    const wyBot = toWorldY(h, cam, h);
    const ticks = buildRulerTicks(layout.timeScale, effectivePxPerDay, wyTop, wyBot);

    // 2. Subtle horizontal time gridlines & gap-fold zigzag seams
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

    // Gap-fold seams (delicate index_ui zigzag, anti-stacked so dense historic gaps never smear)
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
      ctx.strokeStyle = "rgba(175, 195, 210, 0.14)";
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let x = RULER_W; x <= w; x += 12) {
        const yOff = ((x / 12) | 0) % 2 === 0 ? -amp : amp;
        if (x === RULER_W) ctx.moveTo(x, yMid + yOff);
        else ctx.lineTo(x, yMid + yOff);
      }
      ctx.stroke();

      // Quiet fold pill on left edge of canvas
      const lbl = formatGapLabel(fold.gapMs);
      ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(lbl).width + 10;
      ctx.fillStyle = "rgba(7, 11, 18, 0.88)";
      ctx.fillRect(RULER_W + 10, yMid - 7.5, tw, 15);
      ctx.strokeStyle = "rgba(180, 200, 215, 0.2)";
      ctx.strokeRect(RULER_W + 10.5, yMid - 7, tw - 1, 14);
      ctx.fillStyle = "rgba(180, 198, 212, 0.62)";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(lbl, RULER_W + 15, yMid);
    }

    // 3. Country organic trunk filaments & serene Country watermark titles ("Страны")
    const hasFocus = Boolean(lineage);
    const hasSearch = Boolean(searchMatches && searchMatches.size > 0);
    const countryLabelAlpha =
      tier === "countries" ? 0.68 : tier === "cities" ? 0.28 : 0.14;
    const placedCountryBoxes: [number, number, number, number][] = [];

    for (const c of layout.countries) {
      if (visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(c.project)) continue;
      if (c.count === 0) continue;

      const sx0 = toScreenX(c.x0, cam, w);
      const sx1 = toScreenX(c.x1, cam, w);
      if (sx1 < RULER_W - 120 || sx0 > w + 120) continue;

      const scx = toScreenX(c.cx, cam, w);
      const sBaseY = toScreenY(c.trunkBaseY, cam, h);

      // Gossamer root curves from Country organic base to its major epic roots (MACE rising spine!)
      if (c.epicIds.length > 0) {
        const rootAlpha = hasFocus ? 0.045 : tier === "countries" ? 0.16 : 0.09;
        ctx.strokeStyle = `rgba(182, 202, 215, ${rootAlpha})`;
        for (const eid of c.epicIds) {
          const en = layout.byId.get(eid);
          if (!en || !visible.has(eid)) continue;
          const ex = toScreenX(en.x, cam, w);
          const ey = toScreenY(en.y, cam, h);
          const dy = ey - sBaseY;
          ctx.lineWidth = Math.min(2.2, 0.6 + Math.log2(en.subtreeSize) * 0.4);
          ctx.beginPath();
          ctx.moveTo(scx, sBaseY);
          ctx.bezierCurveTo(scx, sBaseY + dy * 0.55, ex, ey - dy * 0.35, ex, ey);
          ctx.stroke();
        }
      }

      // Country typography ("Страны"): at far overview skip tiny 1-2 task noise unless enough screen width
      if (tier === "countries" && c.count < 4 && sx1 - sx0 < 65) continue;
      const crownWorldY =
        layout.timeScale.direction === "up" ? c.yMin - 24 : c.yMax + 24;
      const sCrownY = Math.max(72, Math.min(h - 72, toScreenY(crownWorldY, cam, h)));
      const fontSize = tier === "countries" ? (c.count >= 40 ? 15 : 12.5) : tier === "cities" ? 13 : 11;
      ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
      const tw = ctx.measureText(c.project).width;
      const cbx0 = scx - tw / 2 - 8;
      const cbx1 = scx + tw / 2 + 8;
      const cby0 = sCrownY - 12;
      const cby1 = sCrownY + 22;
      if (cbx0 < RULER_W + 6 || cbx1 > w - 10) continue;
      if (placedCountryBoxes.some(([ax0, ay0, ax1, ay1]) => cbx0 < ax1 && cbx1 > ax0 && cby0 < ay1 && cby1 > ay0)) {
        continue;
      }
      placedCountryBoxes.push([cbx0, cby0, cbx1, cby1]);

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `rgba(222, 232, 240, ${hasFocus ? countryLabelAlpha * 0.45 : countryLabelAlpha})`;
      ctx.fillText(c.project, scx, sCrownY);

      if (tier !== "streets") {
        const pct = c.count > 0 ? Math.round((c.doneCount / c.count) * 100) : 0;
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = `rgba(145, 162, 176, ${hasFocus ? countryLabelAlpha * 0.35 : countryLabelAlpha * 0.72})`;
        ctx.fillText(`${c.count} · ${pct}%`, scx, sCrownY + fontSize * 0.95);
      }
    }

    // 4. MACE Geometric Filament Fans for folded hubs (pure data geometry — zero overlapping labels!)
    for (const hubId of foldedHubs) {
      const hub = layout.byId.get(hubId);
      if (!hub) continue;
      const hx = toScreenX(hub.x, cam, w);
      const hy = toScreenY(hub.y, cam, h);
      if (hx < RULER_W - 220 || hx > w + 220 || hy < -260 || hy > h + 260) continue;

      const hubHighlighted = lineage?.allHighlighted.has(hubId) ?? false;
      const dim = (hasFocus && !hubHighlighted) || (hasSearch && !searchMatches?.has(hubId));
      const fanAlpha = dim ? 0.04 : hubHighlighted ? 0.36 : 0.17;

      // Collect descendants (up to 32 rays, sampled evenly if huge)
      const desc: LayoutNode[] = [];
      const q = [...hub.childrenIds];
      while (q.length && desc.length < 48) {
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

        // Delicate terminal seed dot at the descendant's true timestamp
        ctx.fillStyle = `rgba(205, 220, 230, ${fanAlpha * 1.6})`;
        ctx.beginPath();
        ctx.arc(dx, dy, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Parent -> Child silky tapered Bezier curves for all visible children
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

      const inLin =
        (lineage?.allHighlighted.has(ln.id) && lineage?.allHighlighted.has(parent.id)) ?? false;
      const alpha = hasFocus ? (inLin ? 0.82 : 0.06) : hasSearch ? 0.12 : 0.28;
      const lw = inLin
        ? Math.min(2.6, 1.15 + Math.log2(ln.subtreeSize) * 0.45)
        : Math.min(2.1, 0.7 + Math.log2(ln.subtreeSize) * 0.35);

      const dy = cy - py;
      ctx.strokeStyle = inLin
        ? `rgba(232, 242, 248, ${alpha})`
        : `rgba(182, 201, 214, ${alpha})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.bezierCurveTo(px, py + dy * 0.48, cx, cy - dy * 0.48, cx, cy);
      ctx.stroke();
    }

    // Track occupied label boxes (including Country headers & Edge predicate pills!)
    const placedBoxes: [number, number, number, number][] = [...placedCountryBoxes];

    // 6. Focus Time Hairline + Luminous Named `task_edges` Arcs (only on focus so canvas stays pure tree!)
    if (lineage) {
      const focusNode = layout.byId.get(lineage.focusId);
      if (focusNode) {
        const fy = toScreenY(focusNode.y, cam, h);
        if (fy >= 0 && fy <= h) {
          ctx.strokeStyle = "rgba(225, 236, 245, 0.24)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(RULER_W, fy);
          ctx.lineTo(w, fy);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Draw named task_edges as luminous graceful dashed arcs with midpoint predicate pill
      for (const e of lineage.relatedEdges) {
        const a = layout.byId.get(e.source_id);
        const b = layout.byId.get(e.target_id);
        if (!a || !b) continue;
        const ax = toScreenX(a.x, cam, w);
        const ay = toScreenY(a.y, cam, h);
        const bx = toScreenX(b.x, cam, w);
        const by = toScreenY(b.y, cam, h);
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;
        const dist = Math.hypot(bx - ax, by - ay);
        const lift = Math.min(110, Math.max(26, dist * 0.22));
        // Arch gently upward in screen space for unmistakable readability
        const cpx = mx;
        const cpy = my - lift;

        ctx.save();
        ctx.strokeStyle =
          e.predicate === "regression_of"
            ? "rgba(208, 150, 158, 0.78)"
            : e.predicate === "depends_on"
              ? "rgba(218, 234, 242, 0.82)"
              : "rgba(182, 204, 218, 0.62)";
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.quadraticCurveTo(cpx, cpy, bx, by);
        ctx.stroke();
        ctx.setLineDash([]);

        // Midpoint predicate pill
        const labelX = 0.25 * ax + 0.5 * cpx + 0.25 * bx;
        const labelY = 0.25 * ay + 0.5 * cpy + 0.25 * by;
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(e.predicate).width + 10;
        ctx.fillStyle = "rgba(6, 10, 17, 0.92)";
        ctx.fillRect(labelX - tw / 2, labelY - 8, tw, 16);
        ctx.strokeStyle = "rgba(210, 226, 236, 0.34)";
        ctx.lineWidth = 0.8;
        ctx.strokeRect(labelX - tw / 2 + 0.5, labelY - 7.5, tw - 1, 15);
        ctx.fillStyle = "rgba(232, 242, 248, 0.9)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(e.predicate, labelX, labelY);
        placedBoxes.push([labelX - tw / 2 - 4, labelY - 10, labelX + tw / 2 + 4, labelY + 10]);
        ctx.restore();
      }
    }

    // 7. Nodes: Lifespan fibers, MACE Concentric Mass Rings, Status Cores, Hit-Testing Table
    const hits: { id: string; sx: number; sy: number; r: number }[] = [];
    const labelCandidates: {
      ln: LayoutNode;
      sx: number;
      sy: number;
      r: number;
      priority: number;
    }[] = [];

    for (const ln of layout.nodes) {
      if (!visible.has(ln.id)) continue;
      const sx = toScreenX(ln.x, cam, w);
      const sy = toScreenY(ln.y, cam, h);
      if (sx < RULER_W - 60 || sx > w + 60 || sy < -60 || sy > h + 60) continue;

      const isFocus = ln.id === activeFocusId;
      const isSelected = ln.id === selectedId;
      const inLin = lineage?.allHighlighted.has(ln.id) ?? false;
      const isHit = searchMatches?.has(ln.id) ?? false;
      const dim =
        (hasFocus && !inLin) || (hasSearch && !isHit && !isFocus && !isSelected);

      const scaleFactor = Math.max(0.55, Math.min(1.35, Math.sqrt(cam.zoom)));
      const ringR = ln.isHub ? ln.ringRadius * scaleFactor : 0;
      const coreR = ln.isHub
        ? Math.max(3.2, Math.min(7.5, 3 + Math.log2(ln.subtreeSize) * 1.1))
        : ln.node.has_pin || ln.node.priority === 1
          ? 3.8
          : 2.7;

      // Subtle vertical lifespan duration fiber (created_at -> completed_at) on focused node or Streets zoom
      if (ln.endY !== null && (isFocus || isSelected || (tier === "streets" && !dim))) {
        const sEndY = toScreenY(ln.endY, cam, h);
        if (Math.abs(sEndY - sy) > 3) {
          ctx.strokeStyle = isFocus
            ? "rgba(235, 244, 250, 0.55)"
            : "rgba(180, 200, 214, 0.18)";
          ctx.lineWidth = isFocus ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx, sEndY);
          ctx.stroke();
          // Tiny terminal tick at completion time
          ctx.beginPath();
          ctx.moveTo(sx - 3, sEndY);
          ctx.lineTo(sx + 3, sEndY);
          ctx.stroke();
        }
      }

      // Concentric MACE mass ring for hubs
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

        ctx.strokeStyle = isFocus || isSelected
          ? "rgba(242, 248, 252, 0.92)"
          : isHit
            ? "rgba(235, 242, 248, 0.8)"
            : dim
              ? "rgba(170, 190, 204, 0.08)"
              : unfoldedIds.has(ln.id)
                ? "rgba(218, 232, 240, 0.62)"
                : "rgba(182, 202, 216, 0.36)";
        ctx.lineWidth = isFocus || isSelected ? 1.5 : 0.95;
        ctx.beginPath();
        ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle dashed inner ring if Matryoshka is currently folded & expandable
        if (foldedHubs.has(ln.id) && !dim) {
          ctx.strokeStyle = "rgba(182, 202, 216, 0.2)";
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(coreR + 3, ringR * 0.64), 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Pinned task diamond halo
      if (ln.node.has_pin && !dim) {
        const dr = Math.max(coreR + 4.5, ringR + 4);
        ctx.strokeStyle = "rgba(222, 234, 242, 0.62)";
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(sx, sy - dr);
        ctx.lineTo(sx + dr, sy);
        ctx.lineTo(sx, sy + dr);
        ctx.lineTo(sx - dr, sy);
        ctx.closePath();
        ctx.stroke();
      }

      // Core node circle (monochrome base, whisper-subtle desaturated status hue!)
      const stColor = colorOf(ln.node.status);
      ctx.fillStyle = isFocus || isSelected
        ? "#ffffff"
        : dim
          ? "rgba(155, 170, 184, 0.16)"
          : stColor;
      ctx.beginPath();
      ctx.arc(sx, sy, isFocus || isSelected ? coreR + 1.4 : coreR, 0, Math.PI * 2);
      ctx.fill();

      // Hit target (generous minimum radius for effortless clicking)
      const hitR = Math.max(9, Math.min(26, ringR || coreR + 6));
      hits.push({ id: ln.id, sx, sy, r: hitR });

      // Label priority queue (for collision-free Google Maps typography)
      let prio = 0;
      if (isFocus || isSelected) prio = 1000;
      else if (isHit) prio = 800;
      else if (inLin) prio = 650;
      else if (!dim) {
        if (ln.isHub) prio = 300 + Math.min(200, ln.subtreeSize * 4);
        else if (ln.node.has_pin) prio = 280;
        else if (tier === "streets") prio = 120 + (ln.node.priority === 1 ? 40 : 0);
        else if (tier === "cities" && ln.isMajor) prio = 150;
      }

      if (prio > 0) {
        labelCandidates.push({ ln, sx, sy, r: Math.max(ringR, coreR), priority: prio });
      }
    }

    hitListRef.current = hits;

    // 8. Collision-Free Semantic Typography (Google Maps greedy placement)
    labelCandidates.sort((a, b) => b.priority - a.priority);
    const maxLabels = tier === "countries" ? 26 : tier === "cities" ? 48 : 85;
    let drawnLabels = 0;

    for (const c of labelCandidates) {
      if (drawnLabels >= maxLabels && c.priority < 600) break;
      const isFocus = c.ln.id === activeFocusId || c.ln.id === selectedId;
      const isHub = c.ln.isHub;

      const text = isHub && tier !== "streets"
        ? `${clipLabel(c.ln.node.title, 34)} · ${c.ln.subtreeSize}`
        : clipLabel(c.ln.node.title, isFocus ? 48 : 32);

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

      // Skip overlap unless focus node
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

      // Subtle dark pill behind focused / hub label for razor legibility
      if (isFocus || isHub) {
        ctx.fillStyle = isFocus ? "rgba(6, 10, 17, 0.92)" : "rgba(6, 10, 17, 0.65)";
        ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
      }

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = isFocus
        ? "#f4f8fb"
        : isHub
          ? "rgba(220, 232, 240, 0.86)"
          : "rgba(186, 200, 212, 0.76)";
      ctx.fillText(text, lx, ly);

      // Tiny muted sub-caption (agent + glyph) at Streets zoom or on focus
      if (isFocus || (tier === "streets" && c.ln.node.assigned_to)) {
        const sub = `${glyphOf(c.ln.node.status)} ${c.ln.node.assigned_to || c.ln.node.status} · ${formatShortDate(c.ln.createdMs)}`;
        ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = isFocus ? "rgba(176, 194, 208, 0.85)" : "rgba(130, 146, 160, 0.58)";
        ctx.fillText(sub, lx, ly + fontSize + 1.5);
        placedBoxes.push([bx0, by1, bx0 + ctx.measureText(sub).width + 6, by1 + 12]);
      }
    }

    ctx.restore();

    // 9. Minimal Interactive Left Y Time Ruler (NO audio waveform!)
    ctx.fillStyle = "rgba(5, 8, 15, 0.86)";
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

    // Highlight active focus timestamp directly on the left ruler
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

    // Subtle Y-scale drag grip badge at bottom-left of ruler
    ctx.fillStyle = "rgba(10, 15, 24, 0.94)";
    ctx.fillRect(4, h - 24, RULER_W - 9, 18);
    ctx.strokeStyle = "rgba(180, 200, 216, 0.22)";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(4.5, h - 23.5, RULER_W - 10, 17);
    ctx.fillStyle = "rgba(186, 202, 215, 0.7)";
    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "center";
    ctx.fillText("↕ Y scale", RULER_W / 2, h - 15);
  }, [layout, size, buildVisibility, lineage, activeFocusId, selectedId, searchMatches, visibleProjects, unfoldedIds, onTierChange]);

  // Animation ticker for smooth camera fly-to / zoom transitions
  useEffect(() => {
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const target = targetCamRef.current;
      if (target) {
        const cur = camRef.current;
        const k = 0.22;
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
  }, [renderFrame, focusRequest, resetSeq, jumpTierRequest]);

  // Expose lightweight test/inspection hook on window (inspired by index_ui window.P2)
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__THALAMUS__ = {
      getState: () => {
        const cam = camRef.current;
        return {
          nodes: layout.nodes.length,
          edges: layout.edges.length,
          countries: layout.countries.map((c) => ({ project: c.project, count: c.count })),
          tier: tierOf(cam.zoom),
          zoom: +cam.zoom.toFixed(3),
          yStretch: +cam.yStretch.toFixed(3),
          effectivePxPerDay: +(layout.timeScale.basePxPerDay * cam.zoom * cam.yStretch).toFixed(1),
          direction: layout.timeScale.direction,
          folds: layout.timeScale.folds.length,
          unfoldedCount: unfoldedIds.size,
        };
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
        onSelectNode(id);
        renderFrame();
        return true;
      },
      openWindow: (id: string) => onOpenWindow(id),
      unfoldNode: (id: string) => onToggleMatryoshka(id),
      findBiggestHub: () => {
        const best = [...layout.nodes].sort((a, b) => b.subtreeSize - a.subtreeSize)[0];
        return best ? { id: best.id, title: best.node.title, subtreeSize: best.subtreeSize } : null;
      },
      findCrossProjectEdgeNode: () => {
        for (const e of layout.edges) {
          const a = layout.byId.get(e.source_id);
          const b = layout.byId.get(e.target_id);
          if (a && b && a.project !== b.project) {
            return { id: a.id, title: a.node.title, predicate: e.predicate, target: b.id };
          }
        }
        return null;
      },
    };
  }, [layout, unfoldedIds, renderFrame, onSelectNode, onOpenWindow, onToggleMatryoshka]);

  // Hit-testing helper
  const hitTest = useCallback((sx: number, sy: number): string | null => {
    if (sx < RULER_W) return null;
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const h of hitListRef.current) {
      const d = Math.hypot(sx - h.sx, sy - h.sy);
      if (d <= h.r && d < bestDist) {
        bestDist = d;
        bestId = h.id;
      }
    }
    return bestId;
  }, []);

  // Pointer interactions: pan canvas, drag left ruler for independent Y stretch, click = focus+Matryoshka, dblclick = floating window
  const dragRef = useRef<{
    kind: "pan" | "ruler";
    startX: number;
    startY: number;
    startCam: Camera;
    moved: boolean;
  } | null>(null);

  const onWheel = useCallback(
    (e: React.WheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      targetCamRef.current = null;
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const cam = camRef.current;

      const factor = Math.exp(-e.deltaY * 0.0022);
      if (e.shiftKey || sx < RULER_W) {
        // Independent Y Time-Scale zoom anchored at pointer Y!
        const wy = toWorldY(sy, cam, size.h);
        const nextStretch = Math.max(MIN_YSTRETCH, Math.min(MAX_YSTRETCH, cam.yStretch * factor));
        cam.yStretch = nextStretch;
        cam.y = wy - (sy - size.h / 2) / (cam.zoom * cam.yStretch);
      } else {
        // Google Maps isotropic zoom toward pointer (sx, sy)
        const wx = toWorldX(sx, cam, size.w);
        const wy = toWorldY(sy, cam, size.h);
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom * factor));
        cam.zoom = nextZoom;
        cam.x = wx - (sx - (size.w + RULER_W) / 2) / cam.zoom;
        cam.y = wy - (sy - size.h / 2) / (cam.zoom * cam.yStretch);
      }
      renderFrame();
    },
    [size.w, size.h, renderFrame],
  );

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
          // Dragging ruler down/up stretches/compresses Y scale smoothly
          const factor = Math.exp(dy * 0.007);
          camRef.current.yStretch = Math.max(
            MIN_YSTRETCH,
            Math.min(MAX_YSTRETCH, d.startCam.yStretch * factor),
          );
        } else {
          camRef.current.x = d.startCam.x - dx / d.startCam.zoom;
          camRef.current.y = d.startCam.y - dy / (d.startCam.zoom * d.startCam.yStretch);
        }
        renderFrame();
      }
      return;
    }

    if (sx < RULER_W) {
      setCursorStyle("ns-resize");
      if (hoverId !== null) setHoverId(null);
      return;
    }

    const hit = hitTest(sx, sy);
    setCursorStyle(hit ? "pointer" : "grab");
    if (hit !== hoverId) setHoverId(hit);
    setHoverPos(hit ? { x: e.clientX, y: e.clientY } : null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const d = dragRef.current;
    dragRef.current = null;
    setCursorStyle(sx < RULER_W ? "ns-resize" : "grab");

    if (d && !d.moved && d.kind === "pan") {
      const hit = hitTest(sx, sy);
      if (hit) {
        const ln = layout.byId.get(hit);
        onSelectNode(hit);
        if (ln?.isHub) onToggleMatryoshka(hit);
      } else {
        onSelectNode(null);
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTest(sx, sy);
    if (hit) {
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
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          setHoverId(null);
          setHoverPos(null);
        }}
        onDoubleClick={onDoubleClick}
      />

      {hoveredNode && hoverPos && (
        <div
          className="hover-hud"
          style={{
            left: Math.min(window.innerWidth - 310, hoverPos.x + 16),
            top: Math.max(58, Math.min(window.innerHeight - 110, hoverPos.y - 12)),
          }}
        >
          <div className="hover-title">{hoveredNode.node.title}</div>
          <div className="hover-meta">
            <span style={{ color: colorOf(hoveredNode.node.status) }}>
              {glyphOf(hoveredNode.node.status)} {hoveredNode.node.status}
            </span>
            <span>· {hoveredNode.project}</span>
            {hoveredNode.node.assigned_to && <span>· {hoveredNode.node.assigned_to}</span>}
            <span>· {formatDateTime(hoveredNode.createdMs)}</span>
          </div>
          <div className="hover-hint">
            {hoveredNode.isHub ? `клик — матрёшка (${hoveredNode.subtreeSize}) · ` : ""}
            двойной клик — окно задачи
            {hoveredNode.endMs ? ` · ${formatDuration(hoveredNode.endMs - hoveredNode.createdMs)}` : ""}
          </div>
        </div>
      )}
    </div>
  );
}
