/**
 * Places for the project names in the bottom strip. A name may only stand where it covers the tick
 * of its own trunk, so the strip reads as a caption of the trees above it. Names that do not fit
 * under that rule are left out, the smallest projects first; no name is pushed under another tree.
 */
export type RailName = {
  key: string;
  /** Tasks in the project: the larger one gets its name first. */
  count: number;
  /** Trunk on the strip, px from its left end. */
  trunk: number;
  width: number;
  /** Picked by the user: placed before all others. */
  picked?: boolean;
};

const GAP = 6;

type Slot = { lo: number; hi: number; name: RailName };

/** Left ends as far left as they go, or null when the names cannot all cover their trunks. */
function sweep(slots: Slot[]): number[] | null {
  const xs: number[] = [];
  let free = -Infinity;
  for (const s of slots) {
    const x = Math.max(s.lo, free);
    if (x > s.hi) return null;
    xs.push(x);
    free = x + s.name.width + GAP;
  }
  return xs;
}

/** Left end of every name that gets a place between `from` and `to`. */
export function placeNames(names: RailName[], from: number, to: number): Map<string, number> {
  const out = new Map<string, number>();
  let slots: Slot[] = [];
  const byWeight = [...names].sort(
    (a, b) => Number(b.picked ?? false) - Number(a.picked ?? false) || b.count - a.count || a.trunk - b.trunk,
  );
  for (const name of byWeight) {
    const end = to - name.width;
    if (end < from) continue;
    // A trunk outside the strip belongs to a tree that is only partly on the screen: its name waits at that end.
    const lo = Math.max(from, Math.min(end, name.trunk - name.width));
    const hi = Math.max(from, Math.min(end, name.trunk));
    const next = [...slots, { lo, hi, name }].sort((a, b) => a.name.trunk - b.name.trunk);
    if (sweep(next)) slots = next;
  }
  // Every name as near to the middle of its trunk as its neighbours allow.
  const latest: number[] = [];
  let wall = Infinity;
  for (let i = slots.length - 1; i >= 0; i--) {
    latest[i] = Math.min(slots[i].hi, wall - slots[i].name.width);
    wall = latest[i] - GAP;
  }
  let free = -Infinity;
  slots.forEach((s, i) => {
    const x = Math.min(latest[i], Math.max(s.lo, free, s.name.trunk - s.name.width / 2));
    out.set(s.name.key, x);
    free = x + s.name.width + GAP;
  });
  return out;
}
