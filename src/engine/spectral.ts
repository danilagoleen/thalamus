/**
 * Pure TypeScript Spectral Graph Bisection (Miroslav Fiedler, 1973) &
 * Danny Holten (2006) Time-Proportional Trunk-Hugging math.
 *
 * References:
 * - Fiedler, M. (1973). "Algebraic Connectivity of Graphs."
 *   Czechoslovak Mathematical Journal, 23(2), 298-305.
 * - Shi, J., & Malik, J. (2000). "Normalized Cuts and Image Segmentation."
 *   IEEE TPAMI, 22(8), 888-905.
 * - Holten, D. (2006). "Hierarchical Edge Bundles: Visualization of Adjacency Relations
 *   in Hierarchical Data." IEEE TVCG (InfoVis), 12(5), 741-748.
 */

export type FiedlerBisectionResult = {
  /** Hemisphere assignment per ID: -1 (left pole) or +1 (right pole). */
  sides: Map<string, -1 | 1>;
  /** Continuous 1D Fiedler coordinate per ID (ordered along the semantic spectrum). */
  coords: Map<string, number>;
  /** Normalized Laplacian algebraic connectivity λ₂ ∈ [0, 2] of the primary component. */
  algebraicConnectivity: number;
  /** True when the project is genuinely a single cohesive topic and grows honestly one-sided. */
  isOneSided: boolean;
  /** Count of disconnected affinity components detected. */
  componentCount: number;
};

/**
 * Compute the 2nd eigenvector (Fiedler vector) of the symmetric normalized Laplacian
 * L_sym = I - D^{-1/2} W D^{-1/2} on a single connected component via deflated power iteration
 * on the shifted positive-semidefinite operator M = 0.5 * (I + D^{-1/2} W D^{-1/2}).
 *
 * Returns generalized Fiedler coordinates f = D^{-1/2} v₁ (exact Shi-Malik normalized cut vector)
 * and normalized algebraic connectivity λ₂ = 2 * (1 - μ₁).
 */
function solveConnectedFiedler(
  compIds: string[],
  adj: number[][],
): { coords: number[]; lambda2: number } {
  const n = compIds.length;
  if (n <= 1) return { coords: [0], lambda2: 0 };

  const deg = new Float64Array(n);
  let totalDeg = 0;
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let j = 0; j < n; j++) {
      if (i !== j) d += adj[i][j];
    }
    deg[i] = Math.max(d, 1e-9);
    totalDeg += deg[i];
  }

  const invSqrtDeg = new Float64Array(n);
  const v0 = new Float64Array(n);
  const normV0 = Math.sqrt(totalDeg) || 1;
  for (let i = 0; i < n; i++) {
    invSqrtDeg[i] = 1 / Math.sqrt(deg[i]);
    v0[i] = Math.sqrt(deg[i]) / normV0;
  }

  // Deterministic non-uniform initial vector (strictly reproducible across runs)
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const frac = ((i + 1) * 0.618033988749895) % 1;
    x[i] = frac - 0.5 + (i % 2 === 0 ? 0.13 : -0.09);
  }

  const deflateAndNormalize = (vec: Float64Array): number => {
    let dot = 0;
    for (let i = 0; i < n; i++) dot += vec[i] * v0[i];
    let normSq = 0;
    for (let i = 0; i < n; i++) {
      vec[i] -= dot * v0[i];
      normSq += vec[i] * vec[i];
    }
    const norm = Math.sqrt(normSq);
    if (norm > 1e-12) {
      for (let i = 0; i < n; i++) vec[i] /= norm;
    }
    return norm;
  };

  if (deflateAndNormalize(x) < 1e-12) {
    // Fallback orthogonal seed
    x[0] = 1;
    x[n - 1] = -1;
    deflateAndNormalize(x);
  }

  const y = new Float64Array(n);
  const MAX_ITERS = 72;
  for (let iter = 0; iter < MAX_ITERS; iter++) {
    for (let i = 0; i < n; i++) {
      let sum = 0;
      const row = adj[i];
      const isi = invSqrtDeg[i];
      for (let j = 0; j < n; j++) {
        if (i !== j && row[j] > 0) {
          sum += row[j] * isi * invSqrtDeg[j] * x[j];
        }
      }
      // M = 0.5 * (I + A_norm) has all eigenvalues in [0, 1] and μ₁ = 1 - λ₂/2
      y[i] = 0.5 * (x[i] + sum);
    }
    const norm = deflateAndNormalize(y);
    if (norm < 1e-12) break;
    let diffSq = 0;
    for (let i = 0; i < n; i++) {
      const d = y[i] - x[i];
      diffSq += d * d;
      x[i] = y[i];
    }
    if (diffSq < 1e-12) break;
  }

  // Rayleigh quotient μ₁ = x^T M x -> λ₂ = 2 * (1 - μ₁)
  let rayleigh = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const row = adj[i];
    const isi = invSqrtDeg[i];
    for (let j = 0; j < n; j++) {
      if (i !== j && row[j] > 0) {
        sum += row[j] * isi * invSqrtDeg[j] * x[j];
      }
    }
    const mx_i = 0.5 * (x[i] + sum);
    rayleigh += x[i] * mx_i;
  }
  const lambda2 = Math.max(0, Math.min(2, 2 * (1 - rayleigh)));

  // Generalized Fiedler coordinates f = D^{-1/2} v₁
  const coords: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    coords[i] = x[i] * invSqrtDeg[i];
  }
  return { coords, lambda2 };
}

