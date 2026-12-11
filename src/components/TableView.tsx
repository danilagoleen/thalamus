import { useMemo, useState } from "react";
import type { MaceLayout } from "../engine/maceLayout";
import { formatShortDate } from "../engine/time";
import { colorOf, glyphOf } from "../status";

type Props = {
  layout: MaceLayout;
  query: string;
  statusFilter: string;
  visibleProjects: Set<string> | null;
  onOpenWindow: (id: string) => void;
  onJumpOnMap: (id: string) => void;
};

type SortKey = "createdMs" | "priority" | "status" | "project" | "subtreeSize";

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
      if (visibleProjects && visibleProjects.size > 0 && !visibleProjects.has(ln.project)) {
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
        case "subtreeSize":
          return (a.subtreeSize - b.subtreeSize) * dir;
      }
    });
    return list.slice(0, 500);
  }, [layout, query, statusFilter, visibleProjects, sortKey, asc]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) setAsc((v) => !v);
    else {
      setSortKey(k);
      setAsc(k === "priority");
    }
  };

  return (
    <div className="table-wrap">
      <table className="board-table">
        <thead>
          <tr>
            <th onClick={() => toggleSort("status")}>Статус</th>
            <th onClick={() => toggleSort("priority")}>P</th>
            <th onClick={() => toggleSort("project")}>Проект</th>
            <th>Задача (двойной клик — окно)</th>
            <th>Агент</th>
            <th onClick={() => toggleSort("subtreeSize")}>Ветка</th>
            <th onClick={() => toggleSort("createdMs")}>Создана</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((ln) => (
            <tr key={ln.id} onDoubleClick={() => onOpenWindow(ln.id)}>
              <td className="mono-sm" style={{ color: colorOf(ln.node.status) }}>
                {glyphOf(ln.node.status)} {ln.node.status}
              </td>
              <td className="mono-sm muted">P{ln.node.priority}</td>
              <td className="mono-sm">{ln.project}</td>
              <td className="tbl-title" title={ln.node.title}>
                {ln.node.has_pin && <span className="muted">◈ </span>}
                {ln.node.title}
              </td>
              <td className="mono-sm muted">{ln.node.assigned_to || "—"}</td>
              <td className="mono-sm muted">
                {ln.subtreeSize > 1 ? `↳${ln.subtreeSize - 1}` : "·"}
                {ln.edgeCount > 0 ? ` ⇄${ln.edgeCount}` : ""}
              </td>
              <td className="mono-sm muted">{formatShortDate(ln.createdMs)}</td>
              <td>
                <button
                  className="tbl-go"
                  onClick={() => onJumpOnMap(ln.id)}
                  title="Показать на карте"
                >
                  ◎
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
