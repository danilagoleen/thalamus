# THALAMUS

A read-only desktop map for a `task_board.db` (SQLite), where the vertical axis
is time and the horizontal axis is kinship. Every task, its branch, its letters,
pins, and debriefs — in one calm monochrome canvas. The app only reads.

## What it promises

- **Never writes to the board and never locks it.** SQLite never opens the live
  board file directly: the app copies the database and its `-wal` (an instant
  APFS clone on macOS) and reads only the copy. A plain read-only SQLite
  connection would still lock and touch the `-shm` file of a WAL database.
- **Follows a live board without jumping.** Every 3 seconds it checks file size
  and mtime, re-reading a fresh copy on change while preserving branch sides and
  camera stability.
- **Sends nothing anywhere.** Strict CSP; the webview talks only to its own
  local Tauri window. Zero telemetry, zero network calls.
- **Keeps one thing:** the path of the last opened board.

If optional local task vectors exist at `~/.vetka/task_vectors.json`, semantic
neighbors are arranged closer together; without that file, deterministic tag and
title-token similarity works offline out of the box.

## What is ready in 1.5.5

- **MACE × Y=Time Canvas:** continuous vertical time with clickable gap-folding
  zigzags, `↑/↓` time flip, tapered `parent → child` curves, and form-over-color
  status grammar (circle = media, almond = life, square = code; terracotta
  reserved strictly for `needs_fix` / `failed`).
- **Far-View Canopy Unfolding:** click a project on the bottom Horizon Rail to
  unfold its real `parent → child` canopy inside an optical timeline spine and
  1D gap-first rubber-sheet accordion (all neighboring projects stay vertical,
  ordered, and on screen).
- **Persistent Open Canopy & Focus Bloom:** clicking a task inside an expanded
  canopy keeps the canopy open and gently dimmed while Focus Bloom anchors in
  place with zero sideways snap and zero jitter on same-branch clicks. Exiting
  focus (`Esc`, empty click, breadcrumb, Horizon Rail, or zooming out) restores
  the expanded canopy; collapsed projects stay collapsed.
- **Unified Hit-Testing & Active Beacons:** hover/click parity across trackpad
  tap wobble, density-bounded pick radii, and clickable active-agent beacon
  pills (`A` jumps to the next active agent).
- **Additional Views:** Order View (`O`, prototype — height encodes `depends_on`
  / `next_after` order), Statistics View (`S` — per-project time buckets),
  Branches (`B`), Pulse (`P`), and sortable Table (`M`).
- **Floating Task Windows:** double-click any task to open a draggable full
  record window (status, people, dates, commit, extra metadata, active pin,
  notifications, and debrief).

## Current limitations

- **Read-only by design:** no task creation, editing, claiming, merging, or
  chat. The board backend remains the sole writer.
- **macOS Apple Silicon signing:** release `.dmg` builds for Apple Silicon
  (`aarch64`) are ad-hoc signed (not Apple notarized). On a Mac other than the
  build machine, allow the first launch in **System Settings → Privacy &
  Security**.
- **Windows:** Windows installers are published only when built and verified by
  CI; otherwise macOS Apple Silicon `.dmg` is the sole release binary.

## Install (macOS, Apple Silicon)

1. Download `THALAMUS_<version>_aarch64.dmg` from Releases, open it, and drag
   **THALAMUS** into **Applications**.
2. On first launch on another Mac, allow the unsigned app in **System Settings →
   Privacy & Security**.

The first launch opens an embedded **synthetic demo board** (zero private data).
Open any `task_board.db` with **File → Open Board…** (`⌘O`), the folder button,
or by dragging the `.db` file onto the window.

## Keys

| Key | Does |
| --- | --- |
| click / double click | focus a task and its tree / open its full record |
| Horizon Rail click | unfold or close a project canopy (or return from focus) |
| `⌘O` | open a board |
| `⌘K`, `/` | search |
| `0` | home / reset view |
| `1` `2` `3` | overview, middle, detail |
| `G` `T` | fold time gaps / flip time direction |
| `E` `V` | links / trees only |
| `O` `S` | order view (prototype) / statistics view |
| `B` `P` `M` | branches, pulse, table |
| `A` | next active agent |
| `Esc` | exit focus / close window |
| `?` | show all shortcuts |

## Build & Test

Prerequisites: [Bun](https://bun.sh), Rust toolchain (`cargo`), and Python 3
(for the optional `engine/` test suite).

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

Every handed-over build carries a plain `X.Y.Z` version synced across
`package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and
`src-tauri/tauri.conf.json` (enforced by `src/version.test.ts`).

Run all test suites (Python engine + Vitest UI + Rust Cargo):

```bash
python3 scripts/check_all.py
```

Or individually:

```bash
bun run test
cargo test --manifest-path src-tauri/Cargo.toml
python3 -m pytest engine/tests -v
```

## Where things are

- `src/`: React UI and pure TypeScript layout/focus/canopy engine (`src/engine/`).
- `src-tauri/src/snapshot.rs`: zero-lock APFS clone / temp copy of the board.
- `src-tauri/src/db.rs`: read-only SQLite queries and optional vector reader.
- `engine/`: standalone Python task board engine with its own tests (not bundled
  inside the desktop app).
- `docs/USER_GUIDE.md`: detailed user guide. `docs/REFERENCES.md`: design and
  algorithmic lineage.

## Licence

Private. Not for redistribution without the owner's word.
