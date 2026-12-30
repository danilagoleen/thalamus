<p align="center">
  <img src="docs/thalamus-logo.svg" width="56" height="56" alt="THALAMUS logo" />
</p>

<h1 align="center">THALAMUS</h1>

<p align="center">
  <strong>A zero-lock, read-only optical map for a live SQLite <code>task_board.db</code>.</strong><br/>
  Vertical axis is time. Horizontal axis is kinship. One calm obsidian canvas for hundreds of parallel tasks, trees, handoff pins, and letters.
</p>

<p align="center">
  <img src="docs/assets/hero_canopy_map.jpg" alt="THALAMUS Far-View Canopy Map" width="100%" />
</p>

---

## Why THALAMUS exists

When AI coding agents or engineering teams run hundreds of parallel tasks in a
local SQLite board, flat lists and Kanban columns lose the shape of the work:
you can no longer tell which tree grew out of which decision, what has been
waiting for days, or where active work is happening right now.

**THALAMUS** turns a live `task_board.db` into a single continuous map:

- **Time rises vertically** (`Y = created_at`), with clickable zigzag seams that
  fold quiet days out of the way.
- **Kinship spreads horizontally** (`X = projects & parent → child subtrees`),
  using tapered botanical Bézier curves instead of hairball network lines.
- **Form and space carry the meaning** — deep obsidian monochrome reserves its
  single muted terracotta accent strictly for work that needs attention.
- **The app never writes and never locks.** It watches a live database while
  agents work freely underneath it.

---

## How to read the map in 10 seconds

<p align="center">
  <img src="docs/assets/visual_grammar_guide.png" alt="THALAMUS Visual Grammar Guide" width="100%" />
</p>

- **Click a project** on the bottom Horizon Rail to unfold its real
  `parent → child` **canopy** along a vertical optical timeline spine. A 1D
  gap-first rubber-sheet accordion widens the chosen project proportionally to its
  real branch density while neighboring projects compress neatly at the edges
  with zero bending.
- **Click any task** to bloom its tree into focus. If a project canopy is
  already open, it stays spatially open and gently dimmed behind the focused
  branch; leaving focus (`Esc`, empty-canvas click, Horizon Rail, or zooming
  back out) restores the expanded canopy. Collapsed projects stay collapsed.
- **Double-click any task** to open a floating, draggable record window with
  status, author & executor, dates, commit hash, `extra` metadata, active pin,
  notifications, and debrief.

---

## Zero-lock read-only architecture

<p align="center">
  <img src="docs/assets/architecture_readonly.jpg" alt="THALAMUS Zero-Lock Read-Only Architecture" width="100%" />
</p>

- **Never writes to the board and never locks it.** A plain read-only SQLite
  connection still acquires locks and touches `-shm` on a WAL database. THALAMUS
  never opens your live file directly: Rust clones the database and its `-wal`
  (an instant copy-on-write APFS clone on macOS) into temp storage, reads only
  the copy, and removes the previous copy on the next refresh.
- **Follows a live board without jumping.** Every 3 seconds it checks file size
  and mtime; on change it refreshes silently while preserving branch sides and
  camera framing.
- **Zero network egress.** Strict CSP locks the WebView to its local Tauri IPC
  channel. No telemetry, no remote requests.
- **Remembers one thing:** the path of the last opened board.
- **Optional semantic neighborhood ordering:** if `~/.vetka/task_vectors.json`
  exists locally, semantically related trees are arranged closer together;
  without that file, deterministic offline tag and title-token similarity works
  out of the box.

---

## What is ready in v1.5.5

- **Far-View Canopy Unfolding:** 1D gap-first accordion (`dX'/dY = 0`), real
  `parent → child` Leonardo-tapered MACE Bézier branches, optical timeline spine
  with Tufte density micro-ticks, and adaptive density-driven opening width.
- **Persistent Open Canopy & Zero-Jitter Focus Bloom:** Focus Bloom anchors to
  the clicked task's live canopy coordinate (`0 px` sideways snap), keeps an
  already-open canopy dimmed in place behind the focused tree, and eliminates
  jitter on same-branch sibling/child clicks.
