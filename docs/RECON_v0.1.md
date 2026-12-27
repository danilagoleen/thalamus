# THALAMUS β v0.1 — recon and design

- **Task:** `tb_1796803740_89029_1`, project `THALAMUS-BETA`
- **Author:** Zeta (Harness Engineer / Infrastructure), 09.12.2026
- **Result class:** `out_of_tree` — the result lives in this repository:
  `/Users/danilagulin/Documents/VETKA_Project/thalamus-beta`
- **Sign:** THALAMUS β · Zeta edition. This is Zeta's alternative branch:
  it shares ideas and documents with the main THALAMUS line, not code.
  Work flows between branches by the operator's word; neither branch
  depends on the other.

## 0. In one page

v0.1 is a **read-only desktop viewer** for a `task_board.db`:

1. task hierarchy as a tree (parent → child, plus the board's named edges);
2. the full record of any task on click;
3. search and filters;
4. a status map that makes the state of a board readable at a glance.

Stack: **React + Vite + Tauri v2**. Rust owns SQLite and the filesystem; the
webview only draws. It opens a database file the user picks, never writes to
it, and never imports VETKA code.

The film is cut by taking only what is needed: the proven schema, the proven
tree semantics, the proven Y-time layout discipline. The monolith, the MCP
stack, the VETKA memory services and the VETKA gates stay out.

## 1. Boundary with the live VETKA board

Contract, enforced by design and by tests:

- The app opens a SQLite file **read-only** (`SQLITE_OPEN_READ_ONLY`).
- If the database is in WAL mode and the read-only connection cannot see the
  `-wal` file, the app copies `db`, `-wal`, `-shm` into a temp snapshot and
  reads the copy. The original is never opened for writing, never checkpointed.
- No imports from the VETKA repository; no MCP bridge; no letters, no task
  writes, no merge requests. β is not a second writer.
- The only contact is a file path the user chooses.

## 2. What is taken from the proven work

Measured 09.12.2026 in the VETKA main checkout.

| Taken | Source | Why it is proven |
|---|---|---|
| Data model | `data/task_board.db`: `tasks`, `task_edges`, `task_pins`, `task_pin_versions`, `notifications`, `debriefs`, `memories`, `roles`, `audit_log`, FTS tables | 6 150 live tasks, 513 edges, 34 active pins, 20 437 notifications |
| Tree semantics | `tasks.extra` JSON `parent_task_id` (1 658 tasks have a parent) + `task_edges` (`related_to`, `depends_on`, `duplicate_of`, `supersedes`, `regression_of`, `next_after`) | The board has built lineage on it for months |
| Field meaning and answer shapes | `src/mcp/tools/task_board_tools.py` (8 707 lines), `src/orchestration/task_board.py` (13 286 lines) | Read as a specification, never imported |
| Core ideas | `src/thalamus/core/` (134 files, 38 310 lines) | Pins, letters, statuses, tree — the part of THALAMUS that is already the product |
- The standalone boundary and load measurements: `THALAMUS_STANDALONE_RECON_2026-12-08.md`
  (130 modules / 37 439 lines in core; 73 imports of the monolith; one
  `task_board_tools` import pulls 151 VETKA files / 72 145 lines).
- The UI discipline: `cut-player-mcp/ui/index_ui/index.html` (44 KB) — **Y is
  time only**, X is a rank step inside one link kind, canvas for the spine and
  DOM cards for detail, zoom in pixels-per-second. The operator named it as
  the reference; β keeps that discipline for tasks.
- UI lineage and its contradictions: `RECON_THALAMUS_UI_LINEAGE.md`.
  v0.1 answers each contradiction once instead of carrying all of them.

Full list with what each document gives: `docs/REFERENCES.md`.

## 3. What is cut

- The board monolith (`task_board.py`) and the MCP door as dependencies.
- The MCP server/bridge stack, session tooling, role memory service,
  embeddings, REFLEX, gates, merge station, worktrees.
- Classic Sugiyama as the primary layout. The operator's verdict: what was
  built on it looked ugly. It may return later as an optional view, not as
  the spine.
- Any write path. v0.1 has no "edit", no "claim", no "complete".

## 4. v0.1 product

### 4.1 Layout: hierarchy first, time second

The operator's verdict on the first cut: Y = time mixed the projects, because
time and hierarchy are two different orders on one axis (a project root is
older than its children, so a later subtree's children push into the next
project's root). Hierarchy wins the main axis:

- **Y = tree order** (depth-first): a child is always below and to the right
  of its parent. This is the default mode.
- **X = depth column.**
- Edges are elbows parent-bottom → child-top.
- Collapsing a node hides its subtree and shows `+N` descendants.
- **Time is a second mode** (toggle `time`): Y = created_at with a zoom in
  px/day, edges may cross unrelated rows - that is stated in the axis legend.
- Every card carries its status colour, project and date; the details panel
  carries the full record.
- Only cards near the viewport are mounted (a 6 000-task board scrolls like a
  40-task one).

The UI discipline is still the one the operator named from
`cut-player-mcp/ui/index_ui`: Y is a single meaning, X is the branch step,
cards are DOM, the spine is drawn. What β refuses is putting two meanings
(time and hierarchy) on the same Y.

### 4.1a What the axes, weights and lengths mean

The main map (`maceLayout.ts`) and the order view (`focusOrder.ts`, key `O`, a
prototype that is off by default) share one table of weights. The order view adds
no measure of its own and changes no data.

| | Main map, as it was | Order view |
|---|---|---|
| Y | date of creation, empty gaps folded | row = longest chain of `depends_on` / `next_after` below the task; nesting adds a row only where no order edge objects. No order edge at all: the ruler says that height is nesting |
| X | projects side by side by weighted affinity; inside a project the Fiedler vector splits trees to two sides; distance from the axis = depth | belonging: least squares over all weighted links of the group at once |
| Weights | nesting 10; `depends_on`, `next_after`, `regression_of`, `supersedes` 6; `duplicate_of` 5; `related_to` 2; semantic pair `sim * 4.2` (titles when there are no vectors) | the same table, read from `MaceLayout.affinity` |
| Mass (tasks in a branch) | balances the two sides, puts heavy trees near the axis, thickness of a branch | thickness, and `sqrt(log2(1 + mass))` on the nesting weight: a heavy branch is led straighter, so a trunk shows where there is one |
| Length | not set, it follows from X and Y | up: number of rows. Sideways: as short as the weights and the distance between neighbours allow |
| Crossings | not counted | counted with weights: barycentre turns and swaps of neighbours, from two starts (branches in the order of the map, branches seated by closeness); a pass through a foreign cluster is counted with them; fewer crossings win, then the shorter total length |
| Stability | same data, same picture | statuses and the picked task move nobody; the picked task keeps its place on the map |

No main parent and no trunk is chosen: a task with several sources is placed by
all of them. A link longer than one row gets a free place in every row between.
Leaves of one parent without an order of their own stand as one group; the lines
of such a group are not an order.

**Inside one cluster** (children of one parent in one row), and only there, the task created earlier
stands lower, by its place among its brothers and not by the length of time. Creation is the time mark
because every task has it, it never changes later (`updated_at` would move a task on every write) and
the main map uses the same one. The lift of a cluster is 34 units, up to 75 where many leaves stand in
several lines; the cluster is centred in its row, a task without brothers stands in the middle. The gap
to the next row is 80, so an order edge can not be turned round. Heights of different clusters are not
to be compared: up to 1.1.2 the whole row was one scale, and a cluster lay flat only because all of its
tasks were older than the neighbours'. It works the same without any order edge: 363 of 418 trees of
the live board (26.12.2026) have none, there a row is a level of nesting.

**A long link and a foreign cluster.** A place in a row between the children of one parent costs a
foreign link or task as much as crossing two and a half nestings, when the children are three or more.
After the turns every long link takes the cheapest way through all of its rows at once (dynamic
programming). Measured along the drawn curves on the 592 live trees of more than one task, 1.1.2 and
1.1.3: crossings 38 and 25, passes 6 and 2, total length of the lines 506 and 491 thousand, order edges
turned round 0 and 0. Three trees got one or two crossings more: a younger brother stands higher, and
the line to him passes over the older one.

**Side relations of a picked task:** all when there are four or fewer, else only the ones to open work,
six at most, newest first; the rest is a number in the title. On the live board one task has 48 of
them, 45 to finished work; 705 of the 708 tasks with side relations have five or fewer.

**On a live re-read** (`settleOrder`) who stood in the group keeps the place, a newcomer takes a free
one in its row. Only a change of the order itself, where a row splits or two change places, lays the
group out anew.

Not in the data, so not shown: a separate state "waits for the operator" (no task
of the board has it on 26.12.2026) and whether an order edge is written the right
way round.

### 4.1b State is form and tone

One table for every view (`src/status.ts`), one drawing for the map and the lists
(`src/engine/nodeMark.ts`), by the operator's sketch 04 "Three forms, one grammar":

- Form is the kind: media a circle, life a diagonal almond, everything else a square. The kind is read
  from the board and never guessed (`kindAndWhy`), first match wins: tag `life`; `task_origin`
  `media_profile` is media; domain `media` with program source among its files is a tool, so code; other
  domain `media` is media; the rest is code. The files are `commit_manifest.touched`, and only when it is
  empty `closure_files` and `allowed_paths`; program source is judged by extension in `db.rs`
  (`source_evidence`). `result_class` is not asked: a commit is a way to keep a result, not a kind of
  work. The preview and the task window name the sign.
- Inside is the way to main: outline, second ring, third ring, then filled dark grey. A needed fix goes
  back to the second ring, in orange: the only colour of a mark. `hold` and `blocked` wait for something
  and are a dashed outline, not an alarm. Closed without work is a cross.
- Every line around a mark (children, grandchildren, side relation, live work) has the form of the task,
  drawn by one function `drawContour`. A circle around a square would say "media" about code. The soft
  light of hover, search and live work has no edge and stays round.
- A pin draws the outline itself out into a point below (`pinPath`), one silhouette and not a form with a
  triangle; below 5 px it is one long triangle. Arrowheads of order and side relations are open lines, or
  they would read as pins pointing up. The lines around a pinned task have the same point: a closed circle
  around it swallowed the pin of a finished task with children. The line of children is then 1.7 px at full
  light instead of 0.95 px at the quiet light of finished work, without a new colour. Titles keep off the point.
- Rings need a radius of 5 px. The marks of an open group are 13 px wide, less where a neighbour is
  near, so that nobody is covered and no task moves; below 5 px the rings merge into one.

Only work that goes on breathes: a task in work whose row was written to in the last 12 hours. The
board does not know whether an agent is alive, so this is a sign and not a proof. Priority does not
change brightness. Open work is drawn over the finished. A search dims what it
did not find, but open work never below half, and in an open group not at all (`nodeLight`).

### 4.2 Screens

1. **Board** (default): tree + details panel + search + filters + status legend.
2. **List**: a flat, sortable table (id, title, status, priority, project,
   role, dates) for when the tree is too much.
3. **Details** (panel, not a separate screen): the complete record.

Details panel shows, grouped:

- identity: `id`, title, status pill, priority, phase type, complexity, project;
- people: `assigned_to`, `agent_type`, `created_by`, `domain`;
- description and completion contract (from `extra` when present);
- dates: created / assigned / started / completed / closed / updated;
- landing: `commit_hash`, `commit_message`;
- the rest of `extra` as a key/value table (lineage, modes, budget, proof,
  acceptance, docs);
- subtree summary (children count, closed/open);
- pin (active pin of the role), recent notifications and the debrief row.

### 4.3 Data access

Rust commands (Tauri `invoke`):

| Command | Answer |
|---|---|
| `open_board(path)` | board info: path, mtime, size, counts, projects, schema version |
| `list_projects()` | project ids with counts |
| `get_tree(filter)` | nodes for the visible window + edge list |
| `list_tasks(filter, sort, limit)` | flat rows |
| `get_task(id)` | full record + pin + notifications + debrief |
| `search(query, filter)` | FTS hits (with a safe fallback to LIKE when FTS is absent) |
| `get_pins()` / `get_notifications(unread_only)` | the handoff layer |

All SQL is parameterized. FTS input is quoted the way the board's own search
quotes it (read from `task_board_tools.py`, reimplemented, not imported).

### 4.3a Live re-read: the picture stands still

The app looks at the size and date of the board file and its `-wal` every 3 s. Any write
changes them, also one the map does not show (a letter, a memory), so on a busy board a re-read
runs every few seconds. Rules, in `src/engine/liveMap.ts` and `buildMaceLayout(previous, sameView)`:

| What changed on the board | What moves |
|---|---|
| nothing the map shows, or the same rows in another order (a saved row gets a new rowid) | nothing, no new layout |
| status, dates, title, priority, a link | no node; the pulse belongs to tasks in work |
| a new task, in any project | only the new one: beside its parent or the trunk, on a free place |
| another parent or project of a task | the task and its own children |
| a territory grew into its neighbour | the territories to the right, once; the camera goes with the picked task, else with the one nearest to the middle |

Rows are sorted by `created_at`, then `id`. Nodes, links and semantic pairs of one read go to the
screen in one step. Y is counted from the oldest task, so a new one does not shift the others.
A new territory joins at the right end.

**A full new layout** is made only when a board is opened or X-grouping changes. Changing the time
view (direction, folds, focus fold, an isolated branch) keeps the order of the territories and
seats tasks and trunks anew; the camera goes along with the picked task, else with the one nearest
to the middle. So after a day of live work the map can differ from the one a fresh start gives.

Until 1.2.4 a trunk also kept its place over a change of view. A focus fold needs more width, so
opening and closing one branch left its gaps on the map: 29 990 units became 62 469 on the live board
of 27.12, CUT to HARNESS 1 692 became 11 256, and the projects no longer fitted the screen.

**Names in the bottom strip** (`engine/nameRail.ts`): a name covers the tick of its own trunk or is
left out, larger projects first. Until 1.2.4 a full strip pushed the names in a chain, and HARNESS
stood hundreds of pixels away from its tree. Names of projects off the screen get what is left at the ends.

Open point of the marks: life (almond) with a pin reads as an unclear figure, left for later polish.

Commands that read the board run beside the main thread. An older answer never replaces a newer
one: `BoardReads` in the UI, `Ticket` in `db.rs`.

### 4.4 Demo board

`scripts/make_demo_db.py` builds `src-tauri/resources/task_board_demo.db` from
the real schema with synthetic tasks, edges, pins, letters and debriefs. It is
compiled into the binary (`include_bytes!`) and opened when no board was ever chosen, so the
friend sees the product immediately; it contains no VETKA rows. The friend can
open his own board instead.

**A chosen board is never replaced by the demo.** 1.2.5 did it on 27.12: it started at 12:58:49,
gave the live board up as "being written all the time" at 13:02:20 and opened the demo with one small
line about it. What took the time in between is not known; a macOS question about the folder was
suspected, 1.2.6 got none. Now time alone never ends the reading (`until_whole`, at least 20 attempts), a checkpoint
beside the same wal no longer spoils a copy (`Mark::same_state`), and a board that still cannot be
read is named with the reason (`engine/startup.ts`). The path is kept in
`~/Library/Application Support/THALAMUS/last-board.txt` for every build (`last_board.rs`).

## 5. Versions

From 1.0.0 on (the operator's word, 26.12.2026; it replaces the tenths of 0.x):
plain SemVer `X.Y.Z`, numbers only.

- compatible new function: minor, `1.1.0`;
- fix: patch, `1.0.1`;
- incompatible change: major, `2.0.0`.

Every new build handed over for a look gets its own number, a prototype too. A
working name of a feature may stand in a description, never in place of the
number. About shows the version of `src-tauri/tauri.conf.json`;
`src/version.test.ts` holds the other three files to it.

## 6. Packaging and CI

- **Now, on this machine (Apple Silicon):** `bun run tauri build` → `.app` and
  `.dmg` (aarch64).
- **CI (GitHub Actions):** matrix `macos-13` (Intel) and `windows-latest`
  (x86_64) → dmg / msi+exe. The friend has a Mac Intel and Windows.
- Binaries are unsigned: macOS opens them with right-click → Open (one
  Gatekeeper warning); Windows shows SmartScreen once.
- Repo is private; CI runs on push to `main` and on tags `v*`.

## 7. Tests (light, TDD-labelled)

The operator's rule for β: contract tests in solo with a TDD label are enough;
the big VETKA gate is deliberately absent.

- **Rust:** opening a fixture DB read-only; a write attempt through the opened
  connection fails; WAL snapshot fallback; tree query returns the expected
  parent/child pairs; FTS quoting.
- **TypeScript (vitest):** pure functions only — `buildTree(rows)`,
  `timeScale(zoom, pan)`, filters, status mapping.
- Every test is written before the code and named by the contract it proves.

## 8. Work plan for v0.1

1. Scaffold: `package.json`, Vite + React + TS, `src-tauri` (Cargo, Tauri v2),
   `.gitignore`, CI file.
2. Rust DB layer: read-only open, snapshot fallback, schema introspection.
3. Rust queries + commands from §4.3.
4. Tree layout Y=time, edges, collapse, zoom/pan.
5. Details panel and list view.
6. Search, filters, status legend.
7. Demo DB.
8. Tests (§7) and a short user guide for the friend.
9. Build the dmg here; push, let CI produce Intel dmg and Windows exe.

## 9. Open questions

- **Interface language:** Russian labels by default (the friend and the
  operator speak Russian), all strings in one file so English is a switch.
- **Friend's own board:** the app opens any `task_board.db`; with none, the
  demo board is the first screen.
- **Dark/light:** follow the system theme; one palette file.
- **Signing/notarisation:** out of v0.1; the friend's two warnings are
  documented in the user guide.

---

*v0.1 is Zeta's version. It lives its own life; ideas may cross branches, code
does not.*
