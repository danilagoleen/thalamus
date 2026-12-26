import { kindOf, markLayers } from "../engine/nodeMark";
import type { TaskNode } from "../types";

/** The mark of the map inside a line of text. Without a task it is drawn in the common form. */
export default function StatusMark({ status, node, size = 12 }: { status: string; node?: TaskNode; size?: number }) {
  const r = size / 2;
  return (
    <svg
      className="status-mark"
      width={size + 1}
      height={size + 1}
      viewBox={`${-r - 0.5} ${-r - 0.5} ${size + 1} ${size + 1}`}
      aria-hidden="true"
    >
      {markLayers(node ? kindOf(node) : "code", status, false, r).map((l, i) => (
        <path
          key={i}
          d={l.d}
          fill={l.fill ?? "none"}
          stroke={l.stroke}
          strokeWidth={l.width}
          strokeDasharray={l.dash?.join(" ")}
        />
      ))}
    </svg>
  );
}