/**
 * Partition a project's branching epics into honest semantic hemispheres (-1 left, +1 right)
 * using Miroslav Fiedler's 1D spectral vector on the Gemma cosine + structural affinity graph.
 *
 * Honesty guarantees:
 * - Zero artificial 50/50 slicing of a small single-topic project: if a project has <= 1 epic
 *   OR <= 3 tightly unified epics sharing one scope tag with no spectral bottleneck, it returns
 *   `isOneSided = true` and places all epics honestly on the right hemisphere (+1).
 * - Disconnected semantic components are never scrambled: distinct components map cleanly to
 *   opposing poles (exact λ₂ = 0 nullspace bisection), and if one dominant component holds >= 65%
 *   of mass, Fiedler splits that dominant component internally along its real Gemma spectrum.
 */
export function computeFiedlerBisection(
  ids: string[],
  affinity: Map<string, Map<string, number>>,
  opts?: {
    masses?: Map<string, number>;
    tags?: Map<string, string>;
    timestamps?: Map<string, number>;
  },
): FiedlerBisectionResult {
  const sides = new Map<string, -1 | 1>();
  const coords = new Map<string, number>();

  if (ids.length === 0) {
    return { sides, coords, algebraicConnectivity: 0, isOneSided: true, componentCount: 0 };
  }

  if (ids.length === 1) {
    sides.set(ids[0], 1);
    coords.set(ids[0], 1);
    return { sides, coords, algebraicConnectivity: 0, isOneSided: true, componentCount: 1 };
  }

  const masses = opts?.masses ?? new Map<string, number>();
  const tags = opts?.tags ?? new Map<string, string>();
  const timestamps = opts?.timestamps ?? new Map<string, number>();
  const idSet = new Set(ids);

  const getWeight = (a: string, b: string): number => {
    if (a === b) return 0;
    const w1 = affinity.get(a)?.get(b) ?? 0;
    const w2 = affinity.get(b)?.get(a) ?? 0;
    return Math.max(0, (w1 + w2) * 0.5);
  };

  // Check honest single-topic small project gate BEFORE forcing any split
  const distinctNonEmptyTags = new Set<string>();
  for (const id of ids) {
    const t = (tags.get(id) ?? "").trim();
    if (t) distinctNonEmptyTags.add(t);
  }

  // Find connected components on positive affinity edges
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const startId of ids) {
    if (visited.has(startId)) continue;
    const comp: string[] = [];
    const queue = [startId];
    visited.add(startId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      const neigh = affinity.get(cur);
      if (!neigh) continue;
      for (const [other, w] of neigh.entries()) {
        if (w > 1e-6 && idSet.has(other) && !visited.has(other)) {
          visited.add(other);
          queue.push(other);
        }
      }
    }
    components.push(comp);
  }

  // Helper to solve Fiedler on a connected subset of IDs
  const solveSubset = (subset: string[]) => {
    const m = subset.length;
    const adj: number[][] = Array.from({ length: m }, () => new Array(m).fill(0));
    let minPair = Infinity;
    let maxPair = 0;
    let pairCount = 0;
    for (let i = 0; i < m; i++) {
      for (let j = i + 1; j < m; j++) {
        const w = getWeight(subset[i], subset[j]);
        adj[i][j] = w;
        adj[j][i] = w;
        if (w > 0) {
          pairCount++;
          if (w < minPair) minPair = w;
          if (w > maxPair) maxPair = w;
        }
      }
    }
    const maxPossiblePairs = (m * (m - 1)) / 2;
    const density = maxPossiblePairs > 0 ? pairCount / maxPossiblePairs : 0;
    const { coords: fVec, lambda2 } = solveConnectedFiedler(subset, adj);
    return { fVec, lambda2, density, minPair: Number.isFinite(minPair) ? minPair : 0, maxPair };
  };

  let algebraicConnectivity = 0;

  if (components.length === 1) {
    const comp = components[0];
    const { fVec, lambda2, density, minPair, maxPair } = solveSubset(comp);
    algebraicConnectivity = lambda2;

    // Honest one-sided gate: small unified single-topic cluster with no spectral bottleneck
    // (e.g. a 2-3 epic clique all sharing one scope tag and uniform similarity).
    const isNearUniformClique =
      density >= 0.99 && maxPair > 0 && minPair / maxPair >= 0.72 && lambda2 >= 0.95;
    if (
      (comp.length <= 3 && distinctNonEmptyTags.size <= 1 && isNearUniformClique) ||
      (comp.length <= 2 && distinctNonEmptyTags.size <= 1 && lambda2 >= 0.98)
    ) {
      for (const id of comp) {
        sides.set(id, 1);
        coords.set(id, 1);
      }
      return {
        sides,
        coords,
        algebraicConnectivity: lambda2,
        isOneSided: true,
        componentCount: 1,
      };
    }

    for (let i = 0; i < comp.length; i++) {
      const val = fVec[i];
      coords.set(comp[i], val);
      sides.set(comp[i], val < 0 ? -1 : 1);
    }
  } else {
    // Multiple disconnected components (exact λ₂ = 0 on the full graph)
    // If tiny project (<= 3 epics) with a single tag and ZERO semantic links at all, grow honestly one-sided!
    if (ids.length <= 3 && distinctNonEmptyTags.size <= 1) {
      let anyEdge = false;
      for (const a of ids) {
        for (const b of ids) {
          if (a !== b && getWeight(a, b) > 0) {
            anyEdge = true;
            break;
          }
        }
        if (anyEdge) break;
      }
      if (!anyEdge) {
        for (const id of ids) {
          sides.set(id, 1);
          coords.set(id, 1);
        }
        return {
          sides,
          coords,
          algebraicConnectivity: 0,
          isOneSided: true,
          componentCount: components.length,
        };
      }
    }

    const compInfo = components
      .map((members) => {
        const mass = members.reduce((acc, id) => acc + (masses.get(id) ?? 1), 0);
        const minTs = members.reduce((acc, id) => Math.min(acc, timestamps.get(id) ?? Infinity), Infinity);
        return { members, mass, minTs };
      })
      .sort((a, b) => b.mass - a.mass || a.minTs - b.minTs || a.members[0].localeCompare(b.members[0]));

    const totalMass = compInfo.reduce((acc, c) => acc + c.mass, 0);
    const largest = compInfo[0];

    if (largest.members.length >= 3 && totalMass > 0 && largest.mass >= totalMass * 0.65) {
      // One dominant connected component holds >= 65% of project mass:
      // split the dominant component along its genuine Fiedler spectrum, then place small isolated
      // components onto matching tag side or lighter pole.
      const { fVec, lambda2 } = solveSubset(largest.members);
      algebraicConnectivity = lambda2;
      let leftMass = 0;
      let rightMass = 0;
      const tagSideVotes = new Map<string, number>();

      for (let i = 0; i < largest.members.length; i++) {
        const id = largest.members[i];
        const val = fVec[i];
        const s: -1 | 1 = val < 0 ? -1 : 1;
        coords.set(id, val);
        sides.set(id, s);
        const m = masses.get(id) ?? 1;
        if (s === -1) leftMass += m;
        else rightMass += m;
        const t = (tags.get(id) ?? "").trim();
        if (t) tagSideVotes.set(t, (tagSideVotes.get(t) ?? 0) + s * m);
      }

      for (let k = 1; k < compInfo.length; k++) {
        const ci = compInfo[k];
        let vote = 0;
        for (const id of ci.members) {
          const t = (tags.get(id) ?? "").trim();
          if (t && tagSideVotes.has(t)) vote += tagSideVotes.get(t)!;
        }
        const s: -1 | 1 = Math.abs(vote) > 0.1 ? (vote < 0 ? -1 : 1) : leftMass <= rightMass ? -1 : 1;
        if (s === -1) leftMass += ci.mass;
        else rightMass += ci.mass;
        for (const id of ci.members) {
          sides.set(id, s);
          coords.set(id, s * (0.2 + k * 0.05));
        }
      }
    } else {
      // Multiple comparable disconnected semantic islands: exact zero-cut component bisection!
      let leftMass = 0;
      let rightMass = 0;
      const tagSideVotes = new Map<string, number>();

      for (let k = 0; k < compInfo.length; k++) {
        const ci = compInfo[k];
        let vote = 0;
        for (const id of ci.members) {
          const t = (tags.get(id) ?? "").trim();
          if (t && tagSideVotes.has(t)) vote += tagSideVotes.get(t)!;
        }
        const s: -1 | 1 = Math.abs(vote) > 0.1 ? (vote < 0 ? -1 : 1) : leftMass <= rightMass ? -1 : 1;
        if (s === -1) leftMass += ci.mass;
        else rightMass += ci.mass;
        for (const id of ci.members) {
          sides.set(id, s);
          coords.set(id, s * (1 + k * 0.05));
          const t = (tags.get(id) ?? "").trim();
          if (t) tagSideVotes.set(t, (tagSideVotes.get(t) ?? 0) + s * (masses.get(id) ?? 1));
        }
      }
    }
  }

  // Ensure canonical deterministic orientation (since both +v and -v are valid eigenvectors):
  // orient so the hemisphere with the earliest anchor epic sits on the left (-1) if both sides are populated.
  let hasLeft = false;
  let hasRight = false;
  let minLeftTs = Infinity;
  let minRightTs = Infinity;
  let leftKey = "";
  let rightKey = "";

  for (const id of ids) {
    const s = sides.get(id) ?? 1;
    const ts = timestamps.get(id) ?? 0;
    if (s === -1) {
      hasLeft = true;
      if (ts < minLeftTs || (ts === minLeftTs && (!leftKey || id < leftKey))) {
        minLeftTs = ts;
        leftKey = id;
      }
    } else {
      hasRight = true;
      if (ts < minRightTs || (ts === minRightTs && (!rightKey || id < rightKey))) {
        minRightTs = ts;
        rightKey = id;
      }
    }
  }

  if (hasLeft && hasRight && (minRightTs < minLeftTs || (minRightTs === minLeftTs && rightKey < leftKey))) {
    for (const id of ids) {
      sides.set(id, sides.get(id) === -1 ? 1 : -1);
      coords.set(id, -(coords.get(id) ?? 0));
    }
  }

  const isOneSided = !hasLeft || !hasRight;
  if (isOneSided) {
    // Normalize one-sided projects cleanly to the right (+1) so single-topic trees grow predictably
    for (const id of ids) {
      sides.set(id, 1);
      coords.set(id, Math.abs(coords.get(id) ?? 1));
    }
  }

  return {
    sides,
    coords,
    algebraicConnectivity,
    isOneSided,
    componentCount: components.length,
  };
}

