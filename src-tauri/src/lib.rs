mod db;
mod last_board;
mod snapshot;

use db::BoardState;
use serde_json::Value;
use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{Emitter, Manager, State};

fn install(
    state: &State<'_, BoardState>,
    ticket: db::Ticket,
    board: db::Board,
) -> Result<Value, String> {
    let info = db::info(&board)?;
    state.install(board, ticket)?;
    Ok(info)
}

// Every command that touches the board runs beside the main thread: a big board takes most of a
// second to read, and the window must not stand still meanwhile.

#[tauri::command(async)]
fn open_board(
    path: String,
    app: tauri::AppHandle,
    state: State<'_, BoardState>,
) -> Result<Value, String> {
    let ticket = state.opening();
    let info = install(&state, ticket, db::open(&path)?)?;
    if let Ok(data) = app.path().data_dir() {
        last_board::remember(&data, &path);
    }
    Ok(info)
}

/// The board to open first: the one named on the command line (`THALAMUS /path/to/task_board.db`),
/// else the one opened last. A path that cannot be read is still given: the window says why.
#[tauri::command]
fn startup_board(app: tauri::AppHandle) -> Option<String> {
    let saved = app.path().data_dir().ok().and_then(|data| last_board::read(&data));
    last_board::first(std::env::args().nth(1), saved)
}

#[tauri::command(async)]
fn open_demo_board(state: State<'_, BoardState>) -> Result<Value, String> {
    let ticket = state.opening();
    install(&state, ticket, db::open_demo()?)
}

#[tauri::command(async)]
fn get_tree(state: State<'_, BoardState>) -> Result<Value, String> {
    state.with(db::tree)
}

#[tauri::command(async)]
fn get_task(id: String, state: State<'_, BoardState>) -> Result<Value, String> {
    state.with(|board| db::task(board, &id))
}

#[tauri::command(async)]
fn get_pins(state: State<'_, BoardState>) -> Result<Value, String> {
    state.with(db::pins)
}

#[tauri::command(async)]
fn get_notifications(limit: Option<i64>, state: State<'_, BoardState>) -> Result<Value, String> {
    state.with(|board| db::notifications(board, limit.unwrap_or(60)))
}

#[tauri::command(async)]
fn search(query: String, state: State<'_, BoardState>) -> Result<Value, String> {
    state.with(|board| db::search(board, &query))
}

#[tauri::command(async)]
fn get_board_revision(state: State<'_, BoardState>) -> Result<String, String> {
    state.with(|board| Ok(db::revision(board)))
}

#[tauri::command(async)]
fn reload_board(state: State<'_, BoardState>) -> Result<Value, String> {
    let ticket = state.rereading();
    let path = state.with(|board| Ok(board.path.clone()))?;
    install(&state, ticket, db::open(&path)?)
}

#[tauri::command(async)]
fn get_semantic_pairs(
    min_cos: Option<f32>,
    top_k: Option<usize>,
    state: State<'_, BoardState>,
) -> Result<Value, String> {
    state.with(|board| {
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
        .manage(BoardState::default())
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
