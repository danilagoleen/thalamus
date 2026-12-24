# Cutover: the board engine moves from vetka_live_03 to thalamus-beta

Status: **stage 1 is landed, 2026-12-24.** 14 modules in `vetka_live_03` are carried from
here; everything else there is still the host's own code. Stages 2-4 are ahead (section 6).
Plan: `tb_1797326646_17801_1`. The numbers of section 1 were measured before
stage 1, at `vetka_live_03` main `3ec6fb1c1`, 2026-12-24.

## 1. Where we stand

| Fact | Number | How to check |
|---|---|---|
| Commits to the taken code that this engine has not reviewed | 0 | `python3 scripts/cutover_packet.py` prints `IN SYNC` |
| Engine files on the host's main | 143 | `python3 scripts/cutover_packet.py --coverage` |
| of them with no module here | 107 | same; the four files of packet 1 now have a row |
| Host modules replaced in stage 1 | 14, with three host tests changed | section 3 |

"In sync" means every host commit was reviewed, not that everything was ported.
What was left out, and why, is in the "Synced baselines" table of the
[ledger](./ENGINE_EXTRACTION_LEDGER.md).

**A one-step switch is not possible.** The merge station (`transport.py`, 9,578
lines), the test gate, out-of-tree closing and the foreign landing road have no
module here. A board on this engine alone could not merge. So the switch goes by
module, and each stage has its own boundary commit.

## 2. What "switched" means

The host carries the engine's file inside its own tree. A switched module is
`src/thalamus/core/<name>.py` in `vetka_live_03`, **byte for byte the file from one
commit of this repo's main**, written by a script and never edited there.

```bash
python3 scripts/carry_engine.py --into <task workplace>                   # bring carried files to engine main
python3 scripts/carry_engine.py --into <task workplace> --add pin_chain   # carry one more module
python3 scripts/carry_engine.py --into <task workplace> --check           # hand-edited, or behind engine main?
```

- **Nothing is installed.** Both trees import siblings the same way (`from . import x`),
  so any Python that can run the host finds the files. No client config changes.
- **The version is in the tree.** `ENGINE_CARRIED.json` beside the files holds the
  engine commit and a sha256 per file. The script writes it; nobody moves a pin.
- **Running bridges pick it up themselves.** The files sit in `src/thalamus/`, which
  `stack_reload.py` already watches, so an engine fix is live on the next call after
  it lands, as a host fix is today. No restart.
- **The script refuses** to write on the host's main, to take an engine commit that is
  not on this repo's main, to carry a file whose sibling the host lacks, and to
  overwrite a carried file that someone edited in the host.

**What stays in vetka_live_03 for good (Class 3):** the role registry, project table,
spoken aliases, receipt kinds list, client hooks and their yaml, wake scripts, and
the board's data. The host hands them to the engine through `EnginePorts`.

## 3. Stage 1: the first boundary commit

**Boundary commit:** `f9e15d311` on `vetka_live_03` main, parent `294c2f515`, engine
commit `74fc556`, task 1b `tb_1798125029_344_8`. The packet printed `IN SYNC` on the
parent right before the landing. It recognises a carry by its manifest and does not report it as work to port.

It contains:

1. 14 modules carried: `board_connections`, `claim_own`, `claim_stack`, `clock`,
   `contract`, `deps_gate`, `fts_query`, `inline_reports`, `lineage`, `lineage_root`,
   `pin_chain`, `pin_identity`, `pin_soft_delete`, `sentinel_economy`; and the manifest.
2. A host test: every file named in the manifest has the recorded sha256. It needs
   only the host's tree, so the gate refuses a hand edit without knowing this repo.

**Before it, as its own task (1a, `tb_1798125003_344_7`): the automatic bring-in. Built.**
`src/thalamus/core/engine_bring_in.py` in the host, called first by the job that already
runs every 5 minutes (`com.vetka.nightly-gate-run`). It stays silent until a manifest
exists on the host's main. When the engine's local main is ahead for a carried file:

