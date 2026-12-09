//! Read-only SQLite access for THALAMUS β.
//!
//! Contract: the board the user picks is never written to. The connection is
//! opened READ_ONLY; if a WAL database cannot be read that way, we copy the
//! database (with its -wal/-shm) to a temp snapshot and read the copy.

use rusqlite::{Connection, OpenFlags, Row};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Board {
    pub path: String,
    pub conn: Connection,
}

pub struct BoardState(pub Mutex<Option<Board>>);

pub fn open(path: &str) -> Result<Board, String> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err(format!("file not found: {path}"));
    }
    match Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(conn) => Ok(Board { path: path.to_string(), conn }),
        Err(first) => {
            let snapshot = snapshot(p)?;
            // The snapshot is our own copy: opening it read-write lets SQLite
            // recover the WAL without ever touching the original.
            let conn = Connection::open(&snapshot)
                .map_err(|e| format!("cannot open {path} ({first}) nor its snapshot: {e}"))?;
            Ok(Board { path: path.to_string(), conn })
        }
    }
}

/// The demo board is compiled into the binary: no bundle resource path to get
/// wrong in dev or in the dmg.
const DEMO_DB: &[u8] = include_bytes!("../resources/task_board_demo.db");

pub fn open_demo() -> Result<Board, String> {
    let dir = std::env::temp_dir().join("thalamus-beta-demo");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("task_board_demo.db");
    if !path.is_file() {
        fs::write(&path, DEMO_DB).map_err(|e| e.to_string())?;
    }
    open(path.to_str().ok_or("bad demo path")?)
}

fn snapshot(db: &Path) -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(format!("thalamus-beta-snap-{}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = db.file_name().unwrap_or_else(|| "board.db".as_ref());
    let target = dir.join(name);
    fs::copy(db, &target).map_err(|e| e.to_string())?;
    for suffix in ["-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{suffix}", db.display()));
        if from.exists() {
            let to = PathBuf::from(format!("{}{suffix}", target.display()));
            fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(target)
}

fn row_to_map(row: &Row<'_>) -> rusqlite::Result<Map<String, Value>> {
    use rusqlite::types::ValueRef;
    let mut map = Map::new();
    for (i, name) in row.as_ref().column_names().iter().enumerate() {
        let value = match row.get_ref(i)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(n) => Value::from(n),
            ValueRef::Real(f) => Value::from(f),
            ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
            ValueRef::Blob(b) => Value::String(format!("<blob {} bytes>", b.len())),
        };
        map.insert((*name).to_string(), value);
    }
    Ok(map)
}

fn query_maps(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> Result<Vec<Map<String, Value>>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        out.push(row_to_map(row).map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn info(board: &Board) -> Result<Value, String> {
    let tasks: i64 = board
        .conn
        .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let projects = query_maps(
        &board.conn,
        "SELECT project_id, COUNT(*) AS count FROM tasks GROUP BY project_id ORDER BY count DESC",
        &[],
    )?;
    let mut statuses = Map::new();
    for row in query_maps(
        &board.conn,
        "SELECT status, COUNT(*) AS count FROM tasks GROUP BY status",
        &[],
    )? {
        if let (Some(Value::String(s)), Some(c)) = (row.get("status"), row.get("count")) {
            statuses.insert(s.clone(), c.clone());
        }
    }
    let scalar = |sql: &str| -> i64 { board.conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0) };
    Ok(serde_json::json!({
        "path": board.path,
        "tasks": tasks,
        "projects": projects,
        "statuses": statuses,
        "pins": scalar("SELECT COUNT(*) FROM task_pins WHERE unpinned_at IS NULL"),
        "notifications": scalar("SELECT COUNT(*) FROM notifications"),
    }))
}

pub fn tree(board: &Board) -> Result<Value, String> {
    let rows = query_maps(
        &board.conn,
        "SELECT id, title, status, priority, project_id, created_at, updated_at, \
         completed_at, extra FROM tasks",
        &[],
    )?;
    let nodes: Vec<Value> = rows
        .into_iter()
        .map(|mut row| {
            let parent = row
                .remove("extra")
                .and_then(|v| v.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok()))
                .and_then(|v| {
                    v.get("parent_task_id")
                        .and_then(|p| p.as_str())
                        .map(str::to_string)
                })
                .filter(|p| !p.is_empty());
            row.insert(
                "parent_id".to_string(),
                parent.map(Value::String).unwrap_or(Value::Null),
            );
            Value::Object(row)
        })
        .collect();
    let edges = query_maps(
        &board.conn,
        "SELECT source_id, target_id, predicate FROM task_edges",
        &[],
    )?;
    Ok(serde_json::json!({ "nodes": nodes, "edges": edges }))
}

