# THALAMUS · user guide

A read-only window into a `task_board.db`. It never changes the board it opens.

## Install (macOS, Apple Silicon)

1. Open `THALAMUS_*_aarch64.dmg` and drag **THALAMUS** into **Applications**.
2. The app is not signed by Apple. On a Mac other than the one that built it,
   allow the first launch in System Settings → Privacy & Security.

## Open a board

The first launch shows the **demo board** (invented tasks) and says so at the bottom of the window, with a button that opens a board. To open your own:
**File → Open Board…** (`⌘O`), the folder button, or drop the file on the window.
The path is remembered, also for a newer build of the app. If that board cannot be read at the
next launch, the window names it and the reason, tries again every 5 seconds and lets you open
another one. The demo never opens in its place by itself. On the first launch of a build macOS
may ask whether the app may read the folder of the board: allow it.

The app reads a private copy of the file and removes it when it reads the next
one. The writers of the board never wait for it.

## The map

- Up and down is time, left and right is kinship: children stand by their parent.
- **Click a project name** on the bottom Horizon Rail: its real `parent → child` canopy unfolds inside a calm optical timeline spine while neighboring projects give way smoothly without bending or leaving the screen. Click the project again (or `All` / `0`) to close the canopy.
- **Click** a task: its tree blooms into focus while the rest steps back. If a project canopy is already open, it stays open and gently dimmed behind the focused tree; leaving focus (`Esc`, clicking empty canvas, clicking the project on the Horizon Rail, or zooming back out) returns you to that open canopy. A collapsed project stays collapsed.
- **Double click** a task: opens a floating, draggable record window with people, dates, commit, pin, letters, and debrief.
- **Click an active-agent beacon pill** (or press `A`): glides straight to that active task.
- **Click the time ruler**: shows everything that happened around that moment.
- **Click a zigzag**: unfolds or folds that gap without tasks.
- The project names on the bottom Horizon Rail stand under their own trunks, with a notch pointing to each trunk. Far out, where names do not all fit, the smallest projects give way; come closer and they reappear.
- While agents write to the board, the map stands still: a new task appears at its parent, the others keep their places.
- `?` lists all keys.

### What a task looks like

The form says what the task is about, the inside says how far it is.

| Form | Task |
|---|---|
| circle | media: the author chose it, or, with nothing chosen, made with the media profile, or domain `media` and no program source among its files |
| diagonal almond | life: the author chose it, or the task carries the tag `life` |
| square | code: the author chose it; also a tool for media (its files are program source), and everything the board does not mark |

| Inside | State |
|---|---|
| empty, thin white outline | waiting |
| second ring | in work. It breathes; after 12 hours without a word on the board it stops |
| third ring | finished, not in main yet |
| filled dark grey, quiet title | finished and accepted into main |
| second ring in orange | needs a fix or failed: thrown back a step. The only colour of a mark |
| empty, dashed outline | waits for a time, a condition or a word (`hold`, `blocked`) |
| cross | closed without work, the same for all forms |

Whether the work was closed with a commit does not matter: edits and renders are kept in Git too. The files are those the work changed; when none are recorded, those it was given. The preview and the task window say where the kind comes from: "chosen by the author" is a word on the board and outranks everything else, "derived ..." was worked out by the app from what is named after it. "Derived by the board's subject" is the weakest sign, there no file was found that says more. A kind the board once guessed by itself does not count as chosen.

The preview and the task window name the author of a task with the time of its creation, and the executor on a line of its own. An author the board does not know is "unknown" and is never guessed.

A form drawn out into a point below, like a mark on a map, means that the task is pinned; from far away it is a long triangle pointing down. The lines around a pinned task run down into a point too, and the line of its children is stronger. Open arrowheads belong to the lines of order. Four corners stand around the task you picked.
From far away and in tight places the marks are small: there the second ring is one thick ring and the third one leaves only a dot of ground in the middle. The lists, cards and windows use the same marks; a status without a task is drawn as a square.

Lines at a distance around a task repeat its form: a thin grey one means that it has children (the more children, the wider), a faint dashed one outside it that there are grandchildren, a dashed one around a task from elsewhere that a side relation brought it here, a breathing one that work goes on. Priority is `▲` in the title, not brightness.
A search gives light to what it found and dims the rest, but never hides open work: in an open tree it stays fully lit and only finished tasks step back. A search that found only the picked task dims nothing in its tree.

### Statistics (an additional view, off by default)

Press `S`, or the last button of the arrows group. `S` or `Esc` brings the map back as you left it. It counts the tasks and does not replace the map; the board stays as it is.

- The columns, their borders and the row of names are those of the map, where it stands at the moment: pressing `S` moves none of them. Drag sideways to go to other projects, press `0` to see all of them.
- A body is the tasks of one project created in one stretch of time, a week or four weeks, whichever fits the window. The height is the date, as on the map; stretches without tasks are folded, the seam is dashed. The more tasks, the wider the body, though never narrower than its figures.
- Each body says apart: needs a hand (terracotta), in work, open, waits, finished. In a narrow column the figures stand under each other; where there is no room for the numbers, the finished go first and the marks of unfinished work always stay. The hint has all the numbers. The line at the bottom of a body is the share of finished ones.
- Above the names are the totals of each project.
- A click on a body leads to the same project and the same dates on the map; a frame shows the place for a few seconds. A click on the totals leads to the whole project. The wheel stretches the time, dragging moves it.
- Search lights up the bodies with what it found. The filters by project, status and branch count here too; links are not drawn.

### Order view (prototype, off by default)

Press `O`, or the button before the last in the arrows group. It changes only the picture; the board and the main map stay as they are.

- With a task in focus, height means order and not date: what must come first stands below. The solid arrows go up, from the earlier task to the one that waits for it.
- Order comes only from `depends_on` and `next_after`, never from a status. The board writes them in opposite directions: `A depends_on B` puts B below, `A next_after B` puts A below.
- Plain lines without an arrow are nesting (parent and child), not order. They are thicker where they carry a bigger branch. An order arrow wins over them. A tree without any order says so on the ruler.
- Left and right is belonging: tasks stand near what they are linked to, by the same weights as on the main map. No trunk is drawn on purpose: where the links branch you see a tree, where several branches meet you see them meet.
- `next →` names the nearest step that the order confirms: what waits for the task in work, or, with nothing in work, the lowest task that waits for nothing. A picked task that waits says for what.
- Other relations are folded into a number, `⇄3`; pick the task and they open beside it with a dashed line. What blocks a task is an order arrow and is never folded. A cycle shares one row and its arrows are terracotta.
- Among the children of one parent in one row the task created earlier stands a little lower. The shift is small and never reaches the next row. Heights of tasks with different parents say nothing about time.
- A long link goes around a group of three or more tasks it does not belong to, where there is a way around.
- A picked task with more than four side relations shows only the ones to open work, six at most. `⇄45` in its title counts the rest; all of them are in the task window. What a task waits for is never folded.
- A tag that only repeats the project of the tree, such as `[HARNESS]` in HARNESS, is hidden. The task window keeps the full title and the ID. The date is in the preview.

## What it is not

No editing, no claiming, no merging. The board stays the only writer.
