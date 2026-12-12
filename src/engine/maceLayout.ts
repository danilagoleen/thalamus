/**
 * Hybrid 2-Pass Weighted Sugiyama-X + Continuous Y=Time + Google Maps Semantic Zoom engine.
 *
 * v0.3a Map Grammar:
 * - Y = pure continuous time (optionally gap-folded OR Focus Gap-Folded around a lineage, invertible ↑ / ↓).
 * - X = affinity-ordered Country territories + 2-pass weighted barycenter placement
 *   (pulls cross-project peers, siblings, and edge-linked standalones close along X).
 * - Real per-project Origin Roots at each project's earliest task (or Recon 0) — never a fake shared bottom bar.
 * - Node hub ring radius strictly reflects direct children count (`directChildrenCount`).
 * - Pure TypeScript, zero DOM dependencies, 100% Vitest-testable.
 */
import type { Edge, TaskNode } from "../types";
import { buildTimeScale, parseTaskTime, type TimeDirection, type TimeScale } from "./time";

export type ZoomTier = "countries" | "cities" | "streets";

export type GroupMode = "project" | "role" | "pins";

export type SelectedEdge =
  | { kind: "parent"; parentId: string; childId: string }
  | { kind: "edge"; edge: Edge };

export type LayoutNode = {
  id: string;
  node: TaskNode;
  project: string;
  groupKey: string; // territory key under active groupBy ("project" | "role" | "pins")
  parentId: string | null;
  childrenIds: string[];
  directChildrenCount: number;
  depth: number;
  subtreeSize: number; // 1 + total descendants
  createdMs: number;
  endMs: number | null;
  capsuleRevealMs: number | null;
  capsuleRevealY: number | null;
  capsuleIsFuture: boolean;
  isActiveAgent: boolean;
  x: number; // world X
  y: number; // world Y (= timeScale.timeToY(createdMs))
  endY: number | null; // world Y of completed_at / closed_at
  ringRadius: number; // strictly reflects directChildrenCount (0 for leaves)
  isHub: boolean; // directChildrenCount > 0
  isMajor: boolean; // directChildrenCount >= 3 || subtreeSize >= 5 || has_pin || priority <= 1 || active/alert
  edgeCount: number;
  rootId: string;
};

export type CountryRegion = {
  project: string; // territory label (project_id in "project" mode, role in "role"/"pins" mode)
  x0: number;
  x1: number;
  cx: number;
  yMin: number;
  yMax: number;
  originTaskId: string | null; // Recon 0 if present, else earliest task of territory
  originMs: number;
  originY: number;
  latestMs: number;
  latestY: number;
  count: number;
  doneCount: number;
  activeCount: number;
  alertCount: number;
  rootIds: string[];
  epicIds: string[];
};

export type BranchSummary = {
  rootId: string;
  title: string;
  cleanTitle: string;
  project: string;
  groupKey: string;
  scopeTag: string;
  dominantDomain: string;
  dominantPhase: string;
  subtreeSize: number;
  directChildrenCount: number;
  doneCount: number;
  activeCount: number;
  alertCount: number;
  minMs: number;
  maxMs: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  memberIds: string[];
};

export type FacetCount = { name: string; count: number };

export type MaceLayout = {
  groupBy: GroupMode;
  nodes: LayoutNode[];
  byId: Map<string, LayoutNode>;
  edges: Edge[];
  edgesByNode: Map<string, Edge[]>;
  countries: CountryRegion[];
  countryByProject: Map<string, CountryRegion>;
  branches: BranchSummary[];
  branchByRoot: Map<string, BranchSummary>;
  domains: FacetCount[];
  phases: FacetCount[];
  branchingNodeCount: number;
  isolatedSingleCount: number;
  capsuleNodes: LayoutNode[];
  futureCapsuleCount: number;
  activeAgents: LayoutNode[];
  timeScale: TimeScale;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
};

export type LineageHighlight = {
  focusId: string;
  focusIds: Set<string>;
  selectedEdge: SelectedEdge | null;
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
      return "Countries";
    case "cities":
      return "Cities";
    case "streets":
      return "Streets";
  }
}

export function edgeWeight(predicate: string): number {
  switch (predicate) {
    case "depends_on":
    case "next_after":
    case "regression_of":
    case "supersedes":
      return 6;
    case "duplicate_of":
      return 5;
    case "related_to":
      return 2;
    default:
      return 3;
  }
}

const PARENT_WEIGHT = 10;
const ACTIVE_STATUSES = new Set(["claimed", "in_progress", "running"]);
const ALERT_STATUSES = new Set(["needs_fix", "blocked", "failed"]);
const DONE_STATUSES = new Set(["done_main", "done", "verified", "done_worktree"]);
const RECON0_RE = /\b(recon\s*0|recon0|рекон\s*0)\b/i;
const TITLE_TAG_RE = /^\s*\[([^\]]{1,24})\]\s*(.*)$/;

export function extractScopeTag(title: string): { tag: string | null; clean: string } {
  const m = TITLE_TAG_RE.exec(title);
  if (!m) return { tag: null, clean: title.trim() };
  const rawTag = m[1].trim().replace(/\s+/g, " ");
  const clean = (m[2] ?? "").trim() || title.trim();
  return { tag: rawTag ? rawTag.toUpperCase().slice(0, 18) : null, clean };
}

function normFacet(val: string | null | undefined, fallback = "(none)"): string {
  const s = (val ?? "").trim().toLowerCase();
  return s || fallback;
}

