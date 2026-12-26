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
- `?` lists the keys.

### Order view (prototype, off by default)

Press `O`, or the last button of the arrows group. It changes only the picture; the board and the main map stay as they are.

- With a task in focus, height means order and not date: what must come first stands below. The solid arrows go up, from the earlier task to the one that waits for it.
- Order comes only from `depends_on` and `next_after`, never from a status. The board writes them in opposite directions: `A depends_on B` puts B below, `A next_after B` puts A below.
- Plain lines without an arrow are nesting (parent and child), not order. They are thicker where they carry a bigger branch. An order arrow wins over them. A tree without any order says so on the ruler.
- Left and right is belonging: tasks stand near what they are linked to, by the same weights as on the main map. No trunk is drawn on purpose: where the links branch you see a tree, where several branches meet you see them meet.
- `next →` names the nearest step that the order confirms: what waits for the task in work, or, with nothing in work, the lowest task that waits for nothing. A picked task that waits says for what.
- Other relations are folded into a number, `⇄3`; pick the task and they open beside it with a dashed line. What blocks a task is an order arrow and is never folded. A cycle shares one row and its arrows are terracotta.
- Brightness is status: active, then waiting, then finished; the rings and the title of a finished task are quiet too. A half-filled circle is finished but not accepted into main. The picked task has four corners around it, only a task in work breathes. Blocked, failed and needs_fix keep the terracotta diamond.
- A tag that only repeats the project of the tree, such as `[HARNESS]` in HARNESS, is hidden. The task window keeps the full title and the ID. The date is in the preview.

## What it is not

No editing, no claiming, no merging. The board stays the only writer.
