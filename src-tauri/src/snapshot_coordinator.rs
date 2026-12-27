//! Backend snapshot primitive. Callers must quiesce frontend writes before use.
//! This does not constitute a complete application backup.
use crate::{
    backup_foundation::WriterGate,
    legacy_snapshot,
    managed_snapshot::{self, ManagedFile},
};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Debug)]
pub struct StagedSnapshot {
    /// Private operation-owned directory; the caller owns its eventual removal.
    pub directory: PathBuf,
    pub database: PathBuf,
    pub managed_files: PathBuf,
    /// Inventory validated and copied while the snapshot permit was held.
    pub inventory: Vec<ManagedFile>,
}

/// Capture and verify the database and caller-supplied complete managed inventory
/// under one permit. The parent must be private and outside the library.
/// Cancellation while waiting for writers requires the caller to call `gate.wake()`.
pub fn create_snapshot(
    gate: &WriterGate,
    source: &Path,
    staging_parent: &Path,
    inventory: &[ManagedFile],
    cancelled: &AtomicBool,
) -> Result<StagedSnapshot, String> {
    create_snapshot_inner(
        gate,
        source,
        staging_parent,
        Some(inventory),
        cancelled,
        || {},
    )
}

/// Discover the managed inventory while holding the same permit used for capture.
pub fn create_snapshot_from_library(
    gate: &WriterGate,
    source: &Path,
    staging_parent: &Path,
    cancelled: &AtomicBool,
) -> Result<StagedSnapshot, String> {
    create_snapshot_inner(gate, source, staging_parent, None, cancelled, || {})
}

#[cfg(not(unix))]
fn create_snapshot_inner(
    _gate: &WriterGate,
    _source: &Path,
    _parent: &Path,
    _inventory: Option<&[ManagedFile]>,
    _cancelled: &AtomicBool,
    _on_permit: impl FnOnce(),
) -> Result<StagedSnapshot, String> {
    Err("Snapshot staging is unavailable on this platform.".into())
}

