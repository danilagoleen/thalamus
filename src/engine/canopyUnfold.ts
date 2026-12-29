/**
 * THALAMUS 1.5.0 Far-View Canopy Unfolding Engine.
 *
 * Implements the operator-approved visual & mathematical grammar (docs/SPEC_FAR_VIEW_CANOPY.md):
 * 1. 1D Gap-First Rubber-Sheet Accordion (X' = F(X), dX'/dY === 0; Sarkar et al. 1993 / Leung & Apperley 1994):
 *    - Compresses empty inter-project air gaps first, then smoothly folds peripheral columns tighter at frame edges.
 *    - Adaptive density-driven opening width: scales continuously with real branch/task/edge mass (up to ~76-78%
 *      of the map span for ultra-dense projects like HARNESS/CUT, gentle opening for small projects like THALAMUS-BETA).
 *    - Hard invariants: 100% of projects stay inside [worldX0, worldX1], 0.00 px neighbor trunk bend,
 *      0 left-to-right order inversions, exact 0.00 px diff at t = 0.
 * 2. Honest Real `parent -> child` MACE Unfolding + Leonardo da Vinci Tapering (d^2 ≈ Σ d_i^2):
 *    - Unfolds real hierarchy edges directly via tangent-departing MACE cubic Beziers.
 *    - Continuous Furnas DOI (1986) × structural mass × botanical aspect-ratio law (zero hardcoded branch/task caps).
 * 3. Concept 3 Optical Timeline Spine & Tapered Corridor (feathers below project birth date).
 * 4. Disciplined Concept 2 Spine Density Ticks (±2..9 px Tufte rug plot for lone finished volume).
 * 5. Live-reread stability (`previous` plan memory) preserving deterministic branch sides & lanes across updates.
 *
 * Pure TypeScript, zero DOM dependencies, 100% Vitest-testable.
 */
import type { Edge } from "../types";
import { extractScopeTag, type LayoutNode, type MaceLayout } from "./maceLayout";
import { stateOf as statusStateOf, type State as CanopyStateKind } from "./scaleGroups";

export type { CanopyStateKind };

const LIVE_STATES = new Set<CanopyStateKind>(["hand", "work", "open", "waits"]);
const CROSS_ORDER_PREDICATES = new Set(["depends_on", "next_after", "blocks"]);

export const canopyEase = (t: number): number => {
  const u = Math.max(0, Math.min(1, t));
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
};

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type CanopyBezier = {
  x0: number;
  y0: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x1: number;
  y1: number;
};

/**
 * Pure MACE outward-swelling botanical cubic Bezier between a real parent and child (or spine -> root).
 * Leaves parent smoothly near vertical tangent, swells gracefully outward, enters child cleanly upward.
 */
export function makeMaceEdgeBezier(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  isRootLeader = false,
): CanopyBezier {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const spanY = Math.abs(dy);
  if (spanY < 6) {
    // Same-day / near-horizontal birth: gentle organic upward cup, never a stiff flat wire
    const bow = Math.min(8, Math.abs(dx) * 0.16);
    const dirSign = dy <= 0 ? -1 : 1;
    return {
      x0,
      y0,
      c1x: x0 + dx * 0.28,
      c1y: y0 + dirSign * bow * 0.6,
      c2x: x0 + dx * 0.76,
      c2y: y1 + dirSign * bow * 0.2,
      x1,
      y1,
    };
  }
  if (isRootLeader) {
    return {
      x0,
      y0,
      c1x: x0 + dx * 0.08,
      c1y: y0 + dy * 0.52,
      c2x: x0 + dx * 0.78,
      c2y: y0 + dy * 0.65,
      x1,
      y1,
    };
  }
  // Classic MACE outward-curving cubic Bezier (c1x = x0 + 0.14*dx, c2x = x0 + 0.92*dx)
  return {
    x0,
    y0,
    c1x: x0 + dx * 0.14,
    c1y: y0 + dy * 0.52,
    c2x: x0 + dx * 0.92,
    c2y: y0 + dy * 0.44,
    x1,
    y1,
  };
}

export type CanopyBranch = {
  rootId: string;
  members: LayoutNode[];
  side: -1 | 1;
  yMin: number;
  yMax: number;
  spanY: number;
  liveCount: number;
  handCount: number;
  doi: number;
  isLive: boolean;
  isMajor: boolean;
  lane: number;
  laneTargetWorld: number;
  anchorNodeId: string;
  label: string;
};

export type CanopyEdge = {
  parentId: string;
  childId: string;
  branchRootId: string;
  childSubtreeSize: number;
  isLiveBranch: boolean;
  isLiveEdge: boolean;
  hasHand: boolean;
  doi: number;
};

export type CanopyLoneTick = {
  y: number;
  count: number;
  halfLenPx: number;
};

export type CanopyCrossEdge = {
  edge: Edge;
  localId: string;
  remoteId: string;
  localIsSource: boolean;
};

export type CanopyPlanOptions = {
  /** Reference viewport dimensions in CSS px used solely to calibrate botanical aspect ratio & density ergonomics. */
  viewportW?: number;
  viewportH?: number;
  /** Previous canopy plan for the same project across a live board re-read (`opts.sameView`). */
  previous?: CanopyPlan | null;
};

