/**
 * Unified Monochrome Linear White SVG Icon System for THALAMUS β (v0.10).
 *
 * Semiotics discipline (Bertin 1967; Norman 1988):
 * - Consistent 1.35px stroke weight, round caps & joins, zero fills (except tiny 1.1px anchor dots).
 * - Zero color noise: pure monochrome `currentColor`, pairing with Premiere-style hover tooltips.
 * - `ThalamusLogo` carries the direct visual DNA of VETKA's Y-in-circle fused with Greek Theta (Θ).
 */

type IconProps = {
  size?: number;
  className?: string;
};

const baseProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.35,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className: className ? `hud-svg ${className}` : "hud-svg",
  "aria-hidden": true as const,
});

/**
 * THALAMUS Θ Logo — VETKA lineage (7 geometric primitives):
 * Outer ring + horizontal Theta (Θ) horizon + symmetric upper/lower 3-ray VETKA Y-branches.
 * Crisp at 18px HUD Home button AND at 256px+ brand scale.
 */
export function ThalamusLogo({ size = 20, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.45}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `thalamus-logo ${className}` : "thalamus-logo"}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.6" />
      <line x1="2.4" y1="12" x2="21.6" y2="12" />
      <line x1="12" y1="5.4" x2="12" y2="18.6" />
      <path d="M6.22 4.33 L12 9.6 L17.78 4.33" />
      <path d="M6.22 19.67 L12 14.4 L17.78 19.67" />
    </svg>
  );
}

/** Group X by Project territories (3 calibrated vertical columns) */
export function IconProject({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="2" y="3.5" width="3" height="9.5" rx="0.8" />
      <rect x="6.5" y="2" width="3" height="11" rx="0.8" />
      <rect x="11" y="5" width="3" height="8" rx="0.8" />
    </svg>
  );
}

/** Group X by Agent Role (minimal head + shoulders silhouette) */
export function IconRole({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="8" cy="5.2" r="2.4" />
      <path d="M3 13.5c0-2.5 2.2-4.2 5-4.2s5 1.7 5 4.2" />
    </svg>
  );
}

/** Group X by Pinned lineages (minimal upright pin / bookmark needle) */
export function IconPins({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5.5 2.5h5l-0.8 4.2 1.8 1.8H4.5l1.8-1.8z" />
      <line x1="8" y1="8.5" x2="8" y2="14" />
    </svg>
  );
}

/** Time flows UP (oldest at bottom, newest rising up) */
export function IconTimeUp({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="8" y1="13" x2="8" y2="3" />
      <path d="M4.5 6.3 L8 2.8 L11.5 6.3" />
      <line x1="5.2" y1="13.2" x2="10.8" y2="13.2" />
    </svg>
  );
}

/** Time flows DOWN (oldest at top, newest flowing down) */
export function IconTimeDown({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="8" y1="3" x2="8" y2="13" />
      <path d="M4.5 9.7 L8 13.2 L11.5 9.7" />
      <line x1="5.2" y1="2.8" x2="10.8" y2="2.8" />
    </svg>
  );
}

/** Task edges / cross-branch relation arcs */
export function IconEdges({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="3.5" cy="11.5" r="1.7" />
      <circle cx="12.5" cy="4.5" r="1.7" />
      <path d="M4.9 10.2 C6.2 6.2, 9.8 9.8, 11.1 5.8" strokeDasharray="2 1.8" />
    </svg>
  );
}

