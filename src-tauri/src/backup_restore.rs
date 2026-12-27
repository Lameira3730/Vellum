//! Isolated, disposable database staging for a future full-library restore.
//! Core records are reconstructed here; resource extraction and activation are separate.
use crate::{
    backup_foundation::WriterGate,
    backup_inspection::ValidatedBackup,
    library_control::LibraryControl,
    library_root::LibraryRoot,
    persistence::{CURRENT_SCHEMA_VERSION, Repository},
    snapshot_commands::{private_staging_parent, remove_verified_staging},
};
use rusqlite::{Connection, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

fn check_cancelled(cancelled: &AtomicBool) -> Result<(), String> {
    if cancelled.load(Ordering::Acquire) {
        Err("Database staging cancelled.".into())
    } else {
        Ok(())
    }
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestoreResult {
    pub previous_library: PathBuf,
    pub spaces: usize,
    pub notes: usize,
    pub documents: usize,
    pub payloads: usize,
    pub sidebar: Option<Value>,
}

/// Build and atomically swap a complete replacement on macOS. Windows remains
/// fail-closed until protected staging and directory swap support are available.
pub(crate) fn restore_library_backup(
    control: &LibraryControl,
    root: &LibraryRoot,
    gate: &WriterGate,
    archive_path: &Path,
    cancelled: &AtomicBool,
) -> Result<RestoreResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (control, root, gate, archive_path, cancelled);
        return Err("Backup restore is unavailable on this platform.".into());
    }
    #[cfg(target_os = "macos")]
    {
        check_cancelled(cancelled)?;
        let archive_meta = std::fs::symlink_metadata(archive_path)
            .map_err(|e| format!("Cannot inspect selected backup: {e}"))?;
        if !archive_meta.file_type().is_file()
            || !archive_path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("velbackup"))
        {
            return Err("Select a regular .velbackup file.".into());
        }
        let backup =
            crate::backup_inspection::load_validated_backup(archive_path, cancelled, |_| {})?;
        let _permit = gate.snapshot(cancelled).map_err(str::to_owned)?;
        check_cancelled(cancelled)?;

        let reconstruction = reconstruct_staged_database(control, &backup, cancelled)?;
        let extraction_inventory = crate::backup_inspection::extract_validated_payloads(
            archive_path,
            &backup,
            reconstruction.database().directory(),
            cancelled,
        )?;
        validate_extracted_appearance(
            reconstruction.database().directory(),
            &extraction_inventory,
        )?;
        reconstruction
            .database()
            .verify_staged_integrity(&backup, cancelled)?;
        let equivalence = reconstruction
            .database()
            .compare_portable_records(&backup, cancelled)?;
        if !equivalence.equivalent() {
            return Err("Portable records changed after resource extraction.".into());
        }

        let (spaces, notes, documents) = (
            backup.records()["records/spaces.json"]["items"]
                .as_array()
                .map_or(0, Vec::len),
            backup.records()["records/notes.json"]["items"]
                .as_array()
                .map_or(0, Vec::len),
            backup.records()["records/documents.json"]["items"]
                .as_array()
                .map_or(0, Vec::len),
        );
        let payloads = backup.payloads().len();
        let sidebar = backup.records()["settings/preferences.json"]["values"]["sidebar"].clone();
        let replacement = prepare_replacement_root(root, reconstruction.database(), cancelled)?;
        // Retire the source staging database before touching the active path. Its
        // ownership journal and cleanup therefore cannot fail after the swap.
        reconstruction.cleanup()?;
        let previous_library = swap_active_library(root, replacement)?;
        Ok(RestoreResult {
            previous_library,
            spaces,
            notes,
            documents,
            payloads,
            sidebar: (!sidebar.is_null()).then_some(sidebar),
        })
    }
}

#[cfg(target_os = "macos")]
fn validate_extracted_appearance(
    root: &Path,
    inventory: &[crate::managed_snapshot::ManagedFile],
) -> Result<(), String> {
    let mut themes = HashSet::new();
    for item in inventory {
        if let Some(rest) = item.path.strip_prefix("themes/")
            && let Some((id, _)) = rest.split_once('/')
        {
            themes.insert(id.to_owned());
        }
        if let Some(snippet) = item.path.strip_prefix("snippets/") {
            let bytes = std::fs::read(root.join(&item.path)).map_err(|e| e.to_string())?;
            crate::themes::validate_snippet_id(snippet)?;
            crate::themes::validate_snippet_bytes(&bytes)?;
        }
        if item.path.starts_with("configuration-schemes/") {
            let value: serde_json::Value = serde_json::from_slice(&std::fs::read(root.join(&item.path)).map_err(|e|e.to_string())?).map_err(|e|format!("Invalid restored configuration scheme: {e}"))?;
            let document: crate::configuration_schemes::SchemeDocument = serde_json::from_value(value).map_err(|e|format!("Invalid restored configuration scheme: {e}"))?;
            crate::configuration_schemes::validate_document_for_backup(document)?;
        }
    }
    for id in themes {
        crate::backup_records::validate_theme(&id, Some((root, inventory)))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
struct ReplacementRoot {
    path: PathBuf,
    identity: (u64, u64),
    armed: bool,
}

#[cfg(target_os = "macos")]
impl Drop for ReplacementRoot {
    fn drop(&mut self) {
        if self.armed && directory_identity(&self.path).ok() == Some(self.identity) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

#[cfg(target_os = "macos")]
fn prepare_replacement_root(
    active: &LibraryRoot,
    reconstructed: &StagedDatabase<'_>,
    cancelled: &AtomicBool,
) -> Result<ReplacementRoot, String> {
    use std::os::unix::fs::DirBuilderExt;
    let active_meta = std::fs::symlink_metadata(active.path()).map_err(|e| e.to_string())?;
    if !active_meta.file_type().is_dir() {
        return Err("Active library root is not a regular directory.".into());
    }
    let parent = active
        .path()
        .parent()
        .ok_or("Active library root has no parent.")?;
    let parent = parent.canonicalize().map_err(|e| e.to_string())?;
    let current = active.path().canonicalize().map_err(|e| e.to_string())?;
    if current.parent() != Some(parent.as_path()) {
        return Err("Active library root is not a direct child of its parent.".into());
    }
    // This private directory becomes the retained previous-library path in one
    // atomic directory swap, so a crash cannot leave the active root missing.
    let path = parent.join(format!(".vellum-previous-{}", uuid::Uuid::new_v4()));
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&path)
        .map_err(|e| format!("Cannot create private replacement library: {e}"))?;
    let identity = directory_identity(&path)?;
    let mut staged = ReplacementRoot {
        path: path.clone(),
        identity,
        armed: true,
    };
    let result = (|| {
        let source_database = reconstructed.directory().join("vellum.sqlite3");
        std::fs::copy(&source_database, path.join("vellum.sqlite3"))
            .map_err(|e| format!("Cannot copy reconstructed SQLite database: {e}"))?;
        let mut dirs = HashSet::new();
        for relative in ["notes", "documents", "themes", "snippets"] {
            std::fs::create_dir(path.join(relative)).map_err(|e| e.to_string())?;
        }
        for base in ["notes", "documents", "themes", "snippets"] {
            let source = reconstructed.directory().join(base);
            if !source.exists() {
                continue;
            }
            for entry in walk_regular_files(&source, &source)? {
                check_cancelled(cancelled)?;
                let relative = entry.strip_prefix(&source).map_err(|e| e.to_string())?;
                if relative
                    .components()
                    .any(|c| !matches!(c, std::path::Component::Normal(_)))
                {
                    return Err("Invalid staged resource path.".into());
                }
                let target = path.join(base).join(relative);
                let target_parent = target.parent().ok_or("Resource has no parent directory.")?;
                std::fs::create_dir_all(target_parent).map_err(|e| e.to_string())?;
                std::fs::copy(&entry, &target).map_err(|e| e.to_string())?;
                let file = std::fs::OpenOptions::new()
                    .read(true)
                    .open(&target)
                    .map_err(|e| e.to_string())?;
                file.sync_all().map_err(|e| e.to_string())?;
                dirs.insert(base);
            }
        }
        for directory in dirs {
            let metadata =
                std::fs::symlink_metadata(path.join(directory)).map_err(|e| e.to_string())?;
            if !metadata.file_type().is_dir() {
                return Err("Replacement library contains an unsafe directory.".into());
            }
        }
        let database = Connection::open_with_flags(
            path.join("vellum.sqlite3"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|e| e.to_string())?;
        let integrity: String = database
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        if integrity != "ok" {
            return Err(format!(
                "Replacement database failed integrity check: {integrity}"
            ));
        }
        if database
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| e.to_string())?
            .query([])
            .map_err(|e| e.to_string())?
            .next()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("Replacement database has foreign-key violations.".into());
        }
        Ok(())
    })();
    if let Err(error) = result {
        return Err(error);
    }
    staged.armed = true;
    Ok(staged)
}

#[cfg(target_os = "macos")]
fn walk_regular_files(root: &Path, directory: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let metadata = std::fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        if metadata.file_type().is_symlink() {
            return Err("Staged resources cannot contain symbolic links.".into());
        }
        if metadata.file_type().is_dir() {
            files.extend(walk_regular_files(root, &entry.path())?);
        } else if metadata.file_type().is_file() {
            if !entry.path().starts_with(root) {
                return Err("Staged resource escaped its root.".into());
            }
            files.push(entry.path());
        } else {
            return Err("Staged resources contain an unsupported file type.".into());
        }
    }
    Ok(files)
}

#[cfg(target_os = "macos")]
fn directory_identity(path: &Path) -> Result<(u64, u64), String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.file_type().is_dir()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err("Replacement library staging ownership cannot be verified.".into());
    }
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(target_os = "macos")]
fn directory_object_identity(path: &Path) -> Result<(u64, u64), String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.file_type().is_dir() {
        return Err("Library directory identity cannot be verified.".into());
    }
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(target_os = "macos")]
fn swap_active_library(
    active: &LibraryRoot,
    mut replacement: ReplacementRoot,
) -> Result<PathBuf, String> {
    let previous = replacement.path.clone();
    let old_identity = directory_object_identity(active.path())?;
    rename_directory_swap(&replacement.path, active.path())?;
    replacement.armed = false;
    if directory_object_identity(&previous)? != old_identity {
        return Err(format!(
            "Previous library identity changed during retention; recovery is required at {}.",
            previous.display()
        ));
    }
    if let Err(error) = sync_directory(
        active
            .path()
            .parent()
            .ok_or("Active library root has no parent.")?,
    ) {
        if rename_directory_swap(&previous, active.path()).is_ok() {
            replacement.armed = true;
            return Err(format!(
                "Restore directory update could not be flushed and was rolled back: {error}"
            ));
        }
        replacement.armed = false;
        return Err(format!(
            "Restore directory update could not be flushed: {error}; previous library retained at {}",
            previous.display()
        ));
    }
    // Mark only libraries this restore has just retained. Older folders remain
    // reveal-only until their ownership can be established safely.
    let id = previous.file_name().and_then(|name| name.to_str()).and_then(|name| name.strip_prefix(".vellum-previous-")).unwrap_or_default();
    if !id.is_empty() {
        let created_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |duration| duration.as_secs() as i64);
        let marker = json!({"kind":"vellum-previous-library","id":id,"createdAt":created_at});
        let marker_path = previous.join(".vellum-previous-library.json");
        if let Ok(mut file) = std::fs::OpenOptions::new().write(true).create_new(true).open(marker_path) {
            use std::io::Write;
            let _ = file.write_all(marker.to_string().as_bytes()); let _ = file.sync_all();
        }
    }
    Ok(previous)
}

