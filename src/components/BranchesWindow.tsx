import { useMemo, useRef, useState } from "react";
import type { BranchSummary, MaceLayout } from "../engine/maceLayout";
import { formatShortDate } from "../engine/time";

type SortKey = "mass" | "recent" | "progress" | "active";

type Props = {
  layout: MaceLayout;
  domainFilter: string;
  phaseFilter: string;
  isolatedBranchRootId: string | null;
  x: number;
  y: number;
  z: number;
  onDomainFilter: (domain: string) => void;
  onPhaseFilter: (phase: string) => void;
  onFocusBranch: (rootId: string) => void;
  onIsolateBranch: (rootId: string) => void;
  onFocus: () => void;
  onMove: (x: number, y: number) => void;
  onClose: () => void;
};

export default function BranchesWindow({
  layout,
  domainFilter,
  phaseFilter,
  isolatedBranchRootId,
  x,
  y,
  z,
  onDomainFilter,
  onPhaseFilter,
  onFocusBranch,
  onIsolateBranch,
  onFocus,
  onMove,
  onClose,
}: Props) {
  const [sortBy, setSortBy] = useState<SortKey>("mass");
  const [filterText, setFilterText] = useState("");
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const onHeaderDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    onFocus();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { dx: e.clientX - x, dy: e.clientY - y };
  };
  const onHeaderMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const nx = Math.max(8, Math.min(window.innerWidth - 180, e.clientX - dragRef.current.dx));
    const ny = Math.max(48, Math.min(window.innerHeight - 60, e.clientY - dragRef.current.dy));
    onMove(nx, ny);
  };
  const onHeaderUp = () => {
    dragRef.current = null;
  };

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = layout.branches.filter((b) => {
      if (domainFilter && b.dominantDomain !== domainFilter) return false;
      if (phaseFilter && b.dominantPhase !== phaseFilter) return false;
      if (
        q &&
        !b.title.toLowerCase().includes(q) &&
        !b.scopeTag.toLowerCase().includes(q) &&
        !b.project.toLowerCase().includes(q) &&
        !b.dominantDomain.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    const pctOf = (b: BranchSummary) => (b.subtreeSize > 0 ? b.doneCount / b.subtreeSize : 0);
    return [...list].sort((a, b) => {
      if (sortBy === "recent") return b.maxMs - a.maxMs || b.subtreeSize - a.subtreeSize;
      if (sortBy === "progress") return pctOf(a) - pctOf(b) || b.subtreeSize - a.subtreeSize;
      if (sortBy === "active") {
        return (
          b.activeCount + b.alertCount - (a.activeCount + a.alertCount) ||
          b.subtreeSize - a.subtreeSize
        );
      }
      return b.subtreeSize - a.subtreeSize || b.maxMs - a.maxMs;
    });
  }, [layout.branches, domainFilter, phaseFilter, filterText, sortBy]);

  const totalTreeTasks = useMemo(
    () => layout.branches.reduce((acc, b) => acc + b.subtreeSize, 0),
    [layout.branches],
  );

  return (
    <div
      className="float-win branches-win"
      style={{ left: x, top: y, zIndex: z }}
      onPointerDown={onFocus}
    >
      <div
        className="float-head"
        onPointerDown={onHeaderDown}
        onPointerMove={onHeaderMove}
        onPointerUp={onHeaderUp}
      >
        <span className="grab-dots">⋮⋮</span>
        <span className="pulse-title">
          Branches Atlas · {layout.branches.length} trees · {totalTreeTasks} tasks
        </span>
        <button className="win-btn close" onClick={onClose} aria-label="Close Branches Atlas">
          ×
        </button>
      </div>

      {/* Scope Lenses: Domain + Phase */}
      <div className="atlas-lenses">
        <div className="lens-row">
          <span className="lens-lbl">Domain</span>
          <div className="lens-pills">
            <button
              className={"lens-chip" + (!domainFilter ? " on" : "")}
              onClick={() => onDomainFilter("")}
            >
              All
            </button>
            {layout.domains.slice(0, 6).map((d) => (
              <button
                key={d.name}
                className={"lens-chip" + (domainFilter === d.name ? " on" : "")}
                onClick={() => onDomainFilter(domainFilter === d.name ? "" : d.name)}
              >
                {d.name} <span className="hud-dim">{d.count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="lens-row">
          <span className="lens-lbl">Phase</span>
          <div className="lens-pills">
            <button
              className={"lens-chip" + (!phaseFilter ? " on" : "")}
              onClick={() => onPhaseFilter("")}
            >
              All
            </button>
            {layout.phases.slice(0, 5).map((p) => (
              <button
                key={p.name}
                className={"lens-chip" + (phaseFilter === p.name ? " on" : "")}
                onClick={() => onPhaseFilter(phaseFilter === p.name ? "" : p.name)}
              >
                {p.name} <span className="hud-dim">{p.count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="atlas-toolbar">
          <input
            className="atlas-search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter branches by scope, title, project…"
          />
          <div className="mini-tabs">
            {(
              [
                ["mass", "Mass"],
                ["recent", "Recent"],
                ["progress", "Open"],
                ["active", "Active"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                className={sortBy === k ? "on" : ""}
                onClick={() => setSortBy(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Sortable Branch Directory */}
      <div className="float-body">
        {filtered.length === 0 ? (
          <div className="muted pad-sm">No branching trees match these scope lenses.</div>
        ) : (
          <div className="pulse-list">
            {filtered.slice(0, 80).map((b) => {
              const pct = Math.round((b.doneCount / Math.max(1, b.subtreeSize)) * 100);
              const isIso = isolatedBranchRootId === b.rootId;
              return (
                <div
                  key={b.rootId}
                  className={"branch-row" + (isIso ? " on" : "")}
                  onClick={() => onFocusBranch(b.rootId)}
                >
                  <div className="branch-row-top">
                    <span className="branch-scope-tag">{b.scopeTag}</span>
                    <span className="branch-row-title" title={b.title}>
                      {b.cleanTitle}
                    </span>
                    <span className="branch-mass-pill">{b.subtreeSize}</span>
                  </div>
                  <div className="branch-prog">
                    <span
                      className={"branch-prog-fill" + (b.activeCount > 0 ? " active" : "")}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="branch-row-foot">
                    <span className="mono-sm muted">
                      {b.project} · {b.dominantDomain} · {formatShortDate(b.minMs)}→
                      {formatShortDate(b.maxMs)} · {pct}%
                      {b.activeCount > 0 ? ` · ◉ ${b.activeCount}` : ""}
                    </span>
                    <button
                      className={"branch-iso-btn" + (isIso ? " on" : "")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onIsolateBranch(b.rootId);
                      }}
                      title={isIso ? "Exit branch isolation" : "Isolate this branch + Focus Fold"}
                    >
                      {isIso ? "Exit" : "Isolate"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
