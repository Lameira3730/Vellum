//! Startup control database for the current, unmigrated legacy library.
//! Replacement generation activation and restore recovery are intentionally unsupported.
use crate::library_root::LibraryRoot;
use fs2::FileExt;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const CONTROL_VERSION: i64 = 2;
const BOOTSTRAP_MARKER: &[u8] = b"vellum-control-bootstrap-v1\n";

pub(crate) struct LibraryControl {
    database: PathBuf,
    legacy: LibraryRoot,
    // Held for the life of the application, not just initialization.
    _lock: File,
}

fn regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => Ok(true),
        Ok(_) => Err(format!("Expected a regular file: {}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Cannot inspect {}: {error}", path.display())),
    }
}

fn has_existing_content(root: &Path) -> Result<bool, String> {
    if !root.exists() {
        return Ok(false);
    }
    let mut entries =
        fs::read_dir(root).map_err(|error| format!("Cannot inspect existing library: {error}"))?;
    // An interrupted first start may have created only empty library directories.
    while let Some(entry) = entries.next() {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry.file_name();
        if ["notes", "documents", "cache"]
            .iter()
            .any(|item| name == *item)
            && entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
            && fs::read_dir(entry.path())
                .map_err(|error| error.to_string())?
                .next()
                .is_none()
        {
            continue;
        }
        return Ok(true);
    }
    Ok(false)
}

impl LibraryControl {
    pub(crate) fn clone_for_task(&self) -> Result<Self, String> {
        Ok(Self {
            database: self.database.clone(),
            legacy: self.legacy.clone(),
            _lock: self
                ._lock
                .try_clone()
                .map_err(|e| format!("Cannot retain library ownership for restore: {e}"))?,
        })
    }

