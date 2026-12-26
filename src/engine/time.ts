/**
 * Resilient timestamp parser + piecewise-linear gap-folding TimeScale for Y = time.
 *
 * Handles live task_board.db anomalies measured 2026-12-11:
 *  - Standard ISO-8601 strings
 *  - Float / integer Unix epoch strings (e.g. "1785889740.3505468")
 *  - Empty created_at recoverable from task id `tb_<epoch>_...`
 */

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

export type TimeDirection = "up" | "down"; // "up" = oldest at bottom, newest rising up

export type TimeFold = {
  key: string;
  startMs: number;
  endMs: number;
  gapMs: number;
  yStart: number; // world Y of startMs
  yEnd: number; // world Y of endMs
  expanded?: boolean;
};

export type TimeSegment = {
  startMs: number;
  endMs: number;
  uStart: number; // compressed monotonic coordinate in "visual days" from 0
  uEnd: number;
  folded: boolean;
  gapKey?: string;
};

export type TimeScale = {
  minMs: number;
  maxMs: number;
  nowMs: number;
  nowY: number;
  hasFuture: boolean;
  totalVisualDays: number;
  worldHeight: number;
  basePxPerDay: number;
  direction: TimeDirection;
  focusMode: boolean;
  segments: TimeSegment[];
  folds: TimeFold[];
  gaps: TimeFold[]; // all idle gaps (both folded seams AND individually expanded spans)
  timeToY: (ms: number) => number;
  yToTime: (y: number) => number;
};

export type RulerTick = {
  ms: number;
  y: number;
  label: string;
  major: boolean;
};

const TB_ID_EPOCH = /^tb_(\d{9,11})(?:_|$)/;

export function parseTaskTime(raw: string | null | undefined, idFallback?: string): number | null {
  const s = (raw ?? "").trim();
  if (s) {
    // Pure numeric or float Unix epoch seconds (or ms if >= 1e12)
    if (/^\d+(?:\.\d+)?$/.test(s)) {
      const n = Number(s);
      if (Number.isFinite(n) && n > 946_684_800) {
        return n > 1e12 ? n : n * 1000;
      }
    }
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed) && parsed > 946_684_800_000) {
      return parsed;
    }
  }
  if (idFallback) {
    const m = TB_ID_EPOCH.exec(idFallback);
    if (m) {
      const sec = Number(m[1]);
      if (Number.isFinite(sec) && sec > 946_684_800) return sec * 1000;
    }
  }
  return null;
}

