# THALAMUS · user guide

A read-only window into a `task_board.db`. It never changes the board it opens.

## Install (macOS, Apple Silicon)

1. Open `THALAMUS_*_aarch64.dmg` and drag **THALAMUS** into **Applications**.
2. The app is not signed by Apple. On a Mac other than the one that built it,
   allow the first launch in System Settings → Privacy & Security.

## Open a board

The first launch shows the **demo board** (invented tasks). To open your own:
**File → Open Board…** (`⌘O`), the folder button, or drop the file on the window.
The path is remembered. If that file is gone at the next launch, the demo opens
and the reason stays at the bottom of the window.

The app reads a private copy of the file and removes it when it reads the next
one. The writers of the board never wait for it.

## The map

- Up and down is time, left and right is kinship: children stand by their parent.
- **Click** a task: its tree opens up, the rest steps back. **Double click**: the
  whole record, with people, dates, commit, pin, letters and debrief.
- **Click the time ruler**: everything that happened around that moment.
- **Click a zigzag**: a gap without tasks unfolds or folds.
- The project names above filter (click) and focus (double click).
- While agents write to the board, the map stands still: a new task appears at its
  parent, the others keep their places.
- `?` lists the keys.

## What it is not

No editing, no claiming, no merging. The board stays the only writer.
