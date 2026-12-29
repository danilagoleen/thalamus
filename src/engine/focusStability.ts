import type { FocusOrderResult } from "./focusOrder";
import type { FocusBloomResult } from "./maceLayout";

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function sameTargetKeys(
  a: ReadonlyMap<string, unknown>,
  b: ReadonlyMap<string, unknown>,
): boolean {
  if (a.size !== b.size) return false;
  for (const id of a.keys()) {
    if (!b.has(id)) return false;
  }
  return true;
}

/**
 * True when switching focus from `prev` to `fresh` keeps the exact same focused branch
 * composition (same core tree, same target node set, same vertical decompression mode, and
 * in Order View the exact same side-node set, row ranks, and structural edge counts).
 *
 * When true, selecting a child or sibling inside the already-open focused branch must NOT
 * re-anchor/translate the tree, restart the bloom lead-in animation, or glide the camera.
 */
export function sameFocusComposition(
  prev: FocusBloomResult | null | undefined,
  fresh: FocusBloomResult | null | undefined,
  orderView: boolean,
): boolean {
  if (!prev || !fresh) return false;
  if (!sameSet(prev.coreSet, fresh.coreSet)) return false;
  if (!sameTargetKeys(prev.targets, fresh.targets)) return false;
  if (Boolean(prev.yDecompressed) !== Boolean(fresh.yDecompressed)) return false;

  if (orderView) {
    const p = prev as FocusOrderResult;
    const f = fresh as FocusOrderResult;
    if (!p.sides || !f.sides || !sameSet(p.sides, f.sides)) return false;
    if (!p.rankOf || !f.rankOf || p.rankOf.size !== f.rankOf.size) return false;
    for (const [id, r] of p.rankOf) {
      if (f.rankOf.get(id) !== r) return false;
    }
    if (p.orderEdges.length !== f.orderEdges.length || p.nesting.length !== f.nesting.length) {
      return false;
    }
  }
  return true;
}

/**
 * Stabilize a newly computed focus bloom against the currently active bloom on the same layout
 * and view mode. When the focused branch composition is unchanged, preserve `prev`'s exact world
 * coordinates (`targets`, `bloomBounds`, `localTimeTicks`, and Order `routes`) so clicking a
 * child or sibling inside the same branch produces 0.000 px tree and camera jitter.
 *
 * In Order View, intra-branch `sideEdges` and `foldedSides` still refresh for the newly picked
 * task while keeping every node position and route anchored in place.
 */
export function stabilizeFocusBloom(
  prev: FocusBloomResult | null | undefined,
  fresh: FocusBloomResult | null,
  orderView: boolean,
): { bloom: FocusBloomResult | null; unchanged: boolean } {
  if (!fresh) return { bloom: null, unchanged: false };
  if (!prev || !sameFocusComposition(prev, fresh, orderView)) {
    return { bloom: fresh, unchanged: false };
  }
  if (orderView) {
    const p = prev as FocusOrderResult;
    const f = fresh as FocusOrderResult;
    const sameSideEdges =
      p.sideEdges.length === f.sideEdges.length &&
      p.sideEdges.every(
        (e, i) =>
          e.source_id === f.sideEdges[i].source_id &&
          e.target_id === f.sideEdges[i].target_id &&
          e.predicate === f.sideEdges[i].predicate,
      );
    const sameFolded =
      p.foldedSides.size === f.foldedSides.size &&
      [...p.foldedSides].every(([k, v]) => f.foldedSides.get(k) === v);
    if (sameSideEdges && sameFolded) {
      return { bloom: prev, unchanged: true };
    }
    const merged: FocusOrderResult = {
      ...p,
      sideEdges: f.sideEdges,
      foldedSides: f.foldedSides,
    };
    return { bloom: merged, unchanged: true };
  }
  return { bloom: prev, unchanged: true };
}
