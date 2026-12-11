/**
 * Hybrid Sugiyama-X + Continuous Y=Time + Google Maps Semantic Zoom layout engine.
 *
 * - Y = pure continuous time (optionally gap-folded, invertible Up / Down).
 * - X = organic Country territories + Sugiyama barycenter-ordered sibling fans.
 * - Never collapses into a closed circular network ball; always an open-ended vertical DAG.
 * - Pure TypeScript, zero DOM dependencies, 100% Vitest-testable.
 */
import type { Edge, TaskNode } from "../types";
import { buildTimeScale, parseTaskTime, type TimeDirection, type TimeScale } from "./time";

export type ZoomTier = "countries" | "cities" | "streets";

export type LayoutNode = {
  id: string;
  node: TaskNode;
  project: string;
  parentId: string | null;
  childrenIds: string[];
  depth: number;
  subtreeSize: number; // 1 + total descendants
  createdMs: number;
  endMs: number | null;
  x: number; // world X
  y: number; // world Y (= timeScale.timeToY(createdMs))
  endY: number | null; // world Y of completed_at / closed_at
  ringRadius: number; // MACE concentric mass ring radius (world px)
  isHub: boolean; // subtreeSize >= 2
  isMajor: boolean; // subtreeSize >= 5 || has_pin || priority === 1 || active/alert
  edgeCount: number;
  rootId: string;
};

export type CountryRegion = {
  project: string;
  x0: number;
  x1: number;
  cx: number;
  yMin: number;
  yMax: number;
  trunkBaseY: number;
  count: number;
  doneCount: number;
  activeCount: number;
  alertCount: number;
  rootIds: string[];
  epicIds: string[];
};

export type MaceLayout = {
  nodes: LayoutNode[];
  byId: Map<string, LayoutNode>;
  edges: Edge[];
  edgesByNode: Map<string, Edge[]>;
  countries: CountryRegion[];
  countryByProject: Map<string, CountryRegion>;
  timeScale: TimeScale;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
};

export type LineageHighlight = {
  focusId: string;
  ancestors: Set<string>;
  descendants: Set<string>;
  edgeNeighbors: Set<string>;
  relatedEdges: Edge[];
  allHighlighted: Set<string>;
};

export function tierOf(zoom: number): ZoomTier {
  if (zoom < 0.48) return "countries";
  if (zoom < 1.15) return "cities";
  return "streets";
}

export function tierLabel(tier: ZoomTier): string {
  switch (tier) {
    case "countries":
      return "Страны · Проекты";
    case "cities":
      return "Города · Эпики";
    case "streets":
      return "Улицы · Задачи";
  }
}

const ACTIVE_STATUSES = new Set(["claimed", "in_progress", "running"]);
const ALERT_STATUSES = new Set(["needs_fix", "blocked", "failed"]);
const DONE_STATUSES = new Set(["done_main", "done", "verified", "done_worktree"]);

function normProject(p: string | null | undefined): string {
  const s = (p ?? "").trim();
  return s || "(none)";
}

/**
 * Compute full MACE x Y=Time layout for all given tasks and edges.
 */