#[cfg(target_os = "macos")]
fn rename_directory_swap(left: &Path, right: &Path) -> Result<(), String> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    const RENAME_SWAP: u32 = 0x00000002;
    let left = CString::new(left.as_os_str().as_bytes()).map_err(|_| "Invalid staging path.")?;
    let right = CString::new(right.as_os_str().as_bytes()).map_err(|_| "Invalid library path.")?;
    if unsafe { renamex_np(left.as_ptr(), right.as_ptr(), RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(format!(
            "Atomic library swap is unavailable: {}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(target_os = "macos")]
fn sync_directory(path: &Path) -> Result<(), String> {
    std::fs::File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|e| format!("Cannot flush library directory update: {e}"))
}

fn backup_manifest_digest(backup: &ValidatedBackup) -> Result<[u8; 32], String> {
    let bytes = serde_json::to_vec(backup.manifest()).map_err(|e| e.to_string())?;
    Ok(Sha256::digest(bytes).into())
}

/// A staged database whose reconstruction stages and existing integrity checks
/// and portable-record equivalence checks completed. Resource extraction and
/// generation activation are separate operations.
#[allow(dead_code)]
pub(crate) struct StagedReconstruction<'a> {
    database: StagedDatabase<'a>,
    equivalence: crate::backup_equivalence::EquivalenceReport,
}

#[allow(dead_code)]
impl<'a> StagedReconstruction<'a> {
    pub(crate) fn database(&self) -> &StagedDatabase<'a> {
        &self.database
    }

    pub(crate) fn equivalence(&self) -> &crate::backup_equivalence::EquivalenceReport {
        &self.equivalence
    }

    pub(crate) fn cleanup(self) -> Result<(), String> {
        self.database.cleanup()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReconstructionCheckpoint {
    Initialized,
    Core,
    WorkspacesAndDashboards,
    PlanningActivityAndPreferences,
    Integrity,
}

/// Reconstruct and compare records in a fresh private stage. This does not
/// verify extracted payloads or activate a library generation.
#[allow(dead_code)]
pub(crate) fn reconstruct_staged_database<'a>(
    control: &'a LibraryControl,
    backup: &ValidatedBackup,
    cancelled: &AtomicBool,
) -> Result<StagedReconstruction<'a>, String> {
    reconstruct_staged_database_with_hook(control, backup, cancelled, |_, _| Ok(()))
}

// The private hook permits deterministic fault-injection tests at stage
// boundaries. Production callers cannot replace a stage or change the backup.
fn reconstruct_staged_database_with_hook<'a>(
    control: &'a LibraryControl,
    backup: &ValidatedBackup,
    cancelled: &AtomicBool,
    mut hook: impl FnMut(ReconstructionCheckpoint, &StagedDatabase<'_>) -> Result<(), String>,
) -> Result<StagedReconstruction<'a>, String> {
    check_cancelled(cancelled)?;
    let mut stage = StagedDatabase::initialize(control, cancelled)?;
    let result = (|| {
        hook(ReconstructionCheckpoint::Initialized, &stage)?;
        check_cancelled(cancelled)?;
        stage.reconstruct_core(backup, cancelled)?;
        hook(ReconstructionCheckpoint::Core, &stage)?;
        check_cancelled(cancelled)?;
        stage.reconstruct_workspaces_and_dashboards(backup, cancelled)?;
        hook(ReconstructionCheckpoint::WorkspacesAndDashboards, &stage)?;
        check_cancelled(cancelled)?;
        stage.reconstruct_planning_activity_preferences(backup, cancelled)?;
        hook(
            ReconstructionCheckpoint::PlanningActivityAndPreferences,
            &stage,
        )?;
        check_cancelled(cancelled)?;
        stage.verify_staged_integrity(backup, cancelled)?;
        hook(ReconstructionCheckpoint::Integrity, &stage)?;
        check_cancelled(cancelled)?;
        let report = stage.compare_portable_records(backup, cancelled)?;
        if !report.equivalent() {
            let first = report
                .differences
                .first()
                .map(|d| format!("{} {} {} ({})", d.category, d.record, d.field, d.kind))
                .unwrap_or_else(|| "difference limit exceeded".into());
            return Err(format!("Portable-record equivalence failed: {first}"));
        }
        check_cancelled(cancelled)?;
        Ok(report)
    })();
    match result {
        Ok(equivalence) => Ok(StagedReconstruction {
            database: stage,
            equivalence,
        }),
        Err(error) => match stage.cleanup_inner() {
            Ok(()) => Err(error),
            Err(cleanup) => Err(format!(
                "{error} Staging cleanup failed; recovery is required: {cleanup}"
            )),
        },
    }
}

/// The control database's snapshot ownership journal protects cleanup and
/// recovers abandoned stages at startup. No generation is registered.
#[allow(dead_code)]
pub(crate) struct StagedDatabase<'a> {
    control: &'a LibraryControl,
    library: PathBuf,
    directory: PathBuf,
    id: String,
    identity: (u64, u64),
    database_identity: (u64, u64),
    cleaned: bool,
    core_completed: bool,
    core_manifest_digest: Option<[u8; 32]>,
    workspace_dashboard_completed: bool,
    planning_activity_preferences_completed: bool,
}

#[allow(dead_code)]
impl<'a> StagedDatabase<'a> {
    pub(crate) fn initialize(
        control: &'a LibraryControl,
        cancelled: &AtomicBool,
    ) -> Result<Self, String> {
        Self::initialize_with_hooks(control, cancelled, |_| Ok(()), |_| Ok(()))
    }