#[cfg(unix)]
fn create_snapshot_inner(
    gate: &WriterGate,
    source: &Path,
    parent: &Path,
    inventory: Option<&[ManagedFile]>,
    cancelled: &AtomicBool,
    on_permit: impl FnOnce(),
) -> Result<StagedSnapshot, String> {
    use std::os::unix::fs::DirBuilderExt;
    let _permit = gate.snapshot(cancelled).map_err(str::to_owned)?;
    on_permit();
    let check_cancel = || {
        if cancelled.load(Ordering::Acquire) {
            Err("Snapshot cancelled.".to_owned())
        } else {
            Ok(())
        }
    };
    check_cancel()?;
    let source_path = fs::canonicalize(source).map_err(|e| e.to_string())?;
    let parent_path = fs::canonicalize(parent).map_err(|e| e.to_string())?;
    if parent_path.starts_with(&source_path) {
        return Err("Snapshot staging must be outside the library.".into());
    }
    let directory = parent_path.join(format!(".vellum-snapshot-{}", uuid::Uuid::new_v4()));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&directory)
        .map_err(|e| format!("Cannot create snapshot staging: {e}"))?;
    let result = (|| {
        let database = directory.join("vellum.sqlite3");
        legacy_snapshot::snapshot_database(&source_path.join("vellum.sqlite3"), &database)?;
        check_cancel()?;
        let discovered;
        let inventory = match inventory {
            Some(value) => value,
            None => {
                discovered =
                    managed_snapshot::inventory_managed_files(&source_path, &_permit, cancelled)?;
                &discovered
            }
        };
        let managed_files = managed_snapshot::copy_managed_files(
            &source_path,
            &_permit,
            &directory,
            inventory,
            cancelled,
        )?;
        check_cancel()?;
        Ok(StagedSnapshot {
            directory: directory.clone(),
            database,
            managed_files,
            inventory: inventory.to_vec(),
        })
    })();
    if let Err(error) = result {
        return match fs::remove_dir_all(&directory) {
            Ok(()) => Err(error),
            Err(cleanup) => Err(format!(
                "{error} Incomplete staging remains at {}: {cleanup}",
                directory.display()
            )),
        };
    }
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{library_root::LibraryRoot, persistence::Repository};
    use std::{
        sync::{Arc, mpsc},
        time::Duration,
    };

    fn fixture() -> (PathBuf, LibraryRoot, WriterGate, Repository) {
        let parent =
            std::env::temp_dir().join(format!("vellum-coordinator-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&parent).unwrap();
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let gate = WriterGate::default();
        let repo = Repository::initialize(&root, gate.clone()).unwrap();
        fs::create_dir_all(root.themes()).unwrap();
        fs::create_dir_all(root.snippets()).unwrap();
        (parent, root, gate, repo)
    }

    #[cfg(unix)]
    #[test]
    fn captures_consistent_snapshot_and_blocks_writers() {
        let (parent, root, gate, repo) = fixture();
        repo.create_space("Before".into()).unwrap();
        let contents = b"snapshot note";
        fs::write(root.notes().join("example.md"), contents).unwrap();
        use sha2::{Digest, Sha256};
        let inventory = vec![ManagedFile {
            path: "notes/example.md".into(),
            size: contents.len() as u64,
            sha256: format!("{:x}", Sha256::digest(contents)),
        }];
        let (held_tx, held_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let other_gate = gate.clone();
        let source = root.path().to_path_buf();
        let stage_parent = parent.clone();
        let snapshot_thread = std::thread::spawn(move || {
            create_snapshot_inner(
                &other_gate,
                &source,
                &stage_parent,
                Some(&inventory),
                &AtomicBool::new(false),
                || {
                    held_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                },
            )
        });
        held_rx.recv().unwrap();
        assert!(
            create_snapshot(&gate, root.path(), &parent, &[], &AtomicBool::new(false)).is_err()
        );
        let (done_tx, done_rx) = mpsc::channel();
        let writer = repo.clone();
        let writer_thread =
            std::thread::spawn(move || done_tx.send(writer.create_space("After".into())).unwrap());
        assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
        release_tx.send(()).unwrap();
        let snapshot = snapshot_thread.join().unwrap().unwrap();
        done_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        writer_thread.join().unwrap();
        let db = rusqlite::Connection::open(&snapshot.database).unwrap();
        let count: i64 = db
            .query_row("SELECT count(*) FROM spaces", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            fs::read(snapshot.managed_files.join("notes/example.md")).unwrap(),
            contents
        );
        drop(db);
        fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn discovers_inventory_and_captures_managed_content() {
        let (parent, root, gate, _repo) = fixture();
        fs::write(root.notes().join("draft.md"), b"saved draft").unwrap();
        fs::write(root.snippets().join("custom.css"), b".test{} ").unwrap();
        let snapshot =
            create_snapshot_from_library(&gate, root.path(), &parent, &AtomicBool::new(false))
                .unwrap();
        assert_eq!(
            fs::read(snapshot.managed_files.join("notes/draft.md")).unwrap(),
            b"saved draft"
        );
        assert_eq!(
            fs::read(snapshot.managed_files.join("snippets/custom.css")).unwrap(),
            b".test{} "
        );
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn failure_and_cancellation_clean_staging_and_release_gate() {
        let (parent, root, gate, repo) = fixture();
        fs::write(root.notes().join("unexpected.md"), b"content").unwrap();
        assert!(
            create_snapshot(&gate, root.path(), &parent, &[], &AtomicBool::new(false)).is_err()
        );
        assert_eq!(fs::read_dir(&parent).unwrap().count(), 1);
        repo.create_space("After failure".into()).unwrap();
        let cancelled = Arc::new(AtomicBool::new(true));
        assert!(create_snapshot(&gate, root.path(), &parent, &[], &cancelled).is_err());
        repo.create_space("After cancellation".into()).unwrap();
        assert_eq!(fs::read_dir(&parent).unwrap().count(), 1);
        fs::remove_dir_all(parent).unwrap();
    }
}
