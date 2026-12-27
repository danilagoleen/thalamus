//! Read-only access to a task board for THALAMUS.
//!
//! Contract: the board the user picks is never written to and never locked. SQLite opens a
//! private copy (see snapshot.rs), and that connection refuses writes too.

use crate::snapshot::{self, Snapshot};
use rusqlite::{Connection, Row};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub struct Board {
    pub path: String,
    pub conn: Connection, // closed before the copy under it is removed
    _copy: Snapshot,
}

/// The open board, and which read may replace it. The commands run beside each other, so a
/// slow read must not put an older copy over a newer one, nor the old board over a new one.
#[derive(Default)]
pub struct BoardState {
    board: Mutex<Installed>,
    opens: AtomicU64,
    reads: AtomicU64,
}

#[derive(Default)]
struct Installed {
    board: Option<Board>,
    read: u64,
}

/// Taken before the files are read.
#[derive(Clone, Copy)]
pub struct Ticket {
    open: u64,
    read: u64,
}

impl BoardState {
    /// The user opens a board: every earlier read is void.
    pub fn opening(&self) -> Ticket {
        self.opens.fetch_add(1, Ordering::SeqCst);
        self.rereading()
    }

    pub fn rereading(&self) -> Ticket {
        Ticket {
            open: self.opens.load(Ordering::SeqCst),
            read: self.reads.fetch_add(1, Ordering::SeqCst) + 1,
        }
    }

    pub fn install(&self, board: Board, ticket: Ticket) -> Result<(), String> {
        let mut now = self.board.lock().map_err(|e| e.to_string())?;
        if ticket.open != self.opens.load(Ordering::SeqCst) || ticket.read < now.read {
            return Err("a newer read of the board is already open".into());
        }
        *now = Installed { board: Some(board), read: ticket.read };
        Ok(())
    }

    pub fn with<T>(&self, f: impl FnOnce(&Board) -> Result<T, String>) -> Result<T, String> {
        let now = self.board.lock().map_err(|e| e.to_string())?;
        f(now.board.as_ref().ok_or("no board open")?)
    }
}

pub fn open(path: &str) -> Result<Board, String> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err(format!("file not found: {path}"));
    }
    let copy = snapshot::take(p)?;
    // Opened for writing so that SQLite can index the copied wal; then writes are refused.
    let conn = Connection::open(&copy.db)
        .and_then(|c| c.execute_batch("PRAGMA query_only = ON;").map(|_| c))
        .map_err(|e| format!("cannot read {path}: {e}"))?;
    conn.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'", [], |_| Ok(()))
        .map_err(|_| format!("not a task board: {path}"))?;
    Ok(Board { path: path.to_string(), conn, _copy: copy })
}

/// The demo board is compiled into the binary: no bundle resource path to get
/// wrong in dev or in the dmg.
const DEMO_DB: &[u8] = include_bytes!("../resources/task_board_demo.db");

pub fn open_demo() -> Result<Board, String> {
    let dir = std::env::temp_dir().join("thalamus-demo");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("task_board_demo.db");
    fs::write(&path, DEMO_DB).map_err(|e| e.to_string())?;
    open(path.to_str().ok_or("bad demo path")?)
}

/// Lightweight read-only revision fingerprint from file metadata (db + -wal).
/// Never opens SQLite for writes, never triggers a WAL checkpoint.
pub fn revision(board: &Board) -> String {
    let stat_of = |p: &Path| -> String {
        match fs::metadata(p) {
            Ok(m) => {
                let len = m.len();
                let mt = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                format!("{len}:{mt}")
            }
            Err(_) => "0:0".to_string(),
        }
    };
    let p = Path::new(&board.path);
    let wal = snapshot::beside(p, "-wal");
    format!("{}|{}", stat_of(p), stat_of(&wal))
}

/// Extensions of program source. A folder, a text, a picture or data proves nothing about the kind of work.
const SOURCE_EXTENSIONS: [&str; 24] = [
    "py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "rs", "sh", "bash", "zsh", "c", "h", "cc", "cpp",
    "hpp", "m", "mm", "swift", "go", "java", "kt", "rb", "lua",
];

fn is_program_source(path: &str) -> bool {
    // git quotes names with letters outside ASCII
    let name = path.trim().trim_matches('"').rsplit('/').next().unwrap_or("");
    match name.rsplit_once('.') {
        Some((stem, ext)) => {
            !stem.is_empty() && SOURCE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
        }
        None => false,
    }
}