    fn initialize_with_hooks(
        control: &'a LibraryControl,
        cancelled: &AtomicBool,
        hook: impl FnOnce(&Path) -> Result<(), String>,
        after_migration: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<Self, String> {
        check_cancelled(cancelled)?;
        let library = control.active_root()?.path().to_path_buf();
        let directory = private_staging_parent(&library)?;
        if directory.to_str().is_none() {
            let _ = std::fs::remove_dir(&directory);
            return Err("Staging path cannot be stored safely in the ownership journal.".into());
        }
        // Restore stages are deliberately retained after a crash until a future
        // restore journal can prove ownership of every staged database file.
        let id = format!("restore-{}", uuid::Uuid::new_v4());
        let identity = match control.register_snapshot(&id, &directory) {
            Ok(value) => value,
            Err(error) => {
                // No data has been placed in this exclusively-created directory.
                // Remove only an empty directory; never recursively clean an unjournaled stage.
                let cleanup = std::fs::remove_dir(&directory);
                return Err(match cleanup {
                    Ok(()) => error,
                    Err(e) => format!("{error} Empty staging directory retained: {e}"),
                });
            }
        };
        let mut unexpected_destination = false;
        let result = (|| {
            check_cancelled(cancelled)?;
            hook(&directory)?;
            check_cancelled(cancelled)?;
            let root = LibraryRoot::from_path(directory.clone())?;
            if let Err(error) = create_database_file(&root.database()) {
                unexpected_destination = error.kind() == std::io::ErrorKind::AlreadyExists;
                return Err(format!(
                    "Cannot exclusively create staged database: {error}"
                ));
            }
            check_cancelled(cancelled)?;
            let repository = Repository::initialize(&root, WriterGate::default())?;
            after_migration(&directory)?;
            check_cancelled(cancelled)?;
            verify_empty_database(&repository)?;
            check_cancelled(cancelled)?;
            let database_identity = staged_database_identity(&root.database())?;
            Ok(database_identity)
        })();
        match result {
            Ok(database_identity) => Ok(Self {
                control,
                library,
                directory,
                id,
                identity,
                database_identity,
                cleaned: false,
                core_completed: false,
                core_manifest_digest: None,
                workspace_dashboard_completed: false,
                planning_activity_preferences_completed: false,
            }),
            Err(error) => {
                if unexpected_destination {
                    // The file is not ours. Do not let startup recovery delete it.
                    return match control.remove_snapshot_record(&id) {
                        Ok(()) => Err(format!(
                            "{error} Unexpected staging contents retained at {}.",
                            directory.display()
                        )),
                        Err(e) => Err(format!(
                            "{error} Ownership journal could not be retired: {e}; recovery is required."
                        )),
                    };
                }
                match remove_verified_staging(&directory, &library, identity.0, identity.1) {
                    Ok(true) => match control.remove_snapshot_record(&id) {
                        Ok(()) => Err(error),
                        Err(e) => Err(format!("{error} Ownership journal cleanup failed: {e}")),
                    },
                    Ok(false) => Err(format!(
                        "{error} Staging ownership could not be verified; recovery is required."
                    )),
                    Err(e) => Err(format!(
                        "{error} Staging cleanup failed; recovery is required: {e}"
                    )),
                }
            }
        }
    }

    pub(crate) fn connection(&self) -> Result<Connection, String> {
        verify_stage_identity(&self.directory, self.identity, self.database_identity)?;
        let db = Connection::open_with_flags(
            self.directory.join("vellum.sqlite3"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .map_err(|e| format!("Cannot open staged database: {e}"))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")
            .map_err(|e| e.to_string())?;
        verify_stage_identity(&self.directory, self.identity, self.database_identity)?;
        Ok(db)
    }

    pub(crate) fn reconstruct_core(
        &mut self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
    ) -> Result<(), String> {
        self.reconstruct_core_with_progress(backup, cancelled, || {})
    }

    pub(crate) fn reconstruct_core_with_progress(
        &mut self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
        mut progress: impl FnMut(),
    ) -> Result<(), String> {
        check_cancelled(cancelled)?;
        if self.core_completed {
            return Err("Core records have already been reconstructed.".into());
        }
        let manifest_digest = backup_manifest_digest(backup)?;
        verify_stage_identity(&self.directory, self.identity, self.database_identity)?;
        let mut db = self.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        for table in [
            "spaces",
            "space_collections",
            "documents",
            "space_documents",
        ] {
            let occupied: bool = tx
                .query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table})"), [], |r| {
                    r.get(0)
                })
                .map_err(|e| e.to_string())?;
            if occupied {
                return Err("Staged database already contains core records.".into());
            }
        }
        let items = |path: &str| {
            backup
                .records()
                .get(path)
                .and_then(|v| v["items"].as_array())
                .ok_or_else(|| format!("Missing validated records: {path}"))
        };
        for space in items("records/spaces.json")? {
            check_cancelled(cancelled)?;
            let metadata = space.get("metadata").ok_or("Space metadata missing.")?;
            tx.execute("INSERT INTO spaces(id,name,archived,metadata_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6)", params![text_field(space,"id")?,text_field(space,"name")?,space["archived"].as_bool().ok_or("Invalid archived flag.")?,metadata.to_string(),int_field(space,"createdAt")?,int_field(space,"updatedAt")?]).map_err(|e| e.to_string())?;
            progress();
        }
        let collections = items("records/collections.json")?;
        for collection in collections {
            check_cancelled(cancelled)?;
            tx.execute("INSERT INTO space_collections(id,space_id,name,parent_id,created_at,updated_at) VALUES(?1,?2,?3,NULL,?4,?5)", params![text_field(collection,"id")?,text_field(collection,"spaceId")?,text_field(collection,"name")?,int_field(collection,"createdAt")?,int_field(collection,"updatedAt")?]).map_err(|e| e.to_string())?;
            progress();
        }
        for collection in collections {
            check_cancelled(cancelled)?;
            if let Some(parent) = collection.get("parentId").and_then(Value::as_str) {
                tx.execute(
                    "UPDATE space_collections SET parent_id=?1 WHERE id=?2",
                    params![parent, text_field(collection, "id")?],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        for (path, kind) in [
            ("records/notes.json", "note"),
            ("records/documents.json", "document"),
        ] {
            for record in items(path)? {
                check_cancelled(cancelled)?;
                insert_resource(&tx, backup, record, kind)?;
                if kind == "document" {
                    let document_id = text_field(record, "id")?;
                    let annotations = crate::persistence::parse_portable_pdf_annotations(record.get("annotations"), document_id)?;
                    crate::persistence::insert_portable_pdf_annotations(&tx, &annotations, document_id, false)?;
                }
                progress();
            }
        }
        for association in items("records/space-documents.json")? {
            check_cancelled(cancelled)?;
            tx.execute("INSERT INTO space_documents(space_id,document_id,collection_id,created_at) VALUES(?1,?2,?3,?4)",params![text_field(association,"spaceId")?,text_field(association,"documentId")?,association.get("collectionId").and_then(Value::as_str),int_field(association,"createdAt")?]).map_err(|e| e.to_string())?;
            progress();
        }
        if let Some(templates) = backup.records().get("records/note-templates.json").and_then(|record| record["items"].as_array()) {
            for template in templates { check_cancelled(cancelled)?; tx.execute("INSERT INTO note_templates(id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![text_field(template,"id")?,optional_text(template,"spaceId")?,text_field(template,"title")?,text_field(template,"content")?,bool_field(template,"favorite")?,int_field(template,"useCount")?,template.get("lastUsedAt").and_then(Value::as_i64),int_field(template,"createdAt")?,int_field(template,"updatedAt")?]).map_err(|e| e.to_string())?; progress(); }
        }
        if let Some(tags) = backup.records().get("records/tags.json").and_then(|record| record["items"].as_array()) {
            for tag in tags {
                check_cancelled(cancelled)?;
                tx.execute("INSERT INTO tags(id,name,normalized_name,color,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6)", params![text_field(tag,"id")?,text_field(tag,"name")?,crate::tags::normalized_name(text_field(tag,"name")?),text_field(tag,"color")?,int_field(tag,"createdAt")?,int_field(tag,"updatedAt")?]).map_err(|e| e.to_string())?;
                progress();
            }
        }
        if let Some(associations) = backup.records().get("records/resource-tags.json").and_then(|record| record["items"].as_array()) {
            for association in associations {
                check_cancelled(cancelled)?;
                tx.execute("INSERT INTO resource_tags(resource_kind,resource_id,tag_id,created_at) VALUES(?1,?2,?3,?4)", params![text_field(association,"resourceKind")?,text_field(association,"resourceId")?,text_field(association,"tagId")?,int_field(association,"createdAt")?]).map_err(|e| e.to_string())?;
                progress();
            }
        }
        if let Some(favorites) = backup.records().get("records/favorites.json").and_then(|record| record["items"].as_array()) {
            for favorite in favorites.iter().filter(|item| item["resourceKind"] != "workspace") {
                check_cancelled(cancelled)?;
                tx.execute("INSERT INTO favorites(resource_kind,resource_id,created_at) VALUES(?1,?2,?3)", params![text_field(favorite,"resourceKind")?,text_field(favorite,"resourceId")?,int_field(favorite,"createdAt")?]).map_err(|e| e.to_string())?;
                progress();
            }
        }
        check_cancelled(cancelled)?;
        if tx
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| e.to_string())?
            .query([])
            .map_err(|e| e.to_string())?
            .next()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("Reconstructed records violate foreign keys.".into());
        }
        let bad: i64 = tx.query_row("SELECT (SELECT count(*) FROM space_collections c JOIN space_collections p ON c.parent_id=p.id WHERE c.space_id != p.space_id) + (SELECT count(*) FROM space_documents sd JOIN space_collections c ON c.id=sd.collection_id WHERE sd.space_id != c.space_id)", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if bad != 0 {
            return Err("Collection ownership does not match its Space.".into());
        }
        validate_collection_cycles(&tx, cancelled)?;
        check_cancelled(cancelled)?;
        tx.commit().map_err(|e| e.to_string())?;
        self.core_completed = true;
        self.core_manifest_digest = Some(manifest_digest);
        Ok(())
    }

    pub(crate) fn reconstruct_workspaces_and_dashboards(
        &mut self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
    ) -> Result<(), String> {
        self.reconstruct_workspaces_and_dashboards_with_progress(backup, cancelled, || {})
    }

    pub(crate) fn reconstruct_workspaces_and_dashboards_with_progress(
        &mut self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
        mut progress: impl FnMut(),
    ) -> Result<(), String> {
        check_cancelled(cancelled)?;
        if !self.core_completed
            || self.core_manifest_digest != Some(backup_manifest_digest(backup)?)
        {
            return Err(
                "Core records must be reconstructed from the same validated backup first.".into(),
            );
        }
        if self.workspace_dashboard_completed {
            return Err("Workspaces and dashboards have already been reconstructed.".into());
        }
        let mut db = self.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let occupied: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM workspaces) OR EXISTS(SELECT 1 FROM app_preferences WHERE key='dashboard.global' OR key LIKE 'dashboard.space.%')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if occupied {
            return Err("Staged database already contains workspaces or dashboards.".into());
        }
        let mut resources: HashMap<String, (HashSet<String>, HashSet<String>)> = HashMap::new();
        {
            let mut query = tx.prepare("SELECT sd.space_id,d.id,d.kind FROM space_documents sd JOIN documents d ON d.id=sd.document_id").map_err(|e| e.to_string())?;
            let mut rows = query.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                check_cancelled(cancelled)?;
                let space: String = row.get(0).map_err(|e| e.to_string())?;
                let id: String = row.get(1).map_err(|e| e.to_string())?;
                let kind: String = row.get(2).map_err(|e| e.to_string())?;
                let groups = resources.entry(space).or_default();
                match kind.as_str() {
                    "note" => {
                        groups.0.insert(id);
                    }
                    "document" => {
                        groups.1.insert(id);
                    }
                    _ => return Err("Unsupported staged resource kind.".into()),
                }
            }
        }
        let empty = (HashSet::new(), HashSet::new());
        let workspaces = backup.records()["records/workspaces.json"]["items"]
            .as_array()
            .ok_or("Missing validated workspaces.")?;
        for workspace in workspaces {
            check_cancelled(cancelled)?;
            let space = text_field(workspace, "spaceId")?;
            let layout = workspace
                .get("layout")
                .ok_or("Workspace layout is missing.")?;
            let (notes, documents) = resources.get(space).unwrap_or(&empty);
            crate::space_import::validate_workspace_references(layout, notes, documents)?;
            tx.execute("INSERT INTO workspaces(id,space_id,name,version,state_json,created_at,updated_at,last_opened_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)", params![text_field(workspace,"id")?,space,text_field(workspace,"name")?,int_field(workspace,"layoutVersion")?,layout.to_string(),int_field(workspace,"createdAt")?,int_field(workspace,"updatedAt")?,int_field(workspace,"lastOpenedAt")?]).map_err(|e| e.to_string())?;
            progress();
        }
        if let Some(favorites) = backup.records().get("records/favorites.json").and_then(|record| record["items"].as_array()) {
            for favorite in favorites.iter().filter(|item| item["resourceKind"] == "workspace") {
                check_cancelled(cancelled)?;
                tx.execute("INSERT INTO favorites(resource_kind,resource_id,created_at) VALUES(?1,?2,?3)", params!["workspace",text_field(favorite,"resourceId")?,int_field(favorite,"createdAt")?]).map_err(|e| e.to_string())?;
                progress();
            }
        }
        // ValidatedBackup has already checked widget declarations, scoping, and
        // unresolved references against the complete archive, including future
        // planning records. Preserve that validated JSON without normalizing it.
        let dashboards = backup.records()["records/dashboards.json"]["items"]
            .as_array()
            .ok_or("Missing validated dashboards.")?;
        for dashboard in dashboards {
            check_cancelled(cancelled)?;
            let key = match dashboard.get("spaceId") {
                None | Some(Value::Null) => "dashboard.global".to_owned(),
                Some(Value::String(space)) => {
                    let exists: bool = tx
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1)",
                            [space],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if !exists {
                        return Err("Dashboard Space is missing from staged database.".into());
                    }
                    format!("dashboard.space.{space}")
                }
                _ => return Err("Dashboard Space is invalid.".into()),
            };
            let layout = dashboard
                .get("layout")
                .ok_or("Dashboard layout is missing.")?;
            // Version 1 dashboard records do not carry preference timestamps.
            tx.execute(
                "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,0)",
                params![key, layout.to_string()],
            )
            .map_err(|e| e.to_string())?;
            progress();
        }
        check_cancelled(cancelled)?;
        if tx
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| e.to_string())?
            .query([])
            .map_err(|e| e.to_string())?
            .next()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("Reconstructed workspaces violate foreign keys.".into());
        }
        check_cancelled(cancelled)?;
        tx.commit().map_err(|e| e.to_string())?;
        self.workspace_dashboard_completed = true;
        Ok(())
    }
    pub(crate) fn reconstruct_planning_activity_preferences(
        &mut self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
    ) -> Result<(), String> {
        self.reconstruct_planning_activity_preferences_with_progress(backup, cancelled, || {})
    }

    pub(crate) fn reconstruct_planning_activity_preferences_with_progress(
        &mut self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
        mut progress: impl FnMut(),
    ) -> Result<(), String> {
        check_cancelled(cancelled)?;
        if !self.core_completed
            || !self.workspace_dashboard_completed
            || self.core_manifest_digest != Some(backup_manifest_digest(backup)?)
        {
            return Err("Core records and workspaces must be reconstructed from the same validated backup first.".into());
        }
        if self.planning_activity_preferences_completed {
            return Err(
                "Planning, activity and preferences have already been reconstructed.".into(),
            );
        }
        let mut db = self.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let occupied: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM tasks) OR EXISTS(SELECT 1 FROM calendar_events) OR EXISTS(SELECT 1 FROM study_goals) OR EXISTS(SELECT 1 FROM study_sessions) OR EXISTS(SELECT 1 FROM study_session_segments) OR EXISTS(SELECT 1 FROM space_workspace_preferences) OR EXISTS(SELECT 1 FROM app_preferences WHERE key != 'dashboard.global' AND key NOT LIKE 'dashboard.space.%')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if occupied {
            return Err(
                "Staged database already contains planning, activity or preference records.".into(),
            );
        }
        let items = |path: &str| {
            backup
                .records()
                .get(path)
                .and_then(|v| v["items"].as_array())
                .ok_or_else(|| format!("Missing validated records: {path}"))
        };
        for task in items("records/tasks.json")? {
            check_cancelled(cancelled)?;
            tx.execute("INSERT INTO tasks(id,space_id,title,description,status,priority,due_date,scheduled_start,scheduled_end,created_at,updated_at,completed_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![text_field(task,"id")?,optional_text(task,"spaceId")?,text_field(task,"title")?,text_field(task,"description")?,text_field(task,"status")?,text_field(task,"priority")?,optional_text(task,"dueDate")?,optional_int(task,"scheduledStart")?,optional_int(task,"scheduledEnd")?,int_field(task,"createdAt")?,int_field(task,"updatedAt")?,optional_int(task,"completedAt")?]).map_err(|e| e.to_string())?;
            progress();
        }
        for event in items("records/calendar-events.json")? {
            check_cancelled(cancelled)?;
            tx.execute("INSERT INTO calendar_events(id,space_id,title,description,start_at,end_at,all_day,created_at,updated_at,recurrence_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![text_field(event,"id")?,optional_text(event,"spaceId")?,text_field(event,"title")?,text_field(event,"description")?,int_field(event,"startAt")?,int_field(event,"endAt")?,bool_field(event,"allDay")?,int_field(event,"createdAt")?,int_field(event,"updatedAt")?,event.get("recurrence").filter(|value| !value.is_null()).map(Value::to_string)]).map_err(|e| e.to_string())?;
            progress();
        }
        if let Some(reminders) = backup.records().get("records/reminders.json").and_then(|record| record["items"].as_array()) {
            for reminder in reminders {
                check_cancelled(cancelled)?;
                tx.execute("INSERT OR IGNORE INTO reminders(id,item_kind,item_id,trigger_at,offset_seconds,delivery_state,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![text_field(reminder,"id")?,text_field(reminder,"itemKind")?,text_field(reminder,"itemId")?,int_field(reminder,"triggerAt")?,optional_int(reminder,"offsetSeconds")?,text_field(reminder,"deliveryState")?,int_field(reminder,"createdAt")?,int_field(reminder,"updatedAt")?]).map_err(|e|e.to_string())?;
            }
        }
        for goal in items("records/study-goals.json")? {
            check_cancelled(cancelled)?;
            tx.execute("INSERT INTO study_goals(id,name,space_id,period,target_duration,enabled,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![text_field(goal,"id")?,text_field(goal,"name")?,optional_text(goal,"spaceId")?,text_field(goal,"period")?,int_field(goal,"targetDuration")?,bool_field(goal,"enabled")?,int_field(goal,"createdAt")?,int_field(goal,"updatedAt")?]).map_err(|e| e.to_string())?;
            progress();
        }
        let segments = items("records/activity/segments.json")?;
        let mut open_checkpoints: HashMap<&str, i64> = HashMap::new();
        for segment in segments {
            check_cancelled(cancelled)?;
            if optional_int(segment, "endedAt")?.is_none() {
                let id = text_field(segment, "sessionId")?;
                let checkpoint = int_field(segment, "lastCheckpointAt")?;
                open_checkpoints
                    .entry(id)
                    .and_modify(|v| *v = (*v).max(checkpoint))
                    .or_insert(checkpoint);
            }
        }
        for session in items("records/activity/sessions.json")? {
            check_cancelled(cancelled)?;
            let id = text_field(session, "id")?;
            let start = int_field(session, "startedAt")?;
            let end = optional_int(session, "endedAt")?;
            if end.is_some() && open_checkpoints.contains_key(id) {
                return Err("Closed session contains an open activity segment.".into());
            }
            // Snapshot recovery closes interrupted sessions at persisted checkpoints;
            // durations and updatedAt are never recalculated or advanced to now.
            let end = end.unwrap_or_else(|| {
                start
                    .max(int_field(session, "updatedAt").unwrap_or(start))
                    .max(open_checkpoints.get(id).copied().unwrap_or(start))
            });
            let metadata = session.get("metadata").ok_or("Session metadata missing.")?;
            tx.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,workspace_id,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at,metadata_json,legacy_source) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",params![id,optional_text(session,"spaceId")?,optional_text(session,"spaceNameSnapshot")?,optional_text(session,"workspaceId")?,start,end,int_field(session,"activeDuration")?,int_field(session,"pausedDuration")?,text_field(session,"source")?,int_field(session,"createdAt")?,int_field(session,"updatedAt")?,metadata.to_string(),optional_text(session,"legacySource")?]).map_err(|e| e.to_string())?;
            progress();
        }
        for segment in segments {
            check_cancelled(cancelled)?;
            let checkpoint = int_field(segment, "lastCheckpointAt")?;
            let end = optional_int(segment, "endedAt")?.unwrap_or(checkpoint);
            tx.execute("INSERT INTO study_session_segments(id,session_id,started_at,ended_at,last_checkpoint_at) VALUES(?1,?2,?3,?4,?5)",params![text_field(segment,"id")?,text_field(segment,"sessionId")?,int_field(segment,"startedAt")?,end,checkpoint]).map_err(|e| e.to_string())?;
            progress();
        }
        restore_preferences(&tx, backup, cancelled, &mut progress)?;
        check_cancelled(cancelled)?;
        let bad: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM study_sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.space_id IS NULL OR w.space_id != s.space_id) OR EXISTS(SELECT 1 FROM study_session_segments g JOIN study_sessions s ON s.id=g.session_id WHERE g.started_at < s.started_at OR g.ended_at > s.ended_at) OR EXISTS(SELECT 1 FROM space_workspace_preferences p JOIN workspaces w ON w.id=p.last_opened_workspace_id WHERE p.space_id != w.space_id)", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if bad {
            return Err(
                "Study activity or last workspace has invalid Space ownership or timing.".into(),
            );
        }
        if tx
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| e.to_string())?
            .query([])
            .map_err(|e| e.to_string())?
            .next()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("Reconstructed records violate foreign keys.".into());
        }
        validate_staged_dashboards(&tx, backup, cancelled)?;
        check_cancelled(cancelled)?;
        tx.commit().map_err(|e| e.to_string())?;
        self.planning_activity_preferences_completed = true;
        Ok(())
    }
    pub(crate) fn directory(&self) -> &Path {
        &self.directory
    }

    /// Compare only database records; no archived or extracted payload is read.
    pub(crate) fn compare_portable_records(
        &self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
    ) -> Result<crate::backup_equivalence::EquivalenceReport, String> {
        check_cancelled(cancelled)?;
        if !self.core_completed
            || !self.workspace_dashboard_completed
            || !self.planning_activity_preferences_completed
            || self.core_manifest_digest != Some(backup_manifest_digest(backup)?)
        {
            return Err("All reconstruction stages must use the same validated backup.".into());
        }
        let mut db = self.connection()?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        crate::backup_equivalence::compare(&tx, backup, cancelled)
    }

    /// Validate the database relationships after all reconstruction stages.
    /// This alone does not establish equality with the source archive.
    pub(crate) fn verify_staged_integrity(
        &self,
        backup: &ValidatedBackup,
        cancelled: &AtomicBool,
    ) -> Result<(), String> {
        check_cancelled(cancelled)?;
        if !self.core_completed
            || !self.workspace_dashboard_completed
            || !self.planning_activity_preferences_completed
            || self.core_manifest_digest != Some(backup_manifest_digest(backup)?)
        {
            return Err("All reconstruction stages must use the same validated backup.".into());
        }
        let mut db = self.connection()?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let integrity: String = tx
            .pragma_query_value(None, "integrity_check", |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if integrity != "ok" {
            return Err(format!("Staged SQLite integrity check failed: {integrity}"));
        }
        let version: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(version),0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if version != CURRENT_SCHEMA_VERSION {
            return Err("Staged database schema version is incorrect.".into());
        }
        if tx
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| e.to_string())?
            .query([])
            .map_err(|e| e.to_string())?
            .next()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("Staged database has foreign-key violations.".into());
        }
        let bad: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM space_collections c JOIN space_collections p ON c.parent_id=p.id WHERE c.space_id != p.space_id) OR EXISTS(SELECT 1 FROM space_documents sd JOIN space_collections c ON c.id=sd.collection_id WHERE sd.space_id != c.space_id) OR EXISTS(SELECT 1 FROM study_sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.space_id IS NULL OR w.space_id != s.space_id) OR EXISTS(SELECT 1 FROM study_session_segments g JOIN study_sessions s ON s.id=g.session_id WHERE g.started_at < s.started_at OR g.ended_at IS NULL OR s.ended_at IS NULL OR g.ended_at > s.ended_at) OR EXISTS(SELECT 1 FROM space_workspace_preferences p JOIN workspaces w ON w.id=p.last_opened_workspace_id WHERE p.space_id != w.space_id) OR EXISTS(SELECT 1 FROM app_preferences p LEFT JOIN spaces s ON s.id=p.value WHERE p.key='active_space_id' AND (s.id IS NULL OR s.archived!=0))", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if bad {
            return Err("Staged database contains invalid ownership, activity, or active Space relationships.".into());
        }
        validate_collection_cycles(&tx, cancelled)?;
        let mut resources: HashMap<String, (HashSet<String>, HashSet<String>)> = HashMap::new();
        {
            let mut query = tx.prepare("SELECT sd.space_id,d.id,d.kind FROM space_documents sd JOIN documents d ON d.id=sd.document_id").map_err(|e| e.to_string())?;
            let mut rows = query.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                check_cancelled(cancelled)?;
                let space: String = row.get(0).map_err(|e| e.to_string())?;
                let id: String = row.get(1).map_err(|e| e.to_string())?;
                let kind: String = row.get(2).map_err(|e| e.to_string())?;
                let group = resources.entry(space).or_default();
                match kind.as_str() {
                    "note" => {
                        group.0.insert(id);
                    }
                    "document" => {
                        group.1.insert(id);
                    }
                    _ => return Err("Staged resource kind is invalid.".into()),
                }
            }
        }
        let empty = (HashSet::new(), HashSet::new());
        let mut query = tx
            .prepare("SELECT id,space_id,state_json FROM workspaces")
            .map_err(|e| e.to_string())?;
        let mut rows = query.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            check_cancelled(cancelled)?;
            let id: String = row.get(0).map_err(|e| e.to_string())?;
            let space: String = row.get(1).map_err(|e| e.to_string())?;
            let raw: String = row.get(2).map_err(|e| e.to_string())?;
            let layout: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Workspace {id} has invalid JSON: {e}"))?;
            crate::backup_inspection::validate_workspace_layout(&layout)
                .map_err(|e| format!("Workspace {id}: {e}"))?;
            let (notes, documents) = resources.get(&space).unwrap_or(&empty);
            crate::space_import::validate_workspace_references(&layout, notes, documents)
                .map_err(|e| format!("Workspace {id}: {e}"))?;
        }
        drop(rows);
        drop(query);
        validate_staged_dashboards(&tx, backup, cancelled)?;
        check_cancelled(cancelled)?;
        Ok(())
    }

    /// Close all connections obtained from this object before cleanup.
    pub(crate) fn cleanup(mut self) -> Result<(), String> {
        self.cleanup_inner()
    }
    fn cleanup_inner(&mut self) -> Result<(), String> {
        if self.cleaned {
            return Ok(());
        }
        if !remove_verified_staging(
            &self.directory,
            &self.library,
            self.identity.0,
            self.identity.1,
        )? {
            return Err("Staging ownership could not be verified; recovery is required.".into());
        }
        self.control.remove_snapshot_record(&self.id)?;
        self.cleaned = true;
        Ok(())
    }
}
impl Drop for StagedDatabase<'_> {
    fn drop(&mut self) {
        let _ = self.cleanup_inner();
    }
}

