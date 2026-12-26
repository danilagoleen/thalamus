import { useMemo, useState } from "react";
import type { MaceLayout } from "../engine/maceLayout";
import { formatShortDate } from "../engine/time";
import { colorOf, priorityMeta } from "../status";
import StatusMark from "./StatusMark";

type Props = {
  layout: MaceLayout;
  query: string;
  statusFilter: string;
  visibleProjects: Set<string> | null;
  onOpenWindow: (id: string) => void;
  onJumpOnMap: (id: string) => void;
};

type SortKey = "createdMs" | "priority" | "status" | "project" | "role" | "children" | "pin";

export default function TableView({
  layout,
  query,
  statusFilter,
  visibleProjects,
  onOpenWindow,
  onJumpOnMap,
}: Props) {
  const [sortKey, setSortKey] = useState<SortKey>("createdMs");
  const [asc, setAsc] = useState(false);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = layout.nodes.filter((ln) => {
      if (visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(ln.groupKey)) {
        return false;
      }
      if (statusFilter && ln.node.status !== statusFilter) return false;
      if (
        q &&
        !ln.node.title.toLowerCase().includes(q) &&
        !ln.id.toLowerCase().includes(q) &&
        !(ln.node.assigned_to ?? "").toLowerCase().includes(q) &&
        !ln.project.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    const dir = asc ? 1 : -1;
    list.sort((a, b) => {
      switch (sortKey) {
        case "createdMs":
          return (a.createdMs - b.createdMs) * dir;
        case "priority":
          return (a.node.priority - b.node.priority) * dir;
        case "status":
          return a.node.status.localeCompare(b.node.status) * dir;
        case "project":
          return a.project.localeCompare(b.project) * dir;
        case "role":
          return (a.node.assigned_to ?? "zzz").localeCompare(b.node.assigned_to ?? "zzz") * dir;
        case "children":
          return (a.directChildrenCount - b.directChildrenCount) * dir;
        case "pin":
          return ((a.node.has_pin ? 1 : 0) - (b.node.has_pin ? 1 : 0)) * dir;
      }
    });
    return list.slice(0, 500);
  }, [layout, query, statusFilter, visibleProjects, sortKey, asc]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) setAsc((v) => !v);
    else {
      setSortKey(k);
      setAsc(k === "priority" || k === "role");
    }
  };

  return (
    <div className="table-wrap">
      <table className="board-table">
        <thead>
          <tr>
            <th onClick={() => toggleSort("status")}>Status</th>
            <th onClick={() => toggleSort("priority")}>P</th>
            <th onClick={() => toggleSort("pin")}>Pin</th>
            <th onClick={() => toggleSort("project")}>Project</th>
            <th>Task (double-click to open)</th>
            <th onClick={() => toggleSort("role")}>Role</th>
            <th onClick={() => toggleSort("children")}>Children</th>
            <th onClick={() => toggleSort("createdMs")}>Created</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((ln) => {
            const pm = priorityMeta(ln.node.priority);
            return (
              <tr key={ln.id} onDoubleClick={() => onOpenWindow(ln.id)}>
                <td className="mono-sm" style={{ color: colorOf(ln.node.status) }}>
                  <StatusMark status={ln.node.status} node={ln.node} /> {ln.node.status}
                </td>
                <td className="mono-sm" style={{ color: pm.text }}>
                  {pm.mark ? `${pm.mark}` : ""}P{ln.node.priority}
                </td>
                <td className="mono-sm muted">{ln.node.has_pin ? "◈" : ""}</td>
                <td className="mono-sm">{ln.project}</td>
                <td className="tbl-title" title={ln.node.title}>
                  {ln.node.title}
                </td>
                <td className="mono-sm muted">{ln.node.assigned_to || "—"}</td>
                <td className="mono-sm muted">
                  {ln.directChildrenCount > 0 ? `↳${ln.directChildrenCount}` : "·"}
                  {ln.edgeCount > 0 ? ` ⇄${ln.edgeCount}` : ""}
                </td>
                <td className="mono-sm muted">{formatShortDate(ln.createdMs)}</td>
                <td>
                  <button
                    className="tbl-go"
                    onClick={() => onJumpOnMap(ln.id)}
                    title="Locate on map"
                  >
                    ◎
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