/// Does the work touch program source: "changed" by the files of its commit, "named" by the files it
/// was given. What it was given counts only while nothing is known about what it changed.
fn source_evidence(extra: Option<&Value>) -> Value {
    let paths = |v: Option<&Value>| -> Vec<String> {
        v.and_then(|l| l.as_array())
            .map(|l| l.iter().filter_map(|p| p.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    };
    let field = |name: &str| extra.and_then(|v| v.get(name));
    let changed = paths(field("commit_manifest").and_then(|m| m.get("touched")));
    let (files, word) = if changed.is_empty() {
        ([paths(field("closure_files")), paths(field("allowed_paths"))].concat(), "named")
    } else {
        (changed, "changed")
    };
    if files.iter().any(|p| is_program_source(p)) {
        Value::String(word.to_string())
    } else {
        Value::Null
    }
}

fn extract_capsule(extra: Option<&Value>) -> Value {
    let raw = match extra.and_then(|v| v.get("capsule")) {
        Some(v) if !v.is_null() => v,
        _ => return Value::Null,
    };
    let parsed_owned: Option<Value> = if let Some(s) = raw.as_str() {
        serde_json::from_str::<Value>(s).ok()
    } else {
        None
    };
    let obj = match parsed_owned.as_ref().unwrap_or(raw).as_object() {
        Some(o) => o,
        None => return Value::Null,
    };
    let reveal_at = match obj.get("reveal_at").and_then(|v| v.as_str()).map(str::trim) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => return Value::Null,
    };
    let promise = obj
        .get("promise")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let owner = obj
        .get("owner")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let verdict = match obj.get("verdict") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
        Some(Value::Object(m)) => m
            .get("value")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .or_else(|| Some("revealed".to_string())),
        _ => None,
    };
    serde_json::json!({
        "reveal_at": reveal_at,
        "promise": promise,
        "owner": owner,
        "verdict": verdict,
    })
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

fn table_columns(conn: &Connection, table: &str) -> HashSet<String> {
    let sql = format!("PRAGMA table_info({table})");
    query_maps(conn, &sql, &[])
        .unwrap_or_default()
        .into_iter()
        .filter_map(|m| m.get("name").and_then(|v| v.as_str()).map(str::to_string))
        .collect()
}

pub fn info(board: &Board) -> Result<Value, String> {
    let tasks: i64 = board
        .conn
        .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let projects = query_maps(
        &board.conn,
        "SELECT COALESCE(NULLIF(project_id, ''), '(none)') AS project_id, COUNT(*) AS count \
         FROM tasks GROUP BY COALESCE(NULLIF(project_id, ''), '(none)') ORDER BY count DESC",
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
        "unread_notifications": scalar("SELECT COUNT(*) FROM notifications WHERE read_at IS NULL"),
        "edges": scalar("SELECT COUNT(*) FROM task_edges"),
    }))
}