export function buildTimeScale(
  timestampsMs: number[],
  opts: {
    foldGaps: boolean;
    unfoldedGapKeys?: Set<string>;
    direction: TimeDirection;
    basePxPerDay?: number;
    minGapDays?: number;
    foldVisualDays?: number;
    focusTimestampsMs?: number[];
    nowMs?: number;
    futureTimestampsMs?: number[];
  },
): TimeScale {
  const basePxPerDay = opts.basePxPerDay ?? 36;
  const focusValid = (opts.focusTimestampsMs ?? [])
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  const focusMode = focusValid.length >= 2;
  const minGapDays = focusMode ? 0.45 : (opts.minGapDays ?? 2.2);
  const foldVisualDays = focusMode ? 0.68 : (opts.foldVisualDays ?? 0.55);

  const futureValid = (opts.futureTimestampsMs ?? []).filter((t) => Number.isFinite(t));
  const rawValid = timestampsMs.filter((t) => Number.isFinite(t));
  const nowMs = Number.isFinite(opts.nowMs) ? (opts.nowMs as number) : Date.now();

  const maxFuture = futureValid.length ? Math.max(...futureValid) : -Infinity;
  const hasFuture = maxFuture > nowMs + HOUR_MS;

  // Include future capsule reveal_at timestamps (and NOW when future exists) in the timeline
  const combined = [...rawValid, ...futureValid];
  if (hasFuture) combined.push(nowMs);
  combined.sort((a, b) => a - b);

  const minMs = combined.length ? combined[0] : nowMs - 7 * DAY_MS;
  const maxMs = combined.length
    ? Math.max(combined[combined.length - 1], hasFuture ? maxFuture : minMs + DAY_MS)
    : minMs + 7 * DAY_MS;

  const segments: TimeSegment[] = [];
  let uCursor = 0;

  // In focusMode, fold every gap between focus-lineage anchors (> ~11h) so the entire connected
  // tree + edge chain gathers into a single screen while preserving strict chronological order.
  const anchors = focusMode ? [minMs, ...focusValid, maxMs] : combined;
  const detectGaps = anchors.length >= 2;
  const unfoldedKeys = opts.unfoldedGapKeys;

  if (!detectGaps) {
    const days = Math.max(1, (maxMs - minMs) / DAY_MS);
    segments.push({ startMs: minMs, endMs: maxMs, uStart: 0, uEnd: days, folded: false });
    uCursor = days;
  } else {
    const minGapMs = minGapDays * DAY_MS;
    const padMs = focusMode ? 1.5 * HOUR_MS : 4 * HOUR_MS;
    let segStart = minMs;
    for (let i = 1; i < anchors.length; i++) {
      const gap = anchors[i] - anchors[i - 1];
      // Keep near-future horizon (past NOW, up to 14 days) unfolded so upcoming capsules breathe visibly above NOW
      const inNearFuture = !focusMode && anchors[i - 1] >= nowMs - HOUR_MS && gap < 14 * DAY_MS;
      if (gap >= minGapMs && !inNearFuture) {
        const activeEnd = anchors[i - 1] + padMs;
        const nextStart = anchors[i] - padMs;
        if (nextStart > activeEnd) {
          const activeDays = Math.max(0.02, (activeEnd - segStart) / DAY_MS);
          segments.push({
            startMs: segStart,
            endMs: activeEnd,
            uStart: uCursor,
            uEnd: uCursor + activeDays,
            folded: false,
          });
          uCursor += activeDays;

          const gapKey = `gap:${Math.round(activeEnd)}:${Math.round(nextStart)}`;
          const isFolded = focusMode
            ? true
            : opts.foldGaps && !(unfoldedKeys?.has(gapKey) ?? false);
          const spanVisualDays = isFolded
            ? foldVisualDays
            : Math.max(foldVisualDays, (nextStart - activeEnd) / DAY_MS);

          segments.push({
            startMs: activeEnd,
            endMs: nextStart,
            uStart: uCursor,
            uEnd: uCursor + spanVisualDays,
            folded: isFolded,
            gapKey,
          });
          uCursor += spanVisualDays;
          segStart = nextStart;
        }
      }
    }
    const tailDays = Math.max(0.05, (maxMs - segStart) / DAY_MS);
    segments.push({
      startMs: segStart,
      endMs: maxMs,
      uStart: uCursor,
      uEnd: uCursor + tailDays,
      folded: false,
    });
    uCursor += tailDays;
  }

  const totalVisualDays = Math.max(1, uCursor);
  const worldHeight = totalVisualDays * basePxPerDay;

  const msToU = (ms: number): number => {
    if (ms <= minMs) return (ms - minMs) / DAY_MS;
    if (ms >= maxMs) return totalVisualDays + (ms - maxMs) / DAY_MS;
    // Binary search segments
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = segments[mid];
      if (ms < s.startMs) hi = mid - 1;
      else if (ms > s.endMs) lo = mid + 1;
      else {
        const span = Math.max(1, s.endMs - s.startMs);
        const t = (ms - s.startMs) / span;
        return s.uStart + t * (s.uEnd - s.uStart);
      }
    }
    return totalVisualDays;
  };

  const uToMs = (u: number): number => {
    if (u <= 0) return minMs + u * DAY_MS;
    if (u >= totalVisualDays) return maxMs + (u - totalVisualDays) * DAY_MS;
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = segments[mid];
      if (u < s.uStart) hi = mid - 1;
      else if (u > s.uEnd) lo = mid + 1;
      else {
        const span = Math.max(1e-9, s.uEnd - s.uStart);
        const t = (u - s.uStart) / span;
        return s.startMs + t * (s.endMs - s.startMs);
      }
    }
    return maxMs;
  };

  const timeToY = (ms: number): number => {
    const u = msToU(ms);
    // Counted from the oldest task: a new one at the other end does not shift the rest.
    return opts.direction === "up" ? 0 - u * basePxPerDay : u * basePxPerDay;
  };

  const yToTime = (y: number): number => {
    const u = (opts.direction === "up" ? -y : y) / basePxPerDay;
    return uToMs(u);
  };

  const gaps: TimeFold[] = segments
    .filter((s) => Boolean(s.gapKey))
    .map((s) => ({
      key: s.gapKey as string,
      startMs: s.startMs,
      endMs: s.endMs,
      gapMs: s.endMs - s.startMs,
      yStart: timeToY(s.startMs),
      yEnd: timeToY(s.endMs),
      expanded: !s.folded,
    }));

  const folds: TimeFold[] = gaps.filter((g) => !g.expanded);

  return {
    minMs,
    maxMs,
    nowMs,
    nowY: timeToY(nowMs),
    hasFuture,
    totalVisualDays,
    worldHeight,
    basePxPerDay,
    direction: opts.direction,
    focusMode,
    segments,
    folds,
    gaps,
    timeToY,
    yToTime,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatShortDate(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")} ${String(
    d.getUTCHours(),
  ).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ${mins % 60}m`;
  const days = Math.round((ms / DAY_MS) * 10) / 10;
  return `${days}d`;
}

export function formatGapLabel(gapMs: number): string {
  const days = gapMs / DAY_MS;
  if (days >= 14) return `gap ${Math.round(days / 7)}w`;
  if (days >= 1.5) return `gap ${Math.round(days)}d`;
  return `gap ${Math.round(gapMs / HOUR_MS)}h`;
}

/**
 * Adaptive ticks for the visible screen Y range [yTopWorld, yBottomWorld].
 */
export function buildRulerTicks(
  scale: TimeScale,
  effectivePxPerDay: number,
  worldYMin: number,
  worldYMax: number,
): RulerTick[] {
  const tA = scale.yToTime(worldYMin);
  const tB = scale.yToTime(worldYMax);
  const loMs = Math.max(scale.minMs - DAY_MS, Math.min(tA, tB));
  const hiMs = Math.min(scale.maxMs + DAY_MS, Math.max(tA, tB));
  if (!Number.isFinite(loMs) || !Number.isFinite(hiMs) || hiMs <= loMs) return [];

  // Pick tick cadence so labels never crowd (~48-90px apart)
  let stepMs: number;
  let fmt: (d: Date) => { label: string; major: boolean };

  if (effectivePxPerDay < 3) {
    stepMs = 14 * DAY_MS;
    fmt = (d) => ({ label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`, major: d.getUTCDate() <= 14 });
  } else if (effectivePxPerDay < 12) {
    stepMs = 7 * DAY_MS;
    fmt = (d) => ({
      label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`,
      major: d.getUTCDate() <= 7,
    });
  } else if (effectivePxPerDay < 45) {
    stepMs = 2 * DAY_MS;
    fmt = (d) => ({
      label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`,
      major: d.getUTCDay() === 1,
    });
  } else if (effectivePxPerDay < 140) {
    stepMs = DAY_MS;
    fmt = (d) => ({
      label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`,
      major: true,
    });
  } else if (effectivePxPerDay < 420) {
    stepMs = 6 * HOUR_MS;
    fmt = (d) => {
      const h = d.getUTCHours();
      if (h === 0) {
        return { label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`, major: true };
      }
      return { label: `${String(h).padStart(2, "0")}:00`, major: false };
    };
  } else {
    stepMs = HOUR_MS;
    fmt = (d) => {
      const h = d.getUTCHours();
      if (h === 0) {
        return { label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`, major: true };
      }
      return { label: `${String(h).padStart(2, "0")}:00`, major: h % 6 === 0 };
    };
  }

  const ticks: RulerTick[] = [];
  const start = Math.floor(loMs / stepMs) * stepMs;
  const maxTicks = 120;
  for (let t = start, count = 0; t <= hiMs && count < maxTicks; t += stepMs, count++) {
    // Skip ticks that fall deep inside a folded gap
    const insideFold = scale.folds.some((f) => t > f.startMs + HOUR_MS && t < f.endMs - HOUR_MS);
    if (insideFold) continue;
    const d = new Date(t);
    const { label, major } = fmt(d);
    ticks.push({ ms: t, y: scale.timeToY(t), label, major });
  }
  return ticks;
}
