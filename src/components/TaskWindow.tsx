import { useRef, useState } from "react";
import { kindWords } from "../engine/nodeMark";
import { peopleOf } from "../engine/people";
import type { MaceLayout } from "../engine/maceLayout";
import { formatDateTime, formatDuration, parseTaskTime } from "../engine/time";
import { colorOf } from "../status";
import StatusMark from "./StatusMark";
import type { TaskDetail } from "../types";

export type OpenWindowState = {
  id: string;
  x: number;
  y: number;
  z: number;
  detail: TaskDetail | null;
  loading: boolean;
  error?: string;
};

type Props = {
  win: OpenWindowState;
  layout: MaceLayout;
  onFocus: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  onClose: (id: string) => void;
  onJumpToNode: (id: string) => void;
  onOpenWindow: (id: string) => void;
};

const fmt = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string") return v;
  if (typeof v === "object") return JSON.stringify(v, null, 2);
  return String(v);
};

export default function TaskWindow({
  win,
  layout,
  onFocus,
  onMove,
  onClose,
  onJumpToNode,
  onOpenWindow,
}: Props) {
  const [showExtra, setShowExtra] = useState(false);
  const [copied, setCopied] = useState(false);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const onHeaderDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    onFocus(win.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { dx: e.clientX - win.x, dy: e.clientY - win.y };
  };

  const onHeaderMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const nx = Math.max(8, Math.min(window.innerWidth - 160, e.clientX - dragRef.current.dx));
    const ny = Math.max(8, Math.min(window.innerHeight - 60, e.clientY - dragRef.current.dy));
    onMove(win.id, nx, ny);
  };

  const onHeaderUp = () => {
    dragRef.current = null;
  };

  const ln = layout.byId.get(win.id);
  const t = win.detail?.task ?? {};
  const extra = win.detail?.extra ?? {};
  const status = String(t.status ?? ln?.node.status ?? "unknown");
  const title = String(t.title ?? ln?.node.title ?? win.id);
  const project = String(t.project_id ?? ln?.project ?? "");
  const people = peopleOf({
    created_by: (t.created_by ?? ln?.node.created_by) as string | null | undefined,
    assigned_to: (t.assigned_to ?? ln?.node.assigned_to) as string | null | undefined,
  });
  const priority = t.priority ?? ln?.node.priority;
  const resultClass = String(extra.result_class ?? ln?.node.result_class ?? "");

  const createdMs = parseTaskTime(String(t.created_at ?? ""), win.id) ?? ln?.createdMs ?? null;
  const endMs = parseTaskTime(String(t.closed_at || t.completed_at || "")) ?? ln?.endMs ?? null;
  const durationStr =
    createdMs && endMs && endMs > createdMs ? formatDuration(endMs - createdMs) : "";

  const parentNode = ln?.parentId ? layout.byId.get(ln.parentId) ?? null : null;
  const childNodes = (ln?.childrenIds ?? [])
    .map((cid) => layout.byId.get(cid))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  const edges = layout.edgesByNode.get(win.id) ?? [];

  const contract = Array.isArray(extra.completion_contract)
    ? (extra.completion_contract as string[])
    : [];
  const handoff = typeof extra.handoff_note === "string" ? extra.handoff_note : "";

  // Resolve Time Capsule from layout node OR raw detail.extra.capsule (works even in filtered views like Pins)
  const rawExtraCap = (() => {
    const c = extra.capsule;
    if (!c) return null;
    if (typeof c === "string") {
      try {
        return JSON.parse(c) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return typeof c === "object" ? (c as Record<string, unknown>) : null;
  })();
  const capsuleInfo = ln?.node.capsule ?? (rawExtraCap && rawExtraCap.reveal_at
    ? {
        reveal_at: String(rawExtraCap.reveal_at),
        promise: rawExtraCap.promise ? String(rawExtraCap.promise) : null,
        owner: rawExtraCap.owner ? String(rawExtraCap.owner) : null,
        verdict:
          typeof rawExtraCap.verdict === "string"
            ? rawExtraCap.verdict
            : rawExtraCap.verdict && typeof rawExtraCap.verdict === "object"
              ? String((rawExtraCap.verdict as Record<string, unknown>).value ?? "revealed")
              : null,
      }
    : null);
  const capsuleRevealMs = capsuleInfo ? parseTaskTime(capsuleInfo.reveal_at) : null;
  const capsuleIsFuture = capsuleRevealMs !== null && capsuleRevealMs > Date.now();

  const copyId = () => {
    void navigator.clipboard?.writeText(win.id);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div
      className="float-win"
      style={{ left: win.x, top: win.y, zIndex: win.z }}
      onPointerDown={() => onFocus(win.id)}
    >
      <div
        className="float-head"
        onPointerDown={onHeaderDown}
        onPointerMove={onHeaderMove}
        onPointerUp={onHeaderUp}
      >
        <span className="grab-dots" title="Drag window">
          ⋮⋮
        </span>
        <button className="id-chip" onClick={copyId} title="Copy task ID">
          {copied ? "copied" : win.id}
        </button>
        <button
          className="win-btn"
          onClick={() => onJumpToNode(win.id)}
          title="Locate on map"
        >
          ◎
        </button>
        <button
          className="win-btn close"
          onClick={() => onClose(win.id)}
          title="Close (Esc)"
          aria-label="Close window"
        >
          ×
        </button>
      </div>

      <div className="float-body">
        {win.loading ? (
          <div className="muted pad-sm">Loading record…</div>
        ) : win.error ? (
          <div className="error pad-sm">{win.error}</div>
        ) : (
          <>
            <h2 className="win-title">{title}</h2>

            <div className="pill-row">
              <span className="pill" style={{ borderColor: colorOf(status), color: colorOf(status) }}>
                <StatusMark status={status} node={ln?.node} /> {status}
              </span>
              {priority !== undefined && priority !== null && (
                <span className="pill muted">P{String(priority)}</span>
              )}
              {project && <span className="pill">{project}</span>}
              {ln && <span className="pill muted">{kindWords(ln.node)}</span>}
              {resultClass && <span className="pill muted">{resultClass}</span>}
            </div>

            <div className="people">
              <span>author</span>
              <b>{people.author}</b>
              <span>{createdMs ? `created ${formatDateTime(createdMs)}` : ""}</span>
              <span>executor</span>
              <b>{people.executor}</b>
              <span />
            </div>

            {createdMs && (
              <div className="life-strip">
                <span>{formatDateTime(createdMs)}</span>
                <span className="life-bar">
                  <span className="life-fill" style={{ width: endMs ? "100%" : "45%" }} />
                </span>
                <span>{endMs ? formatDateTime(endMs) : "open"}</span>
                {durationStr && <span className="life-dur">{durationStr}</span>}
              </div>
            )}

            {capsuleInfo && (
              <section className="win-sec capsule-box">
                <div className="sec-h">
                  ⧗ Time Capsule · {capsuleIsFuture ? "Sealed (Future)" : "Revealed"}
                </div>
                <div className="mono-sm" style={{ marginBottom: 4 }}>
                  Reveal at: {capsuleRevealMs ? formatDateTime(capsuleRevealMs) : capsuleInfo.reveal_at}
                  {capsuleInfo.owner ? ` · owner: ${capsuleInfo.owner}` : ""}
                </div>
                {capsuleInfo.promise && (
                  <div className="win-desc">{capsuleInfo.promise}</div>
                )}
                {capsuleInfo.verdict && (
                  <div className="mono-sm" style={{ marginTop: 4, color: "#c4d8d2" }}>
                    Verdict: {capsuleInfo.verdict}
                  </div>
                )}
              </section>
            )}

            {(parentNode || childNodes.length > 0 || edges.length > 0) && (
              <section className="win-sec">
                <div className="sec-h">Relations (click: map · 2×: window)</div>
                {parentNode && (
                  <div className="link-group">
                    <span className="lk-lbl">↑ parent</span>
                    <button
                      className="lk-chip"
                      onClick={() => onJumpToNode(parentNode.id)}
                      onDoubleClick={() => onOpenWindow(parentNode.id)}
                    >
                      {parentNode.node.title}
                    </button>
                  </div>
                )}
                {childNodes.length > 0 && (
                  <div className="link-group">
                    <span className="lk-lbl">↓ children ({childNodes.length})</span>
                    <div className="lk-list">
                      {childNodes.slice(0, 14).map((c) => (
                        <button
                          key={c.id}
                          className="lk-chip"
                          onClick={() => onJumpToNode(c.id)}
                          onDoubleClick={() => onOpenWindow(c.id)}
                        >
                          <span style={{ color: colorOf(c.node.status) }}>
                            <StatusMark status={c.node.status} node={c.node} size={11} />
                          </span>{" "}
                          {c.node.title}
                        </button>
                      ))}
                      {childNodes.length > 14 && (
                        <span className="muted">+{childNodes.length - 14} more</span>
                      )}
                    </div>
                  </div>
                )}
                {edges.length > 0 && (
                  <div className="link-group">
                    <span className="lk-lbl">⇄ edges ({edges.length})</span>
                    <div className="lk-list">
                      {edges.map((e, i) => {
                        const out = e.source_id === win.id;
                        const otherId = out ? e.target_id : e.source_id;
                        const other = layout.byId.get(otherId);
                        return (
                          <button
                            key={`${e.source_id}-${e.target_id}-${i}`}
                            className="lk-chip"
                            onClick={() => onJumpToNode(otherId)}
                            onDoubleClick={() => onOpenWindow(otherId)}
                            title={e.note || ""}
                          >
                            <span className="pred">{out ? `${e.predicate} →` : `← ${e.predicate}`}</span>{" "}
                            {other?.node.title ?? otherId}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            )}

            {Boolean(t.description) && (
              <section className="win-sec">
                <div className="sec-h">Description</div>
                <div className="win-desc">{fmt(t.description)}</div>
              </section>
            )}

            {contract.length > 0 && (
              <section className="win-sec">
                <div className="sec-h">Completion contract</div>
                <ul className="win-list">
                  {contract.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </section>
            )}

            {handoff && (
              <section className="win-sec">
                <div className="sec-h">Handoff notes</div>
                <div className="win-desc mono-sm">{handoff}</div>
              </section>
            )}

            {Boolean(t.commit_hash) && (
              <section className="win-sec">
                <div className="sec-h">Landing</div>
                <div className="mono-sm">
                  {fmt(t.commit_hash)} {t.commit_message ? `· ${fmt(t.commit_message)}` : ""}
                </div>
              </section>
            )}

            {win.detail?.pin && (
              <section className="win-sec pin-box">
                <div className="sec-h">◈ Active Pin · {fmt(win.detail.pin.role_id)}</div>
                <div className="win-desc">{fmt(win.detail.pin.context_summary)}</div>
                {Boolean(win.detail.pin.next_steps) && (
                  <div className="muted mono-sm" style={{ marginTop: 4 }}>
                    Next: {fmt(win.detail.pin.next_steps)}
                  </div>
                )}
              </section>
            )}

            {win.detail && win.detail.notifications.length > 0 && (
              <section className="win-sec">
                <div className="sec-h">Letters ({win.detail.notifications.length})</div>
                {win.detail.notifications.slice(0, 6).map((n, i) => (
                  <div className="letter-item" key={i}>
                    <div className="letter-meta">
                      {fmt(n.source_role)} → {fmt(n.target_role)} · {fmt(n.ntype)} ·{" "}
                      {String(n.created_at ?? "").slice(0, 16)}
                    </div>
                    <div className="win-desc">{fmt(n.message)}</div>
                  </div>
                ))}
              </section>
            )}

            {win.detail?.debrief && (
              <section className="win-sec">
                <div className="sec-h">Debrief</div>
                {(["q1_bugs", "q2_worked", "q3_idea", "q4_handoff", "q5_experience"] as const).map(
                  (k) =>
                    win.detail?.debrief?.[k] ? (
                      <div key={k} className="debrief-row">
                        <span className="muted">{k}:</span> {fmt(win.detail.debrief[k])}
                      </div>
                    ) : null,
                )}
              </section>
            )}

            {Object.keys(extra).length > 0 && (
              <section className="win-sec">
                <button className="toggle-link" onClick={() => setShowExtra((s) => !s)}>
                  {showExtra ? "▾ Hide raw extra" : `▸ Show extra (${Object.keys(extra).length})`}
                </button>
                {showExtra && <pre className="extra-pre">{JSON.stringify(extra, null, 2)}</pre>}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
