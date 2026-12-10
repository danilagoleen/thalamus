import { useEffect, useMemo, useRef, useState } from "react";
import { contentSize, layoutRows, SIZES, type LayoutMode } from "./layout";
import { colorOf } from "./status";
import { buildForest, visibleRows } from "./tree";
import type { TaskNode } from "./types";

type Props = {
  nodes: TaskNode[];
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
  selectedId: string | null;
  query: string;
  status: string;
};

const BUFFER = 300;

/**
 * The hierarchy view. X is always the depth column. Y is the depth-first
 * order in `tree` mode (a child is always below its parent) and created_at in
 * `time` mode. Only the cards near the viewport are mounted, so a 6 000-task
 * board scrolls like a 40-task one.
 */
export default function Hierarchy({
  nodes,
  collapsed,
  onToggle,
  onSelect,
  selectedId,
  query,
  status,
}: Props) {
  const [mode, setMode] = useState<LayoutMode>("tree");
  const [pxPerDay, setPxPerDay] = useState(12);
  const [view, setView] = useState({ top: 0, height: 700 });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const landed = useRef(false);

  const rows = useMemo(() => visibleRows(nodes, collapsed), [nodes, collapsed]);
  const placed = useMemo(() => layoutRows(rows, mode, pxPerDay), [rows, mode, pxPerDay]);
  const size = useMemo(() => contentSize(placed), [placed]);

  // How many tasks hang under each node, for the "+N" on a collapsed card.
  const descendants = useMemo(() => {
    const forest = buildForest(nodes);
    const memo = new Map<string, number>();
    const visiting = new Set<string>();
    const count = (id: string): number => {
      const hit = memo.get(id);
      if (hit !== undefined) return hit;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      let total = 0;
      for (const child of forest.get(id) ?? []) total += 1 + count(child.id);
      visiting.delete(id);
      memo.set(id, total);
      return total;
    };
    for (const node of nodes) count(node.id);
    return memo;
  }, [nodes]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    el.addEventListener("scroll", measure);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);

  // Land where the mode reads best: the first root in tree mode, the newest
  // page in time mode.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || landed.current || rows.length === 0) return;
    el.scrollTop = mode === "time" ? el.scrollHeight : 0;
    landed.current = true;
    setView({ top: el.scrollTop, height: el.clientHeight });
  }, [rows.length, mode]);

  const entryById = useMemo(() => {
    const map = new Map<string, { row: (typeof rows)[number]; pos: (typeof placed)[number] }>();
    rows.forEach((row, i) => map.set(row.node.id, { row, pos: placed[i] }));
    return map;
  }, [rows, placed]);

  const q = query.trim().toLowerCase();
  const matches = (node: TaskNode) =>
    (!q || node.title.toLowerCase().includes(q) || node.id.toLowerCase().includes(q)) &&
    (!status || node.status === status);

  const visible = placed.filter(
    (p) => p.y + SIZES.CARD_H > view.top - BUFFER && p.y < view.top + view.height + BUFFER,
  );

  return (
    <div className="hierarchy">
      <div className="h-controls">
        <div className="seg">
          <button className={mode === "tree" ? "on" : ""} onClick={() => setMode("tree")}>
            tree
          </button>
          <button className={mode === "time" ? "on" : ""} onClick={() => setMode("time")}>
            time
          </button>
        </div>
        {mode === "time" && (
          <div className="zoom">
            <button onClick={() => setPxPerDay((p) => Math.max(0.5, p / 1.3))}>−</button>
            <span className="muted">{pxPerDay.toFixed(1)} px/day</span>
            <button onClick={() => setPxPerDay((p) => Math.min(80, p * 1.3))}>+</button>
          </div>
        )}
        <span className="muted axis">
          X = depth · Y = {mode === "time" ? "time (edges may cross)" : "tree order"}
        </span>
        <span className="muted">
          {rows.length} rows · {visible.length} drawn
        </span>
      </div>

      <div className="h-scroll" ref={scrollRef}>
        <div className="h-content" style={{ width: size.width, height: size.height }}>
          <svg className="h-edges" width={size.width} height={size.height}>
            {visible.map((p) => {
              const parent = p.parentId ? entryById.get(p.parentId)?.pos : null;
              if (!parent) return null;
              if (mode === "tree") {
                const sx = parent.x + SIZES.CARD_W / 2;
                const sy = parent.y + SIZES.CARD_H;
                const ex = p.x + SIZES.CARD_W / 2;
                const ey = p.y;
                const mid = (sy + ey) / 2;
                return <path key={p.id} d={`M ${sx} ${sy} V ${mid} H ${ex} V ${ey}`} />;
              }
              const x1 = parent.x + SIZES.CARD_W;
              const y1 = parent.y + SIZES.CARD_H / 2;
              const x2 = p.x;
              const y2 = p.y + SIZES.CARD_H / 2;
              const mx = (x1 + x2) / 2;
              return <path key={p.id} d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`} />;
            })}
          </svg>

          {visible.map((p) => {
            const entry = entryById.get(p.id);
            if (!entry) return null;
            const node = entry.row.node;
            const hidden = collapsed.has(node.id) ? descendants.get(node.id) ?? 0 : 0;
            return (
              <div
                key={p.id}
                className={
                  "task-card" + (selectedId === node.id ? " active" : "") + (matches(node) ? "" : " dim")
                }
                style={{
                  transform: `translate(${p.x}px, ${p.y}px)`,
                  borderLeftColor: colorOf(node.status),
                }}
                onClick={() => onSelect(node.id)}
              >
                <span
                  className="chev"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (entry.row.hasChildren) onToggle(node.id);
                  }}
                >
                  {entry.row.hasChildren ? (collapsed.has(node.id) ? "▸" : "▾") : "·"}
                </span>
                <div className="card-body">
                  <div className="card-title" title={node.title}>
                    {node.title}
                  </div>
                  <div className="card-meta">
                    <span className="dot" style={{ background: colorOf(node.status) }} />
                    {node.status} · {node.project_id} · {node.created_at.slice(0, 10)}
                    {hidden > 0 && <span className="bud">+{hidden}</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