const POLE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "into", "that", "this", "not", "are", "was", "via", "add",
  "fix", "new", "use", "run", "all", "can", "out", "one", "two", "set", "get", "check", "test",
  "tests", "task", "tasks", "step", "update", "make", "work", "only", "after", "before", "when",
  "для", "при", "или", "без", "под", "над", "как", "что", "это", "все", "его", "она", "они",
  "после", "перед", "через", "если", "надо", "нужно", "сделать", "проверить", "обновить", "задача",
]);

function tokenizePoleWords(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && w.length <= 16 && !POLE_STOP_WORDS.has(w) && !/^\d+$/.test(w));
}

const META_POLE_TAGS = new Set(["DEBRIEF", "QA", "QA-PREP", "CLEANUP", "MISC"]);

/**
 * Derive concise, non-duplicate semantic pole labels for the Left (-1) and Right (+1) hemispheres
 * of a Project Trunk. Prefers distinctive `[TAG]` labels, falling back to contrastive TF-IDF
 * keywords when both poles share a mega-tag (e.g. `[HARNESS]`).
 */
export function deriveHemispherePoleLabels(
  project: string,
  leftItems: { tag: string; title: string; weight: number }[],
  rightItems: { tag: string; title: string; weight: number }[],
): { leftPoleLabel: string | null; rightPoleLabel: string | null } {
  const projNorm = project.trim().toUpperCase();

  const countTags = (items: { tag: string; weight: number }[], skipMeta = true) => {
    const m = new Map<string, number>();
    for (const it of items) {
      const t = it.tag.trim().toUpperCase();
      if (!t || t.length < 2) continue;
      if (skipMeta && META_POLE_TAGS.has(t)) continue;
      m.set(t, (m.get(t) ?? 0) + Math.max(1, it.weight));
    }
    return m;
  };

  const countWords = (items: { title: string; weight: number }[]) => {
    const m = new Map<string, number>();
    for (const it of items) {
      const seen = new Set<string>();
      for (const w of tokenizePoleWords(it.title)) {
        if (seen.has(w)) continue;
        seen.add(w);
        const up = w.toUpperCase();
        if (up === projNorm) continue;
        m.set(up, (m.get(up) ?? 0) + Math.max(1, Math.sqrt(it.weight)));
      }
    }
    return m;
  };

  const pickBestContrastive = (
    own: Map<string, number>,
    other: Map<string, number>,
    avoidProjEcho: boolean,
  ): string | null => {
    let bestKey: string | null = null;
    let bestScore = -1;
    for (const [k, wOwn] of own.entries()) {
      if (avoidProjEcho && k === projNorm) continue;
      const wOther = other.get(k) ?? 0;
      const score = wOwn / (wOther + 1.5);
      if (score > bestScore || (Math.abs(score - bestScore) < 1e-6 && bestKey && k < bestKey)) {
        bestScore = score;
        bestKey = k;
      }
    }
    return bestKey ? bestKey.slice(0, 14) : null;
  };

  // One-sided case
  if (leftItems.length === 0 && rightItems.length === 0) {
    return { leftPoleLabel: null, rightPoleLabel: null };
  }
  if (leftItems.length === 0) {
    const rt = countTags(rightItems);
    const rw = countWords(rightItems);
    const empty = new Map<string, number>();
    const label =
      pickBestContrastive(rt, empty, true) ??
      pickBestContrastive(rw, empty, true) ??
      pickBestContrastive(rt, empty, false);
    return { leftPoleLabel: null, rightPoleLabel: label };
  }
  if (rightItems.length === 0) {
    const lt = countTags(leftItems);
    const lw = countWords(leftItems);
    const empty = new Map<string, number>();
    const label =
      pickBestContrastive(lt, empty, true) ??
      pickBestContrastive(lw, empty, true) ??
      pickBestContrastive(lt, empty, false);
    return { leftPoleLabel: label, rightPoleLabel: null };
  }

  const leftTags = countTags(leftItems);
  const rightTags = countTags(rightItems);
  let leftLbl = pickBestContrastive(leftTags, rightTags, true);
  let rightLbl = pickBestContrastive(rightTags, leftTags, true);

  // If both poles resolve to the same tag (or missing), switch to contrastive title keywords!
  if (!leftLbl || !rightLbl || leftLbl === rightLbl) {
    const leftWords = countWords(leftItems);
    const rightWords = countWords(rightItems);
    const lwBest = pickBestContrastive(leftWords, rightWords, true);
    const rwBest = pickBestContrastive(rightWords, leftWords, true);
    if (!leftLbl || leftLbl === rightLbl) leftLbl = lwBest ?? leftLbl;
    if (!rightLbl || rightLbl === leftLbl) rightLbl = rwBest ?? rightLbl;
  }

  if (!leftLbl) leftLbl = pickBestContrastive(leftTags, rightTags, false);
  if (!rightLbl) rightLbl = pickBestContrastive(rightTags, leftTags, false);

  if (leftLbl && rightLbl && leftLbl === rightLbl) {
    // Avoid meaningless duplicate "← FOO · FOO →"
    return { leftPoleLabel: null, rightPoleLabel: null };
  }

  return { leftPoleLabel: leftLbl, rightPoleLabel: rightLbl };
}