function topKey(counts: Map<string, number>, fallback: string): string {
  let best = fallback;
  let bestN = -1;
  for (const [k, n] of counts.entries()) {
    if (k === "(none)" && best !== "(none)" && bestN > 0) continue;
    if (n > bestN || (n === bestN && k < best)) {
      best = k;
      bestN = n;
    }
  }
  return best;
}

function normProject(p: string | null | undefined): string {
  const s = (p ?? "").trim();
  return s || "(none)";
}

function normRole(n: TaskNode): string {
  const a = (n.assigned_to ?? "").trim();
  if (a && a.toLowerCase() !== "unknown") return a;
  const c = (n.created_by ?? "").trim();
  if (c && c.toLowerCase() !== "unknown") return c;
  return "(unassigned)";
}

function groupKeyOf(n: TaskNode, groupBy: GroupMode): string {
  if (groupBy === "role" || groupBy === "pins") return normRole(n);
  return normProject(n.project_id);
}

/**
 * Pure helper to gather all timestamps belonging to the connected lineage (ancestors + descendants +
 * incident task_edges) of one or more focus task IDs. Used to drive Focus Gap-Fold before layout.
 */
export function collectLineageTimestamps(
  rawNodes: TaskNode[],
  rawEdges: Edge[],
  focusIds: string[],
): number[] {
  if (focusIds.length === 0) return [];
  const byId = new Map<string, TaskNode>();
  const childrenOf = new Map<string, string[]>();
  const idSet = new Set<string>();
  for (const n of rawNodes) {
    byId.set(n.id, n);
    idSet.add(n.id);
    childrenOf.set(n.id, []);
  }
  for (const n of rawNodes) {
    if (n.parent_id && n.parent_id !== n.id && idSet.has(n.parent_id)) {
      childrenOf.get(n.parent_id)!.push(n.id);
    }
  }
  const visited = new Set<string>();
  for (const fid of focusIds) {
    if (!idSet.has(fid)) continue;
    visited.add(fid);
    // Ancestors
    let cur = byId.get(fid)?.parent_id ?? null;
    let guard = 0;
    while (cur && idSet.has(cur) && !visited.has(cur) && guard++ < 64) {
      visited.add(cur);
      cur = byId.get(cur)?.parent_id ?? null;
    }
    // Descendants
    const stack = [...(childrenOf.get(fid) ?? [])];
    while (stack.length) {
      const cid = stack.pop()!;
      if (visited.has(cid)) continue;
      visited.add(cid);
      for (const gc of childrenOf.get(cid) ?? []) stack.push(gc);
    }
  }
  // Incident task_edges from any focusId
  const focusSet = new Set(focusIds);
  for (const e of rawEdges) {
    if (focusSet.has(e.source_id) && idSet.has(e.target_id)) visited.add(e.target_id);
    if (focusSet.has(e.target_id) && idSet.has(e.source_id)) visited.add(e.source_id);
  }
  const ts: number[] = [];
  for (const id of visited) {
    const n = byId.get(id);
    if (!n) continue;
    const t = parseTaskTime(n.created_at, n.id);
    if (t !== null) ts.push(t);
  }
  return ts;
}

/**
 * Order projects along X to minimize weighted cross-project edge span (greedy center-out +
 * adjacent pairwise swap refinement).
 */
function orderProjectsByAffinity(
  projects: string[],
  projectCounts: Map<string, number>,
  affinity: Map<string, Map<string, number>>,
): string[] {
  if (projects.length <= 2) return projects.slice();

  const bySize = [...projects].sort(
    (a, b) => (projectCounts.get(b) ?? 0) - (projectCounts.get(a) ?? 0) || a.localeCompare(b),
  );
  const placed: string[] = [bySize[0]];
  const remaining = new Set(bySize.slice(1));

  const getAff = (a: string, b: string) => affinity.get(a)?.get(b) ?? 0;

  while (remaining.size > 0) {
    // Pick next project with highest affinity to already-placed projects (tie-break: largest count)
    let bestP = "";
    let bestTotalAff = -1;
    let bestCount = -1;
    for (const p of remaining) {
      let tot = 0;
      for (const q of placed) tot += getAff(p, q);
      const cnt = projectCounts.get(p) ?? 0;
      if (tot > bestTotalAff || (tot === bestTotalAff && cnt > bestCount)) {
        bestTotalAff = tot;
        bestCount = cnt;
        bestP = p;
      }
    }
    remaining.delete(bestP);

    // Choose left or right end of `placed` that minimizes weighted distance
    let leftCost = 0;
    let rightCost = 0;
    for (let i = 0; i < placed.length; i++) {
      const w = getAff(bestP, placed[i]);
      if (w <= 0) continue;
      leftCost += w * (i + 1);
      rightCost += w * (placed.length - i);
    }
    if (leftCost === rightCost) {
      if (placed.length % 2 === 1) placed.push(bestP);
      else placed.unshift(bestP);
    } else if (leftCost < rightCost) {
      placed.unshift(bestP);
    } else {
      placed.push(bestP);
    }
  }

  // Local adjacent-swap refinement (2 passes)
  const totalCost = (arr: string[]) => {
    let cost = 0;
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const w = getAff(arr[i], arr[j]);
        if (w > 0) cost += w * (j - i);
      }
    }
    return cost;
  };

  let curCost = totalCost(placed);
  for (let pass = 0; pass < 3; pass++) {
    let improved = false;
    for (let i = 0; i < placed.length - 1; i++) {
      [placed[i], placed[i + 1]] = [placed[i + 1], placed[i]];
      const nextCost = totalCost(placed);
      if (nextCost < curCost) {
        curCost = nextCost;
        improved = true;
      } else {
        [placed[i], placed[i + 1]] = [placed[i + 1], placed[i]];
      }
    }
    if (!improved) break;
  }

  return placed;
}