fn text_field<'a>(record: &'a Value, key: &str) -> Result<&'a str, String> {
    record
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Record has invalid {key}."))
}
fn int_field(record: &Value, key: &str) -> Result<i64, String> {
    record
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("Record has invalid {key}."))
}

fn optional_text<'a>(record: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match record.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(v)) => Ok(Some(v)),
        _ => Err(format!("Record has invalid {key}.")),
    }
}
fn optional_int(record: &Value, key: &str) -> Result<Option<i64>, String> {
    match record.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .map(Some)
            .ok_or_else(|| format!("Record has invalid {key}.")),
    }
}
fn bool_field(record: &Value, key: &str) -> Result<bool, String> {
    record
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| format!("Record has invalid {key}."))
}

fn restore_preferences(
    tx: &rusqlite::Transaction<'_>,
    backup: &ValidatedBackup,
    cancelled: &AtomicBool,
    progress: &mut impl FnMut(),
) -> Result<(), String> {
    let values = backup.records()["settings/preferences.json"]["values"]
        .as_object()
        .ok_or("Portable preferences missing.")?;
    let insert = |key: &str, value: &str| {
        tx.execute(
            "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,0)",
            params![key, value],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    };
    if let Some(active) = values.get("activeSpaceId") {
        if let Some(id) = active.as_str() {
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1 AND archived=0)",
                    [id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                return Err("Active Space is missing or archived.".into());
            }
            insert("active_space_id", id)?;
            progress();
        } else if !active.is_null() {
            return Err("Active Space preference is invalid.".into());
        }
    }
    for (field, key) in [
        ("appearance", "appearance.global"),
        ("activityTracking", "activity-tracking.global"),
        ("tasksGlobal", "view.tasks.global"),
        ("calendarGlobal", "view.calendar.global"),
        ("sidebar", "sidebar.global"),
    ] {
        check_cancelled(cancelled)?;
        if let Some(value) = values.get(field) {
            insert(key, &value.to_string())?;
            progress();
        }
    }
    if let Some(value) = values.get("spaceFolders") {
        crate::persistence::validate_space_folder_preferences(value)?;
        insert("sidebar.space-folders", &value.to_string())?;
        progress();
    }
    if let Some(value) = values.get("shortcutOverrides") {
        crate::persistence::validate_shortcut_preferences(value)?;
        insert("shortcuts.global", &value.to_string())?;
        progress();
    }
    if let Some(value) = values.get("notifications") {
        crate::persistence::validate_notification_preferences(value)?;
        insert("notifications.global", &value.to_string())?;
        progress();
    }
    if let Some(value) = values.get("libraryView") { crate::persistence::validate_library_view_preferences(value)?; insert("view.library.global", &value.to_string())?; progress(); }
    for (field, prefix) in [
        ("tasksBySpace", "view.tasks.space."),
        ("calendarBySpace", "view.calendar.space."),
    ] {
        if let Some(value) = values.get(field) {
            for (space, preference) in value
                .as_object()
                .ok_or("Scoped preferences must be an object.")?
            {
                check_cancelled(cancelled)?;
                let exists: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1)",
                        [space],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !exists {
                    return Err("Scoped preference Space is missing.".into());
                }
                insert(&format!("{prefix}{space}"), &preference.to_string())?;
                progress();
            }
        }
    }
    let snippets = backup.records()["settings/snippets.json"]["items"]
        .as_array()
        .ok_or("CSS snippet preferences missing.")?;
    insert(
        "appearance.css-snippets",
        &json!({"version":1,"items":snippets}).to_string(),
    )?;
    progress();
    if let Some(value) = values.get("lastWorkspaceBySpace") {
        for (space, workspace) in value.as_object().ok_or("Last workspace map is invalid.")? {
            check_cancelled(cancelled)?;
            let workspace = workspace.as_str().ok_or("Last workspace ID is invalid.")?;
            let matches: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1 AND space_id=?2)",
                    params![workspace, space],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !matches {
                return Err("Last workspace does not belong to its Space.".into());
            }
            tx.execute("INSERT INTO space_workspace_preferences(space_id,last_opened_workspace_id) VALUES(?1,?2)",params![space,workspace]).map_err(|e| e.to_string())?;
            progress();
        }
    }
    Ok(())
}