/**
 * Soft Organic Holten (2006 / 2009) Bezier Braiding strength β ∈ [0, 0.42]
 * for a `parent → child` edge spanning `deltaDays` days and `screenDy` pixels.
 *
 * Unlike rigid straight-pipe trunk collapsing (which flattens trees into vertical glass rods),
 * capping β at 0.42 keeps EVERY lineage a living, flowing, braided cubic Bezier curve:
 * - Short-span children (`deltaDays <= 3` or `screenDy < 44px`): β = 0 (open organic MACE curve).
 * - Long-span children (`deltaDays > 3` ramping up to 12d+): β climbs gently to 0.42 so long
 *   strands braid softly along their own epic's real winding spine without slashing wildly across
 *   unrelated canopies AND without ever collapsing into a straight rod.
 * - Inside an active Focus Bloom (`inActiveBloom`), β softens further so petals unfurl freely.
 */
export const MAX_ORGANIC_BRAID_BETA = 0.42;

export function computeHoltenTrunkBeta(
  deltaDays: number,
  screenDy: number,
  inActiveBloom: boolean,
  focusDim = 0,
): number {
  if (deltaDays <= 3 || screenDy < 44) return 0;
  const timeFactor = Math.min(1, Math.max(0, (deltaDays - 3) / 9));
  const dyFactor = Math.min(1, Math.max(0, (screenDy - 44) / 80));
  const rawBeta = timeFactor * dyFactor * MAX_ORGANIC_BRAID_BETA;
  if (inActiveBloom && focusDim > 0.01) {
    return rawBeta * (1 - 0.65 * Math.min(1, focusDim));
  }
  return rawBeta;
}