pub fn tree(board: &Board) -> Result<Value, String> {
    let cols = table_columns(&board.conn, "tasks");
    let col_or_null = |name: &str| -> String {
        if cols.contains(name) {
            name.to_string()
        } else {
            format!("NULL AS {name}")
        }
    };
    let mut select_parts: Vec<String> = [
        "id",
        "title",
        "status",
        "priority",
        "project_id",
        "assigned_to",
        "created_by",
        "domain",
        "phase_type",
        "created_at",
        "started_at",
        "updated_at",
        "completed_at",
        "closed_at",
        "commit_hash",
        "extra",
    ]
    .iter()
    .map(|c| col_or_null(c))
    .collect();
    if cols.contains("description") {
        select_parts.push("substr(COALESCE(description, ''), 1, 160) AS preview".to_string());
    } else {
        select_parts.push("NULL AS preview".to_string());
    }
    let select_cols = select_parts.join(", ");

    let pinned_ids: HashSet<String> = query_maps(
        &board.conn,
        "SELECT task_id FROM task_pins WHERE unpinned_at IS NULL",
        &[],
    )
    .unwrap_or_default()
    .into_iter()
    .filter_map(|m| {
        m.get("task_id")
            .and_then(|v| v.as_str())
            .map(str::to_string)
    })
    .collect();

    let sql = format!("SELECT {select_cols} FROM tasks");
    let rows = query_maps(&board.conn, &sql, &[])?;
    let nodes: Vec<Value> = rows
        .into_iter()
        .map(|mut row| {
            let parsed_extra = row
                .remove("extra")
                .and_then(|v| v.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok()));

            let parent = parsed_extra
                .as_ref()
                .and_then(|v| v.get("parent_task_id").and_then(|p| p.as_str()))
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_string);

            let result_class = parsed_extra
                .as_ref()
                .and_then(|v| v.get("result_class").and_then(|p| p.as_str()))
                .map(str::to_string);

            let tags = parsed_extra
                .as_ref()
                .and_then(|v| v.get("tags").and_then(|t| t.as_array()).cloned())
                .unwrap_or_default();

            // Old rows keep the domain only in extra
            if row.get("domain").and_then(|v| v.as_str()).map_or(true, |d| d.trim().is_empty()) {
                if let Some(d) = parsed_extra.as_ref().and_then(|v| v.get("domain")).and_then(|d| d.as_str()) {
                    row.insert("domain".to_string(), Value::String(d.to_string()));
                }
            }

            let id_str = row
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let has_pin = pinned_ids.contains(&id_str);

            row.insert(
                "parent_id".to_string(),
                parent.map(Value::String).unwrap_or(Value::Null),
            );
            row.insert(
                "result_class".to_string(),
                result_class.map(Value::String).unwrap_or(Value::Null),
            );
            for key in ["task_origin", "work_kind", "work_kind_source"] {
                let value = parsed_extra.as_ref().and_then(|v| v.get(key)).cloned();
                row.insert(key.to_string(), value.unwrap_or(Value::Null));
            }
            row.insert("source_files".to_string(), source_evidence(parsed_extra.as_ref()));
            let capsule = extract_capsule(parsed_extra.as_ref());
            row.insert("tags".to_string(), Value::Array(tags));
            row.insert("has_pin".to_string(), Value::Bool(has_pin));
            row.insert("capsule".to_string(), capsule);
            Value::Object(row)
        })
        .collect();

    let edge_cols = table_columns(&board.conn, "task_edges");
    let edge_sql = if edge_cols.contains("note") && edge_cols.contains("created_by") {
        "SELECT source_id, target_id, predicate, created_by, note, created_at FROM task_edges"
    } else {
        "SELECT source_id, target_id, predicate FROM task_edges"
    };
    let edges: Vec<Value> = query_maps(&board.conn, edge_sql, &[])
        .unwrap_or_default()
        .into_iter()
        .map(Value::Object)
        .collect();

    Ok(serde_json::json!({ "nodes": nodes, "edges": edges }))
}

pub fn pins(board: &Board) -> Result<Value, String> {
    let rows = query_maps(
        &board.conn,
        "SELECT pin_id, role_id, task_id, context_summary, files_modified, next_steps, pinned_at \
         FROM task_pins WHERE unpinned_at IS NULL ORDER BY pinned_at DESC LIMIT 100",
        &[],
    )
    .unwrap_or_default();
    Ok(Value::Array(rows.into_iter().map(Value::Object).collect()))
}

pub fn notifications(board: &Board, limit: i64) -> Result<Value, String> {
    let cap = limit.clamp(1, 200);
    let rows = query_maps(
        &board.conn,
        "SELECT id, target_role, source_role, task_id, message, ntype, created_at, read_at \
         FROM notifications ORDER BY created_at DESC LIMIT ?1",
        &[&cap],
    )
    .unwrap_or_default();
    Ok(Value::Array(rows.into_iter().map(Value::Object).collect()))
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
        "SELECT id, target_role, source_role, ntype, message, created_at, read_at FROM notifications \
         WHERE task_id = ?1 ORDER BY created_at DESC LIMIT 20",
        &[&id],
    )
    .map(|v| v.into_iter().map(Value::Object).collect::<Vec<_>>())
    .unwrap_or_default();
    let debrief = query_maps(
        &board.conn,
        "SELECT * FROM debriefs WHERE task_id = ?1 LIMIT 1",
        &[&id],
    )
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
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{escaped}%");
    let rows = query_maps(
        &board.conn,
        "SELECT id, title, status, priority, project_id, assigned_to, created_at FROM tasks \
         WHERE title LIKE ?1 ESCAPE '\\' OR description LIKE ?1 ESCAPE '\\' OR id LIKE ?1 ESCAPE '\\' \
         ORDER BY created_at DESC LIMIT 200",
        &[&pattern],
    )?;
    Ok(Value::Array(rows.into_iter().map(Value::Object).collect()))
}