fn validate_staged_dashboards(
    tx: &rusqlite::Transaction<'_>,
    backup: &ValidatedBackup,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let mut records = crate::backup_records::BackupRecords::new();
    for (path, sql) in [
        (
            "records/spaces.json",
            "SELECT json_object('id',id) FROM spaces",
        ),
        (
            "records/notes.json",
            "SELECT json_object('id',id) FROM documents WHERE kind='note'",
        ),
        (
            "records/documents.json",
            "SELECT json_object('id',id) FROM documents WHERE kind='document'",
        ),
        (
            "records/space-documents.json",
            "SELECT json_object('spaceId',space_id,'documentId',document_id) FROM space_documents",
        ),
        (
            "records/tasks.json",
            "SELECT json_object('id',id,'spaceId',space_id) FROM tasks",
        ),
        (
            "records/calendar-events.json",
            "SELECT json_object('id',id,'spaceId',space_id) FROM calendar_events",
        ),
        (
            "records/study-goals.json",
            "SELECT json_object('id',id,'spaceId',space_id) FROM study_goals",
        ),
    ] {
        let mut stmt = tx.prepare(sql).map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            check_cancelled(cancelled)?;
            let raw: String = row.get(0).map_err(|e| e.to_string())?;
            items.push(serde_json::from_str::<Value>(&raw).map_err(|e| e.to_string())?);
        }
        records.insert(path.into(), json!({"schemaVersion":1,"items":items}));
    }
    let dashboards = backup.records()["records/dashboards.json"]["items"]
        .as_array()
        .ok_or("Dashboard records missing.")?;
    let count:i64=tx.query_row("SELECT count(*) FROM app_preferences WHERE key='dashboard.global' OR key LIKE 'dashboard.space.%'",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if count != dashboards.len() as i64 {
        return Err("Staged dashboard count does not match backup.".into());
    }
    for item in dashboards {
        check_cancelled(cancelled)?;
        let key = optional_text(item, "spaceId")?
            .map(|id| format!("dashboard.space.{id}"))
            .unwrap_or("dashboard.global".into());
        let raw: String = tx
            .query_row(
                "SELECT value FROM app_preferences WHERE key=?1",
                [key],
                |r| r.get(0),
            )
            .map_err(|e| format!("Staged dashboard missing: {e}"))?;
        let layout: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        if layout != item["layout"] {
            return Err("Staged dashboard differs from the validated backup.".into());
        }
    }
    records.insert(
        "records/dashboards.json".into(),
        json!({"schemaVersion":1,"items":dashboards}),
    );
    crate::backup_inspection::validate_dashboards(&records)
}

