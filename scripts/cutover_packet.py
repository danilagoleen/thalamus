#!/usr/bin/env python3
"""Catch-up packet: what the host repo's main landed since each engine module was taken.

Everything is derived from docs/ENGINE_EXTRACTION_LEDGER.md and git; there is no
hand-kept list of commits or files:

* every module row under a "### Slice" heading gives target, source path(s) and
  (for monoliths) the line ranges that were taken; the slice gives the baseline;
* the "Synced baselines" table, written only by ``--stamp``, overrides the
  baseline (and the line ranges, re-mapped to the new commit) per source;
* engine files without a row, and monolith lines no row took, are reported as
  UNLEDGERED when they change, so a brand-new module cannot be missed silently.

The host repository is only ever read. Exit code: 0 in sync, 1 packet is not
empty, 2 the ledger or the repository could not be read (never "in sync").

    python3 scripts/cutover_packet.py                  # the packet
    python3 scripts/cutover_packet.py --json
    python3 scripts/cutover_packet.py --coverage       # what has no row at all
    python3 scripts/cutover_packet.py --stamp core/contract.py --note "ported"
    python3 scripts/cutover_packet.py --stamp src/thalamus/core/gate.py --note "host: ..."
"""
from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[1]
LEDGER = ROOT / "docs" / "ENGINE_EXTRACTION_LEDGER.md"
ENGINE_PACKAGE = "src/thalamus/"
SYNC_BEGIN = "<!-- cutover_packet:synced:begin -->"
SYNC_END = "<!-- cutover_packet:synced:end -->"

CARRIED = "src/thalamus/core/ENGINE_CARRIED.json"  # written by carry_engine.py

Range = Tuple[int, int]


class PacketError(RuntimeError):
    """The packet cannot be computed; must never read as 'in sync'."""


@dataclass
class Source:
    target: str
    path: str
    baseline: str
    ranges: List[Range] = field(default_factory=list)
    note: str = ""