export type VascularPathGeometry = {
  kind: "direct" | "braided";
  x0: number;
  y0: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x1: number;
  y1: number;
  crossProject: boolean;
};

/**
 * Unified Organic Braided Bezier solver shared identically by Pass 4 (folded hubs)
 * and Pass 5 (parent -> child) so zooming across Countries / Cities / Streets NEVER snaps curves!
 *
 * Every edge is a single smooth flowing C∞ cubic Bezier (zero straight vertical pipes, zero kinks):
 * - Children leaving a shared parent align tangentially near `(x0, y0)`, naturally braiding
 *   into a living, curving, multi-strand vascular trunk strictly from real database edges.
 * - Long-span edges (`beta > 0`) curve gently toward their own lineage's real winding spine
 *   (`spineX0`, `spineX1`) with a subtle `strandOffset` so parallel strands read as braided silk
 *   threads rather than collapsing onto a 1px wire.
 */
export function buildVascularPath(params: {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  beta: number;
  spineX0: number | null;
  spineX1: number | null;
  strandOffset?: number;
  hemisphereSide?: -1 | 0 | 1;
  crossProject: boolean;
}): VascularPathGeometry {
  const {
    x0,
    y0,
    x1,
    y1,
    beta,
    spineX0,
    spineX1,
    strandOffset = 0,
    hemisphereSide = 0,
    crossProject,
  } = params;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const absDy = Math.abs(dy);

  // Subtle organic botanical bow when a tall lineage spans vertically with small screen |dx|
  // (eliminates straight vertical wire strings while staying 100% continuous across zoom!)
  const verticalRatio = absDy > 56 ? Math.max(0, 1 - Math.abs(dx) / (absDy * 0.24)) : 0;
  const bowDir = hemisphereSide !== 0 ? hemisphereSide : dx >= 0 ? 1 : -1;
  const bowAmp = !crossProject && verticalRatio > 0 ? Math.min(20, absDy * 0.055) * verticalRatio : 0;

  // Base organic MACE cubic Bezier: rises tangentially out of parent so siblings braid naturally,
  // then arcs gracefully into the child node.
  const baseC1x = x0 + dx * 0.14 - bowDir * bowAmp * 0.35;
  const baseC1y = y0 + dy * 0.42;
  const baseC2x = x1 - dx * 0.08 + bowDir * bowAmp * 0.65;
  const baseC2y = y1 - dy * 0.48;

  const clampedBeta = Math.max(0, Math.min(0.65, beta));
  if (clampedBeta <= 0.02 || spineX0 === null || spineX1 === null || absDy < 44) {
    return {
      kind: "direct",
      x0,
      y0,
      c1x: baseC1x,
      c1y: baseC1y,
      c2x: baseC2x,
      c2y: baseC2y,
      x1,
      y1,
      crossProject,
    };
  }

  // Soft Holten / Force-Directed Bezier pull toward the lineage's real winding spine (NEVER a rigid pipe!)
  const target1x = spineX0 + strandOffset;
  const target2x = spineX1 + strandOffset * 0.7;
  const c1x = baseC1x + (target1x - baseC1x) * clampedBeta;
  const c2x = baseC2x + (target2x - baseC2x) * clampedBeta;
  const c1y = y0 + dy * (0.42 - 0.10 * clampedBeta);
  const c2y = y1 - dy * (0.48 - 0.10 * clampedBeta);

  return {
    kind: "braided",
    x0,
    y0,
    c1x,
    c1y,
    c2x,
    c2y,
    x1,
    y1,
    crossProject,
  };
}

/**
 * Sample a VascularPathGeometry into screen polyline points for hit-testing & smooth tapered rendering.
 */
export function sampleVascularPath(geom: VascularPathGeometry, segSteps = 10): [number, number][] {
  const steps = Math.max(6, segSteps);
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * geom.x0 +
      3 * mt * mt * t * geom.c1x +
      3 * mt * t * t * geom.c2x +
      t * t * t * geom.x1;
    const y =
      mt * mt * mt * geom.y0 +
      3 * mt * mt * t * geom.c1y +
      3 * mt * t * t * geom.c2y +
      t * t * t * geom.y1;
    pts.push([x, y]);
  }
  return pts;
}
