import { useEffect, useState } from "react";
import {
  getNodeAncestry,
  getNodeSiblings,
  type LayoutNode,
  type MaceLayout,
} from "../engine/maceLayout";
import { colorOf } from "../status";
import StatusMark from "./StatusMark";

type Props = {
  layout: MaceLayout;
  selectedId: string | null;
  isolatedBranchRootId: string | null;
  focusFold: boolean;
  onJumpToNode: (id: string) => void;
  onToggleIsolateBranch: (rootId: string) => void;
  onToggleFocusFold: () => void;
  onOpenWindow: (id: string) => void;
  onClear: () => void;
};

function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, Math.max(1, max - 1)) + "…";
}

export default function BranchRail({
  layout,
  selectedId,
  isolatedBranchRootId,
  focusFold,
  onJumpToNode,
  onToggleIsolateBranch,
  onToggleFocusFold,
  onOpenWindow,
  onClear,
}: Props) {
  const [kidsOpen, setKidsOpen] = useState(false);

  useEffect(() => {
    setKidsOpen(false);
  }, [selectedId, isolatedBranchRootId]);

  const activeId = selectedId ?? isolatedBranchRootId;
  if (!activeId) return null;
  const ln = layout.byId.get(activeId);
  if (!ln) return null;

  const ancestry = getNodeAncestry(layout, ln.id);
  const root = ancestry[0] ?? ln;
  const branch = layout.branchByRoot.get(root.id) ?? null;
  const isIsolated = isolatedBranchRootId === root.id;
  const { siblings, index: sibIdx } = getNodeSiblings(layout, ln.id);

  const children: LayoutNode[] = ln.childrenIds
    .map((cid) => layout.byId.get(cid))
    .filter((x): x is LayoutNode => Boolean(x))
    .sort((a, b) => a.x - b.x || a.createdMs - b.createdMs);

  const prevSib = siblings.length > 1 && sibIdx > 0 ? siblings[sibIdx - 1] : null;
  const nextSib =
    siblings.length > 1 && sibIdx >= 0 && sibIdx < siblings.length - 1 ? siblings[sibIdx + 1] : null;

  // Compact breadcrumb if path > 4 hops: [Root, ..., Parent, Current]
  const crumbItems: (LayoutNode | "ellipsis")[] =
    ancestry.length <= 4
      ? ancestry
      : [ancestry[0], "ellipsis", ancestry[ancestry.length - 2], ancestry[ancestry.length - 1]];

  return (
    <div className={"branch-rail" + (isIsolated ? " isolated" : "")}>
      {/* Clickable Lineage Breadcrumb */}
      <div className="rail-crumbs">
        <span className="rail-proj">{ln.project}</span>
        {branch && <span className="rail-scope">{branch.scopeTag}</span>}
        {crumbItems.map((item, idx) =>
          item === "ellipsis" ? (
            <span key={`el-${idx}`} className="rail-sep">
              › …
            </span>
          ) : (
            <span key={item.id} className="rail-crumb-wrap">
              <span className="rail-sep">›</span>
              <button
                className={"rail-crumb" + (item.id === ln.id ? " cur" : "")}
                onClick={() => onJumpToNode(item.id)}
                title={item.node.title}
              >
                <span style={{ color: colorOf(item.node.status) }}>
                  <StatusMark status={item.node.status} node={item.node} size={11} />
                </span>{" "}
                {clip(item.node.title, item.id === ln.id ? 26 : 18)}
                {item.subtreeSize > 1 && (
                  <span className="rail-mass">{item.subtreeSize}</span>
                )}
              </button>
            </span>
          ),
        )}
      </div>

      {/* Tactile Tree Stepper */}
      <div className="rail-actions">
        <button
          className="hud-btn"
          disabled={!ln.parentId}
          onClick={() => ln.parentId && onJumpToNode(ln.parentId)}
          title="Step up to parent (↑)"
        >
          ↑
        </button>

        <div className="rail-kids-wrap">
          <button
            className={"hud-btn" + (kidsOpen ? " on" : "")}
            disabled={children.length === 0}
            onClick={() => {
              if (children.length === 1) onJumpToNode(children[0].id);
              else if (children.length > 1) setKidsOpen((v) => !v);
            }}
            title={
              children.length === 0
                ? "Leaf task (no children)"
                : children.length === 1
                  ? "Step down to child (↓)"
                  : `Browse ${children.length} direct children (↓)`
            }
          >
            ↓ {children.length}
          </button>

          {kidsOpen && children.length > 1 && (
            <div className="rail-kids-pop">
              <div className="rail-kids-head">
                Direct children ({children.length})
              </div>
              <div className="rail-kids-list">
                {children.map((ch) => (
                  <button
                    key={ch.id}
                    className="rail-kid-item"
                    onClick={() => {
                      setKidsOpen(false);
                      onJumpToNode(ch.id);
                    }}
                  >
                    <span style={{ color: colorOf(ch.node.status) }}>
                      <StatusMark status={ch.node.status} node={ch.node} size={11} />
                    </span>
                    <span className="rail-kid-title">{ch.node.title}</span>
                    {ch.subtreeSize > 1 && (
                      <span className="hud-dim mono-sm">{ch.subtreeSize}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <button
          className="hud-btn"
          disabled={!prevSib}
          onClick={() => prevSib && onJumpToNode(prevSib.id)}
          title="Previous sibling left ([)"
        >
          ‹
        </button>
        {siblings.length > 1 && sibIdx >= 0 && (
          <span className="rail-sib-count mono-sm">
            {sibIdx + 1}/{siblings.length}
          </span>
        )}
        <button
          className="hud-btn"
          disabled={!nextSib}
          onClick={() => nextSib && onJumpToNode(nextSib.id)}
          title="Next sibling right (])"
        >
          ›
        </button>

        <span className="rail-div" />

        <button
          className={"hud-btn focus-fold-btn" + (isIsolated ? " on" : "")}
          onClick={() => onToggleIsolateBranch(root.id)}
          title="Isolate only this branch tree + linked edges with automatic Focus Fold (I)"
        >
          {isIsolated ? "◉ Isolated" : "◎ Isolate"}
        </button>

        {!isIsolated && (
          <button
            className={"hud-btn focus-fold-btn" + (focusFold ? " on" : "")}
            onClick={onToggleFocusFold}
            title="Fold unrelated time gaps around this lineage (F)"
          >
            {focusFold ? "◆ Folded" : "◇ Fold"}
          </button>
        )}

        <button
          className="hud-btn"
          onClick={() => onOpenWindow(ln.id)}
          title="Open floating task window (Enter)"
        >
          ⤢
        </button>

        <button className="hud-x" onClick={onClear} aria-label="Clear branch focus">
          ×
        </button>
      </div>
    </div>
  );
}