class Host:
    def __init__(self, repo: Path, ref: str):
        self.repo = repo
        self.head = self.git("rev-parse", "--verify", f"{ref}^{{commit}}").strip()
        self.files = self.git("ls-tree", "-r", "--name-only", self.head).splitlines()

    def git(self, *args: str) -> str:
        done = subprocess.run(["git", "-C", str(self.repo), *args], capture_output=True, text=True)
        if done.returncode != 0:
            raise PacketError(f"git {' '.join(args[:3])}: {done.stderr.strip()}")
        return done.stdout

    def commit(self, ref: str) -> str:
        return self.git("rev-parse", "--verify", f"{ref}^{{commit}}").strip()

    def log(self, base: str, path: str) -> List[Tuple[str, str, str]]:
        out = self.git("log", "--reverse", "--format=%H%x1f%cs%x1f%s", f"{base}..{self.head}", "--", path)
        return [tuple(line.split("\x1f", 2)) for line in out.splitlines()]  # type: ignore[misc]

    def hunks(self, old: str, new: str, path: str) -> List[Tuple[int, int, int, int]]:
        out = self.git("diff", "-U0", "--no-ext-diff", "--no-color", old, new, "--", path)
        found = re.findall(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", out, re.M)
        return [(int(a), int(b or 1), int(c), int(d or 1)) for a, b, c, d in found]


def touches(hunks, ranges: List[Range]) -> bool:
    for old_start, old_len, _, _ in hunks:
        # A pure insertion sits after line old_start.
        lo, hi = (old_start, old_start + old_len - 1) if old_len else (old_start, old_start + 1)
        if any(lo <= end and hi >= start for start, end in ranges):
            return True
    return False


def map_ranges(hunks, ranges: List[Range]) -> List[Range]:
    """Carry line ranges of the old side over to the new side of a diff."""
    mapped = []
    for start, end in ranges:
        new_start, new_end = start, end
        for old_start, old_len, _, new_len in hunks:
            shift = new_len - old_len
            last = old_start + old_len - 1 if old_len else old_start
            if last < start:
                new_start += shift
                new_end += shift
            elif old_start <= end and not (old_len == 0 and old_start == end):
                new_end += shift
        mapped.append((new_start, max(new_start, new_end)))
    return mapped


def cells(line: str) -> List[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def parse_ranges(text: str) -> List[Range]:
    return [(int(a), int(b)) for a, b in re.findall(r"(?<![\w.])(\d+)-(\d+)(?![\w.])", text)]


def source_tokens(cell: str) -> List[Tuple[str, str]]:
    """(path-ish token, text up to the next one) for every file named in a source cell."""
    marks = list(re.finditer(r"`([\w./*-]+\.(?:py|yaml|json))(?::([^`]*))?`", cell))
    result = []
    for i, m in enumerate(marks):
        stop = marks[i + 1].start() if i + 1 < len(marks) else len(cell)
        result.append((m.group(1), f"{m.group(2) or ''} {cell[m.end():stop]}"))
    return result


def resolve(token: str, files: List[str]) -> List[str]:
    if "/" in token:
        hits = [f for f in files if fnmatch.fnmatchcase(f, token)]
    else:
        hits = [f for f in files if f.startswith("src/") and f.rsplit("/", 1)[-1] == token]
        if len(hits) > 1:
            hits = [f for f in hits if f.startswith(ENGINE_PACKAGE)] or hits
    return hits


def read_synced(text: str) -> Dict[Tuple[str, str], Source]:
    if SYNC_BEGIN not in text:
        return {}
    if SYNC_END not in text:
        raise PacketError("ledger: synced table has no end marker")
    synced = {}
    for line in text.split(SYNC_BEGIN, 1)[1].split(SYNC_END, 1)[0].splitlines():
        if not line.startswith("| `"):
            continue
        target, path, baseline, ranges, note = cells(line)
        s = Source(target.strip("`"), path.strip("`"), baseline.strip("`"), parse_ranges(ranges), note)
        synced[(s.target, s.path)] = s
    return synced


def read_ledger(text: str, host: Host) -> Tuple[List[Source], List[str]]:
    sources: List[Source] = []
    warnings: List[str] = []
    baseline: Optional[str] = None
    in_slice = False
    for line in text.split(SYNC_BEGIN, 1)[0].splitlines():
        if line.startswith("#"):
            in_slice, baseline = line.startswith("### Slice"), None
            continue
        if not in_slice:
            continue
        if line.startswith("Baseline "):
            found = re.search(r"commit: `([0-9a-f]{7,40})`", line)
            if not found:
                raise PacketError(f"ledger: no commit in baseline line: {line[:80]}")
            baseline = host.commit(found.group(1))
        if not line.startswith("| `"):
            continue
        row = cells(line)
        target, cell = row[0].strip("`"), row[1]
        if baseline is None:
            raise PacketError(f"ledger: row {target} has no slice baseline")
        tokens = source_tokens(cell)
        if not tokens and "*(new" not in cell:
            raise PacketError(f"ledger: row {target} names no source: {cell[:80]}")
        for token, tail in tokens:
            hits = resolve(token, host.files)
            if not hits:
                warnings.append(f"{target}: source `{token}` is not on main")
            elif len(hits) > 1 and "*" not in token:
                raise PacketError(f"{target}: `{token}` is ambiguous: {hits}")
            for path in hits:
                sources.append(Source(target, path, baseline, parse_ranges(tail)))
    if not sources:
        raise PacketError("ledger: no module rows found")
    return sources, warnings


def carried_from_here(host: Host, sha: str, path: str) -> bool:
    """The commit put this repo's own version of the file into the host: nothing to port."""
    folder, _, name = path.rpartition("/")
    if folder != CARRIED.rpartition("/")[0]:
        return False
    found = host.git("ls-tree", "--name-only", sha, "--", CARRIED, path).splitlines()
    if len(found) != 2:
        return False
    digest = json.loads(host.git("show", f"{sha}:{CARRIED}"))["files"].get(name)
    return digest == hashlib.sha256(host.git("show", f"{sha}:{path}").encode()).hexdigest()


def pending(host: Host, src: Source) -> List[dict]:
    """Commits since the baseline; for a monolith, each says if it hit the taken lines."""
    commits, previous, ranges = [], src.baseline, src.ranges
    for sha, day, subject in host.log(src.baseline, src.path):
        if carried_from_here(host, sha, src.path):
            continue
        item = {"commit": sha[:9], "date": day, "subject": subject}
        if src.ranges:
            hunks = host.hunks(previous, sha, src.path)
            item["in_taken_lines"] = touches(hunks, ranges)
            ranges, previous = map_ranges(hunks, ranges), sha
        commits.append(item)
    return commits


def build(host: Host, text: str) -> dict:
    sources, warnings = read_ledger(text, host)
    synced = read_synced(text)
    ledgered = {s.path for s in sources}
    # Without a row there is no per-module baseline: the oldest slice is the honest one.
    slices = {s.baseline for s in sources}
    oldest = min(slices, key=lambda c: int(host.git("rev-list", "--count", c)))
    modules, unledgered = [], []
    whole = {s.path for s in sources if not s.ranges}
    monoliths = sorted({s.path for s in sources if s.ranges} - whole)
    taken: Dict[str, set] = {}
    for src in sources:
        src = synced.get((src.target, src.path), src)
        commits = pending(host, src)
        if src.ranges:
            commits = [c for c in commits if c["in_taken_lines"]]
            taken.setdefault(src.path, set()).update(c["commit"] for c in commits)
        if commits:
            modules.append({"target": src.target, "source": src.path, "baseline": src.baseline[:9],
                            "ranges": src.ranges, "commits": commits})
    # Lines of a monolith that no row took are unledgered code too.
    for path in host.files:
        engine_file = path.startswith(ENGINE_PACKAGE) and path.endswith(".py") and path not in ledgered
        if not engine_file and path not in monoliths:
            continue
        mark = synced.get(("-", path))
        base = mark.baseline if mark else oldest
        commits = [c for c in pending(host, Source("-", path, base))
                   if c["commit"] not in taken.get(path, ())]
        if commits:
            unledgered.append({"target": "-", "source": path, "baseline": base[:9], "commits": commits})
    return {"head": host.head, "modules": modules, "unledgered": unledgered, "warnings": warnings}


def coverage(host: Host, text: str) -> dict:
    ledgered = {s.path for s in read_ledger(text, host)[0]}
    engine = [f for f in host.files if f.startswith(ENGINE_PACKAGE) and f.endswith(".py")
              and not f.endswith("__init__.py")]
    def loc(path: str) -> int:
        return host.git("show", f"{host.head}:{path}").count("\n")
    missing = {f: loc(f) for f in engine if f not in ledgered}
    return {"head": host.head, "engine_files": len(engine), "with_row": len(engine) - len(missing),
            "without_row": dict(sorted(missing.items(), key=lambda kv: -kv[1])),
            "without_row_loc": sum(missing.values())}


def stamp(host: Host, text: str, names: List[str], note: str, at: str) -> str:
    """Record that sources were reviewed up to a commit. ``names``: targets or source paths."""
    if not note.strip():
        raise PacketError("--stamp needs --note: what was ported, or why nothing was")
    if "|" in note or "\n" in note:
        raise PacketError("--note must be one line without '|'")
    at = host.commit(at)
    synced = read_synced(text)
    sources = read_ledger(text, host)[0]
    for name in names:
        # A monolith's own path means the lines no row took; its rows go by target.
        picked = [s for s in sources if name in (s.target, f"{s.target}:{s.path}")
                  or (name == s.path and not s.ranges)]
        if not picked:
            if name not in host.files:
                raise PacketError(f"--stamp {name}: neither a ledger target nor a file on main")
            picked = [Source("-", name, at)]
        for s in picked:
            current = synced.get((s.target, s.path), s)
            ranges = current.ranges
            if ranges:
                ranges = map_ranges(host.hunks(current.baseline, at, s.path), ranges)
            synced[(s.target, s.path)] = Source(s.target, s.path, at, ranges, note)
    rows = [f"| `{s.target}` | `{s.path}` | `{s.baseline}` | "
            f"{', '.join(f'{a}-{b}' for a, b in s.ranges) or 'whole file'} | {s.note} |"
            for _, s in sorted(synced.items())]
    table = "\n".join([SYNC_BEGIN, "",
                       "| Target (`-` = no engine module) | Source | Reviewed up to | Taken lines at that commit | Outcome |",
                       "|---|---|---|---|---|", *rows, "", SYNC_END])
    if SYNC_BEGIN in text:
        return text.split(SYNC_BEGIN, 1)[0] + table + text.split(SYNC_END, 1)[1]
    return (text.rstrip("\n") + "\n\n---\n\n## Synced baselines\n\n"
            "Written by `scripts/cutover_packet.py --stamp`, read back by the same script. "
            "Do not edit by hand.\n\n" + table + "\n")


def show(report: dict) -> None:
    print(f"host main: {report['head'][:9]}")
    for title, key in (("MODULES WITH A LEDGER ROW", "modules"), ("UNLEDGERED ENGINE CODE", "unledgered")):
        print(f"\n{title}: {len(report[key])}")
        for m in report[key]:
            name = m["source"] if m["target"] == "-" else f"{m['target']} <- {m['source']}"
            print(f"  {name}  (since {m['baseline']})")
            for c in m["commits"]:
                task = re.search(r"\[task:(\w+)\]", c["subject"])
                print(f"    {c['commit']} {c['date']} {task.group(1) if task else c['subject'][:90]}")
    for w in report["warnings"]:
        print(f"WARNING {w}", file=sys.stderr)
    shas = {c["commit"] for k in ("modules", "unledgered") for m in report[k] for c in m["commits"]}
    print(f"\n{'IN SYNC' if not shas else f'PACKET: {len(shas)} distinct commits'}")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", type=Path,
                        default=Path(os.environ.get("THALAMUS_HOST_REPO") or ROOT.parent / "vetka_live_03"))
    parser.add_argument("--ref", default="main")
    parser.add_argument("--ledger", type=Path, default=LEDGER)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--coverage", action="store_true")
    parser.add_argument("--stamp", nargs="+", metavar="TARGET_OR_SOURCE")
    parser.add_argument("--at", help="commit to stamp (default: --ref)")
    parser.add_argument("--note", default="")
    args = parser.parse_args(argv)
    try:
        host = Host(args.host, args.ref)
        text = args.ledger.read_text(encoding="utf-8")
        if args.stamp:
            args.ledger.write_text(stamp(host, text, args.stamp, args.note, args.at or args.ref), encoding="utf-8")
            return 0
        report = coverage(host, text) if args.coverage else build(host, text)
    except (PacketError, OSError) as exc:
        print(f"ERROR {exc}", file=sys.stderr)
        return 2
    if args.json or args.coverage:
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0 if args.coverage else int(bool(report["modules"] or report["unledgered"]))
    show(report)
    return int(bool(report["modules"] or report["unledgered"]))


if __name__ == "__main__":
    sys.exit(main())
