//! A private copy of the board: SQLite never opens the user's file.
//!
//! Even a READ_ONLY connection to a WAL database locks and writes its -shm file. So the
//! database and its -wal are copied (an instant clone on APFS) and SQLite opens the copy.
//! The board's files are only opened for reading, with no lock of any kind.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

const PREFIX: &str = "thalamus-snap-";
const ATTEMPTS: u32 = 60;
const PAUSE: Duration = Duration::from_millis(20);
static SEQ: AtomicU64 = AtomicU64::new(0);

/// The copy; its folder is removed when the board is closed or read again.
pub struct Snapshot {
    dir: PathBuf,
    pub db: PathBuf,
}

impl Drop for Snapshot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub fn beside(db: &Path, suffix: &str) -> PathBuf {
    let mut name = db.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// What must stay the same while the files are copied: the main file (only a checkpoint or
/// a rollback-journal commit writes it) and the wal header, whose salts change when the wal
/// starts over. Frames appended to the same wal do no harm.
#[derive(PartialEq)]
struct Mark {
    len: u64,
    modified: Option<SystemTime>,
    wal_header: Vec<u8>,
    journal: bool,
}

fn mark(db: &Path) -> Result<Mark, String> {
    let meta = fs::metadata(db).map_err(|e| format!("{}: {e}", db.display()))?;
    let mut wal_header = Vec::new();
    if let Ok(file) = fs::File::open(beside(db, "-wal")) {
        file.take(32)
            .read_to_end(&mut wal_header)
            .map_err(|e| e.to_string())?;
    }
    let journal = fs::metadata(beside(db, "-journal")).is_ok_and(|m| m.len() > 0);
    Ok(Mark { len: meta.len(), modified: meta.modified().ok(), wal_header, journal })
}

fn copy(from: &Path, to: &Path) -> Result<(), String> {
    fs::copy(from, to).map_err(|e| format!("cannot copy {}: {e}", from.display()))?;
    // The copy inherits the mode: a read-only board must still give a usable copy.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(to, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// One attempt: Ok(false) when the writer moved the files in between.
fn copy_once(db: &Path, target: &Path) -> Result<bool, String> {
    let before = mark(db)?;
    if before.journal {
        return Ok(false); // a rollback-journal commit is under way
    }
    copy(db, target)?;
    let wal_copy = beside(target, "-wal");
    if before.wal_header.is_empty() {
        let _ = fs::remove_file(&wal_copy);
    } else if let Err(e) = copy(&beside(db, "-wal"), &wal_copy) {
        return if beside(db, "-wal").exists() { Err(e) } else { Ok(false) };
    }
    Ok(mark(db)? == before)
}

pub fn take(db: &Path) -> Result<Snapshot, String> {
    let dir = std::env::temp_dir().join(format!(
        "{PREFIX}{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let snap = Snapshot { db: dir.join("board.db"), dir };
    for _ in 0..ATTEMPTS {
        if copy_once(db, &snap.db)? {
            return Ok(snap);
        }
        std::thread::sleep(PAUSE);
    }
    Err(format!("{} is being written all the time, try again", db.display()))
}

/// Copies left by a crash: older than a day, so a second running window keeps its own.
pub fn sweep() {
    let Ok(entries) = fs::read_dir(std::env::temp_dir()) else { return };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(86_400));
        if old && entry.file_name().to_string_lossy().starts_with(PREFIX) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}
