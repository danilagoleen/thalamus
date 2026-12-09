# THALAMUS β · user guide

A read-only window into a `task_board.db`. It never changes the board it
opens.

## Install (macOS)

1. Open `THALAMUS Beta_0.1.0_*.dmg`.
2. Drag **THALAMUS Beta** into **Applications**.
3. First launch: right-click the app → **Open** → **Open** again.
   (The app is not signed yet, so macOS asks once. Later launches are normal.)

Windows: run the `.exe` from the CI artifacts; SmartScreen asks once
(**More info** → **Run anyway**).

## First screen

On first launch the app opens its **demo board** (synthetic tasks only).
The header shows the board path and a `read-only` badge.

## Open your own board

**Open board…** and pick a `task_board.db` (SQLite). The path is remembered
for the next launch.

The file is opened read-only. If the board is busy (WAL mode), the app reads
a temporary snapshot instead of touching the original.

## Using it

- **Tree**: tasks ordered by time (created_at), children under their parent,
  indented by depth. Click `▾`/`▸` to collapse a subtree.
- **Search**: filters by title or id.
- **Status**: pick a status to see only those tasks.
- **Details**: click a task to see the whole record: identity, people, dates,
  landing commit, extra fields, the active pin, recent letters, the debrief.

## What it is not (v0.1)

No editing, no claiming, no merging, no chat. It is a viewer. The board stays
the only writer.