/**
 * Compute full 2-Pass Weighted MACE x Y=Time layout for all given tasks and edges.
 */
export function buildMaceLayout(
  inputNodes: TaskNode[],
  rawEdges: Edge[],
  opts: {
    direction: TimeDirection;
    foldGaps: boolean;
    basePxPerDay?: number;
    focusFoldTimestampsMs?: number[];
    groupBy?: GroupMode;
    nowMs?: number;
  },
): MaceLayout {
  const groupBy: GroupMode = opts.groupBy ?? "project";
  const nowMs = Number.isFinite(opts.nowMs) ? (opts.nowMs as number) : Date.now();

  // In "pins" mode, isolate all pinned tasks + their intact parent/descendant/edge lineages
  let rawNodes = inputNodes;
  if (groupBy === "pins") {
    const pinnedSeeds = inputNodes.filter((n) => Boolean(n.has_pin)).map((n) => n.id);
    if (pinnedSeeds.length > 0) {
      const byIdAll = new Map(inputNodes.map((n) => [n.id, n]));
      const kidsAll = new Map<string, string[]>();
      for (const n of inputNodes) kidsAll.set(n.id, []);
      for (const n of inputNodes) {
        if (n.parent_id && byIdAll.has(n.parent_id) && n.parent_id !== n.id) {
          kidsAll.get(n.parent_id)!.push(n.id);
        }
      }
      const keep = new Set<string>();
      for (const sid of pinnedSeeds) {
        keep.add(sid);
        let cur = byIdAll.get(sid)?.parent_id ?? null;
        let guard = 0;
        while (cur && byIdAll.has(cur) && !keep.has(cur) && guard++ < 64) {
          keep.add(cur);
          cur = byIdAll.get(cur)?.parent_id ?? null;
        }
        const st = [...(kidsAll.get(sid) ?? [])];
        while (st.length) {
          const cid = st.pop()!;
          if (keep.has(cid)) continue;
          keep.add(cid);
          for (const gc of kidsAll.get(cid) ?? []) st.push(gc);
        }
      }
      const seedSet = new Set(pinnedSeeds);
      for (const e of rawEdges) {
        if (seedSet.has(e.source_id) && byIdAll.has(e.target_id)) keep.add(e.target_id);
        if (seedSet.has(e.target_id) && byIdAll.has(e.source_id)) keep.add(e.source_id);
      }
      rawNodes = inputNodes.filter((n) => keep.has(n.id));
    }
  }

  const idSet = new Set(rawNodes.map((n) => n.id));

  // 1. Parse timestamps + Time Capsule reveal_at timestamps (extending Y=time into Future Horizon!)
  const parsedMs = new Map<string, number>();
  const capsuleMsMap = new Map<string, number>();
  const validTs: number[] = [];
  const futureTs: number[] = [];
  for (const n of rawNodes) {
    const t = parseTaskTime(n.created_at, n.id);
    if (t !== null) {
      parsedMs.set(n.id, t);
      validTs.push(t);
    }
    if (n.capsule?.reveal_at) {
      const rt = parseTaskTime(n.capsule.reveal_at);
      if (rt !== null) {
        capsuleMsMap.set(n.id, rt);
        if (rt > nowMs) futureTs.push(rt);
      }
    }
  }
  validTs.sort((a, b) => a - b);
  const fallbackMs = validTs.length ? validTs[0] : nowMs;
  for (const n of rawNodes) {
    if (!parsedMs.has(n.id)) parsedMs.set(n.id, fallbackMs);
  }

  const timeScale = buildTimeScale(validTs, {
    foldGaps: opts.foldGaps,
    direction: opts.direction,
    basePxPerDay: opts.basePxPerDay ?? 36,
    focusTimestampsMs: opts.focusFoldTimestampsMs,
    nowMs,
    futureTimestampsMs: futureTs,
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

  // Filter edges to live endpoints & build weighted neighbor map (edges + parent/child)
  const edges = rawEdges.filter(
    (e) => idSet.has(e.source_id) && idSet.has(e.target_id) && e.source_id !== e.target_id,
  );
  const edgesByNode = new Map<string, Edge[]>();
  const weightedNeighbors = new Map<string, { otherId: string; weight: number }[]>();

  const addLink = (a: string, b: string, weight: number) => {
    if (!weightedNeighbors.has(a)) weightedNeighbors.set(a, []);
    if (!weightedNeighbors.has(b)) weightedNeighbors.set(b, []);
    weightedNeighbors.get(a)!.push({ otherId: b, weight });
    weightedNeighbors.get(b)!.push({ otherId: a, weight });
  };

  for (const e of edges) {
    if (!edgesByNode.has(e.source_id)) edgesByNode.set(e.source_id, []);
    if (!edgesByNode.has(e.target_id)) edgesByNode.set(e.target_id, []);
    edgesByNode.get(e.source_id)!.push(e);
    edgesByNode.get(e.target_id)!.push(e);
    addLink(e.source_id, e.target_id, edgeWeight(e.predicate));
  }
  for (const n of rawNodes) {
    const p = parentOf.get(n.id);
    if (p) addLink(p, n.id, PARENT_WEIGHT);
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

  // 4. Build weighted cross-project affinity & order Countries to minimize edge length
  const rootsByProject = new Map<string, string[]>();
  const nodesByProject = new Map<string, TaskNode[]>();
  const projectCounts = new Map<string, number>();
  const projectAffinity = new Map<string, Map<string, number>>();

  const addProjAff = (pa: string, pb: string, w: number) => {
    if (pa === pb) return;
    if (!projectAffinity.has(pa)) projectAffinity.set(pa, new Map());
    if (!projectAffinity.has(pb)) projectAffinity.set(pb, new Map());
    projectAffinity.get(pa)!.set(pb, (projectAffinity.get(pa)!.get(pb) ?? 0) + w);
    projectAffinity.get(pb)!.set(pa, (projectAffinity.get(pb)!.get(pa) ?? 0) + w);
  };

  for (const n of rawNodes) {
    const proj = groupKeyOf(n, groupBy);
    projectCounts.set(proj, (projectCounts.get(proj) ?? 0) + 1);
    if (!nodesByProject.has(proj)) nodesByProject.set(proj, []);
    nodesByProject.get(proj)!.push(n);
    const p = parentOf.get(n.id);
    if (p) {
      const pp = groupKeyOf(nodeById.get(p)!, groupBy);
      addProjAff(proj, pp, PARENT_WEIGHT);
    }
  }
  for (const e of edges) {
    const pa = groupKeyOf(nodeById.get(e.source_id)!, groupBy);
    const pb = groupKeyOf(nodeById.get(e.target_id)!, groupBy);
    addProjAff(pa, pb, edgeWeight(e.predicate));
  }
  for (const rid of roots) {
    const proj = groupKeyOf(nodeById.get(rid)!, groupBy);
    if (!rootsByProject.has(proj)) rootsByProject.set(proj, []);
    rootsByProject.get(proj)!.push(rid);
  }
  // Ensure projects whose tasks are all children of another project still get a CountryRegion
  for (const proj of nodesByProject.keys()) {
    if (!rootsByProject.has(proj)) rootsByProject.set(proj, []);
  }

  const orderedProjs = orderProjectsByAffinity(
    [...rootsByProject.keys()],
    projectCounts,
    projectAffinity,
  );
  const projRank = new Map<string, number>();
  orderedProjs.forEach((p, i) => projRank.set(p, i));

  // 5. Tidy sibling width calculation per tree node
  const LEAF_STEP = 28;
  const widthMap = new Map<string, number>();
  const calcWidth = (id: string): number => {
    const kids = childrenOf.get(id) ?? [];
    if (kids.length === 0) {
      widthMap.set(id, LEAF_STEP);
      return LEAF_STEP;
    }
    let total = 0;
    for (const c of kids) total += calcWidth(c);
    const capped =
      total > LEAF_STEP * 6
        ? LEAF_STEP * (6 + Math.log2(total / (LEAF_STEP * 6)) * 2.6)
        : total;
    widthMap.set(id, Math.max(LEAF_STEP * 1.4, capped));
    return widthMap.get(id)!;
  };
  for (const rid of roots) calcWidth(rid);

  // 6. Pass 1: Initial X assignment per Country (epics + siblings + initial standalones)
  const xMap = new Map<string, number>();
  const COUNTRY_GAP = 104;
  const EPIC_GAP = 24;
  let xCursor = 100;

  const countryRegions: CountryRegion[] = [];
  const countryByProject = new Map<string, CountryRegion>();
  const singlesByProject = new Map<string, string[]>();

  const weightedProjRank = (id: string, fallbackRank: number): number => {
    const links = weightedNeighbors.get(id);
    if (!links || links.length === 0) return fallbackRank;
    let sum = 0;
    let wSum = 0;
    for (const { otherId, weight } of links) {
      const other = nodeById.get(otherId);
      if (!other) continue;
      const op = groupKeyOf(other, groupBy);
      const r = projRank.get(op);
      if (r !== undefined) {
        sum += r * weight;
        wSum += weight;
      }
    }
    return wSum > 0 ? sum / wSum : fallbackRank;
  };

  // Weighted subtree barycenter using either project rank (Pass 1) or actual X (Pass 2)
  const placeSubtreeX = (
    id: string,
    centerX: number,
    availWidth: number,
    myProjRank: number,
    useLiveX: boolean,
  ) => {
    xMap.set(id, centerX);
    const kids = (childrenOf.get(id) ?? []).slice();
    if (kids.length === 0) return;

    const scoreKid = (kid: string): number => {
      if (!useLiveX) return weightedProjRank(kid, myProjRank);
      const links = weightedNeighbors.get(kid);
      if (!links || links.length === 0) return centerX;
      let sum = 0;
      let wSum = 0;
      for (const { otherId, weight } of links) {
        if (otherId === id) continue;
        const ox = xMap.get(otherId);
        if (ox !== undefined) {
          sum += ox * weight;
          wSum += weight;
        }
      }
      return wSum > 0 ? sum / wSum : centerX;
    };

    kids.sort((a, b) => {
      const sa = scoreKid(a);
      const sb = scoreKid(b);
      if (Math.abs(sa - sb) > (useLiveX ? 8 : 0.05)) return sa - sb;
      return (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0) || a.localeCompare(b);
    });

    const rawTotal = kids.reduce((acc, k) => acc + (widthMap.get(k) ?? LEAF_STEP), 0);
    const span = Math.max(availWidth, Math.min(rawTotal, LEAF_STEP * 14));
    const scale = rawTotal > 0 ? span / rawTotal : 1;

    let left = centerX - span / 2;
    for (const k of kids) {
      const kw = (widthMap.get(k) ?? LEAF_STEP) * scale;
      placeSubtreeX(k, left + kw / 2, kw * 0.92, myProjRank, useLiveX);
      left += kw;
    }
  };

  const PHI = 0.618033988749895;

  for (const proj of orderedProjs) {
    const pRoots = rootsByProject.get(proj) ?? [];
    const pNodes = nodesByProject.get(proj) ?? [];
    const myRank = projRank.get(proj) ?? 0;

    // Determine true Project Origin Root: explicit Recon 0 if found, else earliest task of project
    let originTaskId: string | null = null;
    let originMs = Infinity;
    let latestMs = -Infinity;
    let recon0Id: string | null = null;
    let recon0Ms = Infinity;

    for (const n of pNodes) {
      const t = parsedMs.get(n.id) ?? fallbackMs;
      if (t < originMs) {
        originMs = t;
        originTaskId = n.id;
      }
      if (t > latestMs) latestMs = t;
      if (RECON0_RE.test(n.title) && t < recon0Ms) {
        recon0Ms = t;
        recon0Id = n.id;
      }
    }
    if (recon0Id) {
      originTaskId = recon0Id;
      originMs = recon0Ms;
    }
    if (!Number.isFinite(originMs)) originMs = fallbackMs;
    if (!Number.isFinite(latestMs)) latestMs = originMs;

    const epics = pRoots
      .filter((rid) => (childrenOf.get(rid)?.length ?? 0) > 0)
      .sort((a, b) => {
        const ba = weightedProjRank(a, myRank);
        const bb = weightedProjRank(b, myRank);
        if (Math.abs(ba - bb) > 0.1) return ba - bb;
        return (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0);
      });
    const singles = pRoots
      .filter((rid) => (childrenOf.get(rid)?.length ?? 0) === 0)
      .sort((a, b) => (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0));
    singlesByProject.set(proj, singles);

    const countryStartX = xCursor;
    let innerX = countryStartX;

    for (const rid of epics) {
      const w = Math.max(76, widthMap.get(rid) ?? 76);
      placeSubtreeX(rid, innerX + w / 2, w, myRank, false);
      innerX += w + EPIC_GAP;
    }

    const minCountryWidth = Math.max(156, Math.min(360, Math.sqrt(singles.length) * 44));
    if (innerX - countryStartX < minCountryWidth) {
      innerX = countryStartX + minCountryWidth;
    }

    const countryWidth = innerX - countryStartX;
    const countryCenterX = countryStartX + countryWidth / 2;

    const padX = Math.min(34, countryWidth * 0.12);
    const usableW = Math.max(40, countryWidth - padX * 2);
    singles.forEach((sid, idx) => {
      const frac = (idx * PHI + 0.23) % 1;
      const bell = 0.5 + (frac - 0.5) * 0.9;
      xMap.set(sid, countryStartX + padX + bell * usableW);
    });

    const region: CountryRegion = {
      project: proj,
      x0: countryStartX,
      x1: innerX,
      cx: countryCenterX,
      yMin: Infinity,
      yMax: -Infinity,
      originTaskId,
      originMs,
      originY: timeScale.timeToY(originMs),
      latestMs,
      latestY: timeScale.timeToY(latestMs),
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

  // 7. Pass 2: Weighted Sugiyama-X refinement using live world X of neighbors!
  //    a) Re-order epics inside each Country by actual weighted neighbor X
  //    b) Pull edge-linked standalone tasks toward weighted barycenter of their neighbors
  //    c) Gently relax same-time horizontal overlaps among standalones
  const collectSubtreeIds = (rootId: string): string[] => {
    const out: string[] = [];
    const stack = [rootId];
    while (stack.length) {
      const id = stack.pop()!;
      out.push(id);
      for (const c of childrenOf.get(id) ?? []) stack.push(c);
    }
    return out;
  };

  for (const reg of countryRegions) {
    const myRank = projRank.get(reg.project) ?? 0;
    if (reg.epicIds.length > 1) {
      const epicScore = new Map<string, number>();
      for (const eid of reg.epicIds) {
        const members = new Set(collectSubtreeIds(eid));
        let sum = 0;
        let wSum = 0;
        for (const mid of members) {
          for (const { otherId, weight } of weightedNeighbors.get(mid) ?? []) {
            if (members.has(otherId)) continue;
            const ox = xMap.get(otherId);
            if (ox !== undefined) {
              sum += ox * weight;
              wSum += weight;
            }
          }
        }
        epicScore.set(eid, wSum > 0 ? sum / wSum : (xMap.get(eid) ?? reg.cx));
      }
      reg.epicIds.sort((a, b) => {
        const sa = epicScore.get(a) ?? reg.cx;
        const sb = epicScore.get(b) ?? reg.cx;
        if (Math.abs(sa - sb) > 10) return sa - sb;
        return (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0);
      });
      let innerX = reg.x0;
      for (const eid of reg.epicIds) {
        const w = Math.max(76, widthMap.get(eid) ?? 76);
        placeSubtreeX(eid, innerX + w / 2, w, myRank, true);
        innerX += w + EPIC_GAP;
      }
    } else if (reg.epicIds.length === 1) {
      const eid = reg.epicIds[0];
      const w = Math.max(76, widthMap.get(eid) ?? 76);
      placeSubtreeX(eid, xMap.get(eid) ?? reg.cx, w, myRank, true);
    }
  }

  // Pull edge-linked standalones toward their weighted neighbor X (2 relaxation sweeps)
  for (let sweep = 0; sweep < 2; sweep++) {
    for (const reg of countryRegions) {
      const singles = singlesByProject.get(reg.project) ?? [];
      const pad = Math.min(24, (reg.x1 - reg.x0) * 0.1);
      const loX = reg.x0 + pad;
      const hiX = Math.max(loX + 20, reg.x1 - pad);
      for (const sid of singles) {
        const links = weightedNeighbors.get(sid);
        if (!links || links.length === 0) continue;
        let sum = 0;
        let wSum = 0;
        for (const { otherId, weight } of links) {
          const ox = xMap.get(otherId);
          if (ox !== undefined) {
            sum += ox * weight;
            wSum += weight;
          }
        }
        if (wSum > 0) {
          const targetX = Math.max(loX, Math.min(hiX, sum / wSum));
          const curX = xMap.get(sid) ?? reg.cx;
          xMap.set(sid, curX + (targetX - curX) * 0.82);
        }
      }
    }
  }

  // Gentle horizontal collision relaxation for standalones at nearly identical timestamps
  for (const reg of countryRegions) {
    const singles = singlesByProject.get(reg.project) ?? [];
    if (singles.length < 2) continue;
    const loX = reg.x0 + 14;
    const hiX = Math.max(loX + 20, reg.x1 - 14);
    const items = singles.map((id) => ({
      id,
      y: timeScale.timeToY(parsedMs.get(id) ?? fallbackMs),
    }));
    items.sort((a, b) => a.y - b.y);
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      for (let j = i + 1; j < items.length && items[j].y - a.y < 16; j++) {
        const b = items[j];
        const xa = xMap.get(a.id) ?? reg.cx;
        const xb = xMap.get(b.id) ?? reg.cx;
        const dx = xb - xa;
        if (Math.abs(dx) < 16) {
          const push = (16 - Math.abs(dx)) * 0.52;
          const dir = dx >= 0 ? 1 : -1;
          xMap.set(a.id, Math.max(loX, Math.min(hiX, xa - dir * push)));
          xMap.set(b.id, Math.max(loX, Math.min(hiX, xb + dir * push)));
        }
      }
    }
  }

  // 8. Assemble LayoutNode records & compute bounds (including Future Horizon capsule tips!)
  const layoutNodes: LayoutNode[] = [];
  const capsuleNodes: LayoutNode[] = [];
  const activeAgents: LayoutNode[] = [];
  let futureCapsuleCount = 0;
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
    const capsuleRevealMs = capsuleMsMap.get(n.id) ?? null;
    const capsuleRevealY = capsuleRevealMs !== null ? timeScale.timeToY(capsuleRevealMs) : null;
    const capsuleIsFuture = capsuleRevealMs !== null && capsuleRevealMs > nowMs;
    const isActiveAgent = ACTIVE_STATUSES.has(n.status);
    const x = xMap.get(n.id) ?? 0;
    const kids = childrenOf.get(n.id) ?? [];
    const directChildrenCount = kids.length;
    const size = subtreeSize.get(n.id) ?? 1;
    const proj = normProject(n.project_id);
    const gKey = groupKeyOf(n, groupBy);
    const isHub = directChildrenCount > 0;
    const isMajor =
      directChildrenCount >= 3 ||
      size >= 5 ||
      Boolean(n.has_pin) ||
      capsuleRevealMs !== null ||
      n.priority <= 1 ||
      isActiveAgent ||
      ALERT_STATUSES.has(n.status);

    // Node ring radius strictly reflects direct children count
    const ringRadius =
      directChildrenCount > 0
        ? Math.min(38, 6.5 + Math.sqrt(directChildrenCount) * 5.2)
        : 0;

    const ln: LayoutNode = {
      id: n.id,
      node: n,
      project: proj,
      groupKey: gKey,
      parentId: parentOf.get(n.id) ?? null,
      childrenIds: kids,
      directChildrenCount,
      depth: depthMap.get(n.id) ?? 0,
      subtreeSize: size,
      createdMs,
      endMs,
      capsuleRevealMs,
      capsuleRevealY,
      capsuleIsFuture,
      isActiveAgent,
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
    if (capsuleRevealMs !== null) {
      capsuleNodes.push(ln);
      if (capsuleIsFuture) futureCapsuleCount++;
    }
    if (isActiveAgent) activeAgents.push(ln);

    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (capsuleRevealY !== null) {
      if (capsuleRevealY < minY) minY = capsuleRevealY;
      if (capsuleRevealY > maxY) maxY = capsuleRevealY;
    }

    const reg = countryByProject.get(gKey);
    if (reg) {
      reg.count++;
      if (DONE_STATUSES.has(n.status)) reg.doneCount++;
      if (isActiveAgent) reg.activeCount++;
      if (ALERT_STATUSES.has(n.status)) reg.alertCount++;
      if (y < reg.yMin) reg.yMin = y;
      if (y > reg.yMax) reg.yMax = y;
    }
  }

  // 9. Compute BranchSummary envelopes, domain/phase facets, and branching vs isolated counts
  const domainCounts = new Map<string, number>();
  const phaseCounts = new Map<string, number>();
  const membersByRoot = new Map<string, LayoutNode[]>();
  let isolatedSingleCount = 0;

  for (const ln of layoutNodes) {
    const dom = normFacet(ln.node.domain);
    const ph = normFacet(ln.node.phase_type);
    if (dom !== "(none)") domainCounts.set(dom, (domainCounts.get(dom) ?? 0) + 1);
    if (ph !== "(none)") phaseCounts.set(ph, (phaseCounts.get(ph) ?? 0) + 1);

    if (!membersByRoot.has(ln.rootId)) membersByRoot.set(ln.rootId, []);
    membersByRoot.get(ln.rootId)!.push(ln);

    if (ln.parentId === null && ln.subtreeSize === 1 && ln.edgeCount === 0) {
      isolatedSingleCount++;
    }
  }

  const branches: BranchSummary[] = [];
  const branchByRoot = new Map<string, BranchSummary>();

  for (const [rid, members] of membersByRoot.entries()) {
    if (members.length < 2) continue;
    const rootNode = byId.get(rid);
    if (!rootNode) continue;

    let bMinX = Infinity;
    let bMaxX = -Infinity;
    let bMinY = Infinity;
    let bMaxY = -Infinity;
    let bMinMs = Infinity;
    let bMaxMs = -Infinity;
    let doneCount = 0;
    let activeCount = 0;
    let alertCount = 0;
    const bDomCounts = new Map<string, number>();
    const bPhaseCounts = new Map<string, number>();
    const bTagCounts = new Map<string, number>();

    for (const m of members) {
      if (m.x < bMinX) bMinX = m.x;
      if (m.x > bMaxX) bMaxX = m.x;
      if (m.y < bMinY) bMinY = m.y;
      if (m.y > bMaxY) bMaxY = m.y;
      if (m.createdMs < bMinMs) bMinMs = m.createdMs;
      if (m.createdMs > bMaxMs) bMaxMs = m.createdMs;
      if (DONE_STATUSES.has(m.node.status)) doneCount++;
      if (m.isActiveAgent) activeCount++;
      if (ALERT_STATUSES.has(m.node.status)) alertCount++;

      const dom = normFacet(m.node.domain);
      if (dom !== "(none)") bDomCounts.set(dom, (bDomCounts.get(dom) ?? 0) + 1);
      const ph = normFacet(m.node.phase_type);
      if (ph !== "(none)") bPhaseCounts.set(ph, (bPhaseCounts.get(ph) ?? 0) + 1);
      const parsed = extractScopeTag(m.node.title);
      if (parsed.tag) bTagCounts.set(parsed.tag, (bTagCounts.get(parsed.tag) ?? 0) + 1);
    }

    const dominantDomain = topKey(bDomCounts, normFacet(rootNode.node.domain));
    const dominantPhase = topKey(bPhaseCounts, normFacet(rootNode.node.phase_type));
    const rootTag = extractScopeTag(rootNode.node.title);
    const scopeTag =
      rootTag.tag ??
      (bTagCounts.size > 0
        ? topKey(bTagCounts, "")
        : dominantDomain !== "(none)"
          ? dominantDomain.toUpperCase()
          : rootNode.project.toUpperCase());

    const summary: BranchSummary = {
      rootId: rid,
      title: rootNode.node.title,
      cleanTitle: rootTag.clean,
      project: rootNode.project,
      groupKey: rootNode.groupKey,
      scopeTag,
      dominantDomain,
      dominantPhase,
      subtreeSize: members.length,
      directChildrenCount: rootNode.directChildrenCount,
      doneCount,
      activeCount,
      alertCount,
      minMs: Number.isFinite(bMinMs) ? bMinMs : rootNode.createdMs,
      maxMs: Number.isFinite(bMaxMs) ? bMaxMs : rootNode.createdMs,
      bounds: { minX: bMinX, maxX: bMaxX, minY: bMinY, maxY: bMaxY },
      memberIds: members.map((m) => m.id),
    };
    branches.push(summary);
    branchByRoot.set(rid, summary);
  }

  branches.sort((a, b) => b.subtreeSize - a.subtreeSize || b.maxMs - a.maxMs || a.rootId.localeCompare(b.rootId));

  const domains: FacetCount[] = [...domainCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const phases: FacetCount[] = [...phaseCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 800;
    minY = 0;
    maxY = 600;
  }

  return {
    groupBy,
    nodes: layoutNodes,
    byId,
    edges,
    edgesByNode,
    countries: countryRegions,
    countryByProject,
    branches,
    branchByRoot,
    domains,
    phases,
    branchingNodeCount: layoutNodes.length - isolatedSingleCount,
    isolatedSingleCount,
    capsuleNodes,
    futureCapsuleCount,
    activeAgents,
    timeScale,
    bounds: { minX: minX - 80, maxX: maxX + 80, minY: minY - 80, maxY: maxY + 80 },
  };
}

/**
 * Compute full lineage (ancestors + descendants + named task_edges) for X-ray focus on a single node.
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

  return {
    focusId,
    focusIds: new Set([focusId]),
    selectedEdge: null,
    ancestors,
    descendants,
    edgeNeighbors,
    relatedEdges,
    allHighlighted,
  };
}

/**
 * Compute combined lineage when the operator clicks directly on a parent-child branch or task_edge.
 */
export function computeEdgeLineage(layout: MaceLayout, sel: SelectedEdge): LineageHighlight {
  const aId = sel.kind === "parent" ? sel.parentId : sel.edge.source_id;
  const bId = sel.kind === "parent" ? sel.childId : sel.edge.target_id;
  const la = computeLineage(layout, aId);
  const lb = computeLineage(layout, bId);

  const ancestors = new Set<string>([...la.ancestors, ...lb.ancestors]);
  const descendants = new Set<string>([...la.descendants, ...lb.descendants]);
  const edgeNeighbors = new Set<string>([...la.edgeNeighbors, ...lb.edgeNeighbors]);
  const allHighlighted = new Set<string>([...la.allHighlighted, ...lb.allHighlighted, aId, bId]);

  const edgeKey = (e: Edge) => `${e.source_id}|${e.target_id}|${e.predicate}`;
  const seen = new Set<string>();
  const relatedEdges: Edge[] = [];
  for (const e of [...la.relatedEdges, ...lb.relatedEdges, ...(sel.kind === "edge" ? [sel.edge] : [])]) {
    const k = edgeKey(e);
    if (!seen.has(k)) {
      seen.add(k);
      relatedEdges.push(e);
    }
  }

  return {
    focusId: aId,
    focusIds: new Set([aId, bId]),
    selectedEdge: sel,
    ancestors,
    descendants,
    edgeNeighbors,
    relatedEdges,
    allHighlighted,
  };
}

/**
 * Return ordered lineage breadcrumb path `[root, ..., parent, current]` for any node in the layout.
 */
export function getNodeAncestry(layout: MaceLayout, id: string): LayoutNode[] {
  const path: LayoutNode[] = [];
  const seen = new Set<string>();
  let cur: LayoutNode | undefined = layout.byId.get(id);
  let guard = 0;
  while (cur && !seen.has(cur.id) && guard++ < 64) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parentId ? layout.byId.get(cur.parentId) : undefined;
  }
  path.reverse();
  return path;
}

/**
 * Return siblings of `id` ordered left-to-right by world X (for tactile ←/→ tree stepping).
 * For root nodes, steps across branching roots in the same territory (or all roots if none branch).
 */
export function getNodeSiblings(
  layout: MaceLayout,
  id: string,
): { siblings: LayoutNode[]; index: number } {
  const ln = layout.byId.get(id);
  if (!ln) return { siblings: [], index: -1 };

  let siblings: LayoutNode[] = [];
  if (ln.parentId) {
    const parent = layout.byId.get(ln.parentId);
    if (parent) {
      siblings = parent.childrenIds
        .map((cid) => layout.byId.get(cid))
        .filter((x): x is LayoutNode => Boolean(x))
        .sort((a, b) => a.x - b.x || a.createdMs - b.createdMs);
    }
  } else {
    const reg = layout.countryByProject.get(ln.groupKey);
    if (reg) {
      const pool = reg.epicIds.includes(id) ? reg.epicIds : reg.rootIds;
      siblings = pool
        .map((rid) => layout.byId.get(rid))
        .filter((x): x is LayoutNode => Boolean(x))
        .sort((a, b) => a.x - b.x || a.createdMs - b.createdMs);
    }
  }

  const index = siblings.findIndex((s) => s.id === id);
  return { siblings, index };
}

/**
 * Collect all node IDs belonging to a branch rooted at `rootId` (and optionally 1-hop task_edges neighbors).
 */
export function collectBranchIds(
  layout: MaceLayout,
  rootId: string,
  includeEdgeNeighbors = true,
): Set<string> {
  const out = new Set<string>();
  const branch = layout.branchByRoot.get(rootId);
  if (branch) {
    for (const id of branch.memberIds) out.add(id);
  } else if (layout.byId.has(rootId)) {
    const stack = [rootId];
    while (stack.length) {
      const cur = stack.pop()!;
      if (out.has(cur)) continue;
      out.add(cur);
      const ln = layout.byId.get(cur);
      if (ln) {
        for (const c of ln.childrenIds) stack.push(c);
      }
    }
  }

  if (includeEdgeNeighbors) {
    const core = [...out];
    for (const id of core) {
      for (const e of layout.edgesByNode.get(id) ?? []) {
        const other = e.source_id === id ? e.target_id : e.source_id;
        if (layout.byId.has(other)) out.add(other);
      }
    }
  }
  return out;
}

/**
 * Pre-layout pure helper: collect all timestamps of a branch rooted at `rootId`
 * (core tree members only so distant cross-project edges don't distort time-fold seams).
 */
export function collectBranchTimestamps(
  rawNodes: TaskNode[],
  _rawEdges: Edge[],
  rootId: string,
): number[] {
  const byId = new Map<string, TaskNode>();
  const childrenOf = new Map<string, string[]>();
  for (const n of rawNodes) {
    byId.set(n.id, n);
    childrenOf.set(n.id, []);
  }
  if (!byId.has(rootId)) return [];
  for (const n of rawNodes) {
    if (n.parent_id && n.parent_id !== n.id && byId.has(n.parent_id)) {
      childrenOf.get(n.parent_id)!.push(n.id);
    }
  }
  const visited = new Set<string>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const c of childrenOf.get(id) ?? []) stack.push(c);
  }
  const ts: number[] = [];
  for (const id of visited) {
    const n = byId.get(id);
    if (!n) continue;
    const t = parseTaskTime(n.created_at, n.id);
    if (t !== null) ts.push(t);
  }
  return ts;
}
