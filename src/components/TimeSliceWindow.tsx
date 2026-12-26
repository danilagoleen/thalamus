import { useEffect, useMemo, useRef, useState } from "react";
import type { LayoutNode, MaceLayout } from "../engine/maceLayout";
import { formatDateTime, formatShortDate, HOUR_MS } from "../engine/time";
import { colorOf, priorityMeta } from "../status";
import StatusMark from "./StatusMark";

type Props = {
  layout: MaceLayout;
  playheadMs: number;
  scopedProject?: string | null;
  windowHours: number;
  x: number;
  y: number;
  z: number;
  onWindowHoursChange: (hrs: number) => void;
  onScopedProjectChange?: (project: string | null) => void;
  onFocus: () => void;
  onMove: (x: number, y: number) => void;
  onClose: () => void;
  onJumpToNode: (id: string) => void;
  onOpenWindow: (id: string) => void;
};

const SPAN_OPTIONS = [
  { hrs: 6, label: "±6h" },
  { hrs: 24, label: "±1d" },
  { hrs: 72, label: "±3d" },
  { hrs: 168, label: "±7d" },
];

export default function TimeSliceWindow({
  layout,
  playheadMs,
  scopedProject = null,
  windowHours,
  x,
  y,
  z,
  onWindowHoursChange,
  onScopedProjectChange,
  onFocus,
  onMove,
  onClose,
  onJumpToNode,
  onOpenWindow,
}: Props) {
  const [projFilter, setProjFilter] = useState(scopedProject ?? "");
  const [statusFilter, setStatusFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [prioFilter, setPrioFilter] = useState("");
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  // Sync project filter whenever the operator clicks a different Project Timeline Spine or the global ruler
  useEffect(() => {
    setProjFilter(scopedProject ?? "");
  }, [scopedProject]);

  const onHeadDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    onFocus();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { dx: e.clientX - x, dy: e.clientY - y };
  };
  const onHeadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    onMove(
      Math.max(8, Math.min(window.innerWidth - 220, e.clientX - dragRef.current.dx)),
      Math.max(8, Math.min(window.innerHeight - 80, e.clientY - dragRef.current.dy)),
    );
  };

  // All tasks whose createdMs (or capsule reveal_at) intersect the playhead window
  const inWindow = useMemo(() => {
    const halfMs = windowHours * HOUR_MS;
    const lo = playheadMs - halfMs;
    const hi = playheadMs + halfMs;
    return layout.nodes
      .filter((ln) => {
        if (ln.createdMs >= lo && ln.createdMs <= hi) return true;
        if (ln.capsuleRevealMs !== null && ln.capsuleRevealMs >= lo && ln.capsuleRevealMs <= hi) {
          return true;
        }
        return false;
      })
      .sort((a, b) => Math.abs(a.createdMs - playheadMs) - Math.abs(b.createdMs - playheadMs));
  }, [layout, playheadMs, windowHours]);

  // Dynamic option lists from tasks inside this slice (always retaining active scopedProject if set)
  const { projects, statuses, roles } = useMemo(() => {
    const pSet = new Set<string>();
    const sSet = new Set<string>();
    const rSet = new Set<string>();
    if (projFilter) pSet.add(projFilter);
    for (const ln of inWindow) {
      pSet.add(ln.groupKey);
      if (!projFilter || ln.groupKey === projFilter) {
        sSet.add(ln.node.status);
        if (ln.node.assigned_to) rSet.add(ln.node.assigned_to);
      }
    }
    return {
      projects: [...pSet].sort(),
      statuses: [...sSet].sort(),
      roles: [...rSet].sort(),
    };
  }, [inWindow, projFilter]);

  const filtered: LayoutNode[] = useMemo(() => {
    return inWindow.filter((ln) => {
      if (projFilter && ln.groupKey !== projFilter) return false;
      if (statusFilter && ln.node.status !== statusFilter) return false;
      if (roleFilter && (ln.node.assigned_to ?? "") !== roleFilter) return false;
      if (prioFilter === "high" && ln.node.priority > 1) return false;
      if (prioFilter === "p2" && ln.node.priority !== 2) return false;
      if (prioFilter === "low" && ln.node.priority < 3) return false;
      return true;
    });
  }, [inWindow, projFilter, statusFilter, roleFilter, prioFilter]);

  const handleProjectSelect = (nextProj: string) => {
    setProjFilter(nextProj);
    onScopedProjectChange?.(nextProj || null);
  };

  return (
    <div
      className="float-win slice-win"
      style={{ left: x, top: y, zIndex: z }}
      onPointerDown={onFocus}
    >
      <div
        className="float-head"
        onPointerDown={onHeadDown}
        onPointerMove={onHeadMove}
        onPointerUp={() => {
          dragRef.current = null;
        }}
      >
        <span className="grab-dots" title="Drag window">
          ⋮⋮
        </span>
        <span className="pulse-title">
          ▶ {projFilter ? `${projFilter} · ` : "Time Slice · "}
          {formatDateTime(playheadMs)}
        </span>
        {projFilter && (
          <button
            className="hud-seg"
            style={{ marginLeft: 6, fontSize: 10, padding: "1px 6px" }}
            onClick={() => handleProjectSelect("")}
            title="Broaden time slice to all projects"
          >
            All
          </button>
        )}
        <span className="hud-dim mono-sm" style={{ marginLeft: "auto" }}>
          {filtered.length}/{inWindow.length}
        </span>
        <button className="win-btn close" onClick={onClose} aria-label="Close time slice">
          ×
        </button>
      </div>

      <div className="slice-controls">
        <div className="slice-spans">
          {SPAN_OPTIONS.map((opt) => (
            <button
              key={opt.hrs}
              className={"hud-seg" + (windowHours === opt.hrs ? " on" : "")}
              onClick={() => onWindowHoursChange(opt.hrs)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="slice-filters">
          <select
            className="slice-select"
            value={projFilter}
            onChange={(e) => handleProjectSelect(e.target.value)}
            aria-label="Filter by project"
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            className="slice-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            className="slice-select"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            aria-label="Filter by role"
          >
            <option value="">All roles</option>
            {roles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <select
            className="slice-select"
            value={prioFilter}
            onChange={(e) => setPrioFilter(e.target.value)}
            aria-label="Filter by priority"
          >
            <option value="">All P</option>
            <option value="high">P0–P1</option>
            <option value="p2">P2</option>
            <option value="low">P3–P5</option>
          </select>
        </div>
      </div>

      <div className="float-body">
        {filtered.length === 0 ? (
          <div className="muted pad-sm">
            No tasks{projFilter ? ` in ${projFilter}` : ""} within this time window. Try widening the span.
          </div>
        ) : (
          <div className="pulse-list">
            {filtered.slice(0, 120).map((ln) => {
              const pm = priorityMeta(ln.node.priority);
              const isCapsuleHit =
                ln.capsuleRevealMs !== null &&
                Math.abs(ln.capsuleRevealMs - playheadMs) < Math.abs(ln.createdMs - playheadMs);
              return (
                <button
                  key={ln.id}
                  className="slice-row"
                  onClick={() => onJumpToNode(ln.id)}
                  onDoubleClick={() => onOpenWindow(ln.id)}
                >
                  <div className="slice-row-top">
                    <span className="mono-sm" style={{ color: pm.text }}>
                      P{ln.node.priority}
                    </span>
                    <span className="mono-sm" style={{ color: colorOf(ln.node.status) }}>
                      <StatusMark status={ln.node.status} node={ln.node} />
                    </span>
                    <span className="slice-row-title">{ln.node.title}</span>
                  </div>
                  <div className="slice-row-meta">
                    <span>{ln.project}</span>
                    {ln.node.assigned_to && <span>· {ln.node.assigned_to}</span>}
                    <span>· {formatShortDate(ln.createdMs)}</span>
                    {isCapsuleHit && ln.capsuleRevealMs && (
                      <span className="cap-tag">· ⧗ reveals {formatShortDate(ln.capsuleRevealMs)}</span>
                    )}
                    {ln.directChildrenCount > 0 && <span>· ↳{ln.directChildrenCount}</span>}
                    {ln.node.has_pin && <span>· ◈</span>}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