fn validate_collection_cycles(
    tx: &rusqlite::Transaction<'_>,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    use std::collections::{HashMap, HashSet};
    let mut statement = tx
        .prepare("SELECT id,parent_id FROM space_collections")
        .map_err(|e| e.to_string())?;
    let mut rows = statement.query([]).map_err(|e| e.to_string())?;
    let mut parents: HashMap<String, Option<String>> = HashMap::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        check_cancelled(cancelled)?;
        parents.insert(
            row.get(0).map_err(|e| e.to_string())?,
            row.get(1).map_err(|e| e.to_string())?,
        );
    }
    let mut finished = HashSet::new();
    for id in parents.keys() {
        let mut path = HashSet::new();
        let mut cursor = Some(id.as_str());
        while let Some(current) = cursor {
            check_cancelled(cancelled)?;
            if finished.contains(current) {
                break;
            }
            if !path.insert(current) {
                return Err("Collection hierarchy contains a cycle.".into());
            }
            cursor = parents
                .get(current)
                .ok_or("Collection parent is missing.")?
                .as_deref();
        }
        finished.extend(path);
    }
    Ok(())
}

#[cfg(unix)]
fn staged_database_identity(path: &Path) -> Result<(u64, u64), String> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !m.file_type().is_file()
        || m.uid() != unsafe { libc::geteuid() }
        || m.mode() & 0o077 != 0
        || m.nlink() != 1
    {
        return Err("Staged database ownership cannot be verified.".into());
    }
    Ok((m.dev(), m.ino()))
}
#[cfg(not(unix))]
fn staged_database_identity(_path: &Path) -> Result<(u64, u64), String> {
    Err("Private database staging is unavailable on this platform.".into())
}

#[cfg(unix)]
fn verify_stage_identity(
    path: &Path,
    directory: (u64, u64),
    database: (u64, u64),
) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !m.file_type().is_dir()
        || m.uid() != unsafe { libc::geteuid() }
        || m.mode() & 0o077 != 0
        || (m.dev(), m.ino()) != directory
        || staged_database_identity(&path.join("vellum.sqlite3"))? != database
    {
        return Err("Staging ownership cannot be verified.".into());
    }
    Ok(())
}
#[cfg(not(unix))]
fn verify_stage_identity(
    _path: &Path,
    _directory: (u64, u64),
    _database: (u64, u64),
) -> Result<(), String> {
    Err("Private database staging is unavailable on this platform.".into())
}