1. The engine's own tests run at that exact commit, since this repo's main has no gate.
2. A board task with a workplace is opened, never a second one while one is open, and
   the files are carried into it.
3. The host tests that name any module of the manifest run there. A test counts as a
   new red when it is red with the carry twice and green without it. A timeout, or a run
   that did not happen, is red. The gate alone is not enough: for a file its function map
   does not know, it runs only its few contract tests.
4. The task is completed and goes through the merge gate.

If anything refuses, nothing lands, and the author of the engine commit and Devin get one
letter for that commit. The manifest test is in the gate's always-run list
(`GATE_PRIORITY_RATCHETS`): without that line a hand edit of a carried file landed in a
trial with the real gate.

**A fix can wait for the nightly run.** While the full nightly run is going, launchd does
not start the job again. The last run in the log took 71 minutes. An urgent fix does not
wait: carry it with `carry_engine.py` in the workplace of a board task.

**Correction: `store` is out.** The first version of this plan had 15 modules. In this
engine `store` hands the role table to a port, and the host has no adapter for it: a
new board gets no `directions` table, and registry edits would stop reaching the
database without an error. The first trial missed it because the copy lacked the
`config` package, so the tests that show it did not run. `store` moves to stage 2.

**Checked on scratch copies of main `3ec6fb1c1`, with the package `config` present**

| Check | Result |
|---|---|
| 31 host test files that cover these modules | 3 failures with and without the carried files, the same three (`test_g153_parent_closure.py`, `TestToolsVoice`) |
| `test_g203_stack_reload.py`, `test_p1_partial_reload_drift.py` with the carried files | pass |
| Function bodies compared one by one with the host's | differences are message language, names, a second env variable name, and `domain` listed in `DB_COLUMNS`; `domain` is stored the same way |
| Carried files imported by every interpreter that starts a host script | all 9 ok, Python 3.9 to 3.14 |
| Running bridge through a landing, a new engine version and a rollback | works, same process, no restart |

The full host suite was not run, neither here nor by the gate (see "The landing").

**Interpreters.** `python3 scripts/host_interpreters.py --host <host> --load <checkout>`
derives the list from the client configs, hook files, launch agents and running
processes, and imports the carried files in each. A bare `python3` counts as every
binary of that name on the PATH, since an app may see a shorter PATH: that is how
Apple's 3.9 runs `vetka_wait_inbox.py` today. Run it again on the day.

**Running bridge.** The host's real `vetka_mcp_bridge` module was loaded in one process,
once under `.venv` and once under miniconda (the Python that Codex starts). It created a
task; the files were carried in; its own reload function returned success and it created
another; an engine commit was carried and seen; the files were rolled back and it still
worked. The stdio loop and a real client were not part of this. Names that existed only
in the newer version stay in the process after a rollback until it restarts, as with any
reload.

**Order on the day**

1. Rerun the packet. If it is not empty, port or stamp first.
2. In the task's workplace: carry the 14 modules, run the interpreter check on it.
3. Land through the merge gate, with no other merge in flight.
4. Check in sessions already open, one per client: claim, letter, pin and complete on a
   real task. The answer must come from the carried files without a restart.

**The landing, 2026-12-24 23:20 MSK**

- **Correction: the host tests did not stay unchanged.** Three were edited in the
  boundary commit. `test_claim_after_compact.py` and `test_jam_frictions_claim.py` quoted
  Russian refusals that the engine says in English; they now check the structured fields
  and the English text. `test_pending_readers_census.py` lists the functions that read
  task statuses: one entry replaced, four added.
- **Before the next carry, grep the host tests for the wording of the carried modules.**
- **One restart was needed before it.** The commit `76b542e5b` changed the host's
  `project_repos.py`, which is outside the reload set, so bridges started earlier refused
  claim, complete and merge with `MIXED_STACK`. The carry itself needed no restart.
