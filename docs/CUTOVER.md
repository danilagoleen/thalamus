# Cutover: the board engine moves from vetka_live_03 to thalamus-beta

Status: **proposal, nothing is switched.** The operator approves the moment.
Task: `tb_1797326646_17801_1`. Measured at `vetka_live_03` main `3ec6fb1c1`, 2026-12-24.

## 1. Where we stand

| Fact | Number | How to check |
|---|---|---|
| Commits to the taken code that this engine has not reviewed | 0 | `python3 scripts/cutover_packet.py` prints `IN SYNC` |
| Engine files on the host's main | 143 | `python3 scripts/cutover_packet.py --coverage` |
| of them with no module here | 107 | same; the four files of packet 1 now have a row |
| Host modules that can be replaced today, tests unchanged | 15 (3,770 lines) | section 3 |

"In sync" means every host commit was reviewed, not that everything was ported.
What was left out, and why, is in the "Synced baselines" table of the
[ledger](./ENGINE_EXTRACTION_LEDGER.md).

**A one-step switch is not possible.** The merge station (`transport.py`, 9,578
lines), the test gate, out-of-tree closing and the foreign landing road have no
module here. A board on this engine alone could not merge. So the switch goes by
module, and each stage has its own boundary commit.

## 2. What "switched" means

A host module is switched when its file in `vetka_live_03` holds no logic, only this:

```python
import sys
from thalamus.core import pin_chain as _m
sys.modules[__name__] = _m
```

- The MCP bridges (`vetka_mcp_bridge.py`, `mycelium_mcp_server.py`), the merge
  daemon and the scripts keep their imports. They all reach the engine through
  `src/thalamus/core/...`, so no client config changes.
- `thalamus` comes from the package `thalamus-engine`, installed into the host's
  `.venv` from this repo at one exact commit. All worktrees share that `.venv`.
- The commit is pinned in one host file, `requirements-engine.txt`. A host test
  compares it with the commit pip recorded for the installed package.
- A process loads the engine when it starts. The switch is complete only when every
  bridge and daemon has restarted. Old and new processes may share the board file
  meanwhile (section 5).

**What stays in vetka_live_03 for good (Class 3):** the role registry, project table,
spoken aliases, receipt kinds list, client hooks and their yaml, wake scripts, and
the board's data. The host hands them to the engine through `EnginePorts`.

## 3. Stage 1: the first boundary commit

**Boundary commit:** the commit on `vetka_live_03` main that lands the task
"THALAMUS cutover, stage 1". It does not exist yet; its hash goes here: `________`.
On its parent, `cutover_packet.py --ref <parent>` must print `IN SYNC`.

It contains:

1. 15 modules replaced as above: `board_connections`, `claim_own`, `claim_stack`,
   `clock`, `contract`, `deps_gate`, `fts_query`, `inline_reports`, `lineage`,
   `lineage_root`, `pin_chain`, `pin_identity`, `pin_soft_delete`,
   `sentinel_economy`, `store`.
2. `requirements-engine.txt` with the pinned commit.
3. One host test: these 15 files hold only the forwarding lines, and the installed
   commit equals the pin.

**Tried on a scratch copy of main `3ec6fb1c1`** with 31 of the host's test files that
cover these modules: 193 passed, 9 failed, 7 errors, both before and after the
replacement, and the same tests failed. The copy lacked parts of the repo (for
example the `config` package). This was not the full host suite: the gate must run it.
`debrief_mixin` also has matching signatures, but five host tests failed with it: the
host turns a reported bug into a task, and here that is a port. It waits for stage 2.

**Order on the day**

1. Rerun the packet. If it is not empty, port or stamp first.
2. Install the pinned package into the host's `.venv`. Nothing uses it yet.
3. Land the boundary commit through the merge gate, with no other merge in flight.
4. Restart the bridges and the daemon.
5. Check in a live session: `src.thalamus.core.pin_chain.__file__` points into
   `site-packages/thalamus`. Then claim, letter, pin and complete on one real task.

## 4. Freeze rule

| Host file | After stage 1 |
|---|---|
| Switched (the 15) | Changes land only in thalamus-beta. The host moves the pin. The host test refuses any other edit. |
| Has a ledger row, not switched | A fix may land in the host. The same author opens the twin task here. The packet stays non-empty until it is ported or stamped. |
| No row (merge station, gate, ...) | Changes land in the host until its stage. |

An engine fix then takes two steps: land here with tests, move the pin in the host.
An emergency fix goes the same way; only the pin commit passes the host gate.

## 5. Rollback

- **A bad engine version:** put the previous commit back in `requirements-engine.txt`,
  reinstall, restart. This is the normal way back.
- **The whole stage:** revert the boundary commit through a board task, restart. The 15
  host files return as they were. Fixes made here after the boundary are lost to the
  host until ported back, so prefer the first way.
- **The board's data needs no rollback.** Tried on a copy of the live board (6,573
  tasks): this engine opened it in 0.4 s and added only the table `task_embeddings`
  with its index. It did not change any row count on opening, and an updated task kept
  all its fields. It then added, claimed and completed a task, and the host engine read
  that result back; the integrity check was `ok`.
- Take a copy of `data/task_board.db` before step 3 all the same.

## 6. Next stages

| Stage | What | Needs first |
|---|---|---|
| 2 | `step_receipts`, `role_sessions`, `search_query`, `debrief_mixin`, then notify, update, heartbeat, claim, add, complete | A host adapter that fills `EnginePorts`. Signatures differ here, so each swap changes its callers. |
| 3 | Merge station, test gate, out-of-tree closing, foreign landing, UPD, context packet | Extraction: 107 files without a module |
| 4 | The door: both bridges call `TaskBoardDoor` | Stage 3. The host door has actions this one lacks, among them `merge_request`, `close`, `verify`, `workplace`, `context_packet`, `search_sidecars`. |

Until stage 4 `thalamus-mcp` serves standalone boards. It must not serve ours: its door
lacks the host's merge, QA and workplace steps, and its `pin` has no
`expected_pinned_at` check, so one session could overwrite another's pin.

## 7. Decisions needed

1. **Captain:** go by module (this plan, recommended), or wait until stage 3 is
   extracted and switch once. Waiting means every host fix is ported by hand meanwhile.
2. **Operator:** the moment of stage 1. It needs a quiet hour: all sessions restart
   their bridges.