fn insert_resource(
    tx: &rusqlite::Transaction<'_>,
    backup: &ValidatedBackup,
    record: &Value,
    kind: &str,
) -> Result<(), String> {
    let id = text_field(record, "id")?;
    // The validator checks UUIDs; this also makes generated paths independent of archive text.
    uuid::Uuid::parse_str(id).map_err(|_| "Invalid resource UUID.")?;
    let payload = record.get("resourcePath").and_then(Value::as_str);
    let descriptor = payload
        .map(|path| {
            backup
                .payloads()
                .get(path)
                .ok_or("Resource payload is missing.")
        })
        .transpose()?;
    let declared_hash = record.get("sha256").and_then(Value::as_str);
    if record
        .get("sha256")
        .is_some_and(|v| !v.is_null() && !v.is_string())
    {
        return Err("Invalid resource hash.".into());
    }
    if let Some(hash) = declared_hash {
        if hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("Invalid resource hash.".into());
        }
        if descriptor.is_some_and(|(_, digest)| digest != hash) {
            return Err("Resource hash does not match the validated payload.".into());
        }
    }
    let hash = declared_hash.or_else(|| descriptor.map(|(_, digest)| digest.as_str()));
    let availability = record
        .get("availability")
        .and_then(Value::as_str)
        .unwrap_or(if payload.is_some() {
            "included"
        } else {
            "source-missing"
        });
    if payload.is_some() && availability != "included" {
        return Err("Resource availability conflicts with its payload.".into());
    }
    if payload.is_none() && availability == "included" {
        return Err("Included resource has no payload.".into());
    }
    let source_mode = if kind == "note" {
        "managed"
    } else {
        text_field(record, "storageMode")?
    };
    let mode = if payload.is_some() {
        "managed"
    } else {
        source_mode
    };
    let relative = match (kind, payload, hash) {
        ("note", Some(_), _) => Some(format!("{id}.md")),
        ("document", Some(_), Some(digest)) => Some(format!("sha256/{digest}.bin")),
        (_, Some(_), _) => return Err("Resource payload has no digest.".into()),
        _ => None,
    };
    let metadata = if kind == "note" {
        json!({"availability": availability})
    } else {
        let mut metadata = serde_json::Map::new();
        if record
            .get("originalFilename")
            .is_some_and(|v| !v.is_string())
            || ["fileType", "mediaType"].into_iter().any(|key| {
                record
                    .get(key)
                    .is_some_and(|v| !v.is_null() && !v.is_string())
            })
            || record
                .get("size")
                .is_some_and(|v| !v.is_null() && v.as_u64().is_none())
            || record
                .get("reference")
                .is_some_and(|v| !v.is_null() && !v.is_object())
        {
            return Err("Invalid document metadata.".into());
        }
        for key in [
            "originalFilename",
            "fileType",
            "mediaType",
            "size",
            "reference",
            "importResolution",
        ] {
            if let Some(value) = record.get(key) {
                metadata.insert(key.into(), value.clone());
            }
        }
        metadata
            .entry("originalFilename")
            .or_insert(json!("document.bin"));
        metadata.entry("fileType").or_insert(json!("bin"));
        metadata
            .entry("size")
            .or_insert(json!(descriptor.map(|(size, _)| *size).unwrap_or(0)));
        metadata.insert("availability".into(), json!(availability));
        if mode == "referenced" {
            metadata
                .entry("importResolution")
                .or_insert(json!("unresolved"));
            metadata.insert("restoreResolution".into(), json!("unresolved"));
        }
        Value::Object(metadata)
    };
    tx.execute("INSERT INTO documents(id,kind,title,relative_path,external_path,metadata_json,created_at,updated_at,storage_mode,content_hash,source_metadata_json) VALUES(?1,?2,?3,?4,NULL,?5,?6,?7,?8,?9,'{}')",params![id,kind,text_field(record,"title")?,relative,metadata.to_string(),int_field(record,"createdAt")?,int_field(record,"updatedAt")?,mode,hash]).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(unix)]
fn create_database_file(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map(|_| ())
}
#[cfg(not(unix))]
fn create_database_file(_path: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Private database staging is unavailable on this platform.",
    ))
}