export type CanopyPlan = {
  project: string;
  baseTrunkX: number;
  openTrunkX: number;
  worldX0: number;
  worldX1: number;
  yMin: number;
  yMax: number;
  baseLeftHalf: number;
  baseRightHalf: number;
  openLeftHalf: number;
  openRightHalf: number;
  corridorWidthFrac: number;
  branches: CanopyBranch[];
  branchByRoot: Map<string, CanopyBranch>;
  edges: CanopyEdge[];
  edgeByKey: Map<string, CanopyEdge>;
  loneLive: { node: LayoutNode; side: -1 | 1 }[];
  loneDone: LayoutNode[];
  loneDoneSet: Set<string>;
  loneLiveSet: Set<string>;
  spineTicks: CanopyLoneTick[];
  crossOrderEdges: CanopyCrossEdge[];
  targetX: Map<string, number>;
  /** Strictly 1D monotonic rubber-sheet transform for neighbor world X (dX'/dY === 0). */
  place1D: (worldX: number, t: number) => number;
  /** Chosen project's optical timeline spine world X at progress t. */
  spineXAt: (t: number) => number;
  /** World X for any project's trunk at progress t. */
  trunkWorldXAt: (project: string, baseTrunkX: number, t: number) => number;
  /** World X for any node at progress t (exact node.x when t = 0). */
  nodeWorldXAt: (node: LayoutNode, t: number) => number;
  /** Opened corridor [leftWorldX, rightWorldX] at progress t. */
  corridorAt: (t: number) => [number, number];
  /** Memory maps carried across live re-reads to keep branch sides & lanes stable. */
  branchSideMemory: Map<string, -1 | 1>;
  branchLaneMemory: Map<string, { lane: number; laneTargetWorld: number }>;
};

function ownerInProject(layout: MaceLayout, n: LayoutNode): string {
  let cur = n;
  const seen = new Set<string>();
  for (;;) {
    seen.add(cur.id);
    const p = cur.parentId ? layout.byId.get(cur.parentId) : null;
    if (!p || p.groupKey !== n.groupKey || seen.has(p.id)) return cur.id;
    cur = p;
  }
}

type SidePiece = { a: number; b: number; isGap: boolean };

function buildSidePieces(
  side: -1 | 1,
  baseTrunkX: number,
  edge: number,
  chosenHalfBase: number,
  intervals: { lo: number; hi: number }[],
): { pieces: SidePiece[]; gapSum: number; colSum: number; minRest: number; totalOrig: number } {
  const totalOrig = Math.max(0, Math.abs(edge - baseTrunkX));
  const restOrig = Math.max(0, totalOrig - chosenHalfBase);
  if (restOrig <= 1e-4) {
    return { pieces: [], gapSum: 0, colSum: 0, minRest: 0, totalOrig };
  }

  const segs = intervals
    .map((iv) => {
      const d0 = clamp(side * (iv.lo - baseTrunkX), chosenHalfBase, totalOrig);
      const d1 = clamp(side * (iv.hi - baseTrunkX), chosenHalfBase, totalOrig);
      return d0 < d1 ? { a: d0, b: d1 } : { a: d1, b: d0 };
    })
    .filter((s) => s.b - s.a > 1e-3)
    .sort((p, q) => p.a - q.a);

  const merged: { a: number; b: number }[] = [];
  for (const s of segs) {
    const prev = merged[merged.length - 1];
    if (prev && s.a <= prev.b + 1e-3) prev.b = Math.max(prev.b, s.b);
    else merged.push({ ...s });
  }

  const pieces: SidePiece[] = [];
  let cursor = chosenHalfBase;
  for (const m of merged) {
    if (m.a > cursor + 1e-3) pieces.push({ a: cursor, b: m.a, isGap: true });
    pieces.push({ a: Math.max(cursor, m.a), b: m.b, isGap: false });
    cursor = Math.max(cursor, m.b);
  }
  if (totalOrig > cursor + 1e-3) pieces.push({ a: cursor, b: totalOrig, isGap: true });

  const gapSum = pieces.filter((p) => p.isGap).reduce((s, p) => s + (p.b - p.a), 0);
  const colSum = pieces.filter((p) => !p.isGap).reduce((s, p) => s + (p.b - p.a), 0);

  // Adaptive edge folding: empty air gaps compress first (down to ~8%), then peripheral columns fold
  // smoothly tighter at the edges (down to ~22% of original width) so ultra-dense projects can claim wide room
  // while every single neighboring project stays strictly on-screen, vertical, and in L->R order.
  const minGapSum = gapSum * 0.08;
  const minColSum = colSum * 0.22;
  const minRest = Math.min(restOrig, minGapSum + minColSum);
  return { pieces, gapSum, colSum, minRest, totalOrig };
}

/**
 * Builds one side of the strictly 1D piecewise-linear gap-first rubber sheet:
 * maps [baseTrunkX, edge] monotonically onto [openTrunkX, edge], with
 * [baseTrunkX, baseTrunkX + side * chosenHalfBase] -> [openTrunkX, openTrunkX + side * grantedOpen]
 * and the remaining neighbor band [chosenHalfBase, totalOrig] -> [grantedOpen, newTotalRoom].
 */
