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
import type { Edge, SemanticPair, TaskNode } from "../types";
import { computeFiedlerBisection, deriveHemispherePoleLabels } from "./spectral";
import { buildTimeScale, DAY_MS, parseTaskTime, type TimeDirection, type TimeScale } from "./time";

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
  side: -1 | 0 | 1; // hemisphere off the project's central trunk (-1 left, +1 right, 0 center)
  boughTag: string; // semantic topic cluster / bough label
  ringRadius: number; // strictly reflects directChildrenCount (0 for leaves)
  isHub: boolean; // directChildrenCount > 0
  isMajor: boolean; // directChildrenCount >= 3 || subtreeSize >= 5 || has_pin || priority <= 1 || active/alert
  edgeCount: number;
  rootId: string;
};

export type TrunkStation = {
  y: number;
  t: number; // 0 at originY -> 1 at latestY
  cx: number; // real winding weighted centerline X of active tasks at height y
  halfWidth: number; // data-driven vascular density metric at height y
  activeLineages: number;
  bundledEdges: number;
};

/**
 * Edward Tufte (1983) Rug-Plot micro-tick along a project's own calibrated 1px Timeline Spine.
 * Strictly contains timestamps belonging ONLY to that project (`groupKey === project`).
 */
export type ProjectEventTick = {
  y: number;
  ms: number;
  count: number;
  epicBirthCount: number;
  hasActive: boolean;
  hasAlert: boolean;
  dominantSide: -1 | 0 | 1;
};

export type CountryRegion = {
  project: string; // territory label (project_id in "project" mode, role in "role"/"pins" mode)
  x0: number;
  x1: number;
  cx: number;
  trunkX: number; // calibrated Per-Project Timeline Spine X (semantic Fiedler center)
  originX: number; // real world X of originTaskId (anchors Origin Diamond honestly to real task!)
  bundledEdgeCount: number; // number of task_edges touching this project
  trunkProfile: TrunkStation[]; // data-driven winding centerline & activity profile along [originY, latestY]
  eventTicks: ProjectEventTick[]; // Tufte rug-plot event ticks strictly for THIS project's own tasks
  leftPoleLabel: string | null; // semantic pole label for left (-1) Fiedler hemisphere
  rightPoleLabel: string | null; // semantic pole label for right (+1) Fiedler hemisphere
  leftEpicCount: number;
  rightEpicCount: number;
  isOneSided: boolean; // true when project is genuinely single-topic and grows honestly one-sided
  algebraicConnectivity: number; // Fiedler λ₂ of primary component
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
  /** Every weighted link the X layout uses: nesting, task_edges by predicate, semantic pairs. */
  affinity: Map<string, { otherId: string; weight: number }[]>;
  countries: CountryRegion[];
  countryByProject: Map<string, CountryRegion>;
  branches: BranchSummary[];
  branchByRoot: Map<string, BranchSummary>;
  domains: FacetCount[];
  phases: FacetCount[];
  branchingNodeCount: number;
  isolatedSingleCount: number;
  longSpanParentCount: number; // real parent->child links with deltaDays > 3 (Holten trunk-hugging)
  semanticPairCount: number;
  semanticSource: "gemma" | "title-fallback" | "none";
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

export const PARENT_WEIGHT = 10;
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

// One map territory only. Task details, search and routing retain each module's ID.
const producerProjects = new Set(["OMEGA-PRODUCER", "DOC", "press", "press_builder"]);

function groupKeyOf(n: TaskNode, groupBy: GroupMode): string {
  if (groupBy === "role" || groupBy === "pins") return normRole(n);
  const key = normProject(n.project_id);
  return producerProjects.has(key) ? "Omega Producer" : key;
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

export type FocusBloomResult = {
  targets: Map<string, { x: number; y: number; pulled: boolean }>;
  coreSet: Set<string>;
  pulledSet: Set<string>;
  frameIds: string[];
  bloomBounds: { minX: number; maxX: number; minY: number; maxY: number };
  /** True when dense same-day bursts in Temporal Focus Bloom were locally decompressed along Y. */
  yDecompressed?: boolean;
  /** Honest chronological date ticks aligned to the decompressed Y positions inside the focused branch. */
  localTimeTicks?: { ms: number; y: number }[];
};

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "into", "that", "this", "not", "are", "was", "via",
  "для", "при", "или", "без", "под", "над", "как", "что", "это", "все", "его", "она", "они",
]);

/**
 * Lightweight offline fallback when `~/.vetka/task_vectors.json` is absent:
 * computes deterministic intra-group `[TAG]` + title-token TF-IDF cosine pairs.
 */
export function computeTitleFallbackPairs(
  nodes: TaskNode[],
  groupBy: GroupMode,
  minCos = 0.42,
  topK = 4,
): SemanticPair[] {
  const byGroup = new Map<string, TaskNode[]>();
  for (const n of nodes) {
    const gk = groupKeyOf(n, groupBy);
    if (!byGroup.has(gk)) byGroup.set(gk, []);
    byGroup.get(gk)!.push(n);
  }

  const best = new Map<string, SemanticPair>();

  for (const groupNodes of byGroup.values()) {
    if (groupNodes.length < 2) continue;
    const tokenMaps = new Map<string, Map<string, number>>();
    const df = new Map<string, number>();

    for (const n of groupNodes) {
      const tf = new Map<string, number>();
      const parsed = extractScopeTag(n.title);
      if (parsed.tag) {
        const tagKey = `__tag__${parsed.tag.toLowerCase()}`;
        tf.set(tagKey, 2.4);
      }
      const words = n.title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_-]+/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
      for (const w of words) {
        tf.set(w, (tf.get(w) ?? 0) + 1);
      }
      if (n.tags) {
        for (const t of n.tags) {
          const tk = `__meta__${String(t).trim().toLowerCase()}`;
          if (tk.length > 8) tf.set(tk, (tf.get(tk) ?? 0) + 1.5);
        }
      }
      if (tf.size === 0) continue;
      tokenMaps.set(n.id, tf);
      for (const tok of tf.keys()) {
        df.set(tok, (df.get(tok) ?? 0) + 1);
      }
    }

    const nDocs = groupNodes.length;
    const vecs = new Map<string, Map<string, number>>();
    const postings = new Map<string, string[]>();

    for (const [id, tf] of tokenMaps.entries()) {
      const vec = new Map<string, number>();
      let normSq = 0;
      for (const [tok, count] of tf.entries()) {
        const docFreq = df.get(tok) ?? 1;
        if (docFreq > Math.max(4, nDocs * 0.65) && !tok.startsWith("__tag__")) continue;
        const idf = Math.log((nDocs + 1) / (docFreq + 1)) + 1;
        const w = count * idf;
        vec.set(tok, w);
        normSq += w * w;
      }
      const norm = Math.sqrt(normSq);
      if (norm <= 1e-6) continue;
      for (const [tok, w] of vec.entries()) {
        vec.set(tok, w / norm);
        if (!postings.has(tok)) postings.set(tok, []);
        postings.get(tok)!.push(id);
      }
      vecs.set(id, vec);
    }

    for (const [id, vec] of vecs.entries()) {
      const dots = new Map<string, number>();
      for (const [tok, w] of vec.entries()) {
        const list = postings.get(tok);
        if (!list || list.length > 180) continue;
        for (const other of list) {
          if (other === id) continue;
          const ow = vecs.get(other)?.get(tok) ?? 0;
          if (ow > 0) dots.set(other, (dots.get(other) ?? 0) + w * ow);
        }
      }
      const top = [...dots.entries()]
        .filter(([, s]) => s >= minCos)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, topK);
      for (const [other, sim] of top) {
        const [a, b] = id < other ? [id, other] : [other, id];
        const key = `${a}|${b}`;
        const prev = best.get(key);
        if (!prev || sim > prev.sim) {
          best.set(key, { a, b, sim: Math.round(sim * 1000) / 1000 });
        }
      }
    }
  }

  return [...best.values()].sort((a, b) => b.sim - a.sim || a.a.localeCompare(b.a));
}

