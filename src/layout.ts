import type { Row } from "./tree";

export type Placed = {
  id: string;
  parentId: string | null;
  depth: number;
  x: number;
  y: number;
};

export type LayoutMode = "tree" | "time";

export const SIZES = { CARD_W: 240, CARD_H: 42, X_GAP: 56, Y_GAP: 8, TOP: 16, LEFT: 24 };

const DAY_MS = 86_400_000;

/**
 * Place the visible rows on the canvas.
 *
 * `tree` (default): Y is the depth-first order and X is the depth column, so
 * a child is always below and to the right of its parent. This is the only
 * mode where the hierarchy is guaranteed to be readable.
 *
 * `time`: Y follows created_at (scaled by pxPerDay) and a row never overlaps
 * the one above it. Chronology wins over tree order here, so parent edges may
 * cross unrelated rows - that is the price of putting time on the same axis.
 */
export function layoutRows(rows: Row[], mode: LayoutMode, pxPerDay: number): Placed[] {
  const { CARD_W, CARD_H, X_GAP, Y_GAP, TOP, LEFT } = SIZES;
  let t0 = Infinity;
  for (const row of rows) {
    const t = Date.parse(row.node.created_at);
    if (Number.isFinite(t) && t < t0) t0 = t;
  }
  if (!Number.isFinite(t0)) t0 = 0;

  const out: Placed[] = [];
  const lastAtDepth: (Placed | undefined)[] = [];
  let lastY = TOP;

  rows.forEach((row, i) => {
    const x = LEFT + row.depth * (CARD_W + X_GAP);
    let y: number;
    if (mode === "time") {
      const t = Date.parse(row.node.created_at);
      const timeY = TOP + (Number.isFinite(t) ? ((t - t0) / DAY_MS) * pxPerDay : 0);
      y = i === 0 ? timeY : Math.max(timeY, lastY + CARD_H + Y_GAP);
    } else {
      y = TOP + i * (CARD_H + Y_GAP);
    }
    lastY = y;
    const parent = row.depth > 0 ? lastAtDepth[row.depth - 1] ?? null : null;
    const placed: Placed = { id: row.node.id, parentId: parent?.id ?? null, depth: row.depth, x, y };
    lastAtDepth.length = row.depth + 1;
    lastAtDepth[row.depth] = placed;
    out.push(placed);
  });
  return out;
}

export function contentSize(placed: Placed[]) {
  const { CARD_W, CARD_H, TOP } = SIZES;
  let width = 0;
  let height = TOP;
  for (const p of placed) {
    width = Math.max(width, p.x + CARD_W);
    height = Math.max(height, p.y + CARD_H);
  }
  return { width: width + SIZES.LEFT, height: height + TOP };
}