- **Unified Hit-Testing & Active Beacons:** hover/click parity across trackpad
  tap wobble, density-bounded pick radii, adaptive framing for small branches,
  balanced 1:1 pinch-zoom, and clickable active-agent beacon pills (`A`).
- **Additional Views:**
  - **Order View (`O`, prototype):** vertical axis encodes `depends_on` /
    `next_after` order instead of time.
  - **Statistics View (`S`):** per-project time buckets with separate status
    counts and click-to-jump back onto the map.
  - **Branches (`B`), Pulse (`P`), and sortable Table (`M`).**
- **Embedded Synthetic Demo Board:** first launch opens a self-contained demo
  board with zero private data so you can explore every view immediately.

## Current limitations

- **Read-only by design:** no task editing, claiming, merging, or built-in chat.
  Your board backend remains the sole writer.
- **macOS signing:** Apple Silicon (`aarch64`) `.dmg` releases are ad-hoc signed
  (not Apple notarized). On a Mac other than the build machine, allow the first
  launch in **System Settings → Privacy & Security**.
- **Platform availability:** macOS Apple Silicon (`.dmg`) is the primary
  verified release artifact. Windows installers are published only when built
  and verified by CI.

---

## Install (macOS, Apple Silicon)

1. Download `THALAMUS_<version>_aarch64.dmg` from
   [Releases](https://github.com/danilagoleen/thalamus-beta/releases), open it,
   and drag **THALAMUS** into **Applications**.
2. On first launch on another Mac, allow the unsigned app in
   **System Settings → Privacy & Security**.

First launch opens the built-in **demo board**. Open your own `task_board.db`
via **File → Open Board…** (`⌘O`), the folder button, or by dropping the file
directly onto the window.

---

## Controls & Shortcuts

| Action / Key | Effect |
| --- | --- |
| Click project on Horizon Rail | Unfold or close its canopy (or return from focus) |
| Click / Double-click task | Focus its tree / open floating full record window |
| Click zigzag seam on time ruler | Fold or unfold an empty time gap |
| `⌘O` | Open a `task_board.db` |
| `⌘K`, `/` | Search tasks |
| `0` | Home / reset view |
| `1` `2` `3` | Overview, middle, detail zoom |
| `G` `T` | Fold time gaps / flip time direction (`↑` / `↓`) |
| `E` `V` | Toggle links / trees only |
| `O` `S` | Order view (prototype) / Statistics view |
| `B` `P` `M` | Branches, Pulse, Table |
| `A` | Jump to next active agent |
| `Esc` | Exit focus / close active window |
| `?` | Show full shortcut overlay |

---

## Build & Test from Source

Prerequisites: [Bun](https://bun.sh), Rust toolchain (`cargo`), and Python 3
(for the standalone `engine/` test suite).

```bash
bun install
bun run tauri dev      # desktop window with live reload
bun run tauri build    # .app and .dmg in src-tauri/target/release/bundle
```

For clean release binaries without local filesystem paths embedded in panic
strings:

```bash
RUSTFLAGS="--remap-path-prefix=$HOME=/home --remap-path-prefix=$PWD=/src" bun run tauri build
```

Run all three test suites together (Python engine + Vitest UI + Rust Cargo):

```bash
python3 scripts/check_all.py
```

Or individually:

```bash
bun run test
cargo test --manifest-path src-tauri/Cargo.toml
python3 -m pytest engine/tests -v
```

Every build carries a plain `X.Y.Z` version synced across `package.json`,
`src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`
(enforced by `src/version.test.ts`).

---

## Repository Structure

- `src/`: React UI and pure TypeScript layout, canopy, focus, order, and
  hit-test engine (`src/engine/`).
- `src-tauri/src/snapshot.rs`: zero-lock APFS clone / temp snapshot reader.
- `src-tauri/src/db.rs`: read-only SQLite queries and optional local vector
  reader.
- `engine/`: standalone Python task-board engine with its own test suite (not
  bundled into the desktop app).
- `docs/USER_GUIDE.md`: detailed user guide.
- `docs/REFERENCES.md`: visual & algorithmic lineage (Sugiyama, MACE, Holten,
  Tufte, Fiedler, Leonardo da Vinci, Itten, Bertin, Shneiderman, Norman).

## Licence

All rights reserved. Source-available preview; not for redistribution without
the owner's permission.
