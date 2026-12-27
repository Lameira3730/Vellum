//! SQLite-only primitive for a future legacy-generation migration.
//! It does not snapshot Markdown, managed files, themes or snippets and must
//! not be used by itself to register a complete library generation.
use rusqlite::{
    Connection, OpenFlags,
    backup::{Backup, StepResult},
};
use std::{
    fs::{self, OpenOptions},
    path::Path,
    thread,
    time::Duration,
};

const RESERVE_BYTES: u64 = 32 * 1024 * 1024;

fn check_space(required: u64, available: u64) -> Result<(), String> {
    if required > available {
        Err("Not enough disk space for the staged database snapshot.".into())
    } else {
        Ok(())
    }
}

/// Copies a SQLite database using SQLite's online backup API, including its WAL
/// view. The destination must be a new file within a private staging directory.
/// Incomplete output is retained for journal-controlled recovery; callers must
/// never use it until this function succeeds and the complete generation is validated.
pub fn snapshot_database(source: &Path, destination: &Path) -> Result<(), String> {
    let source_metadata = fs::symlink_metadata(source)
        .map_err(|error| format!("Cannot inspect source database: {error}"))?;
    if !source_metadata.file_type().is_file() {
        return Err("Source database must be a regular file.".into());
    }
    let parent = destination
        .parent()
        .ok_or("Snapshot destination has no parent directory.")?;
    let parent_metadata = fs::symlink_metadata(parent)
        .map_err(|error| format!("Cannot inspect snapshot directory: {error}"))?;
    if !parent_metadata.file_type().is_dir() {
        return Err("Snapshot destination must be in a private directory.".into());
    }
    let source_db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("Cannot open source database: {error}"))?;
    let pages: u64 = source_db
        .pragma_query_value(None, "page_count", |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let page_size: u64 = source_db
        .pragma_query_value(None, "page_size", |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let required = pages
        .checked_mul(page_size)
        .and_then(|bytes| bytes.checked_add(RESERVE_BYTES))
        .ok_or("Database snapshot size overflow.")?;
    let available = fs2::available_space(parent)
        .map_err(|error| format!("Cannot check snapshot disk space: {error}"))?;
    check_space(required, available)?;
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| {
            format!("Cannot create staged database without replacing a file: {error}")
        })?;
    drop(file);
    let mut target = Connection::open_with_flags(destination, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| format!("Cannot open staged database: {error}"))?;
    {
        let backup = Backup::new(&source_db, &mut target)
            .map_err(|error| format!("Cannot begin database snapshot: {error}"))?;
        let mut retries = 0;
        loop {
            match backup
                .step(128)
                .map_err(|error| format!("Database snapshot failed: {error}"))?
            {
                StepResult::Done => break,
                StepResult::More => retries = 0,
                StepResult::Busy | StepResult::Locked => {
                    retries += 1;
                    if retries >= 20 {
                        return Err(
                            "Database snapshot could not acquire a lock; retry later.".into()
                        );
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                _ => return Err("Database snapshot returned an unsupported status.".into()),
            }
        }
    }
    let integrity: String = target
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("Cannot validate staged database: {error}"))?;
    if integrity != "ok" {
        return Err(format!(
            "Staged database failed integrity check: {integrity}"
        ));
    }
    let mut checks = target
        .prepare("PRAGMA foreign_key_check")
        .map_err(|error| error.to_string())?;
    if checks
        .query([])
        .map_err(|error| error.to_string())?
        .next()
        .map_err(|error| error.to_string())?
        .is_some()
    {
        return Err("Staged database has invalid foreign keys.".into());
    }
    drop(checks);
    drop(target);
    OpenOptions::new()
        .write(true)
        .open(destination)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("Cannot flush staged database: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;
    fn root() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("vellum-sqlite-snapshot-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        root
    }
    #[test]
    fn copies_committed_wal_data_without_changing_original() {
        let root = root();
        let source = root.join("source.sqlite");
        let staged = root.join("staged.sqlite");
        let db = Connection::open(&source).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO items VALUES(1,'preserved');").unwrap();
        snapshot_database(&source, &staged).unwrap();
        let copy = Connection::open(&staged).unwrap();
        assert_eq!(
            copy.query_row("SELECT value FROM items WHERE id=1", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "preserved"
        );
        assert_eq!(
            db.query_row("SELECT value FROM items WHERE id=1", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "preserved"
        );
        drop(copy);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn refuses_existing_destination_and_missing_space() {
        let root = root();
        let source = root.join("source.sqlite");
        let staged = root.join("staged.sqlite");
        let db = Connection::open(&source).unwrap();
        db.execute("CREATE TABLE data(id INTEGER)", []).unwrap();
        fs::write(&staged, b"do not overwrite").unwrap();
        assert!(snapshot_database(&source, &staged).is_err());
        assert_eq!(fs::read(&staged).unwrap(), b"do not overwrite");
        assert!(check_space(100, 99).is_err());
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_invalid_source_without_modifying_it() {
        let root = root();
        let source = root.join("broken.sqlite");
        let staged = root.join("staged.sqlite");
        fs::write(&source, b"not sqlite").unwrap();
        assert!(snapshot_database(&source, &staged).is_err());
        assert_eq!(fs::read(&source).unwrap(), b"not sqlite");
        fs::remove_dir_all(root).unwrap();
    }
}
