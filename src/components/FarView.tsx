import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LayoutNode, MaceLayout } from "../engine/maceLayout";
import { drawMark, markLayers } from "../engine/nodeMark";
import {
  buildFarMap, cellStart, columnWidths, figuresFor, figureWidth, SMALL_KEY, stepFor, totalOf, UNFINISHED,
  type Column, type Figure, type Group, type State,
} from "../engine/scaleGroups";
import { ALERT } from "../status";
import StatusMark from "./StatusMark";

const RULER = 72;
const TOP = 62;
const BOTTOM = 92;
const RIGHT = 14;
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
const nameOf = (c: Column) => (c.key === SMALL_KEY ? `${c.projects.length} small` : c.key);

type Props = {
  layout: MaceLayout;
  shown: (ln: LayoutNode) => boolean;
  searchMatches: Set<string> | null;
  /** Leave the far view for the place of these tasks on the map. */
  onOpenGroup: (ids: string[]) => void;
};
type Hit = { col: Column; group: Group | null };

/** Prototype: the whole board as groups, a project over a stretch of time. The height is the date of creation. */
export default function FarView({ layout, shown, searchMatches, onOpenGroup }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [small, setSmall] = useState(false);
  const [view, setView] = useState({ stretch: 1, scroll: 0 });
  const [hover, setHover] = useState<{ hit: Hit; x: number; y: number } | null>(null);
  const dragRef = useRef<{ y: number; scroll: number; moved: boolean } | null>(null);

  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const room = Math.max(80, size.h - TOP - BOTTOM);
  const height = room * view.stretch;
  const only = small ? "small" : "all";
  const weeks = useMemo(() => buildFarMap(layout, 7, shown, only), [layout, shown, only]);
  const step = stepFor(weeks.cells.length, height);
  const far = useMemo(
    () => (step === 7 ? weeks : buildFarMap(layout, step, shown, only)),
    [weeks, step, layout, shown, only],
  );

  const place = useMemo(() => {
    const widths = columnWidths(far.columns.map((c) => totalOf(c.counts)), Math.max(100, size.w - RULER - RIGHT));
    let x = RULER;
    const cols = far.columns.map((col, i) => {
      const at = { col, x, w: widths[i] };
      x += widths[i];
      return at;
    });
    let most = 1;
    for (const c of far.columns) for (const g of c.groups.values()) most = Math.max(most, g.ids.length);
    return { cols, row: height / Math.max(1, far.cells.length), most };
  }, [far, size.w, height]);

  const up = layout.timeScale.direction === "up";
  const scroll = Math.max(0, Math.min(height - room, view.scroll));
  const rowMid = useCallback(
    (i: number) => TOP - scroll + ((up ? far.cells.length - 1 - i : i) + 0.5) * place.row,
    [scroll, up, far, place.row],
  );

  const hitAt = (x: number, y: number): Hit | null => {
    const at = place.cols.find((c) => x >= c.x && x < c.x + c.w);
    if (!at) return null;
    if (y > size.h - BOTTOM) return { col: at.col, group: null };
    if (y < TOP) return null;
    const i = far.cells.findIndex((_, k) => Math.abs(rowMid(k) - y) <= place.row / 2);
    const group = i < 0 ? undefined : at.col.groups.get(far.cells[i]);
    return group ? { col: at.col, group } : null;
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
    const widthOf = (fs: Figure[]) => fs.reduce((a, f) => a + figureWidth(f), -3);
    const figures = (fs: Figure[], cx: number, cy: number) => {
      let x = cx - widthOf(fs) / 2;
      for (const f of fs) {
        drawMark(ctx, x + 4, cy, markLayers("code", MARK_OF[f.state], false, 4));
        if (f.count !== null) text(String(f.count), x + 11, cy + 0.5, TONE[f.state], f.state === "done" ? "10px" : "600 10px");
        x += figureWidth(f);
      }
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, TOP - 4, w, h - TOP - BOTTOM + 8);
    ctx.clip();
    far.cells.forEach((cell, i) => {
      const y = rowMid(i);
      if (y < TOP - place.row || y > h - BOTTOM + place.row) return;
      text(day(cellStart(cell, far.step)), RULER - 12, y, "#7b7f8a", "10px", "right");
      const next = far.cells[i + 1];
      const edge = y + (up ? -1 : 1) * place.row / 2;
      // Stretches without a single task are folded: the seam is dashed
      const gap = next !== undefined && next !== cell + 1;
      ctx.strokeStyle = gap ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.045)";
      ctx.lineWidth = 1;
      ctx.setLineDash(gap ? [2, 5] : []);
      ctx.beginPath();
      ctx.moveTo(RULER, edge);
      ctx.lineTo(w - RIGHT, edge);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    const bodyH = Math.min(24, place.row - 3);
    const searching = Boolean(searchMatches && searchMatches.size > 0);
    for (const { col, x, w: cw } of place.cols) {
      const cx = x + cw / 2;
      const max = cw - 6;
      for (const [cell, g] of col.groups) {
        const y = rowMid(far.cells.indexOf(cell));
        if (y < TOP - bodyH || y > h - BOTTOM + bodyH) continue;
        const found = searching && g.ids.some((id) => searchMatches!.has(id));
        const isHover = hover?.hit.group === g;
        const fs = figuresFor(g.counts, max - 6);
        // One scale of width for all columns; never wider than its column or narrower than its figures
        const bw = Math.max(widthOf(fs) + 8, Math.min(max, 170 * Math.sqrt(g.ids.length / place.most)));
        ctx.globalAlpha = searching && !found ? 0.32 : 1;
        ctx.beginPath();
        ctx.roundRect(cx - bw / 2, y - bodyH / 2, bw, bodyH, 3);
        ctx.fillStyle = "#1a1d24";
        ctx.fill();
        ctx.strokeStyle = found || isHover ? "#e6e8ee" : "#363a44";
        ctx.lineWidth = found ? 1.6 : 1;
        ctx.stroke();
        ctx.fillStyle = "#5b606b";
        ctx.fillRect(cx - bw / 2 + 2, y + bodyH / 2 - 2.5, ((bw - 4) * (g.counts.done + g.counts.closed)) / g.ids.length, 1.5);
        figures(fs, cx, y - 0.5);
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();

    // The foot: totals and names
    const foot = h - BOTTOM + 14;
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.beginPath();
    ctx.moveTo(RULER, h - BOTTOM + 2);
    ctx.lineTo(w - RIGHT, h - BOTTOM + 2);
    ctx.stroke();
    text("all", RULER - 12, foot, "#7b7f8a", "10px", "right");
    for (const { col, x, w: cw } of place.cols) {
      const cx = x + cw / 2;
      figures(figuresFor(col.counts, cw - 6), cx, foot);
      const name = nameOf(col);
      const on = hover?.hit.col === col;
      if (name.length * 6.7 <= cw - 4) {
        text(name, cx, foot + 20, on ? "#ffffff" : "#d5d8e0", "600 11px", "center");
      } else {
        ctx.save();
        ctx.translate(cx + 5, foot + 13);
        ctx.rotate(-0.72);
        text(name.length > 13 ? `${name.slice(0, 12)}…` : name, 0, 0, on ? "#ffffff" : "#a9adb8", "10px", "right");
        ctx.restore();
      }
    }
  }, [size, far, place, rowMid, up, hover, searchMatches]);

  // React listens to the wheel passively, so preventDefault needs a listener of its own
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setHover(null);
      setView((v) => {
        const stretch = Math.max(1, Math.min(MAX_STRETCH, v.stretch * Math.exp(-e.deltaY * 0.0022)));
        const from = Math.max(0, Math.min(room * v.stretch - room, v.scroll));
        const at = (from + e.clientY - TOP) / v.stretch;
        return { stretch, scroll: Math.max(0, Math.min(room * stretch - room, at * stretch - (e.clientY - TOP))) };
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [room]);

  const open = ({ col, group }: Hit) => {
    if (col.key === SMALL_KEY) {
      setHover(null);
      setSmall(true);
      setView({ stretch: 1, scroll: 0 });
      return;
    }
    onOpenGroup(group ? group.ids : [...col.groups.values()].flatMap((g) => g.ids));
  };

  const hit = hover?.hit;
  const counts = hit ? (hit.group ?? hit.col).counts : null;
  const inside = useMemo(() => {
    if (!hit || hit.col.key !== SMALL_KEY) return [];
    const n = new Map<string, number>();
    const ids = hit.group ? hit.group.ids : [...hit.col.groups.values()].flatMap((g) => g.ids);
    for (const id of ids) {
      const key = layout.byId.get(id)?.groupKey ?? "";
      n.set(key, (n.get(key) ?? 0) + 1);
    }
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [hit, layout]);

  return (
    <div className="far-view">
      <canvas
        ref={canvasRef}
        style={{ width: size.w, height: size.h, cursor: hit ? "pointer" : view.stretch > 1 ? "grab" : "default" }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { y: e.clientY, scroll, moved: false };
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (d) {
            if (Math.abs(e.clientY - d.y) > 3) d.moved = true;
            if (d.moved) {
              setHover(null);
              setView((v) => ({ ...v, scroll: d.scroll - (e.clientY - d.y) }));
            }
            return;
          }
          const next = hitAt(e.clientX, e.clientY);
          setHover(next && { hit: next, x: e.clientX, y: e.clientY });
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          dragRef.current = null;
          const at = d && !d.moved ? hitAt(e.clientX, e.clientY) : null;
          if (at) open(at);
        }}
        onPointerCancel={() => (dragRef.current = null)}
        onPointerLeave={() => setHover(null)}
      />
      {small && (
        <button className="far-back" onClick={() => setSmall(false)}>
          ← all projects
        </button>
      )}
      {hit && counts && hover && (
        <div
          className="far-hint"
          style={{ left: Math.min(hover.x + 14, size.w - 250), top: Math.max(TOP, Math.min(hover.y + 14, size.h - 210)) }}
        >
          <b>{nameOf(hit.col)}{hit.col.key === SMALL_KEY ? " projects" : ""}</b>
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
          {inside.slice(0, 5).map(([p, n]) => (
            <span key={p}>{p} · {n}</span>
          ))}
          {inside.length > 5 && <span>and {inside.length - 5} more</span>}
          <i>{hit.col.key === SMALL_KEY ? "click: these projects one by one" : "click: this place on the map"}</i>
        </div>
      )}
    </div>
  );
}
