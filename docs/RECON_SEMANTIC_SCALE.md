---
project_id: THALAMUS-BETA
task_id: tb_1798285773_54254_2
title: RECON_SEMANTIC_SCALE
owner_of_subject: thalamus-semantic-scale
status: recon, waits for the operator's choice
related_docs:
  - RECON_v0.2_UI.md
  - RECON_v0.5_EMBEDDINGS_LOD.md
---

# The map by scale: groups far away, real tasks close up

Task `tb_1798285773_54254_2`, Zeta, 2026-12-27. Nothing is built here. All numbers come from a
snapshot of the live board taken that day (6755 tasks, 63 projects, 681 links) and from the code of
1.3.1 (`0e19351`). The sketches are drawn from the same snapshot by throw-away scripts, not by the app.

## 1. The answer in short

- **Far away a group is a project over a stretch of time.** The middle scale splits the project into
  its trees, close up the real tasks appear. The height keeps its one meaning, the date of creation.
- **The hierarchy alone cannot make the groups:** 4164 of 6755 tasks (62%) have neither parent nor child.
- **A group carries separate counts:** needs a hand, in work, open, waits, finished. The finished
  part is one quiet body, never a sum of lights.
- **The tangle comes from the number of lines, not from their shape.** With all summed links on the
  middle view of HARNESS straight, curved and elbow lines cross 156, 147 and 120 times. With the
  order links alone: 2, 2 and 0.
- **Smallest prototype:** the far view only, on a key, in a build with its own number (section 8).

## 2. What 1.3.1 does today

![Now, the whole board](concepts/scale/now_far.jpg)
![Now, the middle scale of HARNESS](concepts/scale/now_middle.jpg)

| Promise of v0.2 | Today, from the code | State |
|---|---|---|
| Countries, cities, streets | `tierOf`: fixed zoom numbers 0.48 and 1.15. They choose which tasks get a mark; no position changes | a filter, not a new geometry |
| Folded matryoshka | `buildVisibility` hides the descendants, then the folded hub draws up to 44 of them as lines and dots of 1.35 px in their old places | the picture stays as dense |
| Count of a hub | `+N` direct children; a crown arch with size and % done, only for trees of 6 and more, at least 36 px wide | count, almost no state |
| Few labels | label championship, 4 to 6 names on the screen in the measurement | works |
| Unfolding by click | the focus view spreads one tree | works for one tree |
| State of the whole | none for a group | missing |

Marks on the far map: 1883 of 6755 tasks. **Of 1344 unfinished tasks 1121 get no mark of their own**,
among them 10 that wait or need a hand. At the middle scale 283 are missing. So the far map is
crowded and still does not tell the state.

Where the seen defects come from:

- **Sticks.** X shrinks with the zoom, Y only with its power of 0.52 (`Y_ZOOM_EXP`), so a project gets
  thinner the farther one goes. HARNESS holds 29% of all tasks and gets 57 px of 1436.
- **Poles with wires.** Every child has its own line from its parent, however old the parent is. The
  median parent link of HARNESS spans 0.2 days, but one in ten spans more than 24. Up to 66 such lines
  pass one height (median 36).
- **Loops in focus.** Outside the order view a link between tasks is pulled towards the centre line of
  its project (`c1x = ax + (txA - ax) * 0.42`, 0.55 between projects). When focus has moved the tasks
  away from that line, the link travels there and back.

## 3. What is a group

Two facts of the task, both already on the board, give the group. Nothing is stored.

1. **Column:** the project. When there is room, each tree of 5 or more tasks gets its own column; all
   the rest stay together in one column, "no tree / small trees". A tree is followed only inside its
   project, because 153 of 2171 parent links lead to another one.
2. **Cell of time:** 4 weeks, then a week, then a day, then the tasks. The cells are cut from one
   Monday, so each lies wholly inside the larger one.

Checked on the snapshot: the sums of every state are equal at all four steps; no task lies in a day
outside its week or in a week outside its 4 weeks. So there are no duplicates and nothing is lost.
Empty groups cannot arise, a group exists only through its tasks.

| Step | Groups on the whole board | Largest group | Summed lines (of 2852 links) | Links inside a group |
|---|---:|---:|---:|---:|
| 4 weeks | 124 | 1019 | 185 | 2133 |
| week | 229 | 694 | 410 | 1832 |
| day | 636 | 240 | 859 | 1259 |
| task | 6755 | 1 | 2848 | 0 |