- **The gate ran 6 test files and deferred 25**: its function map could not judge the
  changed functions. The covering files were run by hand on the carried code: 1900 tests
  passed, 7 failed. Four of the 7 were in the three files above and pass after the edits.
  The other three (`test_cloud_gateway.py` 1, `test_falsenoop_all_commits_on_main.py` 2)
  were known to be red before the carry. The four covering files missing from that run
  were run on a copy of `f9e15d311` after the landing and pass.
- **The scheduled job ran after the landing** (23:22) with the manifest on main and
  stayed silent, as it must with nothing new to bring. A real engine fix has not come
  through it yet.

**Live check, no restart after the landing**

| Client | Checked |
|---|---|
| Claude Code, session of Zeta | claim, repeated claim, letter through the `vetka` bridge; pin through the `mycelium` bridge. The repeated claim answered with the English text of the carried `claim_own.py`; the host's old file answered in Russian. Complete: this document's own task. |
| Other open Claude Code sessions (four bridge pairs) | not checked |
| Codex | not checked, it cannot be woken from outside |
| Antigravity, OpenCode, Hermes | not checked |

## 4. Freeze rule

| Host file | After stage 1 |
|---|---|
| Carried (named in the manifest) | Changes land only in thalamus-beta. The host test refuses any other edit, and the script will not overwrite one. |
| Has a ledger row, not carried | A fix may land in the host. The same author opens the twin task here. The packet stays non-empty until it is ported or stamped. |
| No row (merge station, gate, ...) | Changes land in the host until its stage. |

An engine fix is written once, here, with tests. It reaches the host through the
automatic bring-in (1a) and the host's own gate. An urgent fix is carried by hand with `carry_engine.py`
through a board task and the same gate (section 3).

## 5. Rollback

- **A bad engine version:** `carry_engine.py --commit <previous commit>` in a workplace,
  through the gate. Running bridges reload it. The automatic job does not bring a
  version back that was taken back, until its files change here. Revert the commit on
  this repo's main as well: the next fix would carry the bad code along.
- **The whole stage:** revert the boundary commit through a board task. The 14 host files
  return as they were. Fixes made here after the boundary are lost to the host until
  ported back, so prefer the first way.
- **The board's data needs no rollback.** Stage 1 does not touch the schema: `store`
  stays the host's. For later stages: this engine opened a copy of the live board (6,573
  tasks) in 0.4 s and added only the table `task_embeddings` with its index; it added,
  claimed and completed a task, the host engine read that result back, and the integrity
  check was `ok`.
- Take a copy of `data/task_board.db` before landing all the same.

## 6. Next stages

| Stage | What | Needs first |
|---|---|---|
| 2 | `store`, `step_receipts`, `role_sessions`, `search_query`, `debrief_mixin`, then notify, update, heartbeat, claim, add, complete | A host adapter that fills `EnginePorts` (for `store`: the role table sync). Signatures differ here, so each swap changes its callers. |
| 3 | Merge station, test gate, out-of-tree closing, foreign landing, UPD, context packet | Extraction: 107 files without a module |
| 4 | The door: both bridges call `TaskBoardDoor` | Stage 3. The host door has actions this one lacks, among them `merge_request`, `close`, `verify`, `workplace`, `context_packet`, `search_sidecars`. |

Until stage 4 `thalamus-mcp` serves standalone boards. It must not serve ours: its door
lacks the host's merge, QA and workplace steps, and its `pin` has no
`expected_pinned_at` check, so one session could overwrite another's pin.

## 7. Decisions

1. **Captain, decided 2026-12-24 (Devin):** go by module, do not wait for the merge station.
2. **Captain, decided 2026-12-24 (Devin):** the automatic bring-in is its own task (1a),
   landed before the carry (1b), so that no engine fix ever waits for a person.
3. **Operator, decided 2026-12-24:** stage 1 goes now («да, переключай»), for these 14
   modules only. Each later stage needs its own yes.
