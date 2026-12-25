mod db;
mod snapshot;

use db::BoardState;
use serde_json::Value;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{Emitter, State};

fn with_board<T>(
    state: &State<'_, BoardState>,
    f: impl FnOnce(&db::Board) -> Result<T, String>,
) -> Result<T, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    let board = guard.as_ref().ok_or("no board open")?;
    f(board)
}

fn install(board: db::Board, state: &State<'_, BoardState>) -> Result<Value, String> {
    let info = db::info(&board)?;
    *state.0.lock().map_err(|e| e.to_string())? = Some(board);
    Ok(info)
}

#[tauri::command]
fn open_board(path: String, state: State<'_, BoardState>) -> Result<Value, String> {
    install(db::open(&path)?, &state)
}

/// A board named on the command line: `THALAMUS /path/to/task_board.db`.
#[tauri::command]
fn startup_board() -> Option<String> {
    std::env::args().nth(1).filter(|a| std::path::Path::new(a).is_file())
}

#[tauri::command]
fn open_demo_board(state: State<'_, BoardState>) -> Result<Value, String> {
    install(db::open_demo()?, &state)
}

#[tauri::command]
fn get_tree(state: State<'_, BoardState>) -> Result<Value, String> {
    with_board(&state, db::tree)
}

#[tauri::command]
fn get_task(id: String, state: State<'_, BoardState>) -> Result<Value, String> {
    with_board(&state, |board| db::task(board, &id))
}

#[tauri::command]
fn get_pins(state: State<'_, BoardState>) -> Result<Value, String> {
    with_board(&state, db::pins)
}

#[tauri::command]
fn get_notifications(limit: Option<i64>, state: State<'_, BoardState>) -> Result<Value, String> {
    with_board(&state, |board| db::notifications(board, limit.unwrap_or(60)))
}

#[tauri::command]
fn search(query: String, state: State<'_, BoardState>) -> Result<Value, String> {
    with_board(&state, |board| db::search(board, &query))
}

#[tauri::command]
fn get_board_revision(state: State<'_, BoardState>) -> Result<String, String> {
    with_board(&state, |board| Ok(db::revision(board)))
}

#[tauri::command]
fn reload_board(state: State<'_, BoardState>) -> Result<Value, String> {
    let path = with_board(&state, |board| Ok(board.path.clone()))?;
    install(db::open(&path)?, &state)
}

#[tauri::command]
fn get_semantic_pairs(
    min_cos: Option<f32>,
    top_k: Option<usize>,
    state: State<'_, BoardState>,
) -> Result<Value, String> {
    with_board(&state, |board| {
        db::semantic_pairs(board, min_cos.unwrap_or(0.44), top_k.unwrap_or(4))
    })
}

/// The system menu plus File > Open Board… and File > Demo Board.
fn menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(sub) = item {
            if sub.text()? == "File" {
                sub.prepend_items(&[
                    &MenuItem::with_id(app, "open-board", "Open Board…", true, Some("CmdOrCtrl+O"))?,
                    &MenuItem::with_id(app, "demo-board", "Demo Board", true, None::<&str>)?,
                ])?;
            }
        }
    }
    Ok(menu)
}

pub fn run() {
    snapshot::sweep();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .menu(menu)
        .on_menu_event(|app, event| {
            let _ = app.emit("menu", event.id().as_ref());
        })
        .manage(BoardState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            open_board,
            startup_board,
            open_demo_board,
            get_tree,
            get_task,
            get_pins,
            get_notifications,
            search,
            get_board_revision,
            reload_board,
            get_semantic_pairs
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
