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
const MAX_ATTEMPTS: u32 = 200;
/// One attempt can stand still for long, for one when macOS asks whether the app may read the folder.
/// So time alone never ends the reading.
const MIN_ATTEMPTS: u32 = 20;
const MAX_WAIT: Duration = Duration::from_secs(2);
const MAX_PAUSE: Duration = Duration::from_millis(20);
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

/// What the files looked like at one moment.
struct Mark {
    len: u64,
    modified: Option<SystemTime>,
    wal_header: Vec<u8>,
    journal: bool,
}

impl Mark {
    /// Do the copies made between the two marks give one whole state? With a wal only its header
    /// counts: the salts change when the wal starts over. A checkpoint in between may tear the
    /// copied main file, but it writes only pages that the same wal still holds, the wal is copied
    /// after the main file, and SQLite reads those pages from the wal. Without a wal the main file
    /// itself must stand still.
    fn same_state(&self, after: &Mark) -> bool {
        !self.journal
            && !after.journal
            && self.wal_header == after.wal_header
            && (!self.wal_header.is_empty()
                || (self.len == after.len && self.modified == after.modified))
    }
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

fn copy_fresh(from: &Path, to: &Path) -> Result<(), String> {
    fs::copy(from, to).map_err(|e| format!("cannot copy {}: {e}", from.display()))?;
    Ok(())
}

fn make_writable(path: &Path) -> Result<(), String> {
    // The copy inherits the mode: a read-only board must still give a usable copy.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// One attempt: Ok(false) when the writer moved the files in between.
fn copy_once(db: &Path, target: &Path) -> Result<bool, String> {
    let wal_copy = beside(target, "-wal");
    // Remove previous failed copies BEFORE taking the mark so std::fs::copy hits
    // macOS fclonefileat (instant APFS clone) on every retry instead of falling back
    // to a full byte-by-byte overwrite when the destination already exists.
    let _ = fs::remove_file(target);
    let _ = fs::remove_file(&wal_copy);

    let before = mark(db)?;
    if before.journal {
        return Ok(false); // a rollback-journal commit is under way
    }
    copy_fresh(db, target)?;
    if !before.wal_header.is_empty() {
        if let Err(e) = copy_fresh(&beside(db, "-wal"), &wal_copy) {
            return if beside(db, "-wal").exists() { Err(e) } else { Ok(false) };
        }
    }
    Ok(before.same_state(&mark(db)?))
}

pub fn take(db: &Path) -> Result<Snapshot, String> {
    let dir = std::env::temp_dir().join(format!(
        "{PREFIX}{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let snap = Snapshot { db: dir.join("board.db"), dir };
    if !until_whole(MAX_WAIT, || copy_once(db, &snap.db))? {
        return Err(format!("{} is being written all the time, try again", db.display()));
    }
    make_writable(&snap.db)?;
    let wal_copy = beside(&snap.db, "-wal");
    if wal_copy.exists() {
        make_writable(&wal_copy)?;
    }
    Ok(snap)
}

/// Repeats the attempt until it gives a whole copy: Ok(false) after `wait` and enough attempts.
fn until_whole(wait: Duration, mut once: impl FnMut() -> Result<bool, String>) -> Result<bool, String> {
    let started = std::time::Instant::now();
    for attempt in 0..MAX_ATTEMPTS {
        if once()? {
            return Ok(true);
        }
        if attempt + 1 >= MIN_ATTEMPTS && started.elapsed() >= wait {
            break;
        }
        if attempt < 8 {
            std::thread::yield_now();
        } else {
            let pause_ms = (1u64 << (attempt - 8).min(5)).min(MAX_PAUSE.as_millis() as u64);
            std::thread::sleep(Duration::from_millis(pause_ms));
        }
    }
    Ok(false)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_long_attempt_does_not_end_the_reading() {
        // The first attempt waits for the user's answer to macOS longer than the whole limit.
        let mut tries = 0;
        let whole = until_whole(Duration::from_millis(5), || {
            tries += 1;
            if tries == 1 {
                std::thread::sleep(Duration::from_millis(30));
            }
            Ok(tries == 2)
        });
        assert_eq!((whole, tries), (Ok(true), 2));

        // A board that never stands still is still given up in the end.
        let mut tries = 0;
        let whole = until_whole(Duration::from_millis(5), || {
            tries += 1;
            Ok(false)
        });
        assert_eq!(whole, Ok(false));
        assert!((MIN_ATTEMPTS..MAX_ATTEMPTS).contains(&tries), "{tries}");
    }

    #[test]
    fn a_checkpoint_beside_the_same_wal_does_no_harm() {
        let mark = |len: u64, salt: &[u8], journal: bool| Mark {
            len,
            modified: Some(SystemTime::UNIX_EPOCH + Duration::from_secs(len)),
            wal_header: salt.to_vec(),
            journal,
        };
        assert!(mark(1, b"salt", false).same_state(&mark(2, b"salt", false)), "checkpoint");
        assert!(!mark(1, b"salt", false).same_state(&mark(1, b"other", false)), "wal started over");
        assert!(!mark(1, b"salt", false).same_state(&mark(1, b"", false)), "wal cut");
        assert!(!mark(1, b"", false).same_state(&mark(2, b"", false)), "no wal, the file changed");
        assert!(mark(1, b"", false).same_state(&mark(1, b"", false)));
        assert!(!mark(1, b"", false).same_state(&mark(1, b"", true)), "rollback commit began");
    }

    #[test]
    fn retry_unlinks_stale_target_for_fresh_clone_and_respects_rollback_journal() {
        let dir = std::env::temp_dir().join(format!(
            "thalamus-snap-unit-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.db");
        let dst = dir.join("dst.db");
        fs::write(&src, b"fresh-board-bytes").unwrap();
        fs::write(&dst, b"stale-previous-attempt").unwrap();

        #[cfg(unix)]
        let old_ino = {
            use std::os::unix::fs::MetadataExt;
            fs::metadata(&dst).unwrap().ino()
        };

        assert!(copy_once(&src, &dst).unwrap());
        assert_eq!(fs::read(&dst).unwrap(), b"fresh-board-bytes");

        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // Unlinking before fs::copy creates a fresh inode (allowing APFS fclonefileat)
            // rather than overwriting the existing inode byte-by-byte.
            assert_ne!(fs::metadata(&dst).unwrap().ino(), old_ino);
        }

        // Active non-empty rollback journal must be rejected without touching the source.
        fs::write(beside(&src, "-journal"), b"in-progress-rollback-journal").unwrap();
        assert!(!copy_once(&src, &dst).unwrap());

        let _ = fs::remove_dir_all(&dir);
    }
}