fn default_vectors_path() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".vetka").join("task_vectors.json"))
}

fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let mut i = 0;
    while i + 4 <= n {
        s0 += a[i] * b[i];
        s1 += a[i + 1] * b[i + 1];
        s2 += a[i + 2] * b[i + 2];
        s3 += a[i + 3] * b[i + 3];
        i += 4;
    }
    let mut acc = (s0 + s1) + (s2 + s3);
    while i < n {
        acc += a[i] * b[i];
        i += 1;
    }
    acc
}

/// Strictly read-only semantic sibling pair extraction from a precomputed
/// VETKA Gemma vector cache (`~/.vetka/task_vectors.json`).
/// Returns compact intra-project `{ a, b, sim }` pairs; gracefully returns `[]`
/// if the cache does not exist or cannot be parsed.
pub fn semantic_pairs_from_file(
    vec_path: &Path,
    id_to_project: &HashMap<String, String>,
    min_cos: f32,
    top_k: usize,
) -> Vec<Value> {
    if top_k == 0 || id_to_project.is_empty() || !vec_path.is_file() {
        return Vec::new();
    }
    let raw = match fs::read_to_string(vec_path) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let obj = match parsed.as_object() {
        Some(o) => o,
        None => return Vec::new(),
    };

    // Group L2-normalized vectors by project so semantic gravity respects project boundaries.
    let mut by_project: HashMap<String, Vec<(String, Vec<f32>)>> = HashMap::new();
    for (tid, proj) in id_to_project {
        let entry = match obj.get(tid) {
            Some(e) => e,
            None => continue,
        };
        let arr = match entry.get("v").and_then(|v| v.as_array()) {
            Some(a) if !a.is_empty() => a,
            _ => continue,
        };
        let mut vec = Vec::with_capacity(arr.len());
        let mut norm_sq = 0.0f32;
        for val in arr {
            let f = val.as_f64().unwrap_or(0.0) as f32;
            norm_sq += f * f;
            vec.push(f);
        }
        let norm = norm_sq.sqrt();
        if norm <= 1e-6 {
            continue;
        }
        let inv = 1.0 / norm;
        for f in &mut vec {
            *f *= inv;
        }
        by_project
            .entry(proj.clone())
            .or_default()
            .push((tid.clone(), vec));
    }

    let mut best_pairs: HashMap<(String, String), f32> = HashMap::new();
    for (_proj, mut items) in by_project {
        if items.len() < 2 {
            continue;
        }
        items.sort_by(|a, b| a.0.cmp(&b.0));
        // Bound work per project so even giant boards stay sub-100ms.
        if items.len() > 600 {
            items.drain(0..items.len() - 600);
        }
        let n = items.len();
        let mut neighbors: Vec<Vec<(usize, f32)>> = vec![Vec::new(); n];
        for i in 0..n {
            for j in (i + 1)..n {
                let sim = dot_f32(&items[i].1, &items[j].1);
                if sim >= min_cos {
                    neighbors[i].push((j, sim));
                    neighbors[j].push((i, sim));
                }
            }
        }
        for i in 0..n {
            let list = &mut neighbors[i];
            list.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            list.truncate(top_k);
            for &(j, sim) in list.iter() {
                let (a, b) = if items[i].0 < items[j].0 {
                    (items[i].0.clone(), items[j].0.clone())
                } else {
                    (items[j].0.clone(), items[i].0.clone())
                };
                best_pairs
                    .entry((a, b))
                    .and_modify(|v| {
                        if sim > *v {
                            *v = sim;
                        }
                    })
                    .or_insert(sim);
            }
        }
    }

    let mut out: Vec<((String, String), f32)> = best_pairs.into_iter().collect();
    out.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    out.into_iter()
        .map(|((a, b), sim)| {
            let rounded = (sim * 1000.0).round() / 1000.0;
            serde_json::json!({ "a": a, "b": b, "sim": rounded })
        })
        .collect()
}