/** Trees Only — branching Y-tree spotlight */
export function IconTrees({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="8" y1="13.5" x2="8" y2="8.2" />
      <path d="M8 8.6 L4.2 4.6" />
      <path d="M8 8.6 L11.8 4.6" />
      <circle cx="4" cy="3.8" r="1.35" />
      <circle cx="12" cy="3.8" r="1.35" />
      <circle cx="8" cy="13" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Branches Atlas & Scope Lenses (hierarchical tree index) */
export function IconBranches({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="3.5" y1="3" x2="3.5" y2="12.5" />
      <path d="M3.5 5.2 H7.5" />
      <path d="M3.5 9.2 H7.5" />
      <path d="M3.5 12.5 H6.5" />
      <line x1="9.5" y1="5.2" x2="13.5" y2="5.2" />
      <line x1="9.5" y1="9.2" x2="13.5" y2="9.2" />
      <line x1="8.5" y1="12.5" x2="12.2" y2="12.5" />
    </svg>
  );
}

/** Pulse Beacon — softly pulsing white ring matching live canvas agents */
export function IconPulse({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="8" cy="8" r="5.6" className="pulse-svg-halo" strokeWidth={1.1} />
      <circle cx="8" cy="8" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Active Agent Radar dot */
export function IconActiveRadar({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="8" cy="8" r="5.2" strokeWidth={1.15} />
      <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Table View (clean horizontal rows) */
export function IconTable({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5" />
      <line x1="2.2" y1="6.4" x2="13.8" y2="6.4" />
      <line x1="2.2" y1="9.8" x2="13.8" y2="9.8" />
      <line x1="6.4" y1="6.4" x2="6.4" y2="13.2" />
    </svg>
  );
}

/** Map View (return from table to DAG canvas) */
export function IconMap({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M2.2 4.2 L6 2.8 L10 4.4 L13.8 3 V11.8 L10 13.2 L6 11.6 L2.2 13 Z" />
      <line x1="6" y1="2.8" x2="6" y2="11.6" />
      <line x1="10" y1="4.4" x2="10" y2="13.2" />
    </svg>
  );
}

/** Search magnifier */
export function IconSearch({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="7" cy="7" r="4.3" />
      <line x1="10.3" y1="10.3" x2="13.5" y2="13.5" />
    </svg>
  );
}

/** Back arrow for navigation trail */
export function IconBack({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="13" y1="8" x2="3.5" y2="8" />
      <path d="M7.2 4.3 L3.5 8 L7.2 11.7" />
    </svg>
  );
}

/** Folder icon for opening SQLite db in Tauri desktop */
export function IconFolder({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M2.2 4.5a1.2 1.2 0 0 1 1.2-1.2h3l1.3 1.5h4.9a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2z" />
    </svg>
  );
}

/** Zigzag gap fold seam icon (for Y-ruler fold-all footer micro-button) */
export function IconGapZigzag({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M2 8 L4.4 5.5 L6.8 10.5 L9.2 5.5 L11.6 10.5 L14 8" />
    </svg>
  );
}

/** Directional arrows for off-screen game-HUD territory indicators */
export function IconChevronLeft({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M10 3.2 L5.2 8 L10 12.8" />
    </svg>
  );
}

export function IconChevronRight({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M6 3.2 L10.8 8 L6 12.8" />
    </svg>
  );
}

/** Order view: what comes first stands below, the arrow goes up to what waits for it */
export function IconOrder({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="4" cy="12.6" r="1.6" />
      <circle cx="12" cy="12.6" r="1.6" />
      <path d="M4 11 C4 8 8 9 8 6 M12 11 C12 8 8 9 8 6 V2.6 M5.9 4.6 L8 2.4 L10.1 4.6" />
    </svg>
  );
}

/** Far view: bodies of different width over each other */
export function IconFar({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="4.5" y="2.4" width="7" height="2.6" rx="0.8" />
      <rect x="2" y="6.7" width="12" height="2.6" rx="0.8" />
      <rect x="5.6" y="11" width="4.8" height="2.6" rx="0.8" />
    </svg>
  );
}

/** Quiet Help / Canvas Gestures icon (?) */
export function IconHelp({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="8" cy="8" r="6" strokeWidth={1.2} />
      <path d="M6.2 6.2a1.9 1.9 0 0 1 3.6.7c0 1.2-1.8 1.5-1.8 2.6" />
      <circle cx="8" cy="11.8" r="0.65" fill="currentColor" stroke="none" />
    </svg>
  );
}
