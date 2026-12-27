//! Which board was opened last. Kept in one file for every build of THALAMUS: the storage of the
//! webview belongs to the bundle id, so a build with another id would forget the board.

use std::fs;
use std::path::{Path, PathBuf};

fn file(data: &Path) -> PathBuf {
    data.join("THALAMUS").join("last-board.txt")
}

/// Best effort: a board that is open must not fail because its path could not be noted.
pub fn remember(data: &Path, board: &str) {
    let file = file(data);
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = fs::write(file, board);
}

pub fn read(data: &Path) -> Option<String> {
    fs::read_to_string(file(data)).ok().filter(|p| !p.trim().is_empty())
}

/// The command line comes first; its flags are not boards.
pub fn first(argument: Option<String>, saved: Option<String>) -> Option<String> {
    argument.filter(|a| !a.is_empty() && !a.starts_with('-')).or(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_board_is_remembered_and_the_command_line_comes_first() {
        let data = std::env::temp_dir().join(format!("thalamus-test-last-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        assert_eq!(read(&data), None);
        remember(&data, "/boards/one two.db");
        assert_eq!(read(&data).as_deref(), Some("/boards/one two.db"));
        remember(&data, "/boards/b.db");
        let saved = read(&data);
        assert_eq!(first(None, saved.clone()).as_deref(), Some("/boards/b.db"));
        assert_eq!(first(Some("-psn_0_1".into()), saved.clone()).as_deref(), Some("/boards/b.db"));
        // Named but gone: still given, so that the window can say so.
        assert_eq!(first(Some("/gone.db".into()), saved).as_deref(), Some("/gone.db"));
        assert_eq!(first(None, None), None);
        let _ = fs::remove_dir_all(&data);
    }
}
