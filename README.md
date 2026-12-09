# THALAMUS β · Zeta edition

A small, standalone desktop viewer for a `task_board.db` (SQLite): the task
hierarchy, the full record of every task, search and filters. Read-only by
design — it never writes to the board it opens.

- **Zeta edition**: this is Zeta's alternative branch of THALAMUS. It shares
  ideas and documents with the main THALAMUS line, not code. Work may flow
  between the branches by the operator's word; neither branch depends on the
  other.
- **No interaction with the live VETKA board**: no MCP bridge, no writes, no
  imports from the VETKA repository. The only contact is opening a copy of a
  `task_board.db` for reading.
- **Stack**: React + Vite for the interface, Tauri v2 (Rust) for the window and
  the SQLite reader.

## Versions

`v0.1` today. Minor versions advance in tenths (0.1 → 0.2 → … → 0.9), major
versions are whole numbers (1.0). A version is a product statement, not a
commit count.

## Run (development)

```bash
bun install
bun run tauri dev
```

## Build

```bash
bun run tauri build   # macOS .dmg / .app on this machine
```

Windows and macOS Intel builds come from CI (see `docs/RECON_v0.1.md` §6).

## Documentation

- `docs/RECON_v0.1.md` — what v0.1 is, what is taken from the proven THALAMUS
  work, what is cut, how the tree is drawn, packaging and test plan.
- `docs/REFERENCES.md` — the documents and code paths this version was read
  from, with what each one contributes.

## Licence

Private. Not for redistribution without the owner's word.