fn verify_empty_database(repository: &Repository) -> Result<(), String> {
    let db = repository.connection()?;
    let version: i64 = db
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let fk: i64 = db
        .pragma_query_value(None, "foreign_keys", |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let integrity: String = db
        .pragma_query_value(None, "integrity_check", |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if version != CURRENT_SCHEMA_VERSION || fk != 1 || integrity != "ok" {
        return Err("Staged database failed schema or integrity verification.".into());
    }
    let mut tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'").map_err(|e| e.to_string())?;
    let names = tables
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for name in names {
        let sql = format!(
            "SELECT EXISTS(SELECT 1 FROM \"{}\")",
            name.replace('"', "\"\"")
        );
        let exists: bool = db
            .query_row(&sql, [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if exists {
            return Err(format!(
                "Staged database unexpectedly contains records in '{name}'."
            ));
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{cell::RefCell, fs};

    fn fixture() -> (PathBuf, LibraryRoot, LibraryControl) {
        let parent =
            std::env::temp_dir().join(format!("vellum-restore-test-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        repo.create_space("Keep".into()).unwrap();
        drop(repo);
        let control = LibraryControl::open(root.clone()).unwrap();
        (parent, root, control)
    }

    fn validated_fixture(parent: &Path, root: &LibraryRoot) -> (PathBuf, ValidatedBackup) {
        let plan = crate::backup_manifest::build_manifest(
            &root.database(),
            root.path(),
            &[],
            &[],
            &HashMap::new(),
            &[],
            "2026-01-01T12:00:00Z",
            false,
        )
        .unwrap();
        let archive = parent.join("coordinator.velbackup");
        let cancel = AtomicBool::new(false);
        crate::backup_export::export_backup(&plan, root.path(), &archive, &cancel, |_| {}).unwrap();
        let backup =
            crate::backup_inspection::load_validated_backup(&archive, &cancel, |_| {}).unwrap();
        (archive, backup)
    }

    #[test]
    fn coordinator_cleans_up_after_intermediate_database_failure() {
        let (parent, root, control) = fixture();
        let (archive, backup) = validated_fixture(&parent, &root);
        let active_before = fs::read(root.database()).unwrap();
        let archive_before = fs::read(&archive).unwrap();
        let stage_path = RefCell::new(None);
        let cancel = AtomicBool::new(false);
        let result = reconstruct_staged_database_with_hook(
            &control,
            &backup,
            &cancel,
            |checkpoint, stage| {
                if checkpoint == ReconstructionCheckpoint::Initialized {
                    *stage_path.borrow_mut() = Some(stage.directory().to_path_buf());
                }
                if checkpoint == ReconstructionCheckpoint::WorkspacesAndDashboards {
                    stage.connection()?.execute_batch("CREATE TRIGGER fail_preferences BEFORE INSERT ON app_preferences BEGIN SELECT RAISE(ABORT,'injected preference failure'); END;").map_err(|e| e.to_string())?;
                }
                Ok(())
            },
        );
        assert!(
            result
                .err()
                .unwrap()
                .contains("injected preference failure")
        );
        assert!(!stage_path.borrow().as_ref().unwrap().exists());
        assert_eq!(fs::read(root.database()).unwrap(), active_before);
        assert_eq!(fs::read(archive).unwrap(), archive_before);
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn coordinator_rejects_equivalence_difference_and_cleans_up() {
        let (parent, root, control) = fixture();
        let (archive, backup) = validated_fixture(&parent, &root);
        let original = fs::read(&archive).unwrap();
        let stage_path = RefCell::new(None);
        let result = reconstruct_staged_database_with_hook(
            &control,
            &backup,
            &AtomicBool::new(false),
            |checkpoint, stage| {
                if checkpoint == ReconstructionCheckpoint::Initialized {
                    *stage_path.borrow_mut() = Some(stage.directory().to_path_buf());
                }
                if checkpoint == ReconstructionCheckpoint::Integrity {
                    stage.connection()?.execute("UPDATE app_preferences SET value=?1 WHERE key='appearance.css-snippets'", [json!({"version":1,"items":[{"id":"unexpected.css","enabled":true,"order":0}]}).to_string()]).map_err(|e| e.to_string())?;
                }
                Ok(())
            },
        );
        let error = result.err().unwrap();
        assert!(
            error.contains("Portable-record equivalence failed"),
            "{error}"
        );
        assert!(error.contains("appearance.css-snippets"), "{error}");
        assert!(!stage_path.borrow().as_ref().unwrap().exists());
        assert_eq!(fs::read(archive).unwrap(), original);
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn coordinator_cancels_and_cleans_up_at_every_stage_boundary() {
        let (parent, root, control) = fixture();
        let (archive, backup) = validated_fixture(&parent, &root);
        let active_before = fs::read(root.database()).unwrap();
        let archive_before = fs::read(&archive).unwrap();
        for boundary in [
            ReconstructionCheckpoint::Initialized,
            ReconstructionCheckpoint::Core,
            ReconstructionCheckpoint::WorkspacesAndDashboards,
            ReconstructionCheckpoint::PlanningActivityAndPreferences,
            ReconstructionCheckpoint::Integrity,
        ] {
            let stage_path = RefCell::new(None);
            let cancel = AtomicBool::new(false);
            let result = reconstruct_staged_database_with_hook(
                &control,
                &backup,
                &cancel,
                |checkpoint, stage| {
                    if checkpoint == ReconstructionCheckpoint::Initialized {
                        *stage_path.borrow_mut() = Some(stage.directory().to_path_buf());
                    }
                    if checkpoint == boundary {
                        cancel.store(true, Ordering::Release);
                    }
                    Ok(())
                },
            );
            assert!(result.err().unwrap().contains("cancelled"), "{boundary:?}");
            assert!(
                !stage_path.borrow().as_ref().unwrap().exists(),
                "{boundary:?}"
            );
        }
        assert_eq!(fs::read(root.database()).unwrap(), active_before);
        assert_eq!(fs::read(archive).unwrap(), archive_before);
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn creates_current_empty_database_with_enforced_foreign_keys() {
        use std::os::unix::fs::MetadataExt;
        let (parent, root, control) = fixture();
        let before = fs::read(root.database()).unwrap();
        let stage = StagedDatabase::initialize(&control, &AtomicBool::new(false)).unwrap();
        let path = stage.directory().to_path_buf();
        assert!(!path.starts_with(root.path()));
        assert_eq!(
            fs::metadata(path.join("vellum.sqlite3")).unwrap().mode() & 0o077,
            0
        );
        let db = stage.connection().unwrap();
        let version: i64 = db
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(version, CURRENT_SCHEMA_VERSION);
        assert_eq!(
            db.pragma_query_value(None, "foreign_keys", |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(db.execute("INSERT INTO space_documents(space_id,document_id,created_at) VALUES('missing','missing',1)", []).is_err());
        for table in ["spaces", "app_preferences", "workspaces", "documents"] {
            let count: i64 = db
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0, "{table}");
        }
        drop(db);
        stage.cleanup().unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read(root.database()).unwrap(), before);
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn cancellation_and_failure_clean_only_the_owned_stage() {
        let (parent, root, control) = fixture();
        let active = fs::read(root.database()).unwrap();
        let path = RefCell::new(None);
        let cancel = AtomicBool::new(false);
        let result = StagedDatabase::initialize_with_hooks(
            &control,
            &cancel,
            |dir| {
                *path.borrow_mut() = Some(dir.to_path_buf());
                cancel.store(true, Ordering::Release);
                Ok(())
            },
            |_| Ok(()),
        );
        assert!(result.err().unwrap().contains("cancelled"));
        assert!(!path.borrow().as_ref().unwrap().exists());
        let migrated_path = RefCell::new(None);
        let late_cancel = AtomicBool::new(false);
        let result = StagedDatabase::initialize_with_hooks(
            &control,
            &late_cancel,
            |_| Ok(()),
            |dir| {
                *migrated_path.borrow_mut() = Some(dir.to_path_buf());
                assert!(dir.join("vellum.sqlite3").exists());
                late_cancel.store(true, Ordering::Release);
                Ok(())
            },
        );
        assert!(result.err().unwrap().contains("cancelled"));
        assert!(!migrated_path.borrow().as_ref().unwrap().exists());
        let failure_path = RefCell::new(None);
        let result = StagedDatabase::initialize_with_hooks(
            &control,
            &AtomicBool::new(false),
            |_| Ok(()),
            |dir| {
                *failure_path.borrow_mut() = Some(dir.to_path_buf());
                assert!(dir.join("vellum.sqlite3").exists());
                Err("injected failure".into())
            },
        );
        assert!(result.err().unwrap().contains("injected failure"));
        assert!(!failure_path.borrow().as_ref().unwrap().exists());
        assert_eq!(fs::read(root.database()).unwrap(), active);
        assert_eq!(control.recover_abandoned_snapshots().unwrap(), 0);
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn existing_database_is_never_replaced_or_deleted() {
        let (parent, _root, control) = fixture();
        let path = RefCell::new(None);
        let result = StagedDatabase::initialize_with_hooks(
            &control,
            &AtomicBool::new(false),
            |dir| {
                let database = dir.join("vellum.sqlite3");
                fs::write(&database, b"existing database").unwrap();
                *path.borrow_mut() = Some(database);
                Ok(())
            },
            |_| Ok(()),
        );
        assert!(
            result
                .err()
                .unwrap()
                .contains("Unexpected staging contents retained")
        );
        let database = path.into_inner().unwrap();
        assert_eq!(fs::read(&database).unwrap(), b"existing database");
        assert_eq!(control.recover_abandoned_snapshots().unwrap(), 0);
        assert_eq!(fs::read(&database).unwrap(), b"existing database");
        fs::remove_dir_all(database.parent().unwrap()).unwrap();
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn abandoned_restore_stage_is_not_treated_as_a_snapshot() {
        let (parent, root, control) = fixture();
        let directory = private_staging_parent(root.path()).unwrap();
        fs::write(directory.join("vellum.sqlite3"), b"retain").unwrap();
        let id = format!("restore-{}", uuid::Uuid::new_v4());
        control.register_snapshot(&id, &directory).unwrap();
        assert_eq!(control.recover_abandoned_snapshots().unwrap(), 0);
        assert_eq!(
            fs::read(directory.join("vellum.sqlite3")).unwrap(),
            b"retain"
        );
        control.remove_snapshot_record(&id).unwrap();
        fs::remove_dir_all(directory).unwrap();
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn absent_preferences_are_not_created() {
        let (parent, root, control) = fixture();
        let plan = crate::backup_manifest::build_manifest(
            &root.database(),
            root.path(),
            &[],
            &[],
            &HashMap::new(),
            &[],
            "2026-01-01T12:00:00Z",
            false,
        )
        .unwrap();
        let archive = parent.join("empty-preferences.velbackup");
        let cancel = AtomicBool::new(false);
        crate::backup_export::export_backup(&plan, root.path(), &archive, &cancel, |_| {}).unwrap();
        let validated =
            crate::backup_inspection::load_validated_backup(&archive, &cancel, |_| {}).unwrap();
        let mut stage = StagedDatabase::initialize(&control, &cancel).unwrap();
        stage.reconstruct_core(&validated, &cancel).unwrap();
        stage
            .reconstruct_workspaces_and_dashboards(&validated, &cancel)
            .unwrap();
        stage
            .reconstruct_planning_activity_preferences(&validated, &cancel)
            .unwrap();
        let db = stage.connection().unwrap();
        for key in [
            "appearance.global",
            "activity-tracking.global",
            "view.tasks.global",
            "view.calendar.global",
            "sidebar.global",
        ] {
            let exists: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM app_preferences WHERE key=?1)",
                    [key],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(!exists, "{key}");
        }
        drop(db);
        stage.cleanup().unwrap();
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn restores_payloads_atomically_and_retains_previous_library() {
        let (parent, root, control) = fixture();
        let gate = WriterGate::default();
        let repository = Repository::initialize(&root, gate.clone()).unwrap();
        let space = repository.create_space("Restore target".into()).unwrap();
        let note = repository
            .create_note(space.id.clone(), "Restored note".into())
            .unwrap();
        repository
            .save_note(note.id.clone(), "restored note bytes".into())
            .unwrap();
        for (path, bytes) in [
            (
                "themes/my-vellum-theme/manifest.json",
                include_bytes!("../../theme-template/manifest.json").as_slice(),
            ),
            (
                "themes/my-vellum-theme/theme.css",
                include_bytes!("../../theme-template/theme.css").as_slice(),
            ),
            (
                "themes/my-vellum-theme/assets/example-logo.svg",
                include_bytes!("../../theme-template/assets/example-logo.svg").as_slice(),
            ),
            (
                "themes/my-vellum-theme/assets/example-wallpaper.svg",
                include_bytes!("../../theme-template/assets/example-wallpaper.svg").as_slice(),
            ),
            (
                "themes/my-vellum-theme/preview.png",
                include_bytes!("../../theme-template/preview.png").as_slice(),
            ),
            (
                "snippets/portable.css",
                b".portable { color: red; }".as_slice(),
            ),
        ] {
            let target = root.path().join(path);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(target, bytes).unwrap();
        }
        repository
            .save_view_preferences(
                "appearance.global".into(),
                json!({"version":1,"activeThemeId":"my-vellum-theme","theme":"dark","material":"solid","opacity":1,"blurLevel":0}).to_string(),
            )
            .unwrap();
        repository
            .save_view_preferences(
                "appearance.css-snippets".into(),
                json!({"version":1,"items":[{"id":"portable.css","enabled":true,"order":0}]})
                    .to_string(),
            )
            .unwrap();
        let previous_database = fs::read(root.database()).unwrap();
        let capture_parent = parent.join("capture-staging");
        fs::create_dir(&capture_parent).unwrap();
        let captured = crate::snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &capture_parent,
            &AtomicBool::new(false),
        )
        .unwrap();
        let plan = crate::backup_manifest::build_manifest(
            &captured.database,
            &captured.managed_files,
            &captured.inventory,
            &[],
            &HashMap::new(),
            &[],
            "2026-12-26T00:00:00Z",
            false,
        )
        .unwrap();
        let archive = parent.join("restore-source.velbackup");
        crate::backup_export::export_backup(
            &plan,
            &captured.managed_files,
            &archive,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let archive_before = fs::read(&archive).unwrap();
        let restored =
            restore_library_backup(&control, &root, &gate, &archive, &AtomicBool::new(false))
                .unwrap();
        assert_eq!(fs::read(&archive).unwrap(), archive_before);
        assert_eq!(restored.spaces, 2);
        assert_eq!(restored.notes, 1);
        assert_eq!(restored.documents, 0);
        assert!(restored.previous_library.is_dir());
        assert_eq!(
            fs::read(restored.previous_library.join("vellum.sqlite3")).unwrap(),
            previous_database
        );
        assert_eq!(
            fs::read(root.notes().join(format!("{}.md", note.id))).unwrap(),
            b"restored note bytes"
        );
        assert_eq!(
            fs::read(
                root.themes()
                    .join("my-vellum-theme/assets/example-wallpaper.svg")
            )
            .unwrap(),
            include_bytes!("../../theme-template/assets/example-wallpaper.svg")
        );
        assert_eq!(
            fs::read(root.snippets().join("portable.css")).unwrap(),
            b".portable { color: red; }"
        );
        let reopened = Repository::initialize(&root, gate).unwrap();
        assert_eq!(reopened.list_spaces(false).unwrap().len(), 2);
        let appearance = reopened
            .view_preferences("appearance.global".into())
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&appearance).unwrap()["activeThemeId"],
            "my-vellum-theme"
        );
        let snippets = reopened
            .view_preferences("appearance.css-snippets".into())
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&snippets).unwrap()["items"][0]["id"],
            "portable.css"
        );
        drop(reopened);
        drop(control);
        fs::remove_dir_all(parent).unwrap();
    }
}
