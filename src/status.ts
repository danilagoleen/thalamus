export const STATUS_COLOR: Record<string, string> = {
  pending: "#8b93a7",
  recon_done: "#6aa9ff",
  scout_recon: "#5c8dbf",
  queued: "#a78bfa",
  claimed: "#fbbf24",
  in_progress: "#fbbf24",
  running: "#fbbf24",
  hold: "#94a3b8",
  blocked: "#f87171",
  needs_fix: "#fb7185",
  verified: "#34d399",
  done_worktree: "#2dd4bf",
  done_main: "#22c55e",
  done: "#22c55e",
  cancelled: "#64748b",
  superseded: "#64748b",
  failed: "#ef4444",
};

export const colorOf = (status: string) => STATUS_COLOR[status] ?? "#8b93a7";