The step rows count one column per project, without the split into trees.

**The same rule on real projects.** Two trees that do not overlap in time may share a column:

| Project | Tasks | Trees of 5+ | Columns needed | Groups by week, with trees | Median / largest |
|---|---:|---:|---:|---:|---:|
| HARNESS | 1933 | 61 | 17 | 161 | 5 / 106 |
| cut-player-mcp | 725 | 29 | 14 | 58 | 7 / 72 |
| cut-player | 392 | 13 | 5 | 36 | 6 / 59 |
| CUT | 1596 | 7 | 3 | 45 | 7 / 686 |

HARNESS and cut-player-mcp fall apart into trees well. CUT does not: 1448 of its tasks stand alone,
and only time divides them.

**Theme is a name for a group, not its border.** Of 788 lone tasks in HARNESS 264 have a tag in the
title and 210 have a neighbour by meaning; in CUT 307 and 36 of 1448. The vector file holds only the
newest 2000 tasks. A border by theme would leave most tasks outside. A group may say "mostly INDEX".

**Rejected: a group by breaks in activity.** HARNESS gets tasks almost daily for months, so the breaks
do not divide it.

## 4. What a group shows

![Ninety-nine finished and one other](concepts/scale/ninety_nine.jpg)

- One body. Its width follows the square root of the number of tasks, its tone is always dark.
- On it, apart from each other: needs a hand, in work, open, waits, finished. The forms are those of
  the task marks (`status.ts`); orange stays the one exception, for work that needs a hand.
- A thin line at the bottom: the share of finished.
- When there is no room, the number of the finished goes first. The unfinished ones never go.

This matters: by week 24 of 160 groups with unfinished work have less than 10% of it. In a common
brightness or a percent it would be invisible.

"Closed without work" counts as finished in the body; the hint may name it apart.

## 5. The far view: two variants

**A. Time stays** (weeks; the same with 4 weeks is in [far_4weeks.jpg](concepts/scale/far_4weeks.jpg))

![Far, weeks](concepts/scale/far_weeks.jpg)

**B. Projects without time**

![Far, no time](concepts/scale/far_no_time.jpg)

| | A, time stays | B, no time |
|---|---|---|
| Bodies on the screen | 202 by week, 93 by 4 weeks | 26 |
| Says where work is open | which project and when | which project |
| Way to the middle scale | the same axes, a cell opens in its place | the height changes its meaning on the way |

**Recommended: A, with the totals of B at the foot of each column.** B breaks the rule that the height
has one meaning (Blueprint §17 `hrfhxz2`) and has to jump on the way in.

Both need two changes of X:

- **Width by the square root of the count.** HARNESS gets 176 px instead of 57, CUT 160 instead of 115.
- **Projects under 10 tasks share one column:** 38 projects, 124 tasks. 24 of them have unfinished
  work, so the column shows its counts like every other and opens into its projects.

The order of the projects stays. The sketch shows a flaw to settle: in a column narrower than about
45 px the figures stick out of the body.

## 6. The middle view and the lines

One line per tree, along its column, replaces a line per child. Trees of 5 and more that pass one
height in HARNESS: at most 17, median 10, against 66 and 36 lines today.

![All summed links, curved](concepts/scale/middle_all_links.jpg)
![Order links only, straight](concepts/scale/middle_order_links.jpg)

Eight weeks, cells of a week, 12 columns. "Through" counts lines that run over a foreign group.

| Links between groups | Shape | HARNESS: lines / crossings / through | cut-player-mcp: lines / crossings / through |
|---|---|---|---|
| all | curved | 40 / 147 / 34 | 46 / 83 / 14 |
| all | straight | 40 / 156 / 31 | 46 / 76 / 11 |
| all | elbow | 40 / 120 / 56 | 46 / 60 / 24 |
| order only | curved | 12 / 2 / 13 | 10 / 0 / 7 |
| order only | straight | 12 / 2 / 13 | 10 / 0 / 7 |
| order only | elbow | 12 / 0 / 16 | 10 / 0 / 8 |

- Which links are drawn decides; the shape changes little.
- Elbows cross least, but lie on top of each other and run over foreign groups most often. One can no
  longer tell where a line goes.
