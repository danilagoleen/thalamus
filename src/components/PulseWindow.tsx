import { useRef, useState } from "react";
import { colorOf } from "../status";
import StatusMark from "./StatusMark";
import type { BoardInfo, NotificationRecord, PinRecord } from "../types";

type Props = {
  info: BoardInfo;
  pins: PinRecord[];
  notifications: NotificationRecord[];
  x: number;
  y: number;
  z: number;
  onFocus: () => void;
  onMove: (x: number, y: number) => void;
  onClose: () => void;
  onJumpToNode: (id: string) => void;
  onOpenWindow: (id: string) => void;
  onSelectStatus: (status: string) => void;
  activeStatus: string;
};

export default function PulseWindow({
  info,
  pins,
  notifications,
  x,
  y,
  z,
  onFocus,
  onMove,
  onClose,
  onJumpToNode,
  onOpenWindow,
  onSelectStatus,
  activeStatus,
}: Props) {
  const [tab, setTab] = useState<"pins" | "letters" | "status">("pins");
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const onHeadDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    onFocus();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { dx: e.clientX - x, dy: e.clientY - y };
  };
  const onHeadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    onMove(
      Math.max(8, Math.min(window.innerWidth - 200, e.clientX - dragRef.current.dx)),
      Math.max(8, Math.min(window.innerHeight - 80, e.clientY - dragRef.current.dy)),
    );
  };

  const statusEntries = Object.entries(info.statuses).sort((a, b) => b[1] - a[1]);
  const total = Math.max(1, info.tasks);

  return (
    <div
      className="float-win pulse-win"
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
        <span className="grab-dots">⋮⋮</span>
        <span className="pulse-title">Board Pulse</span>
        <div className="mini-tabs">
          <button className={tab === "pins" ? "on" : ""} onClick={() => setTab("pins")}>
            Pins ({pins.length})
          </button>
          <button className={tab === "letters" ? "on" : ""} onClick={() => setTab("letters")}>
            Letters ({notifications.length})
          </button>
          <button className={tab === "status" ? "on" : ""} onClick={() => setTab("status")}>
            Statuses
          </button>
        </div>
        <button className="win-btn close" onClick={onClose} aria-label="Close pulse">
          ×
        </button>
      </div>

      <div className="float-body">
        {tab === "pins" && (
          <div className="pulse-list">
            {pins.length === 0 ? (
              <div className="muted pad-sm">No active pins.</div>
            ) : (
              pins.map((p) => {
                const isTask = p.task_id && !p.task_id.startsWith("session:");
                return (
                  <div key={p.pin_id} className="pin-card">
                    <div className="pin-head">
                      <span className="role-tag">{p.role_id}</span>
                      {isTask ? (
                        <button
                          className="lk-chip"
                          onClick={() => onJumpToNode(p.task_id)}
                          onDoubleClick={() => onOpenWindow(p.task_id)}
                        >
                          {p.task_id}
                        </button>
                      ) : (
                        <span className="muted mono-sm">{p.task_id}</span>
                      )}
                      <span className="muted mono-sm" style={{ marginLeft: "auto" }}>
                        {(p.pinned_at ?? "").slice(0, 10)}
                      </span>
                    </div>
                    {p.context_summary && (
                      <div className="pin-sum">{p.context_summary.slice(0, 220)}</div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === "letters" && (
          <div className="pulse-list">
            {notifications.length === 0 ? (
              <div className="muted pad-sm">No letters.</div>
            ) : (
              notifications.slice(0, 40).map((n) => (
                <div key={n.id} className="letter-item">
                  <div className="letter-meta">
                    {!n.read_at && <span className="unread-dot">●</span>}
                    {n.source_role} → {n.target_role} · {n.ntype} ·{" "}
                    {(n.created_at ?? "").slice(0, 16)}
                  </div>
                  <div className="win-desc">{(n.message ?? "").slice(0, 220)}</div>
                  {n.task_id && (
                    <button
                      className="lk-chip"
                      style={{ marginTop: 4 }}
                      onClick={() => onJumpToNode(n.task_id!)}
                      onDoubleClick={() => onOpenWindow(n.task_id!)}
                    >
                      ◎ {n.task_id}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === "status" && (
          <div className="pulse-list">
            <div className="status-bar">
              {statusEntries.map(([st, cnt]) => (
                <div
                  key={st}
                  title={`${st}: ${cnt}`}
                  style={{
                    width: `${(cnt / total) * 100}%`,
                    background: colorOf(st),
                    opacity: !activeStatus || activeStatus === st ? 0.85 : 0.2,
                  }}
                />
              ))}
            </div>
            {statusEntries.map(([st, cnt]) => (
              <button
                key={st}
                className={"st-row" + (activeStatus === st ? " on" : "")}
                onClick={() => onSelectStatus(activeStatus === st ? "" : st)}
              >
                <span style={{ color: colorOf(st) }}>
                  <StatusMark status={st} /> {st}
                </span>
                <span className="mono-sm muted">
                  {cnt} ({Math.round((cnt / total) * 100)}%)
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
