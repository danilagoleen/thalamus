# THALAMUS

A desktop window into a task board: a `task_board.db` (SQLite) drawn as a map
where the vertical axis is time and the horizontal one is kinship. Every task,
its branch, its letters and its pin, in one place. The app only reads.

## What it promises

- **It never writes to the board and never locks it.** SQLite does not open the
  board file at all: the app copies the database and its `-wal` (an instant
  clone on APFS) and reads the copy. A read-only SQLite connection would not be
  enough, it still locks and writes the `-shm` file of a WAL database.
- **It follows a live board.** Every three seconds it looks at the size and the
  time of the files, and reads a new copy when they changed.
- **It sends nothing anywhere.** The page may talk only to its own window.
- **It keeps one thing**: the path of the last board.

If the task vectors in `~/.vetka/task_vectors.json` exist, neighbours in meaning
are drawn closer. Without that file everything else works.

## Install

Open `THALAMUS_*_aarch64.dmg` and drag **THALAMUS** into **Applications**. The
build is not signed by Apple. One made on this Mac opens at once; on another Mac
the first launch needs a permission in System Settings → Privacy & Security.

The first launch shows a small demo board. Open your own with **File → Open
Board…** (`⌘O`), or drop the file on the window.

## Keys

| Key | Does |
| --- | --- |
| click / double click | focus a task and its tree / open its record |
| `⌘O` | open a board |
| `⌘K`, `/` | search |
| `0` | home |
| `1` `2` `3` | overview, middle, detail |
| `G` `T` | fold the gaps in time / turn time over |
| `E` `V` | links / trees only |
| `B` `P` `M` | branches, pulse, table |
| `A` | next active agent |
| `?` | all of them |

## Build

```bash
bun install
bun run tauri dev      # the window with live reload
bun run tauri build    # .app and .dmg in src-tauri/target/release/bundle
```

Every build handed over gets its own `X.Y.Z` (rule: `docs/RECON_v0.1.md`, section 5).
The number stands in `package.json` and in `src-tauri/`: `Cargo.toml`, `Cargo.lock`,
`tauri.conf.json`.

Tests:

```bash
bun run test
cargo test --manifest-path src-tauri/Cargo.toml
python -m pytest engine/tests
```

## Where things are

- `src/`: the interface (React). `src/engine/` is the layout of the map.
- `src-tauri/src/snapshot.rs`: the copy of the board. `db.rs`: the queries.
- `engine/`: the board engine in Python with its own tests. The app does not
  contain it and does not need it.
- `docs/USER_GUIDE.md`: the guide. `docs/REFERENCES.md`: what this grew from.

## Licence

Private. Not for redistribution without the owner's word.