- **Recommended:** at rest only `depends_on` and `next_after`, summed, with an arrow from the earlier
  to the later and a number from two up. Lines straight; one that would run over a foreign group bows
  around it. That is not in the sketch yet.
- `related_to` and the others appear for the group under the pointer or in focus.
- Hint of a summed line: "3 links: 2 depends on, 1 next after", and a click lists the pairs of tasks.
- Opposite directions stay two lines. They must not cancel out.

A project with few trees stays readable, it is just poorer: [CUT](concepts/scale/middle_cut.jpg).

## 7. When a group opens, and what it costs

**By room, not by a zoom number.** A step opens when its rows are at least 26 px high, and trees get
columns when the project is wide enough for them. It closes again a little lower than it opened, so
that the picture does not flicker at the border. 26 px is the value of the sketch, the prototype tests it.

Rows with tasks on the whole board: 12 of 4 weeks, 40 weeks, 210 days. At 26 px that is 312, 1040 and
5460 px. So a screen of 860 px holds the whole year in steps of 4 weeks, about 33 weeks, or about a month
in days. The sketch by week squeezes 40 rows into one screen at about 20 px; it is the upper limit of density.

**Places stay.** Columns are given by the whole project, not by what is in the window: otherwise they
would jump on every pan. The sketch chose by window; that must not be copied. Tasks come out of their cell
and go back into it. The one change is the width of the projects, from the square root far away to
the true map close up. It has to flow evenly around the pointer. **This is the main risk of the whole
idea and cannot be answered on paper.**

**A short way to a task:** project and week, then tree and day, then the task: three steps. A group by day with
trees in HARNESS holds 4 tasks in the median and 41 at most. In CUT one day holds up to 240: there
the last step needs the list or the search. The search and the focus open the groups on the way by themselves.

**Time per frame**, script time of one drawing. Chromium, M4 Pro, 1500 × 950 at double density,
20 drawings in a row for the app and 60 for the sketch, one run each. So the 95% column is rough.

| View | Median | 95% |
|---|---:|---:|
| 1.3.1, whole board (0.05) | 10.4 ms | 101.5 ms |
| 1.3.1, far (0.1) | 6.8 ms | 50.4 ms |
| 1.3.1, middle (0.4 to 1.0) | 2.6 to 3.1 ms | 3.3 to 4.3 ms |
| 1.3.1, close (1.4) | 3.6 ms | 5.7 ms |
| Sketch, far by week | 3.0 ms | 4.8 ms |
| Sketch, middle of HARNESS, order links | 0.9 ms | 1.3 ms |

Frame to frame while panning 1.3.1 shows 25.1 ms in the median on the whole board and about 8.3 ms from
0.4 on. The sketch recomputes its groups on every drawing; grouping the board takes 1 to 3 ms. It
lacks rail, ruler and hover, so the comparison flatters it. The packaged app uses another browser
engine (WebKit) and was not measured.

## 8. The smallest prototype

**Step 1, far view only.** A key switches it on in the time view; off by default. Own build number.

- pure module `src/engine/scaleGroups.ts`: task to column and cell, sums, summed links;
- variant A with totals at the foot; 4 weeks or weeks by the room;
- a click on a group goes to that project and time on today's map; no new middle view, no animation;
- tests: equal sums at all steps, cells lie inside each other, no empty group, the same facts give the
  same picture, one unfinished among 99 finished keeps its figure in the narrowest column.

The operator looks at three things: is the state of the board clear at a glance; is a chosen open
task reached faster than today; does the jump into today's map confuse.

**Step 2, only after a yes to step 1:** the middle view with a column per tree and order links.
**Step 3:** even unfolding between the scales, the risk of section 7. Each step has its own build and word.

## 9. Open points

- The operator chooses: A or B for the far view, and whether step 1 goes ahead.
- Focus loops can be cured apart from all this: outside the order view draw the link without the pull to
  the centre line. A small fix of its own.
- The almond of the life tasks with the pin inside it (`pinPath("life")`) reads badly. It concerns the
  close-up only and belongs to a later polish task.
- 729 tasks have no project and `CUT` and `cut` are two projects. The view shows them as they are;
  old tasks are not rewritten for the picture.
- The sketches hold names of projects and tasks: check them before this repository is ever published.
