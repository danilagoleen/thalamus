mod db;

use db::BoardState;
use serde_json::Value;
use std::sync::Mutex;
use tauri::State;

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

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(BoardState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            open_board,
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