pub fn semantic_pairs(board: &Board, min_cos: f32, top_k: usize) -> Result<Value, String> {
    let vec_path = match default_vectors_path() {
        Some(p) if p.is_file() => p,
        _ => return Ok(Value::Array(Vec::new())),
    };
    let rows = query_maps(
        &board.conn,
        "SELECT id, COALESCE(NULLIF(project_id, ''), '(none)') AS project_id FROM tasks",
        &[],
    )?;
    let mut id_to_project = HashMap::with_capacity(rows.len());
    for row in rows {
        if let (Some(id), Some(proj)) = (
            row.get("id").and_then(|v| v.as_str()),
            row.get("project_id").and_then(|v| v.as_str()),
        ) {
            id_to_project.insert(id.to_string(), proj.to_string());
        }
    }
    let pairs = semantic_pairs_from_file(
        &vec_path,
        &id_to_project,
        min_cos.clamp(0.1, 0.99),
        top_k.clamp(1, 12),
    );
    Ok(Value::Array(pairs))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::OpenFlags;
    use std::sync::atomic::{AtomicU64, Ordering};

    static FIXTURE_SEQ: AtomicU64 = AtomicU64::new(1);

    fn fixture() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("thalamus-beta-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let seq = FIXTURE_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = dir.join(format!("t-{seq}.db"));
        let _ = fs::remove_file(&path);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, description TEXT,
               status TEXT, priority INTEGER, project_id TEXT, assigned_to TEXT,
               created_by TEXT, domain TEXT, phase_type TEXT, created_at TEXT,
               started_at TEXT, updated_at TEXT, completed_at TEXT, closed_at TEXT,
               commit_hash TEXT, extra TEXT);
             CREATE TABLE task_edges (source_id TEXT, target_id TEXT, predicate TEXT,
               created_by TEXT, note TEXT, created_at TEXT);
             CREATE TABLE task_pins (pin_id TEXT PRIMARY KEY, role_id TEXT, task_id TEXT,
               context_summary TEXT, files_modified TEXT, next_steps TEXT,
               pinned_at TEXT, unpinned_at TEXT);
             CREATE TABLE notifications (id TEXT PRIMARY KEY, target_role TEXT,
               source_role TEXT, task_id TEXT, message TEXT, ntype TEXT, created_at TEXT,
               read_at TEXT, target_session TEXT, sender_model TEXT);
             CREATE TABLE debriefs (task_id TEXT, q1 TEXT);
             INSERT INTO tasks VALUES ('a', 'root', 'd', 'pending', 2, 'P', 'Zeta', 'Devin',
               'harness', 'build', '2026-01-01T10:00:00Z', '', '', '', '', '',
               '{\"result_class\": \"commit\", \"tags\": [\"core\"]}');
             INSERT INTO tasks VALUES ('b', 'child', 'd', 'done_main', 1, 'P', 'Xi', 'Zeta',
               'harness', 'fix', '2026-01-02T12:00:00Z', '', '', '2026-01-02T15:00:00Z',
               '2026-01-02T15:00:00Z', 'abc1234', '{\"parent_task_id\": \"a\", \"result_class\": \"out_of_tree\"}');
             INSERT INTO task_edges VALUES ('b', 'a', 'depends_on', 'Zeta', 'needs root', '2026-01-02T12:01:00Z');
             INSERT INTO task_pins VALUES ('pin_1', 'Zeta', 'a', 'working on root', '', 'finish', '2026-01-02T10:00:00Z', NULL);
             INSERT INTO notifications VALUES ('n1', 'Zeta', 'Devin', 'a', 'hello', 'custom', '2026-01-02T11:00:00Z', NULL, '', '');",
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

    /// A WAL board with a live writer: the last commits exist only in the -wal file.
    fn wal_fixture() -> (PathBuf, Connection) {
        let seq = FIXTURE_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir()
            .join(format!("thalamus-test-wal-{}-{seq}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("board.db");
        fs::copy(fixture(), &path).unwrap();
        let writer = Connection::open(&path).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
                 INSERT INTO tasks (id, title) VALUES ('wal1', 'only in the wal');",
            )
            .unwrap();
        (path, writer)
    }

    /// Name, size, mtime and bytes of every file beside the board.
    fn folder_state(path: &Path) -> Vec<(String, u64, std::time::SystemTime, Vec<u8>)> {
        let mut out: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| {
                let e = e.unwrap();
                let m = e.metadata().unwrap();
                (
                    e.file_name().to_string_lossy().into_owned(),
                    m.len(),
                    m.modified().unwrap(),
                    fs::read(e.path()).unwrap(),
                )
            })
            .collect();
        out.sort();
        out
    }

    fn read_everything(board: &Board) {
        assert!(info(board).unwrap()["tasks"].as_i64().unwrap() >= 3);
        tree(board).unwrap();
        pins(board).unwrap();
        notifications(board, 20).unwrap();
        task(board, "wal1").unwrap();
        search(board, "wal").unwrap();
        revision(board);
    }

    #[test]
    fn an_older_read_never_replaces_a_newer_one() {
        let path = fixture();
        let read = || open(path.to_str().unwrap()).unwrap();
        let named = |name: &str| Board { path: name.into(), ..read() };
        let shown = |s: &BoardState| s.with(|b| Ok(b.path.clone())).unwrap();
        let state = BoardState::default();
        assert!(state.with(|_| Ok(())).is_err());
        state.install(named("a"), state.opening()).unwrap();

        // two re-reads, the first one answers last
        let (slow, quick) = (state.rereading(), state.rereading());
        state.install(named("a quick"), quick).unwrap();
        assert!(state.install(named("a slow"), slow).is_err());
        assert_eq!(shown(&state), "a quick");

        // a re-read of the old board ends after the user opened another one
        let old = state.rereading();
        state.install(named("b"), state.opening()).unwrap();
        assert!(state.install(named("a again"), old).is_err());

        // of two boards opened at once the last one stays, also when a re-read comes in between
        let (first, last) = (state.opening(), state.opening());
        assert!(state.install(named("b again"), old).is_err());
        state.install(named("d"), last).unwrap();
        assert!(state.install(named("c"), first).is_err());
        assert_eq!(shown(&state), "d");
    }

    #[test]
    fn takes_no_lock_a_board_held_exclusively_is_still_read() {
        let (path, writer) = wal_fixture();
        // Checkpointing out of WAL leaves a rollback database that one holder locks whole:
        // any lock the reader asked for would come back as "database is locked".
        writer
            .execute_batch("PRAGMA journal_mode=DELETE; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;")
            .unwrap();
        assert!(Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get::<_, i64>(0))
            .is_err());
        read_everything(&open(path.to_str().unwrap()).unwrap());
    }

    #[test]
    fn changes_nothing_beside_the_board_and_sees_the_wal() {
        let (path, _writer) = wal_fixture();
        let before = folder_state(&path);
        assert_eq!(before.len(), 3, "db, -wal and -shm");
        for _ in 0..3 {
            read_everything(&open(path.to_str().unwrap()).unwrap());
        }
        assert!(before == folder_state(&path), "a file of the board changed");
    }

    #[test]
    fn a_folder_without_write_permission_is_enough() {
        use std::os::unix::fs::PermissionsExt;
        let (path, writer) = wal_fixture();
        let dir = path.parent().unwrap().to_path_buf();
        // Keep the wal, lose the shm: SQLite itself could not open such a board read-only.
        let bare = dir.join("bare");
        fs::create_dir(&bare).unwrap();
        for name in ["board.db", "board.db-wal"] {
            fs::copy(dir.join(name), bare.join(name)).unwrap();
            fs::set_permissions(bare.join(name), fs::Permissions::from_mode(0o444)).unwrap();
        }
        drop(writer);
        fs::set_permissions(&bare, fs::Permissions::from_mode(0o555)).unwrap();
        let opened = open(bare.join("board.db").to_str().unwrap());
        if let Ok(board) = &opened {
            read_everything(board);
        }
        fs::set_permissions(&bare, fs::Permissions::from_mode(0o755)).unwrap();
        opened.unwrap();
    }

    #[test]
    fn every_read_under_a_busy_writer_is_one_whole_state() {
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;
        let (path, writer) = wal_fixture();
        writer
            .execute_batch(
                "CREATE TABLE pair_a (n INTEGER); CREATE TABLE pair_b (n INTEGER);
                 CREATE TABLE filler (x BLOB);",
            )
            .unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let hammer = std::thread::spawn(move || {
            let mut n = 0i64;
            while !flag.load(Ordering::Relaxed) {
                n += 1;
                writer
                    .execute_batch(&format!(
                        "BEGIN; INSERT INTO pair_a VALUES ({n});
                         INSERT INTO filler VALUES (randomblob(20000));
                         DELETE FROM filler WHERE rowid < (SELECT MAX(rowid) FROM filler) - 50;
                         INSERT INTO pair_b VALUES ({n}); COMMIT;"
                    ))
                    .unwrap();
                if n % 3 == 0 {
                    // Restarts the wal: the moment a careless pair of copies would tear.
                    let _ = writer.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
                } else {
                    // Writes the main file and leaves the wal: a copy beside it is taken as whole.
                    let _ = writer.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()));
                }
            }
            n
        });
        let (mut last, mut seen) = (-1i64, HashSet::new());
        for _ in 0..150 {
            let board = open(path.to_str().unwrap()).unwrap();
            let one = |sql: &str| board.conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            let (a, b) = (one("SELECT COUNT(*) FROM pair_a"), one("SELECT COUNT(*) FROM pair_b"));
            assert_eq!(a, b, "half a transaction was read");
            assert!(a >= last, "went back in time: {a} after {last}");
            let ok: String = board
                .conn
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .unwrap();
            assert_eq!(ok, "ok");
            last = a;
            seen.insert(a);
        }
        stop.store(true, Ordering::Relaxed);
        assert!(hammer.join().unwrap() > 20 && seen.len() > 20, "the writer did not run beside us");
    }

    #[test]
    fn a_file_that_is_not_a_board_is_named() {
        let dir = std::env::temp_dir().join(format!("thalamus-test-not-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let text = dir.join("notes.db");
        fs::write(&text, "plain words, longer than a header of one hundred bytes. ".repeat(4)).unwrap();
        let empty = dir.join("empty.db");
        Connection::open(&empty).unwrap().execute_batch("CREATE TABLE other (x)").unwrap();
        for file in [&text, &empty] {
            let said = open(file.to_str().unwrap()).err().unwrap();
            assert!(said.contains("not a task board"), "{said}");
        }
        assert!(open(dir.join("gone.db").to_str().unwrap()).err().unwrap().contains("not found"));
    }

    #[test]
    fn an_old_row_with_the_domain_only_in_extra_keeps_it() {
        let path = fixture();
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "UPDATE tasks SET domain = ' ', extra = '{\"domain\": \"media\"}' WHERE id = 'a';
                 UPDATE tasks SET extra = '{\"domain\": \"media\"}' WHERE id = 'b';",
            )
            .unwrap();
        let answer = tree(&open(path.to_str().unwrap()).unwrap()).unwrap();
        let domain = |id: &str| {
            let nodes = answer["nodes"].as_array().unwrap();
            nodes.iter().find(|n| n["id"] == id).unwrap()["domain"].clone()
        };
        assert_eq!(domain("a"), "media");
        assert_eq!(domain("b"), "harness");
    }

    #[test]
    fn program_source_is_judged_by_the_files_changed_and_only_then_by_the_files_named() {
        let say = |raw: &str| source_evidence(Some(&serde_json::from_str(raw).unwrap()));
        assert_eq!(say(r#"{"commit_manifest": {"touched": ["docs/a.md", "tools/cut.PY"]}}"#), "changed");
        assert_eq!(say(r#"{"commit_manifest": {"touched": []}, "allowed_paths": ["src/", "a/b.rs"]}"#), "named");
        assert_eq!(say(r#"{"commit_manifest": null, "closure_files": ["x.ts"]}"#), "named");
        assert_eq!(say(r#"{"closure_files": ["\"tools/cut.py\""]}"#), "named");
        // An edit under version control stays without evidence, also when a script was named beside it
        let edit = r#"{"commit_manifest": {"touched": ["cut07.xml", "\"a.webp\""]}, "allowed_paths": ["render.py"]}"#;
        assert_eq!(say(edit), Value::Null);
        assert_eq!(say(r#"{"allowed_paths": ["src/", "scripts.py/", "notes.json", ".py", "sh"]}"#), Value::Null);
        assert_eq!(source_evidence(None), Value::Null);
    }

    #[test]
    fn tree_sends_what_the_kind_of_work_is_read_from() {
        let path = fixture();
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "UPDATE tasks SET extra = '{\"task_origin\": \"media_profile\", \"allowed_paths\": [\"a.py\"], \"work_kind\": \"life\", \"work_kind_source\": \"explicit\"}' WHERE id = 'a';",
            )
            .unwrap();
        let answer = tree(&open(path.to_str().unwrap()).unwrap()).unwrap();
        let nodes = answer["nodes"].as_array().unwrap();
        let root = nodes.iter().find(|n| n["id"] == "a").unwrap();
        assert_eq!(root["task_origin"], "media_profile");
        assert_eq!(root["source_files"], "named");
        assert_eq!((&root["work_kind"], &root["work_kind_source"]), (&"life".into(), &"explicit".into()));
        let child = nodes.iter().find(|n| n["id"] == "b").unwrap();
        assert_eq!(child["source_files"], Value::Null);
        assert_eq!((&child["work_kind"], &child["work_kind_source"]), (&Value::Null, &Value::Null));
    }

    #[test]
    fn tree_reads_parent_metadata_edges_and_pins() {
        let path = fixture();
        let board = open(path.to_str().unwrap()).unwrap();
        let answer = tree(&board).unwrap();
        let nodes = answer["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 2);
        let root = nodes.iter().find(|n| n["id"] == "a").unwrap();
        assert_eq!(root["has_pin"], true);
        assert_eq!(root["assigned_to"], "Zeta");
        assert_eq!(root["result_class"], "commit");
        assert_eq!(root["preview"], "d");
        let child = nodes.iter().find(|n| n["id"] == "b").unwrap();
        assert_eq!(child["parent_id"], "a");
        assert_eq!(child["closed_at"], "2026-01-02T15:00:00Z");
        let edges = answer["edges"].as_array().unwrap();
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0]["predicate"], "depends_on");
        assert_eq!(edges[0]["note"], "needs root");
    }

    #[test]
    fn pins_and_notifications_queries_work() {
        let board = open(fixture().to_str().unwrap()).unwrap();
        let p = pins(&board).unwrap();
        assert_eq!(p.as_array().unwrap().len(), 1);
        assert_eq!(p[0]["role_id"], "Zeta");
        let n = notifications(&board, 20).unwrap();
        assert_eq!(n.as_array().unwrap().len(), 1);
        assert_eq!(n[0]["source_role"], "Devin");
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

    #[test]
    fn capsule_and_revision_work() {
        let path = fixture();
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute(
                "INSERT INTO tasks VALUES ('cap1', 'Future capsule', 'desc', 'pending', 2, 'HARNESS', 'Devin', 'Devin', \
                 'harness', 'build', '2026-10-01T10:00:00Z', '', '', '', '', '', \
                 '{\"capsule\": {\"reveal_at\": \"2026-12-20T00:00:00Z\", \"promise\": \"Ship it\", \"owner\": \"Devin\", \"verdict\": null}}')",
                [],
            )
            .unwrap();
        }
        let board = open(path.to_str().unwrap()).unwrap();
        let rev = revision(&board);
        assert!(rev.contains('|'));
        let answer = tree(&board).unwrap();
        let cap = answer["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "cap1")
            .unwrap();
        assert_eq!(cap["capsule"]["reveal_at"], "2026-12-20T00:00:00Z");
        assert_eq!(cap["capsule"]["promise"], "Ship it");
        assert_eq!(cap["capsule"]["owner"], "Devin");
    }

    #[test]
    fn semantic_pairs_reads_readonly_vectors_and_filters_by_project() {
        let dir = std::env::temp_dir().join(format!("thalamus-beta-vec-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let vec_path = dir.join("task_vectors.json");
        fs::write(
            &vec_path,
            r#"{
                "t1": {"h": "1", "v": [1.0, 0.0, 0.0]},
                "t2": {"h": "2", "v": [0.9, 0.43589, 0.0]},
                "t3": {"h": "3", "v": [0.0, 0.0, 1.0]},
                "q1": {"h": "4", "v": [1.0, 0.0, 0.0]}
            }"#,
        )
        .unwrap();
        let mut map = HashMap::new();
        map.insert("t1".to_string(), "P".to_string());
        map.insert("t2".to_string(), "P".to_string());
        map.insert("t3".to_string(), "P".to_string());
        map.insert("q1".to_string(), "Q".to_string());

        let pairs = semantic_pairs_from_file(&vec_path, &map, 0.44, 4);
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0]["a"], "t1");
        assert_eq!(pairs[0]["b"], "t2");
        assert!(pairs[0]["sim"].as_f64().unwrap() > 0.89);

        // Missing file degrades cleanly to empty vec.
        let missing = semantic_pairs_from_file(&dir.join("missing.json"), &map, 0.44, 4);
        assert!(missing.is_empty());
    }
}