function buildSideMapper(
  side: -1 | 1,
  baseTrunkX: number,
  openTrunkX: number,
  edge: number,
  chosenHalfBase: number,
  grantedOpen: number,
  built: ReturnType<typeof buildSidePieces>,
): (x: number) => number {
  const { pieces, gapSum, colSum, totalOrig } = built;
  const newTotalRoom = Math.max(0, side * (edge - openTrunkX));
  const restOrig = Math.max(0, totalOrig - chosenHalfBase);
  const restNew = Math.max(0, newTotalRoom - grantedOpen);

  if (totalOrig <= 1e-6 || pieces.length === 0) {
    return (x: number) => {
      const d = side * (x - baseTrunkX);
      if (d <= 0) return openTrunkX;
      if (d >= totalOrig) return edge;
      const u = totalOrig > 1e-6 ? d / totalOrig : 0;
      return openTrunkX + side * (u * newTotalRoom);
    };
  }

  let gapScale = 1;
  let colScale = 1;
  if (restNew < restOrig - 1e-6) {
    const needToAbsorb = restOrig - restNew;
    const minGapSum = gapSum * 0.08;
    const freeGapAir = Math.max(0, gapSum - minGapSum);
    if (needToAbsorb <= freeGapAir && gapSum > 1e-6) {
      gapScale = (gapSum - needToAbsorb) / gapSum;
      colScale = 1;
    } else {
      gapScale = gapSum > 1e-6 ? minGapSum / gapSum : 1;
      const remNeed = Math.max(0, needToAbsorb - freeGapAir);
      colScale = colSum > 1e-6 ? Math.max(0.05, (colSum - remNeed) / colSum) : 1;
    }
  } else if (restNew > restOrig + 1e-6) {
    // Opposite side when an edge project's spine gently shifts inward: expand air gaps cleanly, keep columns 1:1
    const extra = restNew - restOrig;
    if (gapSum > 1e-6) {
      gapScale = (gapSum + extra) / gapSum;
      colScale = 1;
    } else {
      const uniform = restOrig > 1e-6 ? restNew / restOrig : 1;
      gapScale = uniform;
      colScale = uniform;
    }
  }

  const mapped: { a: number; b: number; outA: number; outB: number }[] = [];
  let outCur = grantedOpen;
  for (const p of pieces) {
    const len = (p.b - p.a) * (p.isGap ? gapScale : colScale);
    mapped.push({ a: p.a, b: p.b, outA: outCur, outB: outCur + len });
    outCur += len;
  }

  // Exact boundary normalization so mapped ends cleanly at newTotalRoom with zero drift
  const builtSpan = outCur - grantedOpen;
  if (builtSpan > 1e-6 && Math.abs(builtSpan - restNew) > 1e-5) {
    const norm = restNew / builtSpan;
    for (const m of mapped) {
      m.outA = grantedOpen + (m.outA - grantedOpen) * norm;
      m.outB = grantedOpen + (m.outB - grantedOpen) * norm;
    }
  }

  return (x: number): number => {
    const d = side * (x - baseTrunkX);
    if (d <= 0) return openTrunkX;
    if (d >= totalOrig) return edge;
    if (d <= chosenHalfBase) {
      const ratio = chosenHalfBase > 1e-6 ? d / chosenHalfBase : 0;
      return openTrunkX + side * (ratio * grantedOpen);
    }
    for (const m of mapped) {
      if (d <= m.b + 1e-6) {
        const u = m.b > m.a + 1e-6 ? (d - m.a) / (m.b - m.a) : 0;
        return openTrunkX + side * mix(m.outA, m.outB, clamp(u, 0, 1));
      }
    }
    const tailU = restOrig > 1e-6 ? (d - chosenHalfBase) / restOrig : 0;
    return openTrunkX + side * (grantedOpen + clamp(tailU, 0, 1) * restNew);
  };
}

/**
 * Compute the complete Far-View Canopy Unfolding plan for `project` in pure world coordinates.
 * Returns null if the project is not present in `layout`.
 */
