import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LayoutNode, MaceLayout } from "../engine/maceLayout";
import { drawMark, markLayers } from "../engine/nodeMark";
import {
  buildFarMap, cellStart, figureLines, figureWidth, LINE_H, linesWidth, stepFor, territoryBands, totalOf, UNFINISHED,
  type Column, type Figure, type Group, type State,
} from "../engine/scaleGroups";
import { ALERT } from "../status";
import { type AreaRequest, RULER_W as RULER, type Sideways } from "./MaceCanvas";
import StatusMark from "./StatusMark";

const TOP = 62;
/** The row of names, the same as on the map */
const NAMES = 40;
/** The totals above the names: up to five lines */
const TOTALS = 5 * LINE_H + 8;
const BOTTOM = NAMES + TOTALS;
const DAY_MS = 86_400_000;
const MAX_STRETCH = 4;

/** The status whose mark stands for the state */
const MARK_OF: Record<State, string> = {
  hand: "needs_fix", work: "in_progress", open: "pending", waits: "hold", done: "done_main", closed: "cancelled",
};
const WORD: Record<State, string> = {
  hand: "needs a hand", work: "in work", open: "open", waits: "waits", done: "finished", closed: "closed without work",
};
const TONE: Record<State, string> = {
  hand: ALERT, work: "#ffffff", open: "#dfe2ea", waits: "#b9bdc7", done: "#7f838d", closed: "#7f838d",
};

const day = (ms: number) =>
  new Date(ms).toLocaleDateString("en", { month: "short", day: "2-digit", timeZone: "UTC" });

type Props = {
  layout: MaceLayout;
  shown: (ln: LayoutNode) => boolean;
  searchMatches: Set<string> | null;
  /** Projects chosen in the row of names; null: all */
  chosen: Set<string> | null;
  /** Where the map stands sideways: the columns stand under the same names. */
  sideways: MutableRefObject<Sideways>;
  /** Leave for the place of this group on the map; without dates: of the whole project. */
  onOpenGroup: (area: Omit<AreaRequest, "seq">) => void;
};
type Hit = { col: Column; group: Group | null };

/**
 * Statistics over the map: how many tasks of each project were created in each stretch of time.
 * The columns are the strips of the map, where it stands now; the height is the date of creation.
 */