export function buildMaceLayout(
  rawNodes: TaskNode[],
  rawEdges: Edge[],
  opts: {
    direction: TimeDirection;
    foldGaps: boolean;
    basePxPerDay?: number;
  },
): MaceLayout {
  const idSet = new Set(rawNodes.map((n) => n.id));

  // 1. Parse timestamps with resilient fallback (ISO, float epoch, tb_<epoch>)
  const parsedMs = new Map<string, number>();
  const validTs: number[] = [];
  for (const n of rawNodes) {
    const t = parseTaskTime(n.created_at, n.id);
    if (t !== null) {
      parsedMs.set(n.id, t);
      validTs.push(t);
    }
  }
  validTs.sort((a, b) => a - b);
  const fallbackMs = validTs.length ? validTs[0] : Date.now();
  for (const n of rawNodes) {
    if (!parsedMs.has(n.id)) parsedMs.set(n.id, fallbackMs);
  }

  const timeScale = buildTimeScale(validTs, {
    foldGaps: opts.foldGaps,
    direction: opts.direction,
    basePxPerDay: opts.basePxPerDay ?? 36,
  });

  // 2. Build forest (cycle-safe parent -> children)
  const parentOf = new Map<string, string | null>();
  const childrenOf = new Map<string, string[]>();
  const nodeById = new Map<string, TaskNode>();

  for (const n of rawNodes) {
    nodeById.set(n.id, n);
    childrenOf.set(n.id, []);
  }

  for (const n of rawNodes) {
    const p = n.parent_id && n.parent_id !== n.id && idSet.has(n.parent_id) ? n.parent_id : null;
    parentOf.set(n.id, p);
  }

  // Break any accidental cycles in parent_id
  for (const n of rawNodes) {
    const seen = new Set<string>([n.id]);
    let cur = parentOf.get(n.id) ?? null;
    while (cur) {
      if (seen.has(cur)) {
        parentOf.set(n.id, null);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }

  for (const n of rawNodes) {
    const p = parentOf.get(n.id);
    if (p) childrenOf.get(p)!.push(n.id);
  }

  // Filter edges to live endpoints & index by node
  const edges = rawEdges.filter((e) => idSet.has(e.source_id) && idSet.has(e.target_id) && e.source_id !== e.target_id);
  const edgesByNode = new Map<string, Edge[]>();
  for (const e of edges) {
    if (!edgesByNode.has(e.source_id)) edgesByNode.set(e.source_id, []);
    if (!edgesByNode.has(e.target_id)) edgesByNode.set(e.target_id, []);
    edgesByNode.get(e.source_id)!.push(e);
    edgesByNode.get(e.target_id)!.push(e);
  }

  // 3. Compute subtree sizes, depths, rootIds
  const subtreeSize = new Map<string, number>();
  const depthMap = new Map<string, number>();
  const rootOf = new Map<string, string>();

  const calcSize = (id: string): number => {
    const cached = subtreeSize.get(id);
    if (cached !== undefined) return cached;
    let sum = 1;
    for (const c of childrenOf.get(id) ?? []) sum += calcSize(c);
    subtreeSize.set(id, sum);
    return sum;
  };
  for (const n of rawNodes) calcSize(n.id);

  const assignDepth = (id: string, depth: number, rootId: string) => {
    depthMap.set(id, depth);
    rootOf.set(id, rootId);
    for (const c of childrenOf.get(id) ?? []) assignDepth(c, depth + 1, rootId);
  };
  const roots: string[] = [];
  for (const n of rawNodes) {
    if (!parentOf.get(n.id)) {
      roots.push(n.id);
      assignDepth(n.id, 0, n.id);
    }
  }

  // 4. Group roots by Country (project_id) & order Countries so major/connected ones sit centrally
  const rootsByProject = new Map<string, string[]>();
  const projectCounts = new Map<string, number>();
  for (const n of rawNodes) {
    const proj = normProject(n.project_id);
    projectCounts.set(proj, (projectCounts.get(proj) ?? 0) + 1);
  }
  for (const rid of roots) {
    const proj = normProject(nodeById.get(rid)!.project_id);
    if (!rootsByProject.has(proj)) rootsByProject.set(proj, []);
    rootsByProject.get(proj)!.push(rid);
  }

  // Place largest projects toward the center (balanced Sugiyama-like canopy symmetry)
  const sortedProjs = [...rootsByProject.keys()].sort(
    (a, b) => (projectCounts.get(b) ?? 0) - (projectCounts.get(a) ?? 0) || a.localeCompare(b),
  );
  const balancedProjs: string[] = [];
  sortedProjs.forEach((p, idx) => {
    if (idx % 2 === 0) balancedProjs.push(p);
    else balancedProjs.unshift(p);
  });

  // Assign preliminary project rank for cross-project edge barycenter hints
  const projRank = new Map<string, number>();
  balancedProjs.forEach((p, i) => projRank.set(p, i));

  // 5. Tidy sibling width calculation per tree node (capped so mega-trees stay graceful MACE fans)
  const LEAF_STEP = 26;
  const widthMap = new Map<string, number>();
  const calcWidth = (id: string): number => {
    const kids = childrenOf.get(id) ?? [];
    if (kids.length === 0) {
      widthMap.set(id, LEAF_STEP);
      return LEAF_STEP;
    }
    let total = 0;
    for (const c of kids) total += calcWidth(c);
    // Gentle logarithmic compression for very wide fans (> 6 leaves) like MACE bundles
    const capped = total > LEAF_STEP * 6 ? LEAF_STEP * (6 + Math.log2(total / (LEAF_STEP * 6)) * 2.6) : total;
    widthMap.set(id, Math.max(LEAF_STEP * 1.35, capped));
    return widthMap.get(id)!;
  };
  for (const rid of roots) calcWidth(rid);

  // 6. Assign world X per Country, then per Root tree (Sugiyama barycenter sibling ordering), then standalone tasks
  const xMap = new Map<string, number>();
  const COUNTRY_GAP = 96;
  const EPIC_GAP = 22;
  let xCursor = 100;

  const countryRegions: CountryRegion[] = [];
  const countryByProject = new Map<string, CountryRegion>();

  const edgeBarycenterRank = (id: string, fallbackRank: number): number => {
    const incident = edgesByNode.get(id);
    if (!incident || incident.length === 0) return fallbackRank;
    let sum = 0;
    let cnt = 0;
    for (const e of incident) {
      const other = e.source_id === id ? e.target_id : e.source_id;
      const op = normProject(nodeById.get(other)?.project_id);
      const r = projRank.get(op);
      if (r !== undefined) {
        sum += r;
        cnt++;
      }
    }
    return cnt > 0 ? sum / cnt : fallbackRank;
  };

  // Recursive sibling X assignment: children fan symmetrically around parent X,
  // ordered by Sugiyama edge barycenter then creation time.
  const placeSubtreeX = (id: string, centerX: number, availWidth: number, myProjRank: number) => {
    xMap.set(id, centerX);
    const kids = (childrenOf.get(id) ?? []).slice();
    if (kids.length === 0) return;

    kids.sort((a, b) => {
      const ba = edgeBarycenterRank(a, myProjRank);
      const bb = edgeBarycenterRank(b, myProjRank);
      if (Math.abs(ba - bb) > 0.05) return ba - bb;
      return (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0) || a.localeCompare(b);
    });

    const rawTotal = kids.reduce((acc, k) => acc + (widthMap.get(k) ?? LEAF_STEP), 0);
    const span = Math.max(availWidth, Math.min(rawTotal, LEAF_STEP * 14));
    const scale = rawTotal > 0 ? span / rawTotal : 1;

    let left = centerX - span / 2;
    for (const k of kids) {
      const kw = (widthMap.get(k) ?? LEAF_STEP) * scale;
      placeSubtreeX(k, left + kw / 2, kw * 0.92, myProjRank);
      left += kw;
    }
  };

  const PHI = 0.618033988749895;

  for (const proj of balancedProjs) {
    const pRoots = rootsByProject.get(proj) ?? [];
    const myRank = projRank.get(proj) ?? 0;

    // Separate branching epics (subtreeSize >= 2) from standalone tasks
    const epics = pRoots
      .filter((rid) => (subtreeSize.get(rid) ?? 1) >= 2)
      .sort((a, b) => {
        const ba = edgeBarycenterRank(a, myRank);
        const bb = edgeBarycenterRank(b, myRank);
        if (Math.abs(ba - bb) > 0.15) return ba - bb;
        return (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0);
      });
    const singles = pRoots
      .filter((rid) => (subtreeSize.get(rid) ?? 1) === 1)
      .sort((a, b) => (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0));

    const countryStartX = xCursor;
    let innerX = countryStartX;

    // Place branching epic trees side-by-side along X
    for (const rid of epics) {
      const w = Math.max(72, widthMap.get(rid) ?? 72);
      placeSubtreeX(rid, innerX + w / 2, w, myRank);
      innerX += w + EPIC_GAP;
    }

    // Ensure standalone-only or dense countries have generous organic horizontal breathing room
    const minCountryWidth = Math.max(150, Math.min(360, Math.sqrt(singles.length) * 44));
    if (innerX - countryStartX < minCountryWidth) {
      innerX = countryStartX + minCountryWidth;
    }

    const countryWidth = innerX - countryStartX;
    const countryCenterX = countryStartX + countryWidth / 2;

    // Distribute standalone tasks organically across the Country's X span using golden-ratio
    // quasi-random spreading so same-hour bursts fan cleanly horizontally without colliding!
    const padX = Math.min(36, countryWidth * 0.12);
    const usableW = Math.max(40, countryWidth - padX * 2);
    singles.forEach((sid, idx) => {
      // Quasi-random low-discrepancy position in [0, 1]
      const frac = (idx * PHI + 0.23) % 1;
      // Pull slightly toward center for a natural botanical canopy bell distribution
      const bell = 0.5 + (frac - 0.5) * 0.92;
      xMap.set(sid, countryStartX + padX + bell * usableW);
    });

    const region: CountryRegion = {
      project: proj,
      x0: countryStartX,
      x1: innerX,
      cx: countryCenterX,
      yMin: Infinity,
      yMax: -Infinity,
      trunkBaseY: opts.direction === "up" ? timeScale.worldHeight + 48 : -48,
      count: 0,
      doneCount: 0,
      activeCount: 0,
      alertCount: 0,
      rootIds: pRoots,
      epicIds: epics,
    };
    countryRegions.push(region);
    countryByProject.set(proj, region);
    xCursor = innerX + COUNTRY_GAP;
  }

  // 7. Assemble LayoutNode records & compute bounds
  const layoutNodes: LayoutNode[] = [];
  const byId = new Map<string, LayoutNode>();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of rawNodes) {
    const createdMs = parsedMs.get(n.id) ?? fallbackMs;
    const endParsed = parseTaskTime(n.closed_at || n.completed_at, undefined);
    const endMs = endParsed && endParsed > createdMs ? endParsed : null;
    const y = timeScale.timeToY(createdMs);
    const endY = endMs !== null ? timeScale.timeToY(endMs) : null;
    const x = xMap.get(n.id) ?? 0;
    const size = subtreeSize.get(n.id) ?? 1;
    const proj = normProject(n.project_id);
    const isHub = size >= 2;
    const isMajor =
      size >= 5 ||
      Boolean(n.has_pin) ||
      n.priority === 1 ||
      ACTIVE_STATUSES.has(n.status) ||
      ALERT_STATUSES.has(n.status);

    const ringRadius = isHub
      ? Math.min(44, 7 + Math.sqrt(size) * 4.2)
      : n.has_pin
        ? 9
        : n.priority === 1
          ? 6.5
          : 3.6;

    const ln: LayoutNode = {
      id: n.id,
      node: n,
      project: proj,
      parentId: parentOf.get(n.id) ?? null,
      childrenIds: childrenOf.get(n.id) ?? [],
      depth: depthMap.get(n.id) ?? 0,
      subtreeSize: size,
      createdMs,
      endMs,
      x,
      y,
      endY,
      ringRadius,
      isHub,
      isMajor,
      edgeCount: edgesByNode.get(n.id)?.length ?? 0,
      rootId: rootOf.get(n.id) ?? n.id,
    };

    layoutNodes.push(ln);
    byId.set(n.id, ln);

    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    const reg = countryByProject.get(proj);
    if (reg) {
      reg.count++;
      if (DONE_STATUSES.has(n.status)) reg.doneCount++;
      if (ACTIVE_STATUSES.has(n.status)) reg.activeCount++;
      if (ALERT_STATUSES.has(n.status)) reg.alertCount++;
      if (y < reg.yMin) reg.yMin = y;
      if (y > reg.yMax) reg.yMax = y;
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 800;
    minY = 0;
    maxY = 600;
  }

  return {
    nodes: layoutNodes,
    byId,
    edges,
    edgesByNode,
    countries: countryRegions,
    countryByProject,
    timeScale,
    bounds: { minX: minX - 80, maxX: maxX + 80, minY: minY - 80, maxY: maxY + 80 },
  };
}

/**
 * Compute full lineage (ancestors + descendants + named task_edges) for X-ray focus.
 */
export function computeLineage(layout: MaceLayout, focusId: string): LineageHighlight {
  const ancestors = new Set<string>();
  const descendants = new Set<string>();
  const edgeNeighbors = new Set<string>();
  const relatedEdges: Edge[] = [];
  const allHighlighted = new Set<string>([focusId]);

  let cur = layout.byId.get(focusId)?.parentId ?? null;
  while (cur && !ancestors.has(cur)) {
    ancestors.add(cur);
    allHighlighted.add(cur);
    cur = layout.byId.get(cur)?.parentId ?? null;
  }

  const stack = [...(layout.byId.get(focusId)?.childrenIds ?? [])];
  while (stack.length) {
    const cid = stack.pop()!;
    if (descendants.has(cid)) continue;
    descendants.add(cid);
    allHighlighted.add(cid);
    const child = layout.byId.get(cid);
    if (child) {
      for (const gc of child.childrenIds) stack.push(gc);
    }
  }

  for (const e of layout.edgesByNode.get(focusId) ?? []) {
    relatedEdges.push(e);
    const other = e.source_id === focusId ? e.target_id : e.source_id;
    edgeNeighbors.add(other);
    allHighlighted.add(other);
  }

  return { focusId, ancestors, descendants, edgeNeighbors, relatedEdges, allHighlighted };
}