export function buildCanopyPlan(
  layout: MaceLayout,
  project: string,
  opts: CanopyPlanOptions = {},
): CanopyPlan | null {
  const reg = layout.countryByProject.get(project);
  if (!reg) return null;

  const viewportW = Math.max(800, opts.viewportW ?? 1500);
  const viewportH = Math.max(520, opts.viewportH ?? 950);
  const refW = Math.max(640, viewportW - 98);
  const refH = Math.max(400, viewportH - 120);
  const prev = opts.previous && opts.previous.project === project ? opts.previous : null;

  const worldPad = 24;
  const worldX0 = Math.min(layout.bounds.minX, ...layout.countries.map((c) => c.x0)) - worldPad;
  const worldX1 = Math.max(layout.bounds.maxX, ...layout.countries.map((c) => c.x1)) + worldPad;
  const worldSpanX = Math.max(100, worldX1 - worldX0);
  const worldSpanY = Math.max(100, layout.bounds.maxY - layout.bounds.minY);

  // Screen-equivalent conversion factors (solely for botanical proportions & ergonomic spacing)
  const wxPerPx = worldSpanX / refW;
  const pyPerWy = refH / worldSpanY;

  const baseTrunkX = reg.trunkX;
  const mine = layout.nodes.filter((n) => n.groupKey === project);
  if (mine.length === 0) return null;

  let yMin = Infinity;
  let yMax = -Infinity;
  for (const n of mine) {
    if (n.y < yMin) yMin = n.y;
    if (n.y > yMax) yMax = n.y;
  }

  // 1. Partition project nodes into real rooted parent->child subtrees vs lone tasks
  const byRoot = new Map<string, LayoutNode[]>();
  for (const n of mine) {
    const r = ownerInProject(layout, n);
    const arr = byRoot.get(r);
    if (arr) arr.push(n);
    else byRoot.set(r, [n]);
  }

  type RawBranch = {
    rootId: string;
    members: LayoutNode[];
    liveCount: number;
    handCount: number;
    side: -1 | 1;
    yMin: number;
    yMax: number;
    spanY: number;
  };

  const rawBranches: RawBranch[] = [];
  const loneDone: LayoutNode[] = [];
  const loneLiveNodes: LayoutNode[] = [];
  let leftWeight = 0;
  let rightWeight = 0;

  // Deterministic root traversal order so branch side tie-breaking never jitters across reads
  const orderedRoots = [...byRoot.entries()].sort((a, b) => {
    const na = layout.byId.get(a[0]);
    const nb = layout.byId.get(b[0]);
    return (na?.createdMs ?? 0) - (nb?.createdMs ?? 0) || (a[0] < b[0] ? -1 : 1);
  });

  // First accumulate weights of branches whose side is already fixed (previous memory or maceLayout side)
  const resolvedSides = new Map<string, -1 | 1>();
  for (const [rootId, members] of orderedRoots) {
    if (members.length === 1) continue;
    const prevSide = prev?.branchSideMemory.get(rootId);
    const rootNode = layout.byId.get(rootId);
    const fixedSide = prevSide ?? (rootNode && (rootNode.side === -1 || rootNode.side === 1) ? rootNode.side : null);
    if (fixedSide !== null) {
      resolvedSides.set(rootId, fixedSide);
      const liveCnt = members.reduce((s, m) => s + (LIVE_STATES.has(statusStateOf(m.node.status)) ? 1 : 0), 0);
      const mass = liveCnt > 0 ? 1 + members.length : 0.3;
      if (fixedSide < 0) leftWeight += mass;
      else rightWeight += mass;
    }
  }

  for (const [rootId, members] of orderedRoots) {
    if (members.length === 1) {
      const n = members[0];
      if (LIVE_STATES.has(statusStateOf(n.node.status))) loneLiveNodes.push(n);
      else loneDone.push(n);
      continue;
    }
    let liveCount = 0;
    let handCount = 0;
    let bMinY = Infinity;
    let bMaxY = -Infinity;
    for (const m of members) {
      const st = statusStateOf(m.node.status);
      if (LIVE_STATES.has(st)) liveCount++;
      if (st === "hand") handCount++;
      if (m.y < bMinY) bMinY = m.y;
      if (m.y > bMaxY) bMaxY = m.y;
    }
    let side = resolvedSides.get(rootId);
    if (side === undefined) {
      side = leftWeight <= rightWeight ? -1 : 1;
      const mass = liveCount > 0 ? 1 + members.length : 0.3;
      if (side < 0) leftWeight += mass;
      else rightWeight += mass;
    }
    rawBranches.push({
      rootId,
      members,
      liveCount,
      handCount,
      side,
      yMin: bMinY,
      yMax: bMaxY,
      spanY: Math.max(0, bMaxY - bMinY),
    });
  }

  // 2. Continuous Furnas DOI (1986) × structural mass — zero hardcoded branch/task count caps!
  const maxActiveLog = Math.max(1, ...rawBranches.map((b) => Math.log2(1 + b.liveCount + 2.5 * b.handCount)));
  const maxSizeLog = Math.max(1, ...rawBranches.map((b) => Math.log2(1 + b.members.length)));

  const branches: CanopyBranch[] = rawBranches.map((b) => {
    const activeScore = b.liveCount + 2.5 * b.handCount;
    const isLive = activeScore > 0;
    const isMajor = b.members.length >= 5 || b.handCount > 0;
    const sizeNorm = Math.log2(1 + b.members.length) / maxSizeLog;
    const actNorm = Math.log2(1 + activeScore) / maxActiveLog;
    const doi = isLive
      ? clamp(0.22 + 0.44 * actNorm + 0.34 * sizeNorm, 0.22, 1.0)
      : clamp(0.08 + 0.16 * sizeNorm, 0.08, 0.24);
    const rootNode = layout.byId.get(b.rootId);
    let clean = rootNode ? extractScopeTag(rootNode.node.title).clean || rootNode.node.title : b.rootId;
    if (clean.length > 26) clean = clean.slice(0, 25) + "…";
    return {
      ...b,
      doi,
      isLive,
      isMajor,
      lane: 0,
      laneTargetWorld: 0,
      anchorNodeId: b.rootId,
      label: `${clean}  ${b.liveCount}/${b.members.length}`,
    };
  });

  // 3. Adaptive Density-Driven Opening Width (Operator 2026-12-29 Directive):
  //    Scales smoothly & continuously with real branch mass, edge count, AND unfinished lone task mass.
  //    Dense projects (HARNESS, CUT, cut-player-mcp) open generously (up to ~76-78% of frame width),
  //    while small projects (THALAMUS-BETA) open gently with minimal neighbor disturbance.
  const baseLeftHalf = Math.max(8 * wxPerPx, baseTrunkX - reg.x0);
  const baseRightHalf = Math.max(8 * wxPerPx, reg.x1 - baseTrunkX);

  const loneLiveLeftEst = Math.ceil(loneLiveNodes.length / 2);
  const loneLiveRightEst = Math.floor(loneLiveNodes.length / 2);

  const wantSideWorld = (side: -1 | 1, baseHalfW: number): number => {
    const sideBr = branches.filter((b) => b.side === side);
    const loneEst = side < 0 ? loneLiveLeftEst : loneLiveRightEst;
    if (sideBr.length === 0 && loneEst === 0) {
      return baseHalfW + 18 * wxPerPx;
    }
    let liveMass = 0;
    let doneMass = 0;
    let edgeCount = 0;
    let majorLiveCount = 0;
    for (const b of sideBr) {
      edgeCount += Math.max(0, b.members.length - 1);
      if (b.isLive) {
        liveMass += Math.sqrt(b.members.length) * (0.62 + 0.38 * b.doi);
        if (b.isMajor) majorLiveCount++;
      } else {
        doneMass += Math.sqrt(b.members.length) * 0.28;
      }
    }
    const density = liveMass + doneMass + Math.sqrt(edgeCount) * 0.72 + Math.sqrt(loneEst) * 1.15;
    const baseHalfPx = baseHalfW / wxPerPx;
    // Continuous logarithmic+sqrt curve: gentle on small projects, generously wide on dense projects
    const desiredPx =
      baseHalfPx +
      36 +
      Math.sqrt(density) * 32 +
      density * 1.55 +
      majorLiveCount * 8.5;
    const maxPerSidePx = refW * 0.39;
    return clamp(desiredPx, baseHalfPx + 42, maxPerSidePx) * wxPerPx;
  };

  const wantL = wantSideWorld(-1, baseLeftHalf);
  const wantR = wantSideWorld(1, baseRightHalf);

  // Gather neighbor intervals strictly on left vs right of baseTrunkX
  const leftNeighbors: { lo: number; hi: number }[] = [];
  const rightNeighbors: { lo: number; hi: number }[] = [];
  for (const c of layout.countries) {
    if (c.project === project) continue;
    if (c.trunkX < baseTrunkX) leftNeighbors.push({ lo: c.x0, hi: c.x1 });
    else rightNeighbors.push({ lo: c.x0, hi: c.x1 });
  }

  const leftBuilt = buildSidePieces(-1, baseTrunkX, worldX0, baseLeftHalf, leftNeighbors);
  const rightBuilt = buildSidePieces(1, baseTrunkX, worldX1, baseRightHalf, rightNeighbors);

  // Total corridor room while guaranteeing 100% of left & right neighbors fit cleanly on-screen
  const minRestL = leftBuilt.minRest;
  const minRestR = rightBuilt.minRest;
  const maxCorridorTotal = Math.max(
    baseLeftHalf + baseRightHalf,
    Math.min(worldSpanX - minRestL - minRestR, worldSpanX * 0.78),
  );

  let openLeftHalf = wantL;
  let openRightHalf = wantR;
  if (openLeftHalf + openRightHalf > maxCorridorTotal) {
    const extraAvail = Math.max(0, maxCorridorTotal - (baseLeftHalf + baseRightHalf));
    const extraWantL = Math.max(0, openLeftHalf - baseLeftHalf);
    const extraWantR = Math.max(0, openRightHalf - baseRightHalf);
    const extraWantSum = extraWantL + extraWantR;
    if (extraWantSum > 1e-6) {
      openLeftHalf = baseLeftHalf + extraAvail * (extraWantL / extraWantSum);
      openRightHalf = baseRightHalf + extraAvail * (extraWantR / extraWantSum);
    } else {
      openLeftHalf = baseLeftHalf;
      openRightHalf = baseRightHalf;
    }
  }

  // Keep spine anchored at baseTrunkX whenever both wings already fit; gently glide inward ONLY for edge projects!
  const minTrunkX = worldX0 + minRestL + openLeftHalf;
  const maxTrunkX = worldX1 - minRestR - openRightHalf;
  const openTrunkX =
    minTrunkX <= maxTrunkX ? clamp(baseTrunkX, minTrunkX, maxTrunkX) : (minTrunkX + maxTrunkX) * 0.5;

  // Final safety clamp against exact world borders (guarantees openTrunkX - openLeftHalf >= worldX0 + minRestL, etc.)
  openLeftHalf = Math.min(openLeftHalf, Math.max(baseLeftHalf, openTrunkX - worldX0 - minRestL));
  openRightHalf = Math.min(openRightHalf, Math.max(baseRightHalf, worldX1 - openTrunkX - minRestR));

  const mapLeft = buildSideMapper(-1, baseTrunkX, openTrunkX, worldX0, baseLeftHalf, openLeftHalf, leftBuilt);
  const mapRight = buildSideMapper(1, baseTrunkX, openTrunkX, worldX1, baseRightHalf, openRightHalf, rightBuilt);

  const place1D = (worldX: number, t: number): number => {
    if (t <= 0) return worldX;
    const mapped = worldX < baseTrunkX ? mapLeft(worldX) : worldX > baseTrunkX ? mapRight(worldX) : openTrunkX;
    return mix(worldX, mapped, t);
  };

  // 4. Interval-Graph Lane Allocation per side (with `previous` lane memory for live-reread stability!)
  const branchSideMemory = new Map<string, -1 | 1>();
  const branchLaneMemory = new Map<string, { lane: number; laneTargetWorld: number }>();
  const padYWorld = 18 / pyPerWy;

  for (const side of [-1, 1] as const) {
    const halfW = Math.max(24 * wxPerPx, (side < 0 ? openLeftHalf : openRightHalf) - 16 * wxPerPx);
    const halfWPx = halfW / wxPerPx;

    const majorLive = branches
      .filter((b) => b.side === side && b.isLive && b.isMajor)
      .sort((a, c) => c.doi - a.doi || c.spanY - a.spanY || a.yMax - c.yMax || (a.rootId < c.rootId ? -1 : 1));

    const lanes: [number, number][][] = [];
    const ensureLane = (li: number) => {
      while (lanes.length <= li) lanes.push([]);
    };
    const laneFree = (li: number, iv: [number, number]) =>
      !lanes[li].some(([a, z]) => !(iv[1] < a || iv[0] > z));

    // Pass A: honor previous lane indices first so surviving branches never swap lanes on a live re-read!
    const unplacedMajor: CanopyBranch[] = [];
    for (const b of majorLive) {
      const iv: [number, number] = [b.yMin - padYWorld, b.yMax + padYWorld];
      const prevLane = prev?.branchLaneMemory.get(b.rootId)?.lane;
      if (prevLane !== undefined && prevLane >= 0) {
        ensureLane(prevLane);
        if (laneFree(prevLane, iv)) {
          b.lane = prevLane;
          lanes[prevLane].push(iv);
          continue;
        }
      }
      unplacedMajor.push(b);
    }
    // Pass B: greedy interval packing for new (or colliding) branches
    for (const b of unplacedMajor) {
      const iv: [number, number] = [b.yMin - padYWorld, b.yMax + padYWorld];
      let placed = -1;
      for (let li = 0; li < lanes.length; li++) {
        if (laneFree(li, iv)) {
          placed = li;
          lanes[li].push(iv);
          break;
        }
      }
      if (placed === -1) {
        placed = lanes.length;
        lanes.push([iv]);
      }
      b.lane = placed;
    }

    const laneCount = Math.max(1, lanes.length);
    for (const b of majorLive) {
      const spanYPx = b.spanY * pyPerWy;
      // Botanical aspect-ratio scaling: short 1-day branches stay short; deep active subtrees bloom cleanly
      const naturalMaxPx = 56 + Math.sqrt(spanYPx) * 22 + Math.log2(1 + b.members.length) * 30;
      const laneFrac = laneCount === 1 ? 0.84 : 0.34 + 0.62 * ((laneCount - 1 - b.lane) / (laneCount - 1));
      const targetPx = halfWPx * clamp(0.6 * laneFrac + 0.4 * b.doi, 0.32, 0.96);
      const finalPx = clamp(Math.min(targetPx, naturalMaxPx), Math.min(44, halfWPx), halfWPx);
      b.laneTargetWorld = finalPx * wxPerPx;
    }

    const microLive = branches
      .filter((b) => b.side === side && b.isLive && !b.isMajor)
      .sort((a, c) => a.yMax - c.yMax || (a.rootId < c.rootId ? -1 : 1));
    microLive.forEach((b, idx) => {
      const spanYPx = b.spanY * pyPerWy;
      const naturalMaxPx = 28 + Math.sqrt(spanYPx) * 10 + b.members.length * 4.5;
      const band = 0.16 + (idx % 3) * 0.06;
      const finalPx = clamp(Math.min(halfWPx * band, naturalMaxPx), Math.min(22, halfWPx), Math.min(halfWPx * 0.42, 108));
      b.laneTargetWorld = finalPx * wxPerPx;
    });

    const doneBr = branches
      .filter((b) => b.side === side && !b.isLive)
      .sort((a, c) => c.members.length - a.members.length || (a.rootId < c.rootId ? -1 : 1));
    doneBr.forEach((b, idx) => {
      const spanYPx = b.spanY * pyPerWy;
      const naturalMaxPx = 20 + Math.sqrt(spanYPx) * 8 + Math.log2(1 + b.members.length) * 8;
      const band = 0.09 + (idx % 3) * 0.035;
      const finalPx = clamp(Math.min(halfWPx * band, naturalMaxPx), Math.min(14, halfWPx), Math.min(halfWPx * 0.28, 78));
      b.laneTargetWorld = finalPx * wxPerPx;
    });
  }

  for (const b of branches) {
    branchSideMemory.set(b.rootId, b.side);
    branchLaneMemory.set(b.rootId, { lane: b.lane, laneTargetWorld: b.laneTargetWorld });
  }

  // 5. Honest Real-Tree Unfolding: walk every real `parent -> child` tree top-down into MACE forks!
  const targetX = new Map<string, number>();
  const edges: CanopyEdge[] = [];
  const edgeByKey = new Map<string, CanopyEdge>();

  for (const b of branches) {
    const mSet = new Set(b.members.map((m) => m.id));
    const halfW = Math.max(18 * wxPerPx, (b.side < 0 ? openLeftHalf : openRightHalf) - 10 * wxPerPx);
    const minBound = b.side < 0 ? openTrunkX - halfW : openTrunkX + 12 * wxPerPx;
    const maxBound = b.side < 0 ? openTrunkX - 12 * wxPerPx : openTrunkX + halfW;

    const depthInBranch = new Map<string, number>();
    const subHasLive = new Map<string, boolean>();
    const subHasHand = new Map<string, boolean>();
    const childrenInBranch = new Map<string, LayoutNode[]>();

    const walkDepth = (id: string, d: number): { live: boolean; hand: boolean } => {
      depthInBranch.set(id, d);
      const node = layout.byId.get(id)!;
      const st = statusStateOf(node.node.status);
      let live = LIVE_STATES.has(st);
      let hand = st === "hand";
      const kids = node.childrenIds
        .filter((cid) => mSet.has(cid) && !depthInBranch.has(cid))
        .map((cid) => layout.byId.get(cid)!)
        // Preserve existing maceLayout X order (and chronological tie-break) so unfolding stays 100% coherent!
        .sort((a, c) => (a.x - c.x) * b.side || a.createdMs - c.createdMs || (a.id < c.id ? -1 : 1));
      childrenInBranch.set(id, kids);
      for (const k of kids) {
        const res = walkDepth(k.id, d + 1);
        live = live || res.live;
        hand = hand || res.hand;
      }
      subHasLive.set(id, live);
      subHasHand.set(id, hand);
      return { live, hand };
    };
    walkDepth(b.rootId, 0);

    const maxDepth = Math.max(1, ...depthInBranch.values());
    const rootOut = b.isLive
      ? clamp(b.laneTargetWorld * (maxDepth === 1 ? 0.34 : 0.24), 14 * wxPerPx, 78 * wxPerPx)
      : clamp(b.laneTargetWorld * 0.28, 10 * wxPerPx, 28 * wxPerPx);
    targetX.set(b.rootId, clamp(openTrunkX + b.side * rootOut, minBound, maxBound));

    const radialBudget = Math.max(14 * wxPerPx, b.laneTargetWorld - rootOut);
    const stepPerDepth = radialBudget / Math.max(1, Math.min(maxDepth, 4));

    const queue = [b.rootId];
    while (queue.length) {
      const pid = queue.shift()!;
      const pNode = layout.byId.get(pid)!;
      const px = targetX.get(pid)!;
      const kids = childrenInBranch.get(pid) ?? [];
      if (!kids.length) continue;

      const kCount = kids.length;
      kids.forEach((child, idx) => {
        const childLive = subHasLive.get(child.id) ?? false;
        const childHand = subHasHand.get(child.id) ?? false;
        const dyPx = Math.abs(pNode.y - child.y) * pyPerWy;

        const massBoost = 0.65 + 0.35 * Math.min(1, Math.log2(1 + child.subtreeSize) / 4);
        const liveFactor = b.isLive ? (childLive ? 1.0 : 0.56) : 0.62;
        const climbFactor = clamp(0.45 + Math.sqrt(dyPx) * 0.08, 0.45, 1.15);

        let fanShift = 0;
        if (kCount > 1) {
          const frac = idx / (kCount - 1);
          const spread = Math.min(radialBudget * 0.68, (14 + Math.sqrt(kCount) * 24) * wxPerPx);
          fanShift = (frac - 0.32) * spread * liveFactor;
        }

        const outwardStep = stepPerDepth * massBoost * liveFactor * climbFactor;
        const rawX = px + b.side * (outwardStep + fanShift);
        const cx = clamp(rawX, minBound, maxBound);
        targetX.set(child.id, cx);

        const edgeObj: CanopyEdge = {
          parentId: pid,
          childId: child.id,
          branchRootId: b.rootId,
          childSubtreeSize: child.subtreeSize,
          isLiveBranch: b.isLive,
          isLiveEdge: childLive,
          hasHand: childHand,
          doi: b.doi,
        };
        edges.push(edgeObj);
        edgeByKey.set(`${pid}|${child.id}`, edgeObj);
        queue.push(child.id);
      });
    }

    // Outermost living node anchors calm landmark label inside corridor
    const anchor =
      b.members
        .filter((m) => LIVE_STATES.has(statusStateOf(m.node.status)))
        .sort((a, c) => Math.abs((targetX.get(c.id) ?? openTrunkX) - openTrunkX) - Math.abs((targetX.get(a.id) ?? openTrunkX) - openTrunkX))[0] ??
      layout.byId.get(b.rootId)!;
    b.anchorNodeId = anchor.id;
  }

  // 6. Graceful Unfinished Lone-Task Layout (handles lone-task-heavy projects like CUT cleanly!)
  //    Fans unfinished lone tasks into a tidy inner halo right beside the spine with adaptive band spacing
  //    so even 200+ lone tasks on busy days stay clean and readable without colliding with outer branches.
  const loneLive: { node: LayoutNode; side: -1 | 1 }[] = [];
  const loneBandWorld = 7 / pyPerWy;
  const bandTotals = new Map<number, number>();
  loneLiveNodes.sort((a, b) => a.createdMs - b.createdMs || (a.id < b.id ? -1 : 1));
  for (const n of loneLiveNodes) {
    const band = Math.round(n.y / loneBandWorld);
    bandTotals.set(band, (bandTotals.get(band) ?? 0) + 1);
  }
  const loneBands = new Map<string, number>();
  for (const n of loneLiveNodes) {
    const band = Math.round(n.y / loneBandWorld);
    const lCnt = loneBands.get(`-1|${band}`) ?? 0;
    const rCnt = loneBands.get(`1|${band}`) ?? 0;
    const side: -1 | 1 = lCnt <= rCnt ? -1 : 1;
    const idx = side < 0 ? lCnt : rCnt;
    loneBands.set(`${side}|${band}`, idx + 1);
    const sideHalfW = Math.max(16 * wxPerPx, (side < 0 ? openLeftHalf : openRightHalf) - 10 * wxPerPx);
    // Keep lone-task halo compact when branches exist, wider when project is predominantly lone tasks (CUT)
    const loneShare = branches.length === 0 ? 0.88 : loneLiveNodes.length > mine.length * 0.35 ? 0.65 : 0.44;
    const maxLoneReach = Math.max(24 * wxPerPx, sideHalfW * loneShare);
    const bandHalfCount = Math.max(1, Math.ceil((bandTotals.get(band) ?? 1) / 2));
    const stepPx = clamp((maxLoneReach / wxPerPx - 12) / Math.max(1, bandHalfCount), 4.5, 8.8);
    const off = Math.min(maxLoneReach, (12 + idx * stepPx) * wxPerPx);
    loneLive.push({ node: n, side });
    targetX.set(n.id, openTrunkX + side * off);
  }

  // Finished lone tasks fold cleanly into the spine (encoded by disciplined ±2..9px Tufte density ticks!)
  for (const n of loneDone) targetX.set(n.id, openTrunkX);

  // 7. Soft 1D X-only anti-overlap relaxation for LIVE tasks inside the opened corridor (Y NEVER changes!)
  const liveMine = mine.filter((n) => LIVE_STATES.has(statusStateOf(n.node.status)));
  const minX = openTrunkX - openLeftHalf + 8 * wxPerPx;
  const maxX = openTrunkX + openRightHalf - 8 * wxPerPx;
  const nearYWorld = 6.5 / pyPerWy;
  const minDxWorld = 7.2 * wxPerPx;
  const spineGapWorld = 9 * wxPerPx;

  for (let pass = 0; pass < 3; pass++) {
    liveMine.sort((a, b) => a.y - b.y || (targetX.get(a.id)! - targetX.get(b.id)!));
    for (let i = 0; i < liveMine.length; i++) {
      const a = liveMine[i];
      for (let j = i + 1; j < liveMine.length; j++) {
        const b = liveMine[j];
        if (b.y - a.y > nearYWorld) break;
        const xa = targetX.get(a.id)!;
        const xb = targetX.get(b.id)!;
        const dx = xb - xa;
        if (Math.abs(dx) < minDxWorld) {
          const push = (minDxWorld - Math.abs(dx)) * 0.52;
          const dir = dx >= 0 ? 1 : -1;
          const sa = xa < openTrunkX ? -1 : 1;
          const sb = xb < openTrunkX ? -1 : 1;
          const na = clamp(
            xa - dir * push,
            sa < 0 ? minX : openTrunkX + spineGapWorld,
            sa < 0 ? openTrunkX - spineGapWorld : maxX,
          );
          const nb = clamp(
            xb + dir * push,
            sb < 0 ? minX : openTrunkX + spineGapWorld,
            sb < 0 ? openTrunkX - spineGapWorld : maxX,
          );
          targetX.set(a.id, na);
          targetX.set(b.id, nb);
        }
      }
    }
  }

  // 8. Disciplined Concept 2 Spine Density Ticks (±2..9 px Tufte rug plot on spine)
  const tickBucketWorld = 3.5 / pyPerWy;
  const tickCounts = new Map<number, number>();
  for (const n of loneDone) {
    const bucket = Math.round(n.y / tickBucketWorld) * tickBucketWorld;
    tickCounts.set(bucket, (tickCounts.get(bucket) ?? 0) + 1);
  }
  const spineTicks: CanopyLoneTick[] = [...tickCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([y, count]) => ({
      y,
      count,
      halfLenPx: clamp(2 + Math.sqrt(count) * 1.45, 2, 9),
    }));

  // 9. Quiet Cross-Project Order Links (`depends_on` / `next_after` / `blocks`)
  const crossOrderEdges: CanopyCrossEdge[] = [];
  for (const e of layout.edges) {
    if (!CROSS_ORDER_PREDICATES.has(e.predicate)) continue;
    const src = layout.byId.get(e.source_id);
    const tgt = layout.byId.get(e.target_id);
    if (!src || !tgt || src.groupKey === tgt.groupKey) continue;
    if (src.groupKey === project) {
      crossOrderEdges.push({ edge: e, localId: src.id, remoteId: tgt.id, localIsSource: true });
    } else if (tgt.groupKey === project) {
      crossOrderEdges.push({ edge: e, localId: tgt.id, remoteId: src.id, localIsSource: false });
    }
  }

  const branchByRoot = new Map(branches.map((b) => [b.rootId, b]));
  const loneDoneSet = new Set(loneDone.map((n) => n.id));
  const loneLiveSet = new Set(loneLive.map((item) => item.node.id));

  const spineXAt = (t: number): number => (t <= 0 ? baseTrunkX : mix(baseTrunkX, openTrunkX, t));
  const trunkWorldXAt = (proj: string, origTrunkX: number, t: number): number =>
    t <= 0 ? origTrunkX : proj === project ? spineXAt(t) : place1D(origTrunkX, t);
  const nodeWorldXAt = (node: LayoutNode, t: number): number => {
    if (t <= 0) return node.x;
    if (node.groupKey === project) {
      const tx = targetX.get(node.id);
      return tx === undefined ? node.x : mix(node.x, tx, t);
    }
    // Keep every neighbor node strictly on its own project's side of the opened corridor so a
    // cross-project-pulled neighbor epic never stretches a horizontal line across the opened canopy.
    const cReg = layout.countryByProject.get(node.groupKey);
    if (cReg) {
      if (cReg.trunkX > baseTrunkX) {
        const clamped = Math.max(baseTrunkX + baseRightHalf, node.x);
        return mix(node.x, mapRight(clamped), t);
      }
      if (cReg.trunkX < baseTrunkX) {
        const clamped = Math.min(baseTrunkX - baseLeftHalf, node.x);
        return mix(node.x, mapLeft(clamped), t);
      }
    }
    return place1D(node.x, t);
  };
  const corridorAt = (t: number): [number, number] => {
    const sx = spineXAt(t);
    return [sx - mix(baseLeftHalf, openLeftHalf, t), sx + mix(baseRightHalf, openRightHalf, t)];
  };

  return {
    project,
    baseTrunkX,
    openTrunkX,
    worldX0,
    worldX1,
    yMin,
    yMax,
    baseLeftHalf,
    baseRightHalf,
    openLeftHalf,
    openRightHalf,
    corridorWidthFrac: (openLeftHalf + openRightHalf) / worldSpanX,
    branches,
    branchByRoot,
    edges,
    edgeByKey,
    loneLive,
    loneDone,
    loneDoneSet,
    loneLiveSet,
    spineTicks,
    crossOrderEdges,
    targetX,
    place1D,
    spineXAt,
    trunkWorldXAt,
    nodeWorldXAt,
    corridorAt,
    branchSideMemory,
    branchLaneMemory,
  };
}