    pub(crate) fn open(legacy: LibraryRoot) -> Result<Self, String> {
        let root = legacy.path();
        let parent = root
            .parent()
            .ok_or("Library root has no parent directory.")?;
        let name = root
            .file_name()
            .ok_or("Library root has no directory name.")?;
        let mut control_name = name.to_os_string();
        control_name.push(".control");
        let directory = parent.join(control_name);
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Cannot create library control directory: {error}"))?;
        if !fs::symlink_metadata(&directory)
            .map_err(|error| error.to_string())?
            .file_type()
            .is_dir()
        {
            return Err("Library control directory is not a regular directory.".into());
        }
        let lock_path = directory.join("instance.lock");
        regular_file(&lock_path)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|error| format!("Cannot open library control lock: {error}"))?;
        lock.try_lock_exclusive().map_err(|error| {
            format!("Another Vellum instance may be using this library: {error}")
        })?;
        let database = directory.join("control.sqlite3");
        let marker = directory.join("bootstrap.pending");
        let exists = regular_file(&database)?;
        let marker_exists = regular_file(&marker)?;
        if marker_exists
            && fs::read(&marker).map_err(|error| error.to_string())? != BOOTSTRAP_MARKER
        {
            return Err(
                "Library control initialization marker is invalid; recovery is required.".into(),
            );
        }
        if !exists && !marker_exists {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&marker)
                .map_err(|error| format!("Cannot start library control initialization: {error}"))?;
            file.write_all(BOOTSTRAP_MARKER)
                .and_then(|_| file.sync_all())
                .map_err(|error| {
                    format!("Cannot persist library control initialization: {error}")
                })?;
        }
        let control = Self {
            database,
            legacy,
            _lock: lock,
        };
        let mut connection = control.connect(!exists)?;
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(|error| format!("Invalid library control database: {error}"))?;
        if version == 0 {
            if !regular_file(&marker)? {
                return Err(
                    "Uninitialized library control database without a recovery marker.".into(),
                );
            }
            let count: i64 = connection
                .query_row(
                    "SELECT count(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;
            if count != 0 {
                return Err(
                    "Incomplete or unexpected control database schema; recovery is required."
                        .into(),
                );
            }
            if !regular_file(&control.legacy.database())?
                && has_existing_content(control.legacy.path())?
            {
                return Err("Existing library files found without a database; refusing to initialize an empty library.".into());
            }
            let ready = regular_file(&control.legacy.database())?;
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            transaction.execute_batch("CREATE TABLE generations (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind='legacy'), root_token TEXT NOT NULL CHECK(root_token='legacy'), status TEXT NOT NULL CHECK(status IN ('pending','ready'))); CREATE TABLE active_generation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), generation_id TEXT NOT NULL REFERENCES generations(id)); CREATE TABLE snapshot_ownership (snapshot_id TEXT PRIMARY KEY NOT NULL, staging_path TEXT NOT NULL, staging_dev INTEGER NOT NULL, staging_ino INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('preparing','completed'))); PRAGMA user_version=2;").map_err(|error| format!("Cannot initialize library control database: {error}"))?;
            let id = Uuid::new_v4().to_string();
            transaction.execute("INSERT INTO generations(id,kind,root_token,status) VALUES(?1,'legacy','legacy',?2)", params![id, if ready { "ready" } else { "pending" }]).map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO active_generation(singleton,generation_id) VALUES(1,?1)",
                    params![id],
                )
                .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| {
                format!("Cannot commit library control initialization: {error}")
            })?;
        } else if version == 1 {
            connection.execute_batch("CREATE TABLE snapshot_ownership (snapshot_id TEXT PRIMARY KEY NOT NULL, staging_path TEXT NOT NULL, staging_dev INTEGER NOT NULL, staging_ino INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('preparing','completed'))); PRAGMA user_version=2;")
                .map_err(|error| format!("Cannot upgrade library control database: {error}"))?;
        } else if version != CONTROL_VERSION {
            return Err(format!(
                "Unsupported library control database version {version}."
            ));
        }
        control.validate(&connection)?;
        // A stale marker is harmless after a verified commit; failure to remove it
        // must not prevent use of the already committed control database.
        if regular_file(&marker)? {
            let _ = fs::remove_file(marker);
        }
        Ok(control)
    }

    fn connect(&self, create: bool) -> Result<Connection, String> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | if create {
                OpenFlags::SQLITE_OPEN_CREATE
            } else {
                OpenFlags::empty()
            };
        let connection = Connection::open_with_flags(&self.database, flags)
            .map_err(|error| format!("Cannot open library control database: {error}"))?;
        connection.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; PRAGMA foreign_keys=ON;")
            .map_err(|error| format!("Cannot configure library control database: {error}"))?;
        Ok(connection)
    }

    fn validate(&self, connection: &Connection) -> Result<(), String> {
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(|error| format!("Invalid library control database: {error}"))?;
        if integrity != "ok" {
            return Err(format!(
                "Library control database failed integrity check: {integrity}"
            ));
        }
        let foreign_key_error: Option<i64> = connection
            .query_row(
                "SELECT 1 FROM pragma_foreign_key_check LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        if foreign_key_error.is_some() {
            return Err("Library control database has invalid references.".into());
        }
        let rows: i64 = connection
            .query_row("SELECT count(*) FROM generations", [], |row| row.get(0))
            .map_err(|error| format!("Invalid control database schema: {error}"))?;
        let active: Option<(String, String, String, String)> = connection.query_row("SELECT g.id,g.kind,g.root_token,g.status FROM active_generation a JOIN generations g ON g.id=a.generation_id WHERE a.singleton=1", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).optional().map_err(|error| format!("Invalid control database schema: {error}"))?;
        let (id, kind, token, status) = active.ok_or("Active library generation is missing.")?;
        if rows != 1
            || Uuid::parse_str(&id).is_err()
            || kind != "legacy"
            || token != "legacy"
            || !matches!(status.as_str(), "pending" | "ready")
        {
            return Err("Unsupported or invalid library generation; recovery is required.".into());
        }
        let database_exists = regular_file(&self.legacy.database())?;
        if database_exists
            && status == "ready"
            && fs::metadata(self.legacy.database())
                .map_err(|error| error.to_string())?
                .len()
                == 0
        {
            return Err(
                "Active library database is empty; refusing to initialize a replacement.".into(),
            );
        }
        if !database_exists && (status == "ready" || has_existing_content(self.legacy.path())?) {
            return Err(
                "Active library database is missing; refusing to create a replacement.".into(),
            );
        }
        Ok(())
    }

    pub(crate) fn snapshot_database_path(&self) -> PathBuf {
        self.database.clone()
    }

    pub(crate) fn register_snapshot(&self, id: &str, path: &Path) -> Result<(u64, u64), String> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if !metadata.file_type().is_dir() {
            return Err("Snapshot staging must be a directory.".into());
        }
        #[cfg(unix)]
        let identity = (metadata.dev(), metadata.ino());
        #[cfg(not(unix))]
        let identity = (0, 0);
        let connection = self.connect(false)?;
        connection.execute("INSERT INTO snapshot_ownership(snapshot_id,staging_path,staging_dev,staging_ino,state) VALUES(?1,?2,?3,?4,'preparing')", params![id,path.to_string_lossy(),identity.0 as i64,identity.1 as i64]).map_err(|e| e.to_string())?;
        Ok(identity)
    }

    pub(crate) fn remove_snapshot_record(&self, id: &str) -> Result<(), String> {
        self.connect(false)?
            .execute("DELETE FROM snapshot_ownership WHERE snapshot_id=?1", [id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn recover_abandoned_snapshots(&self) -> Result<usize, String> {
        let connection = self.connect(false)?;
        let mut statement = connection
            .prepare(
                "SELECT snapshot_id,staging_path,staging_dev,staging_ino FROM snapshot_ownership",
            )
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut records = Vec::new();
        for row in rows {
            records.push(row.map_err(|e| e.to_string())?);
        }
        drop(statement);
        drop(connection);
        let mut removed = 0;
        for (id, path, dev, ino) in records {
            // Restore stages can contain an unexpected pre-existing database.
            // The snapshot journal tracks directory identity, not individual
            // restore files, so leave these for future restore recovery.
            if id.starts_with("restore-") {
                continue;
            }
            if crate::snapshot_commands::remove_verified_staging(
                &PathBuf::from(path),
                self.legacy.path(),
                dev as u64,
                ino as u64,
            )? {
                self.remove_snapshot_record(&id)?;
                removed += 1;
            }
        }
        Ok(removed)
    }

    pub(crate) fn active_root(&self) -> Result<LibraryRoot, String> {
        let connection = self.connect(false)?;
        self.validate(&connection)?;
        Ok(self.legacy.clone())
    }

    pub(crate) fn mark_initialized(&self) -> Result<(), String> {
        if !regular_file(&self.legacy.database())? {
            return Err("Library database was not initialized.".into());
        }
        let mut connection = self.connect(false)?;
        self.validate(&connection)?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let changed = transaction.execute("UPDATE generations SET status='ready' WHERE id=(SELECT generation_id FROM active_generation WHERE singleton=1) AND kind='legacy' AND root_token='legacy'", []).map_err(|error| error.to_string())?;
        if changed != 1 {
            return Err("Active library generation could not be finalized.".into());
        }
        transaction.commit().map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Repository;
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;

    fn temp() -> (PathBuf, LibraryRoot) {
        let parent = std::env::temp_dir().join(format!("vellum-control-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&parent).unwrap();
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        (parent, root)
    }

    #[cfg(unix)]
    fn snapshot_stage(library: &LibraryRoot) -> PathBuf {
        use std::os::unix::fs::DirBuilderExt;
        fs::create_dir_all(library.path()).unwrap();
        let path = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("vellum-snapshot-{}", Uuid::new_v4()));
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn restart_recovers_abandoned_snapshot_and_recovery_is_idempotent() {
        let (parent, root) = temp();
        let control = LibraryControl::open(root.clone()).unwrap();
        let stage = snapshot_stage(&root);
        fs::write(stage.join("partial"), b"partial capture").unwrap();
        control.register_snapshot("abandoned", &stage).unwrap();
        drop(control);
        let restarted = LibraryControl::open(root.clone()).unwrap();
        assert_eq!(restarted.recover_abandoned_snapshots().unwrap(), 1);
        assert!(!stage.exists());
        assert_eq!(restarted.recover_abandoned_snapshots().unwrap(), 0);
        let count: i64 = restarted
            .connect(false)
            .unwrap()
            .query_row("SELECT count(*) FROM snapshot_ownership", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
        drop(restarted);
        fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn recovery_preserves_replaced_stage_and_invalid_metadata() {
        use std::os::unix::fs::MetadataExt;
        let (parent, root) = temp();
        let control = LibraryControl::open(root.clone()).unwrap();
        let replaced = snapshot_stage(&root);
        control.register_snapshot("replaced", &replaced).unwrap();
        let old = replaced.with_extension("old");
        fs::rename(&replaced, &old).unwrap();
        fs::create_dir(&replaced).unwrap();
        fs::write(replaced.join("preserve"), b"unowned").unwrap();
        let invalid = snapshot_stage(&root);
        fs::write(invalid.join("keep"), b"invalid record").unwrap();
        control.register_snapshot("invalid", &invalid).unwrap();
        let db_path = control.snapshot_database_path();
        rusqlite::Connection::open(&db_path).unwrap().execute("UPDATE snapshot_ownership SET staging_ino=staging_ino+1 WHERE snapshot_id='invalid'", []).unwrap();
        assert_eq!(control.recover_abandoned_snapshots().unwrap(), 0);
        assert!(replaced.join("preserve").exists());
        assert!(invalid.join("keep").exists());
        assert!(old.exists());
        let _ = fs::symlink_metadata(&invalid).unwrap().ino();
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn recovery_preserves_active_library_and_unrelated_directories() {
        let (parent, root) = temp();
        let control = LibraryControl::open(root.clone()).unwrap();
        fs::create_dir_all(root.notes()).unwrap();
        fs::write(root.notes().join("important.md"), b"library data").unwrap();
        let unrelated = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("unrelated-{}", Uuid::new_v4()));
        fs::create_dir(&unrelated).unwrap();
        fs::write(unrelated.join("keep"), b"unrelated").unwrap();
        let active = root.path().to_path_buf();
        let meta = fs::symlink_metadata(&active).unwrap();
        let connection = control.connect(false).unwrap();
        connection
            .execute(
                "INSERT INTO snapshot_ownership VALUES('active',?1,?2,?3,'preparing')",
                params![
                    active.to_string_lossy(),
                    meta.dev() as i64,
                    meta.ino() as i64
                ],
            )
            .unwrap();
        drop(connection);
        assert_eq!(control.recover_abandoned_snapshots().unwrap(), 0);
        assert_eq!(
            fs::read(root.notes().join("important.md")).unwrap(),
            b"library data"
        );
        assert!(unrelated.join("keep").exists());
        drop(control);
        fs::remove_dir_all(parent).unwrap();
        fs::remove_dir_all(unrelated).unwrap();
    }

    #[test]
    fn first_start_and_restart_resolve_the_same_legacy_library() {
        let (parent, root) = temp();
        let control = LibraryControl::open(root.clone()).unwrap();
        assert_eq!(control.active_root().unwrap().path(), root.path());
        assert!(!root.database().exists());
        let repository = Repository::initialize(
            &control.active_root().unwrap(),
            crate::backup_foundation::WriterGate::default(),
        )
        .unwrap();
        let space = repository.create_space("Keep".into()).unwrap();
        let note = repository
            .create_note(space.id.clone(), "Note".into())
            .unwrap();
        repository
            .save_note(note.id, "Existing content".into())
            .unwrap();
        control.mark_initialized().unwrap();
        drop(repository);
        drop(control);
        let reopened = LibraryControl::open(root.clone()).unwrap();
        let repository = Repository::initialize(
            &reopened.active_root().unwrap(),
            crate::backup_foundation::WriterGate::default(),
        )
        .unwrap();
        assert_eq!(repository.list_spaces(false).unwrap()[0].id, space.id);
        assert_eq!(
            repository.list_notes(space.id).unwrap()[0].content,
            "Existing content"
        );
        drop(repository);
        drop(reopened);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn existing_library_is_registered_without_moving_any_files() {
        let (parent, root) = temp();
        let repository =
            Repository::initialize(&root, crate::backup_foundation::WriterGate::default()).unwrap();
        let space = repository.create_space("Existing".into()).unwrap();
        fs::create_dir_all(root.themes()).unwrap();
        fs::create_dir_all(root.snippets()).unwrap();
        fs::write(root.themes().join("theme.css"), b"theme").unwrap();
        fs::write(root.snippets().join("snippet.css"), b"snippet").unwrap();
        let control = LibraryControl::open(root.clone()).unwrap();
        assert_eq!(control.active_root().unwrap().path(), root.path());
        assert_eq!(repository.list_spaces(false).unwrap()[0].id, space.id);
        assert_eq!(fs::read(root.themes().join("theme.css")).unwrap(), b"theme");
        assert_eq!(
            fs::read(root.snippets().join("snippet.css")).unwrap(),
            b"snippet"
        );
        assert!(LibraryControl::open(root.clone()).is_err());
        let first: String = control
            .connect(false)
            .unwrap()
            .query_row(
                "SELECT generation_id FROM active_generation WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        drop(control);
        drop(repository);
        let reopened = LibraryControl::open(root.clone()).unwrap();
        let second: String = reopened
            .connect(false)
            .unwrap()
            .query_row(
                "SELECT generation_id FROM active_generation WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(first, second);
        drop(reopened);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn interrupted_empty_control_transaction_can_resume_with_marker() {
        let (parent, root) = temp();
        let dir = parent.join("library.control");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("bootstrap.pending"), BOOTSTRAP_MARKER).unwrap();
        let mut connection = Connection::open(dir.join("control.sqlite3")).unwrap();
        {
            let transaction = connection.transaction().unwrap();
            transaction
                .execute("CREATE TABLE interrupted(id INTEGER)", [])
                .unwrap();
        }
        drop(connection);
        let control = LibraryControl::open(root.clone()).unwrap();
        assert_eq!(control.active_root().unwrap().path(), root.path());
        assert!(!root.database().exists());
        drop(control);
        let reopened = LibraryControl::open(root).unwrap();
        drop(reopened);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn invalid_or_missing_control_and_library_data_fail_closed() {
        let (parent, root) = temp();
        fs::create_dir_all(root.notes()).unwrap();
        fs::write(root.notes().join("important.md"), b"untouched").unwrap();
        assert!(LibraryControl::open(root.clone()).is_err());
        assert!(!root.database().exists());
        assert_eq!(
            fs::read(root.notes().join("important.md")).unwrap(),
            b"untouched"
        );
        fs::remove_dir_all(parent).unwrap();

        let (parent, root) = temp();
        let control = LibraryControl::open(root.clone()).unwrap();
        let repository =
            Repository::initialize(&root, crate::backup_foundation::WriterGate::default()).unwrap();
        control.mark_initialized().unwrap();
        drop(repository);
        drop(control);
        fs::remove_file(root.database()).unwrap();
        assert!(LibraryControl::open(root.clone()).is_err());
        assert!(!root.database().exists());
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn corrupt_control_database_does_not_replace_existing_library() {
        let (parent, root) = temp();
        let repository =
            Repository::initialize(&root, crate::backup_foundation::WriterGate::default()).unwrap();
        let space = repository.create_space("Original".into()).unwrap();
        drop(repository);
        let dir = parent.join("library.control");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("control.sqlite3"), b"not sqlite").unwrap();
        assert!(LibraryControl::open(root.clone()).is_err());
        let repository =
            Repository::initialize(&root, crate::backup_foundation::WriterGate::default()).unwrap();
        assert_eq!(repository.list_spaces(false).unwrap()[0].id, space.id);
        drop(repository);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn active_generation_must_be_the_registered_legacy_root() {
        let (parent, root) = temp();
        let control = LibraryControl::open(root.clone()).unwrap();
        let db_path = control.database.clone();
        drop(control);
        let connection = Connection::open(db_path).unwrap();
        connection
            .execute_batch("PRAGMA foreign_keys=OFF; DELETE FROM active_generation;")
            .unwrap();
        drop(connection);
        assert!(LibraryControl::open(root).is_err());
        fs::remove_dir_all(parent).unwrap();
    }
}