pub fn task(board: &Board, id: &str) -> Result<Value, String> {
    let mut rows = query_maps(&board.conn, "SELECT * FROM tasks WHERE id = ?1", &[&id])?;
    let record = rows.pop().ok_or_else(|| format!("task not found: {id}"))?;
    let extra = record
        .get("extra")
        .and_then(|v| v.as_str())
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .unwrap_or(Value::Object(Map::new()));
    let pin = query_maps(
        &board.conn,
        "SELECT * FROM task_pins WHERE task_id = ?1 AND unpinned_at IS NULL \
         ORDER BY pinned_at DESC LIMIT 1",
        &[&id],
    )?
    .pop()
    .map(Value::Object)
    .unwrap_or(Value::Null);
    let notifications = query_maps(
        &board.conn,
        "SELECT id, source_role, ntype, message, created_at, read_at FROM notifications \
         WHERE task_id = ?1 ORDER BY created_at DESC LIMIT 20",
        &[&id],
    )
    .map(|v| v.into_iter().map(Value::Object).collect::<Vec<_>>())
    .unwrap_or_default();
    let debrief = query_maps(&board.conn, "SELECT * FROM debriefs WHERE task_id = ?1 LIMIT 1", &[&id])
        .ok()
        .and_then(|mut v| v.pop())
        .map(Value::Object)
        .unwrap_or(Value::Null);
    let children: i64 = board
        .conn
        .query_row(
            "SELECT COUNT(*) FROM tasks WHERE json_extract(extra, '$.parent_task_id') = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    Ok(serde_json::json!({
        "task": record,
        "extra": extra,
        "pin": pin,
        "notifications": notifications,
        "debrief": debrief,
        "children": children,
    }))
}

pub fn search(board: &Board, query: &str) -> Result<Value, String> {
    let escaped = query.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    let pattern = format!("%{escaped}%");
    let rows = query_maps(
        &board.conn,
        "SELECT id, title, status, priority, project_id, created_at FROM tasks \
         WHERE title LIKE ?1 ESCAPE '\\' OR description LIKE ?1 ESCAPE '\\' OR id LIKE ?1 ESCAPE '\\' \
         ORDER BY created_at DESC LIMIT 200",
        &[&pattern],
    )?;
    Ok(Value::Array(rows.into_iter().map(Value::Object).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("thalamus-beta-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("t-{}.db", std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, description TEXT,
               status TEXT, priority INTEGER, project_id TEXT, created_at TEXT,
               updated_at TEXT, completed_at TEXT, extra TEXT);
             CREATE TABLE task_edges (source_id TEXT, target_id TEXT, predicate TEXT);
             CREATE TABLE task_pins (pin_id TEXT PRIMARY KEY, role_id TEXT, task_id TEXT,
               context_summary TEXT, files_modified TEXT, next_steps TEXT,
               pinned_at TEXT, unpinned_at TEXT);
             CREATE TABLE notifications (id TEXT PRIMARY KEY, target_role TEXT,
               source_role TEXT, task_id TEXT, message TEXT, ntype TEXT, created_at TEXT,
               read_at TEXT, target_session TEXT, sender_model TEXT);
             CREATE TABLE debriefs (task_id TEXT, q1 TEXT);
             INSERT INTO tasks VALUES ('a', 'root', 'd', 'pending', 2, 'P', '2026-01-01', '', '', '{}');
             INSERT INTO tasks VALUES ('b', 'child', 'd', 'done_main', 2, 'P', '2026-01-02', '', '', '{\"parent_task_id\": \"a\"}');
             INSERT INTO task_edges VALUES ('b', 'a', 'related_to');",
        )
        .unwrap();
        path
    }

    #[test]
    fn opens_read_only_and_refuses_writes() {
        let path = fixture();
        let board = open(path.to_str().unwrap()).unwrap();
        assert!(board
            .conn
            .execute("INSERT INTO tasks (id) VALUES ('c')", [])
            .is_err());
    }

    #[test]
    fn tree_reads_parent_from_extra() {
        let path = fixture();
        let board = open(path.to_str().unwrap()).unwrap();
        let answer = tree(&board).unwrap();
        let nodes = answer["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 2);
        let child = nodes.iter().find(|n| n["id"] == "b").unwrap();
        assert_eq!(child["parent_id"], "a");
        assert_eq!(answer["edges"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn detail_and_search_work() {
        let board = open(fixture().to_str().unwrap()).unwrap();
        let detail = task(&board, "b").unwrap();
        assert_eq!(detail["task"]["id"], "b");
        assert_eq!(detail["extra"]["parent_task_id"], "a");
        let hits = search(&board, "child").unwrap();
        assert_eq!(hits.as_array().unwrap().len(), 1);
        // LIKE wildcards from the user are escaped, not interpreted.
        assert_eq!(search(&board, "%").unwrap().as_array().unwrap().len(), 0);
    }
}