/**
 * Seriate branching epics inside a Country along X so semantically & structurally related trees
 * (e.g. [INDEX] or [EP-01] clusters) stand adjacent, while honoring cross-project edge pull.
 */
function orderEpicsBySemanticAffinity(
  epics: string[],
  epicAffinity: Map<string, Map<string, number>>,
  epicRankPull: Map<string, number>,
  myProjRank: number,
  parsedMs: Map<string, number>,
  subtreeSize: Map<string, number>,
): string[] {
  if (epics.length <= 2) return epics.slice();

  const getAff = (a: string, b: string) => epicAffinity.get(a)?.get(b) ?? 0;

  // Build greedy chains starting from the largest/highest-affinity epic
  const sortedSeeds = [...epics].sort((a, b) => {
    const sa = subtreeSize.get(a) ?? 1;
    const sb = subtreeSize.get(b) ?? 1;
    return sb - sa || (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0);
  });

  const remaining = new Set(epics);
  const placed: string[] = [sortedSeeds[0]];
  remaining.delete(sortedSeeds[0]);

  while (remaining.size > 0) {
    let bestId = "";
    let bestScore = -1;
    let bestInsertEnd: "left" | "right" = "right";

    const leftEnd = placed[0];
    const rightEnd = placed[placed.length - 1];

    for (const cand of remaining) {
      const affL = getAff(cand, leftEnd);
      const affR = getAff(cand, rightEnd);
      // Also consider total affinity to the whole placed block so multi-way clusters stick tight
      let tot = 0;
      for (const p of placed) tot += getAff(cand, p);
      const score = Math.max(affL, affR) * 2.2 + tot * 0.35;
      if (
        score > bestScore ||
        (Math.abs(score - bestScore) < 1e-6 &&
          (parsedMs.get(cand) ?? 0) < (parsedMs.get(bestId) ?? Infinity))
      ) {
        bestScore = score;
        bestId = cand;
        bestInsertEnd = affL > affR ? "left" : "right";
      }
    }

    if (bestScore <= 0) {
      // No semantic link to current block: pick next unplaced seed ordered by cross-project pull then time
      const next = [...remaining].sort((a, b) => {
        const pa = epicRankPull.get(a) ?? myProjRank;
        const pb = epicRankPull.get(b) ?? myProjRank;
        if (Math.abs(pa - pb) > 0.08) return pa - pb;
        return (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0);
      })[0];
      remaining.delete(next);
      const pull = epicRankPull.get(next) ?? myProjRank;
      if (pull < myProjRank - 0.05) placed.unshift(next);
      else placed.push(next);
    } else {
      remaining.delete(bestId);
      if (bestInsertEnd === "left") placed.unshift(bestId);
      else placed.push(bestId);
    }
  }

  // Adjacent swap refinement minimizing weighted semantic + cross-project distance
  const costOf = (arr: string[]) => {
    let cost = 0;
    const mid = (arr.length - 1) / 2;
    for (let i = 0; i < arr.length; i++) {
      const pull = (epicRankPull.get(arr[i]) ?? myProjRank) - myProjRank;
      if (Math.abs(pull) > 0.05) {
        // Pull left if linked to left project, right if linked to right project
        cost += -pull * (i - mid) * 1.5;
      }
      for (let j = i + 1; j < arr.length; j++) {
        const w = getAff(arr[i], arr[j]);
        if (w > 0) cost += w * (j - i);
      }
    }
    return cost;
  };

  let cur = costOf(placed);
  for (let pass = 0; pass < 3; pass++) {
    let improved = false;
    for (let i = 0; i < placed.length - 1; i++) {
      [placed[i], placed[i + 1]] = [placed[i + 1], placed[i]];
      const next = costOf(placed);
      if (next < cur - 1e-4) {
        cur = next;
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
    unfoldedGapKeys?: Set<string>;
    basePxPerDay?: number;
    focusFoldTimestampsMs?: number[];
    groupBy?: GroupMode;
    nowMs?: number;
    semanticPairs?: SemanticPair[];
    /** The layout on the screen: territories keep their order, on a live re-read also their place. */
    previous?: MaceLayout;
    /** The time axis is the same too, so every task that kept its parent keeps its X. */
    sameView?: boolean;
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
    unfoldedGapKeys: opts.unfoldedGapKeys,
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

  // Semantic X-clustering links: live Gemma vector pairs when available, else deterministic title fallback.
  const providedPairs = (opts.semanticPairs ?? []).filter(
    (p) => idSet.has(p.a) && idSet.has(p.b) && p.a !== p.b && p.sim > 0,
  );
  let activeSemanticPairs: SemanticPair[] = providedPairs;
  let semanticSource: "gemma" | "title-fallback" | "none" = providedPairs.length > 0 ? "gemma" : "none";
  if (activeSemanticPairs.length === 0 && rawNodes.length >= 2) {
    activeSemanticPairs = computeTitleFallbackPairs(rawNodes, groupBy);
    semanticSource = activeSemanticPairs.length > 0 ? "title-fallback" : "none";
  }

  const semanticLinks = new Map<string, { otherId: string; weight: number }[]>();
  const addSemLink = (a: string, b: string, weight: number) => {
    if (!semanticLinks.has(a)) semanticLinks.set(a, []);
    if (!semanticLinks.has(b)) semanticLinks.set(b, []);
    semanticLinks.get(a)!.push({ otherId: b, weight });
    semanticLinks.get(b)!.push({ otherId: a, weight });
    addLink(a, b, weight);
  };
  for (const sp of activeSemanticPairs) {
    // Weaker than parent (10) & depends_on (6), stronger than noise: pulls thematic siblings adjacent.
    addSemLink(sp.a, sp.b, sp.sim * 4.2);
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

  const previous = opts.previous?.groupBy === groupBy ? opts.previous : undefined;
  const byAffinity = orderProjectsByAffinity(
    [...rootsByProject.keys()],
    projectCounts,
    projectAffinity,
  );
  // On a live re-read a new territory joins at the right end instead of re-sorting the whole map.
  const orderedProjs = previous
    ? [
        ...previous.countries.map((c) => c.project).filter((p) => rootsByProject.has(p)),
        ...byAffinity.filter((p) => !previous.countryByProject.has(p)),
      ]
    : byAffinity;

  // Tasks that stay where they are: same territory, same parent, and the parent stays as well.
  const keptNodes = new Map<string, LayoutNode>();
  if (previous && opts.sameView) {
    const keep = (id: string): void => {
      const old = previous.byId.get(id);
      const parent = parentOf.get(id) ?? null;
      if (old && old.parentId === parent && old.groupKey === groupKeyOf(nodeById.get(id)!, groupBy)) {
        if (!parent || keptNodes.has(parent)) keptNodes.set(id, old);
      }
      for (const c of childrenOf.get(id) ?? []) keep(c);
    };
    for (const rid of roots) keep(rid);
  }
  const projRank = new Map<string, number>();
  orderedProjs.forEach((p, i) => projRank.set(p, i));

  // 5. Option A Radial-Bough-from-Trunk Layout:
  //    - Every Project is ONE living tree with ONE dominant central Project Trunk (`trunkX`).
  //    - Gemma semantic clusters form coherent boughs sprouting left (-1) & right (+1) off the trunk.
  //    - Distance from trunk `|x - trunkX|` STRICTLY encodes hierarchy depth (`depth 0` hugs trunk ->
  //      `depth 1, 2, 3...` sweeps radially outward toward the crown tips: 1 -> 2 -> 3 -> 4 -> 5 -> GOAL).
  //    - Zero vertical sticks, zero arbitrary shelf packing!
  const xMap = new Map<string, number>();
  const sideMap = new Map<string, -1 | 0 | 1>();
  const boughTagMap = new Map<string, string>();
  const COUNTRY_GAP = 148;
  let xCursor = 120;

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

  // Count task_edges per group for trunk vascular richness
  const bundledEdgesByProj = new Map<string, number>();
  for (const e of edges) {
    const a = nodeById.get(e.source_id);
    const b = nodeById.get(e.target_id);
    if (a) {
      const pa = groupKeyOf(a, groupBy);
      bundledEdgesByProj.set(pa, (bundledEdgesByProj.get(pa) ?? 0) + 1);
    }
    if (b) {
      const pb = groupKeyOf(b, groupBy);
      if (!a || pb !== groupKeyOf(a, groupBy)) {
        bundledEdgesByProj.set(pb, (bundledEdgesByProj.get(pb) ?? 0) + 1);
      }
    }
  }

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

    const nodesInProj = new Set(pNodes.map((n) => n.id));
    const rawEpics = pRoots.filter((rid) => (childrenOf.get(rid)?.length ?? 0) > 0);

    // Lift node-level Gemma semantic + explicit edge links to epic-to-epic affinity
    const epicSet = new Set(rawEpics);
    const epicAffinity = new Map<string, Map<string, number>>();
    const epicRankPull = new Map<string, number>();
    const addEpicAff = (ea: string, eb: string, w: number) => {
      if (ea === eb || !epicSet.has(ea) || !epicSet.has(eb)) return;
      if (!epicAffinity.has(ea)) epicAffinity.set(ea, new Map());
      if (!epicAffinity.has(eb)) epicAffinity.set(eb, new Map());
      epicAffinity.get(ea)!.set(eb, (epicAffinity.get(ea)!.get(eb) ?? 0) + w);
      epicAffinity.get(eb)!.set(ea, (epicAffinity.get(eb)!.get(ea) ?? 0) + w);
    };
    for (const eid of rawEpics) {
      epicRankPull.set(eid, weightedProjRank(eid, myRank));
    }
    for (const n of pNodes) {
      const ra = rootOf.get(n.id);
      if (!ra || !epicSet.has(ra)) continue;
      for (const { otherId, weight } of weightedNeighbors.get(n.id) ?? []) {
        const rb = rootOf.get(otherId);
        if (rb && rb !== ra && epicSet.has(rb)) {
          addEpicAff(ra, rb, weight);
        }
      }
    }

    const oldRegion = previous?.countryByProject.get(proj);
    const allEpicsKept = Boolean(oldRegion) && rawEpics.every((eid) => keptNodes.has(eid));
    const epics = allEpicsKept
      ? rawEpics
      : orderEpicsBySemanticAffinity(
          rawEpics,
          epicAffinity,
          epicRankPull,
          myRank,
          parsedMs,
          subtreeSize,
        );

    // v0.7 Honest Miroslav Fiedler (1973) Spectral X-Poles:
    // Replace artificial 50/50 slicing with the 2nd eigenvector of the normalized Laplacian L_sym
    // on each project's real Gemma cosine + structural affinity graph.
    const epicTag = new Map<string, string>();
    const projNormUpper = proj.trim().toUpperCase();
    for (const eid of epics) {
      const rawT = extractScopeTag(nodeById.get(eid)?.title ?? "").tag ?? "";
      const primary = rawT.split(/[\s:/_-]+/)[0] || "";
      epicTag.set(eid, primary);
    }

    // Add gentle same-tag affinity ONLY for informative non-project-echo tags (e.g. [INDEX], [EP-01], [TDD])
    // so genuine topic tags reinforce Gemma cosine while mega-tags like [HARNESS] inside HARNESS
    // split honestly along their real Gemma semantic sub-topics!
    for (let i = 0; i < epics.length; i++) {
      const ta = epicTag.get(epics[i]) ?? "";
      if (!ta || ta === projNormUpper) continue;
      for (let j = i + 1; j < epics.length; j++) {
        const tb = epicTag.get(epics[j]) ?? "";
        if (ta === tb) {
          addEpicAff(epics[i], epics[j], 0.95);
        }
      }
    }

    // Nothing to divide when every epic already has its side.
    const fiedler = computeFiedlerBisection(allEpicsKept ? [] : epics, epicAffinity, {
      masses: subtreeSize,
      tags: epicTag,
      timestamps: parsedMs,
    });
    // The sign of an eigenvector is arbitrary: turn it to agree with the sides already on the map.
    let agreement = 0;
    for (const eid of epics) {
      agreement +=
        (keptNodes.get(eid)?.side ?? 0) * (fiedler.sides.get(eid) ?? 0) * (subtreeSize.get(eid) ?? 1);
    }
    const flip = agreement < 0 ? -1 : 1;

    const epicSide = new Map<string, -1 | 1>();
    const epicBoughTag = new Map<string, string>();
    let leftEpicCount = 0;
    let rightEpicCount = 0;

    // Collect titles/tags per hemisphere to derive concise contrastive pole labels (e.g. <- INDEX · EP-01 ->)
    const leftPoleItems: { tag: string; title: string; weight: number }[] = [];
    const rightPoleItems: { tag: string; title: string; weight: number }[] = [];

    for (const eid of epics) {
      const side = (keptNodes.get(eid)?.side || (fiedler.sides.get(eid) ?? 1) * flip) as -1 | 1;
      epicSide.set(eid, side);
      const t = epicTag.get(eid) || projNormUpper;
      epicBoughTag.set(eid, t);
      const mass = subtreeSize.get(eid) ?? 1;
      const title = nodeById.get(eid)?.title ?? "";
      if (side === -1) {
        leftEpicCount++;
        leftPoleItems.push({ tag: epicTag.get(eid) ?? "", title, weight: mass });
      } else {
        rightEpicCount++;
        rightPoleItems.push({ tag: epicTag.get(eid) ?? "", title, weight: mass });
      }
    }

    // Also include direct child titles/tags in hemisphere vocabulary for rich contrastive pole naming
    for (const n of pNodes) {
      const rid = rootOf.get(n.id);
      if (!rid || rid === n.id || !epicSide.has(rid)) continue;
      const side = epicSide.get(rid)!;
      const rawT = extractScopeTag(n.title).tag ?? "";
      const primary = rawT.split(/[\s:/_-]+/)[0] || "";
      const item = { tag: primary, title: n.title, weight: 1 };
      if (side === -1) leftPoleItems.push(item);
      else rightPoleItems.push(item);
    }

    const { leftPoleLabel, rightPoleLabel } = deriveHemispherePoleLabels(
      proj,
      leftPoleItems,
      rightPoleItems,
    );

    // v0.8 Hybrid Compact Radial Tree + Fiedler Semantic Poles (restores Screenshot-2 goblet silhouette!):
    // - Multi-epic projects keep epic roots compactly hugged near the shared vascular centerline
    //   (24..96px, subtly ordered by Fiedler spectrum) while children sweep radially outward
    //   (`1 -> 2 -> 3 -> GOAL`), creating ONE unmistakable living tree with ZERO central void!
    // - Single-epic projects (`THALAMUS-BETA`) anchor honestly right at `relX = 0` (zero fake pole!).
    const relXMap = new Map<string, number>();
    const maxReach = Math.max(250, Math.min(490, 175 + Math.sqrt(pNodes.length) * 17));
    const compressReach = (absX: number): number =>
      absX <= maxReach ? absX : maxReach + Math.log2(1 + (absX - maxReach) / 52) * 36;

    const projectIsOneSided =
      keptNodes.size > 0 && oldRegion
        ? oldRegion.isOneSided
        : epics.length > 0
          ? fiedler.isOneSided
          : pRoots.length <= 5;

    // Normalize Fiedler magnitude gently per hemisphere into u ∈ [0, 1] (core backbone -> outer pole)
    const epicSpectralU = new Map<string, number>();
    for (const s of [-1, 1] as const) {
      const sideEpics = epics.filter((eid) => (epicSide.get(eid) ?? 1) === s);
      if (sideEpics.length <= 1) {
        for (const eid of sideEpics) epicSpectralU.set(eid, 0);
        continue;
      }
      const absVals = sideEpics.map((eid) => Math.abs(fiedler.coords.get(eid) ?? 0));
      const minAbs = Math.min(...absVals);
      const maxAbs = Math.max(...absVals);
      const spanAbs = maxAbs - minAbs;

      const ranked = [...sideEpics].sort((a, b) => {
        const fa = Math.abs(fiedler.coords.get(a) ?? 0);
        const fb = Math.abs(fiedler.coords.get(b) ?? 0);
        if (Math.abs(fa - fb) > 1e-4) return fa - fb;
        return (subtreeSize.get(b) ?? 1) - (subtreeSize.get(a) ?? 1) || (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0);
      });
      ranked.forEach((eid, idx) => {
        const rankU = idx / Math.max(1, ranked.length - 1);
        const contU = spanAbs > 1e-5 ? (Math.abs(fiedler.coords.get(eid) ?? 0) - minAbs) / spanAbs : rankU;
        epicSpectralU.set(eid, rankU * 0.72 + contU * 0.28);
      });
    }

    // Sort epics by subtreeSize descending so heaviest foundational epics hug closest to the vascular river!
    const epicsByMass = [...epics].sort(
      (a, b) => (subtreeSize.get(b) ?? 1) - (subtreeSize.get(a) ?? 1) || (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0),
    );
    const rootLaneY: Record<"-1" | "1", number[]> = { "-1": [], "1": [] };

    const placeRadialSubtree = (
      id: string,
      parentRelX: number,
      side: -1 | 1,
      bTag: string,
      depth: number,
    ) => {
      const signed = side * compressReach(Math.abs(parentRelX));
      relXMap.set(id, signed);
      sideMap.set(id, side);
      boughTagMap.set(id, bTag);

      const kids = (childrenOf.get(id) ?? []).slice();
      if (kids.length === 0) return;

      kids.sort(
        (a, b) =>
          (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0) ||
          (subtreeSize.get(b) ?? 1) - (subtreeSize.get(a) ?? 1) ||
          a.localeCompare(b),
      );

      // Classic Screenshot-2 radial growth step (strictly monotonic outward with depth!)
      const baseStep = Math.max(34, 64 - depth * 7);
      const absParent = Math.abs(signed);

      if (kids.length === 1) {
        placeRadialSubtree(kids[0], absParent + baseStep, side, bTag, depth + 1);
        return;
      }

      const kCount = kids.length;
      const spreadSpan = Math.min(baseStep * 1.46, 20 + kCount * 15);
      for (let i = 0; i < kCount; i++) {
        const frac = kCount === 1 ? 0.5 : i / (kCount - 1);
        const childAbs = absParent + Math.max(28, baseStep * 0.72) + frac * spreadSpan;
        placeRadialSubtree(kids[i], childAbs, side, bTag, depth + 1);
      }
    };

    // Compact root hugging band (24..96px) so the multi-epic project forms ONE coherent tree around trunkX!
    const sideBandOf = (s: -1 | 1): number => {
      if (epics.length <= 1) return 0;
      const cnt = s === -1 ? leftEpicCount : rightEpicCount;
      if (cnt <= 1) return 12;
      return Math.min(54, Math.max(18, Math.sqrt(cnt) * 12));
    };

    for (const eid of epicsByMass) {
      const side = epicSide.get(eid) ?? 1;
      const bTag = epicBoughTag.get(eid) ?? proj.toUpperCase();
      const ey = timeScale.timeToY(parsedMs.get(eid) ?? fallbackMs);
      const lanes = rootLaneY[String(side) as "-1" | "1"];
      let lane = 0;
      while (lane < lanes.length && Math.abs(ey - lanes[lane]) < 26) {
        lane++;
      }
      lanes[lane] = ey;

      // Single-epic project anchors honestly right at relX = 0;
      // Multi-epic projects hug the central vascular river cleanly (24..108px) so branches sweep outward!
      const u = epicSpectralU.get(eid) ?? 0;
      const sideBand = sideBandOf(side);
      const rootAbs =
        epics.length === 1
          ? 0
          : (projectIsOneSided ? 18 : 24) + u * sideBand + Math.min(44, lane * 14);
      placeRadialSubtree(eid, rootAbs, side, bTag, 0);
    }

    // Live re-read: tasks that stay take their old place, a new one stands off its parent by the
    // step the fresh layout gives it, on the side where the parent already is.
    if (oldRegion && keptNodes.size > 0) {
      const freshX = new Map(relXMap);
      const seat = (id: string) => {
        const old = keptNodes.get(id);
        const parent = parentOf.get(id);
        const px = parent ? relXMap.get(parent) : undefined;
        if (old) {
          relXMap.set(id, old.x - oldRegion.trunkX);
          sideMap.set(id, old.side);
          boughTagMap.set(id, old.boughTag);
        } else if (parent && px !== undefined && nodesInProj.has(parent)) {
          const side = sideMap.get(parent) || 1;
          const step = Math.abs(freshX.get(id) ?? 0) - Math.abs(freshX.get(parent) ?? 0);
          relXMap.set(id, side * (Math.abs(px) + Math.max(28, step)));
          sideMap.set(id, side);
        }
        for (const c of childrenOf.get(id) ?? []) if (nodesInProj.has(c)) seat(c);
      };
      for (const n of pNodes) {
        const parent = parentOf.get(n.id);
        if (!parent || !nodesInProj.has(parent)) seat(n.id);
      }
    }

    // Place standalone single tasks quietly nestled near the tree axis / their Gemma semantic neighbor
    const singles = pRoots
      .filter((rid) => (childrenOf.get(rid)?.length ?? 0) === 0)
      .sort((a, b) => (parsedMs.get(a) ?? 0) - (parsedMs.get(b) ?? 0));
    singlesByProject.set(proj, singles);

    singles.forEach((sid, idx) => {
      if (keptNodes.has(sid)) return;
      let sideVote = 0;
      let neighborXSum = 0;
      let neighborWSum = 0;
      let bestTag = "";
      let bestW = 0;
      for (const { otherId, weight } of weightedNeighbors.get(sid) ?? []) {
        const os = sideMap.get(otherId);
        const ox = relXMap.get(otherId);
        if (os && ox !== undefined) {
          sideVote += os * weight;
          neighborXSum += ox * weight;
          neighborWSum += weight;
          if (weight > bestW) {
            bestW = weight;
            bestTag = boughTagMap.get(otherId) ?? "";
          }
        }
      }
      const s: -1 | 1 = projectIsOneSided
        ? 1
        : Math.abs(sideVote) > 0.1
          ? sideVote < 0
            ? -1
            : 1
          : idx % 2 === 0
            ? -1
            : 1;
      const frac = (idx * PHI + 0.17) % 1;
      const barkOffset =
        neighborWSum > 0.1
          ? Math.max(18, Math.min(82, Math.abs(neighborXSum / neighborWSum) * 0.55 + 18 + frac * 24))
          : 18 + frac * 46;
      relXMap.set(sid, s * barkOffset);
      sideMap.set(sid, s);
      boughTagMap.set(sid, bestTag || extractScopeTag(nodeById.get(sid)?.title ?? "").tag || proj.toUpperCase());
    });

    // Gentle same-Y horizontal collision relaxation strictly preserving radial side & depth monotonicity
    const projNodeIds = pNodes.map((n) => n.id);
    const byY = projNodeIds
      .map((id) => ({
        id,
        y: timeScale.timeToY(parsedMs.get(id) ?? fallbackMs),
        depth: depthMap.get(id) ?? 0,
      }))
      .sort((a, b) => a.y - b.y);
    for (let i = 0; i < byY.length; i++) {
      const a = byY[i];
      for (let j = i + 1; j < byY.length && byY[j].y - a.y < 16; j++) {
        const b = byY[j];
        const xa = relXMap.get(a.id) ?? 0;
        const xb = relXMap.get(b.id) ?? 0;
        const sa = sideMap.get(a.id) ?? 1;
        const sb = sideMap.get(b.id) ?? 1;
        if (sa !== sb) continue;
        if (Math.abs(xb - xa) < 19) {
          if (keptNodes.has(a.id) || keptNodes.has(b.id)) continue;
          const target = b.depth >= a.depth ? b.id : a.id;
          const base = relXMap.get(target) ?? 0;
          const s = sideMap.get(target) ?? 1;
          relXMap.set(target, base + s * 19);
        }
      }
    }

    // Beside tasks that stay, only the new one gives way: outward to the first free place.
    if (oldRegion && keptNodes.size > 0) {
      for (const a of byY) {
        if (keptNodes.has(a.id)) continue;
        const s = sideMap.get(a.id) || 1;
        const taken = byY
          .filter((b) => b.id !== a.id && Math.abs(b.y - a.y) < 16)
          .map((b) => relXMap.get(b.id) ?? 0)
          .sort((x, y) => s * (x - y));
        let x = relXMap.get(a.id) ?? 0;
        for (const t of taken) if (Math.abs(t - x) < 19) x = t + s * 19;
        relXMap.set(a.id, x);
      }
    }

    // Measure canopy span around central vascular axis (relX = 0)
    let minRelX = projectIsOneSided ? -38 : -84;
    let maxRelX = 84;
    for (const id of projNodeIds) {
      const rx = relXMap.get(id);
      if (rx === undefined) continue;
      if (rx - 24 < minRelX) minRelX = rx - 24;
      if (rx + 24 > maxRelX) maxRelX = rx + 24;
    }

    // On a live re-read a trunk stays put while its territory still fits; only a real collision pushes
    // it to the right. Another view is laid out anew: a view that needs more width (a time fold around
    // a task, one branch alone) would otherwise leave its gaps on the map for good.
    const fits =
      opts.sameView &&
      oldRegion &&
      (countryRegions.length === 0 ||
        oldRegion.trunkX + minRelX >= countryRegions[countryRegions.length - 1].x1 + COUNTRY_GAP / 4);
    const trunkX = fits ? oldRegion.trunkX : xCursor - minRelX;
    const countryStartX = trunkX + minRelX;
    const countryEndX = trunkX + maxRelX;
    for (const id of projNodeIds) {
      const old = fits ? keptNodes.get(id) : undefined;
      xMap.set(id, old ? old.x : trunkX + (relXMap.get(id) ?? 0));
    }
    const originX = epics.length <= 1 ? ((originTaskId ? xMap.get(originTaskId) : undefined) ?? trunkX) : trunkX;

    const region: CountryRegion = {
      project: proj,
      x0: countryStartX,
      x1: countryEndX,
      cx: trunkX,
      trunkX,
      originX,
      bundledEdgeCount: bundledEdgesByProj.get(proj) ?? 0,
      trunkProfile: [],
      eventTicks: [],
      leftPoleLabel,
      rightPoleLabel,
      leftEpicCount,
      rightEpicCount,
      isOneSided: projectIsOneSided,
      algebraicConnectivity:
        allEpicsKept && oldRegion ? oldRegion.algebraicConnectivity : fiedler.algebraicConnectivity,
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
    xCursor = countryEndX + COUNTRY_GAP;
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
      side: sideMap.get(n.id) ?? 0,
      boughTag: boughTagMap.get(n.id) ?? proj.toUpperCase(),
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

  // 9. Compute BranchSummary envelopes, domain/phase facets, branching vs isolated counts,
  //    and v0.7 Data-Driven Vascular Project Trunk profiles (ZERO fake edges!).
  const domainCounts = new Map<string, number>();
  const phaseCounts = new Map<string, number>();
  const membersByRoot = new Map<string, LayoutNode[]>();
  const nodesInGroup = new Map<string, LayoutNode[]>();
  let isolatedSingleCount = 0;
  let longSpanParentCount = 0;

  // Collect real vascular edge intervals per project:
  // (a) real task_edges crossing height y, plus
  // (b) real long-span parent->child links (deltaDays > 3) riding inside the trunk via Holten trunk-hugging.
  const vascularSpansByProj = new Map<string, [number, number][]>();
  const pushVascularSpan = (projKey: string, yA: number, yB: number) => {
    const lo = Math.min(yA, yB);
    const hi = Math.max(yA, yB);
    if (!vascularSpansByProj.has(projKey)) vascularSpansByProj.set(projKey, []);
    vascularSpansByProj.get(projKey)!.push([lo, hi]);
  };

  for (const e of edges) {
    const a = byId.get(e.source_id);
    const b = byId.get(e.target_id);
    if (!a || !b) continue;
    pushVascularSpan(a.groupKey, a.y, b.y);
    if (b.groupKey !== a.groupKey) pushVascularSpan(b.groupKey, a.y, b.y);
  }

  for (const ln of layoutNodes) {
    const dom = normFacet(ln.node.domain);
    const ph = normFacet(ln.node.phase_type);
    if (dom !== "(none)") domainCounts.set(dom, (domainCounts.get(dom) ?? 0) + 1);
    if (ph !== "(none)") phaseCounts.set(ph, (phaseCounts.get(ph) ?? 0) + 1);

    if (!membersByRoot.has(ln.rootId)) membersByRoot.set(ln.rootId, []);
    membersByRoot.get(ln.rootId)!.push(ln);

    if (!nodesInGroup.has(ln.groupKey)) nodesInGroup.set(ln.groupKey, []);
    nodesInGroup.get(ln.groupKey)!.push(ln);

    if (ln.parentId) {
      const parent = byId.get(ln.parentId);
      if (parent) {
        const deltaDays = Math.abs(ln.createdMs - parent.createdMs) / DAY_MS;
        if (deltaDays > 3) {
          longSpanParentCount++;
          pushVascularSpan(ln.groupKey, parent.y, ln.y);
          if (parent.groupKey !== ln.groupKey) {
            pushVascularSpan(parent.groupKey, parent.y, ln.y);
          }
        }
      }
    }

    if (ln.parentId === null && ln.subtreeSize === 1 && ln.edgeCount === 0) {
      isolatedSingleCount++;
    }
  }

  // Compute sampled vertical vascular trunkProfile (24 stations) + Edward Tufte Rug-Plot
  // Per-Project Event Ticks strictly from THIS project's own task timestamps!
  const TRUNK_SAMPLES = 24;
  for (const reg of countryRegions) {
    const groupNodes = nodesInGroup.get(reg.project) ?? [];
    const epicIdSet = new Set(reg.epicIds);

    // Build honest Per-Project Tufte Rug-Plot ticks (clustered only when world Y differs by <= 1.1px)
    const sortedGroup = [...groupNodes].sort((a, b) => a.createdMs - b.createdMs);
    const ticks: ProjectEventTick[] = [];
    for (const gn of sortedGroup) {
      const isEpicBirth = gn.parentId === null && epicIdSet.has(gn.id);
      const isAlert = ALERT_STATUSES.has(gn.node.status);
      const prev = ticks[ticks.length - 1];
      if (prev && Math.abs(gn.y - prev.y) <= 1.1) {
        const nextCount = prev.count + 1;
        prev.y = (prev.y * prev.count + gn.y) / nextCount;
        prev.ms = Math.round((prev.ms * prev.count + gn.createdMs) / nextCount);
        prev.count = nextCount;
        if (isEpicBirth) prev.epicBirthCount++;
        if (gn.isActiveAgent) prev.hasActive = true;
        if (isAlert) prev.hasAlert = true;
        if (prev.dominantSide !== gn.side) prev.dominantSide = 0;
      } else {
        ticks.push({
          y: gn.y,
          ms: gn.createdMs,
          count: 1,
          epicBirthCount: isEpicBirth ? 1 : 0,
          hasActive: gn.isActiveAgent,
          hasAlert: isAlert,
          dominantSide: gn.side,
        });
      }
    }
    reg.eventTicks = ticks;

    const spanY = Math.abs(reg.latestY - reg.originY);
    if (spanY < 1 || reg.count === 0) {
      reg.trunkProfile = [
        { y: reg.originY, t: 0, cx: reg.originX, halfWidth: 2.2, activeLineages: 0, bundledEdges: 0 },
        { y: reg.latestY, t: 1, cx: reg.originX, halfWidth: 1.8, activeLineages: 0, bundledEdges: 0 },
      ];
      continue;
    }

    // Real branching lineage spans (from earliest node to latest node of each branching tree in this project)
    const lineageSpans: [number, number][] = [];
    for (const eid of reg.epicIds) {
      const mems = membersByRoot.get(eid);
      if (!mems || mems.length < 2) continue;
      let lo = Infinity;
      let hi = -Infinity;
      for (const m of mems) {
        if (m.y < lo) lo = m.y;
        if (m.y > hi) hi = m.y;
        if (m.endY !== null) {
          if (m.endY < lo) lo = m.endY;
          if (m.endY > hi) hi = m.endY;
        }
      }
      if (Number.isFinite(lo) && Number.isFinite(hi)) lineageSpans.push([lo, hi]);
    }
    const vSpans = vascularSpansByProj.get(reg.project) ?? [];
    const stepAbs = spanY / Math.max(1, TRUNK_SAMPLES - 1);
    const localWindow = Math.max(14, stepAbs * 0.9);

    const rawActive: number[] = new Array(TRUNK_SAMPLES).fill(0);
    const rawBundled: number[] = new Array(TRUNK_SAMPLES).fill(0);
    const rawFlow: number[] = new Array(TRUNK_SAMPLES).fill(0);
    const rawCx: number[] = new Array(TRUNK_SAMPLES).fill(reg.originX);
    const yStations: number[] = new Array(TRUNK_SAMPLES).fill(0);

    for (let k = 0; k < TRUNK_SAMPLES; k++) {
      const frac = k / (TRUNK_SAMPLES - 1);
      const yk = reg.originY + (reg.latestY - reg.originY) * frac;
      yStations[k] = yk;

      let act = 0;
      for (let i = 0; i < lineageSpans.length; i++) {
        const [lo, hi] = lineageSpans[i];
        if (yk >= lo - 2 && yk <= hi + 2) act++;
      }

      let bnd = 0;
      for (let i = 0; i < vSpans.length; i++) {
        const [lo, hi] = vSpans[i];
        if (yk >= lo - 2 && yk <= hi + 2) bnd++;
      }

      let localBurst = 0;
      let cxSum = 0;
      let cxW = 0;
      const centroidWindow = Math.max(localWindow * 2.2, 42);
      for (let i = 0; i < groupNodes.length; i++) {
        const gn = groupNodes[i];
        const dyDist = Math.abs(gn.y - yk);
        if (dyDist <= localWindow) localBurst++;
        if (dyDist <= centroidWindow) {
          const wNode = (1 - dyDist / (centroidWindow + 1)) * (1 + Math.sqrt(gn.subtreeSize) * 0.4);
          cxSum += gn.x * wNode;
          cxW += wNode;
        }
      }

      rawActive[k] = act;
      rawBundled[k] = bnd;
      rawCx[k] = cxW > 1e-4 ? cxSum / cxW : reg.cx;
      // Honest vascular flow: real open lineages + real bundled edges + local real task burst (zero fake edges!)
      rawFlow[k] = act * 1.15 + bnd * 0.72 + localBurst * 0.28;
    }

    // 2-pass gentle 3-tap binomial smoothing for organic contours & winding centerline cx(y)
    let smooth = rawFlow.slice();
    let smoothCx = rawCx.slice();
    for (let pass = 0; pass < 2; pass++) {
      const next = smooth.slice();
      const nextCx = smoothCx.slice();
      for (let k = 0; k < TRUNK_SAMPLES; k++) {
        const prev = smooth[Math.max(0, k - 1)];
        const curr = smooth[k];
        const after = smooth[Math.min(TRUNK_SAMPLES - 1, k + 1)];
        next[k] = prev * 0.25 + curr * 0.5 + after * 0.25;
        const pCx = smoothCx[Math.max(0, k - 1)];
        const cCx = smoothCx[k];
        const aCx = smoothCx[Math.min(TRUNK_SAMPLES - 1, k + 1)];
        nextCx[k] = pCx * 0.25 + cCx * 0.5 + aCx * 0.25;
      }
      smooth = next;
      smoothCx = nextCx;
    }

    // Leonardo da Vinci area-preserving vascular density + winding centerline cx(y)
    reg.trunkProfile = yStations.map((yk, k) => {
      const t = k / (TRUNK_SAMPLES - 1);
      const baseHalf = Math.min(11.5, 1.85 + Math.sqrt(Math.max(0, smooth[k])) * 1.48);
      const halfWidth = k === 0 ? Math.min(13.5, baseHalf * 1.24) : baseHalf;
      return {
        y: yk,
        t,
        cx: Math.round(smoothCx[k] * 100) / 100,
        halfWidth: Math.round(halfWidth * 100) / 100,
        activeLineages: rawActive[k],
        bundledEdges: rawBundled[k],
      };
    });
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
    affinity: weightedNeighbors,
    countries: countryRegions,
    countryByProject,
    branches,
    branchByRoot,
    domains,
    phases,
    branchingNodeCount: layoutNodes.length - isolatedSingleCount,
    isolatedSingleCount,
    longSpanParentCount,
    semanticPairCount: activeSemanticPairs.length,
    semanticSource,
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

/**
 * Pure 1-click Focus Bloom target coordinate solver:
 * - Widens the focused tree horizontally into an uncrowded botanical fan (strictly preserving Y = time!).
 * - Smoothly pulls distant 1-hop `task_edges` relatives to the left/right flanks of the focused tree
 *   so the entire related family can be read at a comfortable zoom without zooming out across the board.
 */
export function computeFocusBloomTargets(
  layout: MaceLayout,
  focusIds: string[],
  selectedEdge: SelectedEdge | null = null,
): FocusBloomResult | null {
  const validFocus = focusIds.filter((id) => layout.byId.has(id));
  if (validFocus.length === 0) return null;

  const coreRootIds = new Set<string>();
  for (const id of validFocus) {
    const ln = layout.byId.get(id)!;
    coreRootIds.add(ln.rootId);
  }
  if (selectedEdge) {
    const a = selectedEdge.kind === "parent" ? selectedEdge.parentId : selectedEdge.edge.source_id;
    const b = selectedEdge.kind === "parent" ? selectedEdge.childId : selectedEdge.edge.target_id;
    if (layout.byId.has(a)) coreRootIds.add(layout.byId.get(a)!.rootId);
    if (layout.byId.has(b)) coreRootIds.add(layout.byId.get(b)!.rootId);
  }

  // Primary root = root of first focusId (its tree stays anchored at its true map X)
  const primaryNode = layout.byId.get(validFocus[0])!;
  const primaryRootId = primaryNode.rootId;
  const primaryRoot = layout.byId.get(primaryRootId) ?? primaryNode;
  const anchorX = primaryRoot.x;

  // Collect core tree members of primary root
  const coreSet = collectBranchIds(layout, primaryRootId, false);
  const targets = new Map<string, { x: number; y: number; pulled: boolean }>();

  // Gather 1-hop task_edges relatives outside the core tree (and other endpoint if selectedEdge)
  // early so any strictly monotonic local Y decompression covers core + flanks consistently.
  const relativeIds = new Set<string>();
  for (const id of coreSet) {
    for (const e of layout.edgesByNode.get(id) ?? []) {
      const other = e.source_id === id ? e.target_id : e.source_id;
      if (!coreSet.has(other) && layout.byId.has(other)) {
        relativeIds.add(other);
      }
    }
  }
  if (selectedEdge) {
    const a = selectedEdge.kind === "parent" ? selectedEdge.parentId : selectedEdge.edge.source_id;
    const b = selectedEdge.kind === "parent" ? selectedEdge.childId : selectedEdge.edge.target_id;
    if (!coreSet.has(a) && layout.byId.has(a)) relativeIds.add(a);
    if (!coreSet.has(b) && layout.byId.has(b)) relativeIds.add(b);
  }

  // Strictly monotonic local vertical decompression for Temporal Focus Bloom:
  // Engages ONLY when the focused tree has a genuinely crushed temporal burst:
  //  (a) >= 5 core tasks packed within a 16px vertical ribbon, OR
  //  (b) a parent -> child pair with distinct timestamps squeezed closer than 4px vertically.
  // Well-spaced trees keep exact raw map Y (0.000px change). Strictly preserves createdMs order
  // and layout.timeScale.direction.
  const yOverride = new Map<string, number>();
  let yDecompressed = false;
  let localTimeTicks: { ms: number; y: number }[] | undefined;

  const coreChron = [...coreSet]
    .map((id) => layout.byId.get(id))
    .filter((ln): ln is LayoutNode => Boolean(ln))
    .sort((a, b) => a.createdMs - b.createdMs || a.id.localeCompare(b.id));

  let maxBurstIn16Px = 0;
  let leftIdx = 0;
  const coreByY = [...coreChron].sort((a, b) => a.y - b.y);
  for (let rightIdx = 0; rightIdx < coreByY.length; rightIdx++) {
    while (coreByY[rightIdx].y - coreByY[leftIdx].y > 16) leftIdx++;
    const count = rightIdx - leftIdx + 1;
    if (count > maxBurstIn16Px) maxBurstIn16Px = count;
  }
  let hasCrushedParentChild = false;
  for (const ln of coreChron) {
    if (!ln.parentId || !coreSet.has(ln.parentId)) continue;
    const p = layout.byId.get(ln.parentId);
    if (p && ln.createdMs !== p.createdMs && Math.abs(ln.y - p.y) < 4) {
      hasCrushedParentChild = true;
      break;
    }
  }

  if ((maxBurstIn16Px >= 5 || hasCrushedParentChild) && coreChron.length >= 2) {
    const allIds = new Set<string>([...coreSet, ...relativeIds]);
    const allChron = [...allIds]
      .map((id) => layout.byId.get(id))
      .filter((ln): ln is LayoutNode => Boolean(ln))
      .sort((a, b) => a.createdMs - b.createdMs || a.id.localeCompare(b.id));

    type TimeGroup = { ms: number; rawY: number; ids: string[] };
    const groups: TimeGroup[] = [];
    for (const ln of allChron) {
      const last = groups[groups.length - 1];
      if (last && last.ms === ln.createdMs) {
        last.ids.push(ln.id);
      } else {
        groups.push({ ms: ln.createdMs, rawY: ln.y, ids: [ln.id] });
      }
    }

    if (groups.length >= 2) {
      const dirSign = layout.timeScale.direction === "up" ? -1 : 1;
      const minStep = Math.max(5.5, Math.min(11, 240 / groups.length));
      const mappedU: number[] = new Array(groups.length);
      mappedU[0] = 0;
      for (let i = 1; i < groups.length; i++) {
        const rawGap = Math.abs(groups[i].rawY - groups[i - 1].rawY);
        const macroGap = rawGap <= 60 ? rawGap : 60 + 48 * Math.log1p((rawGap - 60) / 48);
        mappedU[i] = mappedU[i - 1] + dirSign * (minStep + macroGap);
      }

      const primaryGroupIdx = groups.findIndex((g) => g.ids.includes(primaryNode.id));
      const anchorU = primaryGroupIdx >= 0 ? mappedU[primaryGroupIdx] : mappedU[0];
      const shiftY = primaryNode.y - anchorU;

      for (let i = 0; i < groups.length; i++) {
        const y = mappedU[i] + shiftY;
        for (const id of groups[i].ids) yOverride.set(id, y);
      }
      yDecompressed = true;

      // Build honest ruler ticks (first task of each distinct UTC calendar day + final timestamp)
      const dayKey = (ms: number) => {
        const d = new Date(ms);
        return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
      };
      const seenDays = new Set<string>();
      localTimeTicks = [];
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        const dk = dayKey(g.ms);
        if (!seenDays.has(dk)) {
          seenDays.add(dk);
          localTimeTicks.push({ ms: g.ms, y: mappedU[i] + shiftY });
        }
      }
      const lastG = groups[groups.length - 1];
      const lastY = mappedU[groups.length - 1] + shiftY;
      const lastTick = localTimeTicks[localTimeTicks.length - 1];
      if (lastTick && Math.abs(lastY - lastTick.y) >= 28) {
        localTimeTicks.push({ ms: lastG.ms, y: lastY });
      }
    }
  }

  const yOf = (ln: LayoutNode): number => yOverride.get(ln.id) ?? ln.y;

  // Generous yet recognizable horizontal bloom layout for the focused tree
  const BLOOM_LEAF_STEP = 60;
  const bloomWidth = new Map<string, number>();
  const calcBloomW = (id: string): number => {
    const ln = layout.byId.get(id);
    if (!ln || ln.childrenIds.length === 0) {
      bloomWidth.set(id, BLOOM_LEAF_STEP);
      return BLOOM_LEAF_STEP;
    }
    let sum = 0;
    for (const c of ln.childrenIds) sum += calcBloomW(c);
    const capped =
      sum > BLOOM_LEAF_STEP * 8
        ? BLOOM_LEAF_STEP * (8 + Math.log2(sum / (BLOOM_LEAF_STEP * 8)) * 3.2)
        : sum;
    const w = Math.max(BLOOM_LEAF_STEP * 1.4, capped);
    bloomWidth.set(id, w);
    return w;
  };
  calcBloomW(primaryRootId);

  const placeBloom = (id: string, cx: number, availW: number, depth: number) => {
    const ln = layout.byId.get(id);
    if (!ln) return;
    targets.set(id, { x: cx, y: yOf(ln), pulled: false });
    if (ln.childrenIds.length === 0) return;
    const kids = [...ln.childrenIds].sort((a, b) => {
      const la = layout.byId.get(a);
      const lb = layout.byId.get(b);
      return (la?.x ?? 0) - (lb?.x ?? 0) || (la?.createdMs ?? 0) - (lb?.createdMs ?? 0);
    });
    if (kids.length === 1) {
      // Sweeps outward along the bough's natural hemisphere during Focus Bloom (1 -> 2 -> 3 -> GOAL)
      const dirSide = ln.side !== 0 ? ln.side : depth % 2 === 0 ? 1 : -1;
      placeBloom(kids[0], cx + dirSide * 44, availW, depth + 1);
      return;
    }
    const rawTotal = kids.reduce((acc, k) => acc + (bloomWidth.get(k) ?? BLOOM_LEAF_STEP), 0);
    const span = Math.max(availW, Math.min(rawTotal, BLOOM_LEAF_STEP * 10));
    const scale = rawTotal > 0 ? span / rawTotal : 1;
    let left = cx - span / 2;
    for (const k of kids) {
      const kw = (bloomWidth.get(k) ?? BLOOM_LEAF_STEP) * scale;
      placeBloom(k, left + kw / 2, kw * 0.94, depth + 1);
      left += kw;
    }
  };
  placeBloom(primaryRootId, anchorX, bloomWidth.get(primaryRootId) ?? BLOOM_LEAF_STEP, 0);

  // Relax any tight horizontal collisions among bloomed nodes at nearly identical Y
  const coreNodes = [...coreSet]
    .map((id) => ({ id, pos: targets.get(id)! }))
    .filter((item) => Boolean(item.pos))
    .sort((a, b) => a.pos.y - b.pos.y || a.pos.x - b.pos.x);
  for (let i = 0; i < coreNodes.length; i++) {
    for (let j = i + 1; j < coreNodes.length && Math.abs(coreNodes[j].pos.y - coreNodes[i].pos.y) < 22; j++) {
      const dx = coreNodes[j].pos.x - coreNodes[i].pos.x;
      if (Math.abs(dx) < 52) {
        const push = (52 - Math.abs(dx)) * 0.52;
        const dir = dx >= 0 ? 1 : -1;
        coreNodes[i].pos.x -= dir * push;
        coreNodes[j].pos.x += dir * push;
      }
    }
  }

  // Pin the EXACT clicked node to its true map X so the tree blooms smoothly around what the user clicked
  const clickedPos = targets.get(primaryNode.id);
  if (clickedPos) {
    const shiftX = primaryNode.x - clickedPos.x;
    if (Math.abs(shiftX) > 0.01) {
      for (const id of coreSet) {
        const p = targets.get(id);
        if (p) p.x += shiftX;
      }
    }
  }

  let coreMinX = Infinity;
  let coreMaxX = -Infinity;
  for (const id of coreSet) {
    const p = targets.get(id);
    if (!p) continue;
    if (p.x < coreMinX) coreMinX = p.x;
    if (p.x > coreMaxX) coreMaxX = p.x;
  }
  if (!Number.isFinite(coreMinX)) {
    coreMinX = anchorX - 40;
    coreMaxX = anchorX + 40;
  }

  // Pull distant relatives cleanly onto left/right flanks while keeping monotonic chronological Y
  const leftFlank: LayoutNode[] = [];
  const rightFlank: LayoutNode[] = [];
  const pulledSet = new Set<string>();
  const FLANK_MARGIN = 112;

  for (const rid of relativeIds) {
    const rel = layout.byId.get(rid);
    if (!rel) continue;
    if (rel.x < coreMinX - FLANK_MARGIN * 0.7) {
      leftFlank.push(rel);
    } else if (rel.x > coreMaxX + FLANK_MARGIN * 0.7) {
      rightFlank.push(rel);
    } else {
      // Already close: nudge just outside core bbox if overlapping core
      const targetX =
        rel.x <= anchorX
          ? Math.min(rel.x, coreMinX - 68)
          : Math.max(rel.x, coreMaxX + 68);
      targets.set(rid, { x: targetX, y: yOf(rel), pulled: Math.abs(targetX - rel.x) > 8 });
      if (Math.abs(targetX - rel.x) > 8) pulledSet.add(rid);
    }
  }

  const placeFlank = (items: LayoutNode[], side: -1 | 1) => {
    items.sort((a, b) => yOf(a) - yOf(b) || a.id.localeCompare(b.id));
    const laneLastY: number[] = [];
    for (const item of items) {
      const iy = yOf(item);
      let lane = 0;
      while (lane < laneLastY.length && Math.abs(iy - laneLastY[lane]) < 34) {
        lane++;
      }
      laneLastY[lane] = iy;
      const baseX = side === -1 ? coreMinX - FLANK_MARGIN : coreMaxX + FLANK_MARGIN;
      const tx = baseX + side * lane * 56;
      targets.set(item.id, { x: tx, y: iy, pulled: true });
      pulledSet.add(item.id);
    }
  };
  placeFlank(leftFlank, -1);
  placeFlank(rightFlank, 1);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const frameIds: string[] = [];
  for (const [id, p] of targets.entries()) {
    frameIds.push(id);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  return {
    targets,
    coreSet,
    pulledSet,
    frameIds,
    bloomBounds: {
      minX: Number.isFinite(minX) ? minX : anchorX - 60,
      maxX: Number.isFinite(maxX) ? maxX : anchorX + 60,
      minY: Number.isFinite(minY) ? minY : primaryNode.y - 60,
      maxY: Number.isFinite(maxY) ? maxY : primaryNode.y + 60,
    },
    ...(yDecompressed ? { yDecompressed: true, localTimeTicks } : {}),
  };
}