export default function FarView({ layout, shown, searchMatches, chosen, sideways, onOpenGroup }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [at, setAt] = useState({ x: sideways.current.x, zoom: sideways.current.zoom });
  const [view, setView] = useState({ stretch: 1, scroll: 0 });
  const [hover, setHover] = useState<{ hit: Hit; x: number; y: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; scroll: number; moved: boolean } | null>(null);

  useEffect(() => {
    const s = sideways.current;
    const read = () => {
      setAt({ x: s.x, zoom: s.zoom });
      setHover(null);
    };
    s.onChange = read;
    read();
    return () => {
      s.onChange = null;
    };
  }, [sideways]);

  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const room = Math.max(80, size.h - TOP - BOTTOM);
  const height = room * view.stretch;
  const weeks = useMemo(() => buildFarMap(layout, 7, shown), [layout, shown]);
  const step = stepFor(weeks.cells.length, height);
  const far = useMemo(
    () => (step === 7 ? weeks : buildFarMap(layout, step, shown)),
    [weeks, step, layout, shown],
  );

  const bands = useMemo(() => territoryBands(layout.countries, chosen), [layout, chosen]);
  const place = useMemo(() => {
    const toX = (wx: number) => (wx - at.x) * at.zoom + (size.w + RULER) / 2;
    const byKey = new Map(far.columns.map((c) => [c.key, c]));
    // One scale of width for all bodies: the fullest one of every strip still fits into it
    let perRoot = Infinity;
    const cols = bands.map((b, i) => {
      const x = toX(b.x0);
      const w = toX(b.x1) - x;
      const col = byKey.get(b.country.project) ?? null;
      const most = col ? Math.max(...[...col.groups.values()].map((g) => g.ids.length)) : 0;
      if (most) perRoot = Math.min(perRoot, Math.max(2, w - 6) / Math.sqrt(most));
      return { col, x, w, even: i % 2 === 0 };
    });
    return { cols: cols.filter((c) => c.x + c.w > RULER && c.x < size.w), row: height / Math.max(1, far.cells.length), perRoot };
  }, [far, bands, at, size.w, height]);

  const up = layout.timeScale.direction === "up";
  const scroll = Math.max(0, Math.min(height - room, view.scroll));
  const rowMid = useCallback(
    (i: number) => TOP - scroll + ((up ? far.cells.length - 1 - i : i) + 0.5) * place.row,
    [scroll, up, far, place.row],
  );

  const hitAt = (x: number, y: number): Hit | null => {
    if (x < RULER) return null;
    const col = place.cols.find((c) => x >= c.x && x < c.x + c.w)?.col;
    if (!col) return null;
    if (y > size.h - BOTTOM) return { col, group: null };
    if (y < TOP) return null;
    const i = far.cells.findIndex((_, k) => Math.abs(rowMid(k) - y) <= place.row / 2);
    const group = i < 0 ? undefined : col.groups.get(far.cells[i]);
    return group ? { col, group } : null;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { w, h } = size;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#07080a";
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = "middle";

    const text = (s: string, x: number, y: number, colour: string, font: string, align: CanvasTextAlign = "left") => {
      ctx.font = `${font} ui-monospace, "SF Mono", Menlo, monospace`;
      ctx.fillStyle = colour;
      ctx.textAlign = align;
      ctx.fillText(s, x, y);
    };
    const figures = (lines: Figure[][], cx: number, cy: number) => {
      lines.forEach((fs, i) => {
        const y = cy + (i - (lines.length - 1) / 2) * LINE_H;
        let x = cx - linesWidth([fs]) / 2;
        for (const f of fs) {
          drawMark(ctx, x + 4, y, markLayers("code", MARK_OF[f.state], false, 4));
          if (f.count !== null) text(String(f.count), x + 11, y + 0.5, TONE[f.state], f.state === "done" ? "10px" : "600 10px");
          x += figureWidth(f);
        }
      });
    };

    // The same strips and borders as on the map
    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, 0, w - RULER, h);
    ctx.clip();
    for (const { x, w: cw, even } of place.cols) {
      if (even) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.017)";
        ctx.fillRect(x, 0, cw, h);
      }
      ctx.strokeStyle = "rgba(210, 212, 218, 0.13)";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 46);
      ctx.lineTo(Math.round(x) + 0.5, h - 38);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, TOP - 4, w, h - TOP - BOTTOM + 8);
    ctx.clip();
    far.cells.forEach((cell, i) => {
      const y = rowMid(i);
      if (y < TOP - place.row || y > h - BOTTOM + place.row) return;
      text(day(cellStart(cell, far.step)), RULER - 11, y, "#7b7f8a", "10px", "right");
      const next = far.cells[i + 1];
      const edge = y + (up ? -1 : 1) * place.row / 2;
      // Stretches without a single task are folded: the seam is dashed
      const gap = next !== undefined && next !== cell + 1;
      ctx.strokeStyle = gap ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.045)";
      ctx.lineWidth = 1;
      ctx.setLineDash(gap ? [2, 5] : []);
      ctx.beginPath();
      ctx.moveTo(RULER, edge);
      ctx.lineTo(w, edge);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    const searching = Boolean(searchMatches && searchMatches.size > 0);
    ctx.beginPath();
    ctx.rect(RULER, 0, w - RULER, h);
    ctx.clip();
    for (const { col, x, w: cw } of place.cols) {
      if (!col) continue;
      const cx = x + cw / 2;
      for (const [cell, g] of col.groups) {
        const y = rowMid(far.cells.indexOf(cell));
        if (y < TOP - place.row || y > h - BOTTOM + place.row) continue;
        const found = searching && g.ids.some((id) => searchMatches!.has(id));
        const isHover = hover?.hit.group === g;
        const lines = figureLines(g.counts, cw - 6, place.row - 10);
        const bw = Math.min(cw - 2, Math.max(linesWidth(lines) + 6, place.perRoot * Math.sqrt(g.ids.length)));
        const bodyH = Math.min(place.row - 3, lines.length * LINE_H + 8);
        ctx.globalAlpha = searching && !found ? 0.32 : 1;
        ctx.beginPath();
        ctx.roundRect(cx - bw / 2, y - bodyH / 2, bw, bodyH, 3);
        ctx.fillStyle = "#1a1d24";
        ctx.fill();
        ctx.strokeStyle = found || isHover ? "#e6e8ee" : "#363a44";
        ctx.lineWidth = found ? 1.6 : 1;
        ctx.stroke();
        ctx.fillStyle = "#5b606b";
        ctx.fillRect(cx - bw / 2 + 2, y + bodyH / 2 - 2.5, (Math.max(0, bw - 4) * (g.counts.done + g.counts.closed)) / g.ids.length, 1.5);
        figures(lines, cx, y - 0.5);
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();

    // The foot: totals over all the time; the names below belong to the map
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.beginPath();
    ctx.moveTo(RULER, h - BOTTOM + 2);
    ctx.lineTo(w, h - BOTTOM + 2);
    ctx.stroke();
    const foot = h - NAMES - TOTALS / 2;
    text("all", RULER - 11, foot, "#7b7f8a", "10px", "right");
    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, h - BOTTOM, w - RULER, BOTTOM);
    ctx.clip();
    for (const { col, x, w: cw } of place.cols) {
      if (col) figures(figureLines(col.counts, cw - 4, TOTALS - 6), x + cw / 2, foot);
    }
    ctx.restore();
  }, [size, far, place, rowMid, up, hover, searchMatches]);

  // React listens to the wheel passively, so preventDefault needs a listener of its own
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setHover(null);
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        sideways.current.pan(-e.deltaX);
        return;
      }
      setView((v) => {
        const stretch = Math.max(1, Math.min(MAX_STRETCH, v.stretch * Math.exp(-e.deltaY * 0.0022)));
        const from = Math.max(0, Math.min(room * v.stretch - room, v.scroll));
        const under = (from + e.clientY - TOP) / v.stretch;
        return { stretch, scroll: Math.max(0, Math.min(room * stretch - room, under * stretch - (e.clientY - TOP))) };
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [room, sideways]);

  const open = ({ col, group }: Hit) => {
    onOpenGroup(
      group
        ? { project: col.key, ids: group.ids, from: cellStart(group.cell, far.step), to: cellStart(group.cell + 1, far.step) }
        : { project: col.key, ids: [] },
    );
  };

  const hit = hover?.hit;
  const counts = hit ? (hit.group ?? hit.col).counts : null;
  return (
    <div className="far-view">
      <canvas
        ref={canvasRef}
        style={{ width: size.w, height: size.h, cursor: hit ? "pointer" : "grab" }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { x: e.clientX, y: e.clientY, scroll, moved: false };
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (d) {
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3) d.moved = true;
            if (d.moved) {
              setHover(null);
              setView((v) => ({ ...v, scroll: d.scroll - (e.clientY - d.y) }));
              sideways.current.pan(e.clientX - d.x);
              d.x = e.clientX;
            }
            return;
          }
          const next = hitAt(e.clientX, e.clientY);
          setHover(next && { hit: next, x: e.clientX, y: e.clientY });
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          dragRef.current = null;
          const target = d && !d.moved ? hitAt(e.clientX, e.clientY) : null;
          if (target) open(target);
        }}
        onPointerCancel={() => (dragRef.current = null)}
        onPointerLeave={() => setHover(null)}
      />
      {hit && counts && hover && (
        <div
          className="far-hint"
          style={{ left: Math.min(hover.x + 14, size.w - 250), top: Math.max(TOP, Math.min(hover.y + 14, size.h - 210)) }}
        >
          <b>{hit.col.key}</b>
          <span>
            {hit.group
              ? `${day(cellStart(hit.group.cell, far.step))} – ${day(cellStart(hit.group.cell + 1, far.step) - DAY_MS)}`
              : "all time"}
            {` · ${totalOf(counts)} tasks`}
          </span>
          {[...UNFINISHED, "done" as const, "closed" as const].map((s) =>
            counts[s] ? (
              <span key={s} style={{ color: TONE[s] }}>
                <StatusMark status={MARK_OF[s]} size={9} /> {counts[s]} {WORD[s]}
              </span>
            ) : null,
          )}
          <i>{hit.group ? "click: these dates of the project on the map" : "click: the project on the map"}</i>
        </div>
      )}
    </div>
  );
}
