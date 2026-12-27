//! Tauri lifecycle for backend-owned snapshot staging.
use crate::{
    backup_export, backup_foundation::WriterGate, backup_manifest, library_control::LibraryControl,
    library_root::LibraryRoot, snapshot_coordinator,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Emitter, Manager, State, WebviewWindow};

struct Lease {
    id: String,
    owner: String,
    cancelled: Arc<AtomicBool>,
    running: bool,
}
#[derive(Debug)]
struct SnapshotEntry {
    path: PathBuf,
    database: PathBuf,
    managed_files: PathBuf,
    inventory: Vec<crate::managed_snapshot::ManagedFile>,
    owner: String,
    consuming: bool,
    #[cfg(unix)]
    identity: (u64, u64),
}
struct BackupOperation {
    owner: String,
    snapshot_id: String,
    cancelled: Arc<AtomicBool>,
}
#[derive(Default)]
struct Control {
    lease: Option<Lease>,
    snapshots: HashMap<String, SnapshotEntry>,
    backups: HashMap<String, BackupOperation>,
}
#[derive(Clone, Default)]
pub(crate) struct SnapshotControls(Arc<Mutex<Control>>);
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotPreparation {
    preparation_id: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotResult {
    snapshot_id: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryBackupProgress {
    operation_id: String,
    stage: String,
    bytes_completed: u64,
    bytes_total: Option<u64>,
}

fn mark_snapshot_completed(database: &Path, id: &str) -> Result<(), String> {
    rusqlite::Connection::open(database)
        .map_err(|e| e.to_string())?
        .execute(
            "UPDATE snapshot_ownership SET state='completed' WHERE snapshot_id=?1",
            [id],
        )
        .map_err(|e| e.to_string())
        .and_then(|n| {
            if n == 1 {
                Ok(())
            } else {
                Err("Snapshot record missing.".into())
            }
        })
}
fn remove_snapshot_record(database: &Path, id: &str) -> Result<(), String> {
    rusqlite::Connection::open(database)
        .map_err(|e| e.to_string())?
        .execute("DELETE FROM snapshot_ownership WHERE snapshot_id=?1", [id])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub(crate) fn remove_verified_staging(
    path: &Path,
    library: &Path,
    dev: u64,
    ino: u64,
) -> Result<bool, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let library = std::fs::canonicalize(library).map_err(|e| e.to_string())?;
        let parent = std::fs::canonicalize(std::env::temp_dir()).map_err(|e| e.to_string())?;
        if path.parent() != Some(parent.as_path())
            || !path.file_name().and_then(|v| v.to_str()).is_some_and(|v| {
                v.strip_prefix("vellum-snapshot-")
                    .is_some_and(|x| uuid::Uuid::parse_str(x).is_ok())
            })
        {
            return Ok(false);
        }
        let meta = match std::fs::symlink_metadata(path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
            Err(e) => return Err(e.to_string()),
        };
        if !meta.file_type().is_dir()
            || meta.dev() != dev
            || meta.ino() != ino
            || meta.uid() != unsafe { libc::geteuid() }
            || meta.mode() & 0o077 != 0
        {
            return Ok(false);
        }
        let canonical = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
        if canonical.starts_with(&library) || library.starts_with(&canonical) {
            return Ok(false);
        }
        remove_directory_handle_relative(path, dev, ino)?;
        Ok(true)
    }
    #[cfg(not(unix))]
    {
        let _ = (path, library, dev, ino);
        Ok(false)
    }
}

#[cfg(unix)]
fn remove_contents(fd: std::os::fd::RawFd) -> Result<(), String> {
    use std::{
        ffi::CStr,
        os::fd::{AsRawFd, FromRawFd},
    };
    let duplicate = unsafe { libc::dup(fd) };
    if duplicate < 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let stream = unsafe { libc::fdopendir(duplicate) };
    if stream.is_null() {
        unsafe {
            libc::close(duplicate);
        }
        return Err(std::io::Error::last_os_error().to_string());
    }
    loop {
        let entry = unsafe { libc::readdir(stream) };
        if entry.is_null() {
            break;
        }
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
        let bytes = name.to_bytes();
        if bytes == b"." || bytes == b".." {
            continue;
        }
        let component = std::ffi::CString::new(bytes).map_err(|e| e.to_string())?;
        let child = unsafe {
            libc::openat(
                fd,
                component.as_ptr(),
                libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK,
            )
        };
        if child < 0 {
            unsafe {
                libc::closedir(stream);
            }
            return Err(std::io::Error::last_os_error().to_string());
        }
        let file = unsafe { std::fs::File::from_raw_fd(child) };
        let metadata = file.metadata().map_err(|e| e.to_string())?;
        if metadata.is_dir() {
            remove_contents(file.as_raw_fd())?;
            if unsafe { libc::unlinkat(fd, component.as_ptr(), libc::AT_REMOVEDIR) } != 0 {
                unsafe {
                    libc::closedir(stream);
                }
                return Err(std::io::Error::last_os_error().to_string());
            }
        } else if unsafe { libc::unlinkat(fd, component.as_ptr(), 0) } != 0 {
            unsafe {
                libc::closedir(stream);
            }
            return Err(std::io::Error::last_os_error().to_string());
        }
    }
    unsafe {
        libc::closedir(stream);
    }
    Ok(())
}

#[cfg(unix)]
fn remove_directory_handle_relative(path: &Path, dev: u64, ino: u64) -> Result<(), String> {
    use std::os::unix::fs::OpenOptionsExt;
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    let parent = path.parent().ok_or("Staging has no parent")?;
    let name = path.file_name().ok_or("Staging has no name")?;
    let dir = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(parent)
        .map_err(|e| e.to_string())?;
    let c_name = CString::new(name.as_encoded_bytes()).map_err(|e| e.to_string())?;
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            c_name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let handle = unsafe { std::fs::File::from_raw_fd(fd) };
    use std::os::unix::fs::MetadataExt;
    let identity = handle.metadata().map_err(|e| e.to_string())?;
    if identity.dev() != dev || identity.ino() != ino {
        return Err("Staging directory was replaced.".into());
    }
    remove_contents(handle.as_raw_fd())?;
    let current = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            c_name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if current < 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let current_handle = unsafe { std::fs::File::from_raw_fd(current) };
    let current_identity = current_handle.metadata().map_err(|e| e.to_string())?;
    if current_identity.dev() != dev || current_identity.ino() != ino {
        return Err("Staging directory was replaced during cleanup.".into());
    }
    if unsafe { libc::unlinkat(dir.as_raw_fd(), c_name.as_ptr(), libc::AT_REMOVEDIR) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

impl SnapshotControls {
    fn begin_backup(
        &self,
        owner: &str,
        operation_id: &str,
        snapshot_id: &str,
    ) -> Result<(ConsumedSnapshot, Arc<AtomicBool>), String> {
        let mut state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        if operation_id.is_empty() || operation_id.len() > 128 {
            return Err("Invalid backup operation ID.".into());
        }
        if state.backups.contains_key(operation_id) {
            return Err("Backup operation ID is already in use.".into());
        }
        let entry = state
            .snapshots
            .get_mut(snapshot_id)
            .ok_or("Snapshot not found.")?;
        if entry.owner != owner {
            return Err("Snapshot is owned by another window.".into());
        }
        if entry.consuming {
            return Err("Snapshot is already being consumed.".into());
        }
        entry.consuming = true;
        let consumed = ConsumedSnapshot {
            database: entry.database.clone(),
            managed_files: entry.managed_files.clone(),
            inventory: entry.inventory.clone(),
        };
        let cancelled = Arc::new(AtomicBool::new(false));
        state.backups.insert(
            operation_id.into(),
            BackupOperation {
                owner: owner.into(),
                snapshot_id: snapshot_id.into(),
                cancelled: cancelled.clone(),
            },
        );
        Ok((consumed, cancelled))
    }
    fn cancel_backup(&self, owner: &str, operation_id: &str) -> Result<bool, String> {
        let state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        let Some(operation) = state.backups.get(operation_id) else {
            return Ok(false);
        };
        if operation.owner != owner {
            return Err("Backup operation is owned by another window.".into());
        }
        operation.cancelled.store(true, Ordering::Release);
        Ok(true)
    }
    fn finish_backup(&self, owner: &str, operation_id: &str) {
        if let Ok(mut state) = self.0.lock()
            && let Some(operation) = state.backups.remove(operation_id)
        {
            if operation.owner == owner
                && let Some(snapshot) = state.snapshots.get_mut(&operation.snapshot_id)
            {
                snapshot.consuming = false;
            }
        }
    }
    fn begin(&self, owner: &str) -> Result<String, String> {
        let mut state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        if state.lease.is_some() {
            return Err("A snapshot preparation is already active.".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        state.lease = Some(Lease {
            id: id.clone(),
            owner: owner.into(),
            cancelled: Arc::new(AtomicBool::new(false)),
            running: false,
        });
        Ok(id)
    }
    fn start(&self, owner: &str, id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        let lease = state
            .lease
            .as_mut()
            .filter(|x| x.id == id && x.owner == owner)
            .ok_or("Snapshot preparation not found.")?;
        if lease.running || lease.cancelled.load(Ordering::Acquire) {
            return Err("Snapshot preparation is unavailable.".into());
        }
        lease.running = true;
        Ok(lease.cancelled.clone())
    }
    fn cancel(&self, owner: &str, id: &str, gate: &WriterGate) -> Result<bool, String> {
        let mut state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        let Some(lease) = state
            .lease
            .as_mut()
            .filter(|x| x.id == id && x.owner == owner)
        else {
            return Ok(false);
        };
        lease.cancelled.store(true, Ordering::Release);
        if !lease.running {
            state.lease = None;
        }
        drop(state);
        gate.wake();
        Ok(true)
    }
    fn dispose(&self, owner: &str, id: &str, library: &Path) -> Result<bool, String> {
        let mut state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        let Some(entry) = state.snapshots.get(id) else {
            return Ok(false);
        };
        if entry.owner != owner {
            return Err("Snapshot is owned by another window.".into());
        }
        if entry.consuming {
            return Err("Snapshot is in use.".into());
        }
        let canonical_library = std::fs::canonicalize(library).map_err(|e| e.to_string())?;
        let canonical_temp =
            std::fs::canonicalize(std::env::temp_dir()).map_err(|e| e.to_string())?;
        let metadata = std::fs::symlink_metadata(&entry.path)
            .map_err(|e| format!("Cannot inspect snapshot staging: {e}"))?;
        if !metadata.file_type().is_dir()
            || entry.path.parent() != Some(canonical_temp.as_path())
            || !entry
                .path
                .file_name()
                .and_then(|v| v.to_str())
                .is_some_and(|v| {
                    v.strip_prefix("vellum-snapshot-")
                        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
                })
        {
            return Err("Snapshot staging ownership cannot be verified.".into());
        }
        let canonical = std::fs::canonicalize(&entry.path).map_err(|e| e.to_string())?;
        if canonical != entry.path
            || canonical.starts_with(&canonical_library)
            || canonical_library.starts_with(&canonical)
        {
            return Err("Unsafe snapshot staging path.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if (metadata.dev(), metadata.ino()) != entry.identity
                || metadata.uid() != unsafe { libc::geteuid() }
                || metadata.mode() & 0o077 != 0
            {
                return Err("Snapshot staging ownership cannot be verified.".into());
            }
        }
        std::fs::remove_dir_all(&entry.path)
            .map_err(|e| format!("Cannot dispose snapshot: {e}"))?;
        state.snapshots.remove(id);
        Ok(true)
    }
    fn finish(
        &self,
        id: &str,
        staging: Option<(PathBuf, snapshot_coordinator::StagedSnapshot)>,
    ) -> Result<Option<String>, String> {
        let mut state = self.0.lock().map_err(|_| "Snapshot control unavailable")?;
        if state.lease.as_ref().is_none_or(|lease| lease.id != id) {
            return Err("Snapshot preparation not found.".into());
        }
        let lease = state
            .lease
            .take()
            .ok_or("Snapshot preparation not found.")?;
        if lease.cancelled.load(Ordering::Acquire) {
            return Ok(None);
        }
        if let Some((path, snapshot)) = staging {
            let snapshot_id = uuid::Uuid::new_v4().to_string();
            #[cfg(unix)]
            let identity = {
                use std::os::unix::fs::MetadataExt;
                let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
                if !metadata.file_type().is_dir() {
                    return Err("Snapshot staging is not a directory.".into());
                }
                (metadata.dev(), metadata.ino())
            };
            state.snapshots.insert(
                snapshot_id.clone(),
                SnapshotEntry {
                    path,
                    database: snapshot.database,
                    managed_files: snapshot.managed_files,
                    inventory: snapshot.inventory,
                    owner: lease.owner,
                    consuming: false,
                    #[cfg(unix)]
                    identity,
                },
            );
            Ok(Some(snapshot_id))
        } else {
            Ok(None)
        }
    }
}

struct ExecutionGuard {
    controls: SnapshotControls,
    id: String,
    staging: Option<PathBuf>,
    complete: bool,
}
impl Drop for ExecutionGuard {
    fn drop(&mut self) {
        if !self.complete {
            if let Some(path) = &self.staging {
                let _ = std::fs::remove_dir_all(path);
            }
            let _ = self.controls.finish(&self.id, None);
        }
    }
}

fn single_window(window: &WebviewWindow) -> Result<(), String> {
    let windows = window.app_handle().webview_windows();
    if windows.len() != 1 || !windows.contains_key(window.label()) {
        return Err("Snapshot preparation requires exactly one application window.".into());
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn private_staging_parent(library: &Path) -> Result<PathBuf, String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    let parent = std::fs::canonicalize(std::env::temp_dir()).map_err(|e| e.to_string())?;
    let library = std::fs::canonicalize(library).map_err(|e| e.to_string())?;
    if parent.starts_with(&library) {
        return Err("Temporary directory is inside the library.".into());
    }
    let metadata = std::fs::metadata(&parent).map_err(|e| e.to_string())?;
    let mode = metadata.mode();
    // A sticky directory is safe from unrelated users only if the directory
    // itself is controlled by this user or the operating system.
    let owner = unsafe { libc::geteuid() };
    if !metadata.is_dir()
        || (metadata.uid() != owner && metadata.uid() != 0)
        || (mode & 0o022 != 0 && mode & 0o1000 == 0)
    {
        return Err("Temporary directory does not protect staging entries.".into());
    }
    let directory = parent.join(format!("vellum-snapshot-{}", uuid::Uuid::new_v4()));
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&directory)
        .map_err(|e| format!("Cannot create private snapshot staging: {e}"))?;
    let info = std::fs::symlink_metadata(&directory).map_err(|e| e.to_string())?;
    if !info.file_type().is_dir()
        || info.uid() != unsafe { libc::geteuid() }
        || info.mode() & 0o077 != 0
    {
        let _ = std::fs::remove_dir(&directory);
        return Err("Cannot verify private snapshot staging.".into());
    }
    Ok(directory)
}
#[cfg(not(unix))]
pub(crate) fn private_staging_parent(_library: &Path) -> Result<PathBuf, String> {
    Err("Snapshot creation is unavailable on this platform.".into())
}

#[tauri::command]
pub(crate) fn begin_snapshot_preparation(
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
) -> Result<SnapshotPreparation, String> {
    if cfg!(not(unix)) {
        return Err("Snapshot creation is unavailable on this platform.".into());
    }
    single_window(&window)?;
    Ok(SnapshotPreparation {
        preparation_id: controls.begin(window.label())?,
    })
}

#[tauri::command]
pub(crate) fn cancel_library_snapshot(
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
    gate: State<'_, WriterGate>,
    preparation_id: String,
) -> Result<bool, String> {
    controls.cancel(window.label(), &preparation_id, &gate)
}
#[tauri::command]
pub(crate) fn release_snapshot_preparation(
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
    gate: State<'_, WriterGate>,
    preparation_id: String,
) -> Result<bool, String> {
    controls.cancel(window.label(), &preparation_id, &gate)
}

#[tauri::command]
pub(crate) fn dispose_library_snapshot(
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
    root: State<'_, LibraryRoot>,
    snapshot_id: String,
) -> Result<bool, String> {
    controls.dispose(window.label(), &snapshot_id, root.path())
}

#[tauri::command]
pub(crate) async fn execute_library_snapshot(
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
    control: State<'_, LibraryControl>,
    gate: State<'_, WriterGate>,
    root: State<'_, LibraryRoot>,
    preparation_id: String,
) -> Result<SnapshotResult, String> {
    if let Err(error) = single_window(&window) {
        let _ = controls.cancel(window.label(), &preparation_id, &gate);
        return Err(error);
    }
    let cancelled = controls.start(window.label(), &preparation_id)?;
    let gate = gate.inner().clone();
    let root = root.inner().clone();
    let controls = controls.inner().clone();
    let control = control.inner();
    let id = preparation_id.clone();
    let staging = private_staging_parent(root.path())?;
    let identity = control.register_snapshot(&preparation_id, &staging)?;
    let control_db = control.snapshot_database_path();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = ExecutionGuard {
            controls: controls.clone(),
            id: id.clone(),
            staging: None,
            complete: false,
        };
        guard.staging = Some(staging.clone());
        let staging_path = staging.clone();
        let capture = snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &staging_path,
            &cancelled,
        );
        match capture {
            Ok(snapshot) => match mark_snapshot_completed(&control_db, &id)
                .and_then(|_| controls.finish(&id, Some((staging_path.clone(), snapshot))))
            {
                Ok(Some(snapshot_id)) => {
                    guard.complete = true;
                    Ok(SnapshotResult { snapshot_id })
                }
                result => {
                    let _ =
                        remove_verified_staging(&staging_path, root.path(), identity.0, identity.1);
                    match result {
                        Err(error) => Err(error),
                        _ => Err("Snapshot cancelled.".into()),
                    }
                }
            },
            Err(error) => {
                let cleanup =
                    remove_verified_staging(&staging_path, root.path(), identity.0, identity.1);
                let _ = controls.finish(&id, None);
                match cleanup {
                    Ok(true) => {
                        let _ = remove_snapshot_record(&control_db, &id);
                        Err(error)
                    }
                    Ok(false) => Err(format!(
                        "{error} Staging ownership could not be verified; retained safely."
                    )),
                    Err(e) => Err(format!("{error} Staging cleanup failed: {e}")),
                }
            }
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

struct ConsumedSnapshot {
    database: PathBuf,
    managed_files: PathBuf,
    inventory: Vec<crate::managed_snapshot::ManagedFile>,
}
#[tauri::command]
pub(crate) async fn create_library_backup(
    app: tauri::AppHandle,
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
    root: State<'_, LibraryRoot>,
    operation_id: String,
    snapshot_id: String,
    destination: String,
) -> Result<(), String> {
    let owner = window.label().to_owned();
    let (consumed, cancelled) = controls.begin_backup(&owner, &operation_id, &snapshot_id)?;
    let root = root.inner().clone();
    let controls = controls.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = BackupGuard {
            controls: controls.clone(),
            owner: owner.clone(),
            operation_id: operation_id.clone(),
        };
        let mut completed_by_stage = HashMap::<String, u64>::new();
        let result = export_retained_snapshot(
            &consumed,
            Path::new(&destination),
            &cancelled,
            |stage, completed, total| {
                let cumulative = if completed == 0 {
                    completed_by_stage.insert(stage.to_owned(), 0);
                    0
                } else {
                    let value = completed_by_stage.entry(stage.to_owned()).or_default();
                    *value = value.saturating_add(completed);
                    *value
                };
                let _ = app.emit(
                    "vellum:library-backup-progress",
                    LibraryBackupProgress {
                        operation_id: operation_id.clone(),
                        stage: stage.to_owned(),
                        bytes_completed: cumulative,
                        bytes_total: total,
                    },
                );
            },
        );
        drop(guard);
        if result.is_ok() {
            controls.dispose(&owner, &snapshot_id, root.path())?;
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn validate_library_backup(
    archive_path: String,
) -> Result<crate::backup_inspection::BackupValidationReport, String> {
    let path = PathBuf::from(archive_path);
    tauri::async_runtime::spawn_blocking(move || {
        crate::backup_inspection::load_validated_backup(&path, &AtomicBool::new(false), |_| {})
            .map(|backup| backup.report().clone())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn restore_library_backup(
    window: WebviewWindow,
    control: State<'_, LibraryControl>,
    gate: State<'_, WriterGate>,
    root: State<'_, LibraryRoot>,
    archive_path: String,
) -> Result<crate::backup_restore::RestoreResult, String> {
    if !cfg!(target_os = "macos") {
        return Err("Backup restore is currently supported on macOS only.".into());
    }
    single_window(&window)?;
    let control = control.inner().clone_for_task()?;
    let gate = gate.inner().clone();
    let root = root.inner().clone();
    let archive_path = PathBuf::from(archive_path);
    tauri::async_runtime::spawn_blocking(move || {
        crate::backup_restore::restore_library_backup(
            &control,
            &root,
            &gate,
            &archive_path,
            &AtomicBool::new(false),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn restart_after_library_restore(app: tauri::AppHandle) {
    app.restart()
}

struct BackupGuard {
    controls: SnapshotControls,
    owner: String,
    operation_id: String,
}
impl Drop for BackupGuard {
    fn drop(&mut self) {
        self.controls.finish_backup(&self.owner, &self.operation_id);
    }
}

#[tauri::command]
pub(crate) fn cancel_library_backup(
    window: WebviewWindow,
    controls: State<'_, SnapshotControls>,
    operation_id: String,
) -> Result<bool, String> {
    controls.cancel_backup(window.label(), &operation_id)
}

fn export_retained_snapshot(
    snapshot: &ConsumedSnapshot,
    destination: &Path,
    cancelled: &AtomicBool,
    mut progress: impl FnMut(&str, u64, Option<u64>),
) -> Result<(), String> {
    progress("serialization", 0, None);
    let _records = crate::backup_records::serialize_records_with_inventory(
        &snapshot.database,
        &[],
        Some((&snapshot.managed_files, &snapshot.inventory)),
    )?;
    if cancelled.load(Ordering::Acquire) {
        return Err("Backup export cancelled.".into());
    }
    progress("manifest-generation", 0, None);
    let database = rusqlite::Connection::open_with_flags(
        &snapshot.database,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(|e| e.to_string())?;
    let snapshot_at: String = database
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now')", [], |row| {
            row.get(0)
        })
        .map_err(|e| e.to_string())?;
    let plan = backup_manifest::build_manifest(
        &snapshot.database,
        &snapshot.managed_files,
        &snapshot.inventory,
        &[],
        &std::collections::HashMap::new(),
        &[],
        &snapshot_at,
        false,
    )?;
    let total = plan.manifest["files"].as_array().map(|files| {
        files
            .iter()
            .filter_map(|file| file["size"].as_u64())
            .sum::<u64>()
    });
    let progress = std::cell::RefCell::new(&mut progress);
    backup_export::export_backup_with_progress(
        &plan,
        &snapshot.managed_files,
        destination,
        cancelled,
        |stage| (progress.borrow_mut())(stage, 0, total),
        |stage, bytes| (progress.borrow_mut())(stage, bytes, total),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    fn retained(path: PathBuf) -> (PathBuf, snapshot_coordinator::StagedSnapshot) {
        let empty = path.join("snapshot.sqlite3");
        let managed = path.join("managed");
        (
            path,
            snapshot_coordinator::StagedSnapshot {
                directory: PathBuf::new(),
                database: empty,
                managed_files: managed,
                inventory: vec![],
            },
        )
    }

    #[test]
    fn lease_ownership_concurrency_and_snapshot_ids() {
        let controls = SnapshotControls::default();
        let gate = WriterGate::default();
        let id = controls.begin("main").unwrap();
        assert!(controls.begin("main").is_err());
        assert!(controls.start("other", &id).is_err());
        let token = controls.start("main", &id).unwrap();
        assert!(controls.start("main", &id).is_err());
        assert!(!controls.cancel("other", &id, &gate).unwrap());
        let stage =
            std::env::temp_dir().join(format!("vellum-finish-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&stage).unwrap();
        let result = controls
            .finish(&id, Some(retained(stage.clone())))
            .unwrap()
            .unwrap();
        assert!(uuid::Uuid::parse_str(&result).is_ok());
        assert!(!token.load(Ordering::Acquire));
        assert!(controls.begin("main").is_ok());
        std::fs::remove_dir_all(stage).unwrap();
    }

    #[test]
    fn cancellation_wakes_gate_and_releases_lease_after_drain() {
        let controls = SnapshotControls::default();
        let gate = WriterGate::default();
        let id = controls.begin("main").unwrap();
        let cancelled = controls.start("main", &id).unwrap();
        let writer = gate.writer().unwrap();
        let other_gate = gate.clone();
        let (started_tx, started_rx) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            other_gate.snapshot(&cancelled).err()
        });
        started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(controls.cancel("main", &id, &gate).unwrap());
        assert_eq!(thread.join().unwrap(), Some("Snapshot cancelled"));
        assert!(controls.begin("main").is_err());
        drop(writer);
        assert!(controls.finish(&id, None).unwrap().is_none());
        assert!(controls.begin("main").is_ok());
        assert!(gate.writer().is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn capture_is_contained_in_owned_staging_directory() {
        let parent =
            std::env::temp_dir().join(format!("vellum-owned-capture-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let gate = WriterGate::default();
        let _repository = crate::persistence::Repository::initialize(&root, gate.clone()).unwrap();
        let staging = private_staging_parent(root.path()).unwrap();
        let result = snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &staging,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(result.directory.starts_with(&staging));
        assert!(result.database.starts_with(&staging));
        assert!(result.managed_files.starts_with(&staging));
        std::fs::remove_dir_all(staging).unwrap();
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn lifecycle_captures_library_and_retains_opaque_snapshot() {
        let root_path =
            std::env::temp_dir().join(format!("vellum-command-library-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(root_path.clone()).unwrap();
        let gate = WriterGate::default();
        let repository = crate::persistence::Repository::initialize(&root, gate.clone()).unwrap();
        repository.create_space("Snapshot".into()).unwrap();
        let controls = SnapshotControls::default();
        let id = controls.begin("main").unwrap();
        let cancel = controls.start("main", &id).unwrap();
        let staging = private_staging_parent(root.path()).unwrap();
        let snapshot = snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &staging,
            &cancel,
        )
        .unwrap();
        assert!(snapshot.database.is_file());
        let snapshot_id = controls
            .finish(&id, Some((staging.clone(), snapshot)))
            .unwrap()
            .unwrap();
        assert_eq!(
            controls
                .0
                .lock()
                .unwrap()
                .snapshots
                .get(&snapshot_id)
                .unwrap()
                .path,
            staging
        );
        assert!(controls.begin("main").is_ok());
        std::fs::remove_dir_all(staging).unwrap();
        std::fs::remove_dir_all(root_path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn consumes_retained_snapshot_and_generates_real_velbackup() {
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-command-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let gate = WriterGate::default();
        let repo = crate::persistence::Repository::initialize(&root, gate.clone()).unwrap();
        repo.create_space("Backup fixture".into()).unwrap();
        let controls = SnapshotControls::default();
        let preparation = controls.begin("main").unwrap();
        let cancelled = controls.start("main", &preparation).unwrap();
        let staging = private_staging_parent(root.path()).unwrap();
        let captured = snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &staging,
            &cancelled,
        )
        .unwrap();
        let snapshot_id = controls
            .finish(&preparation, Some((staging.clone(), captured)))
            .unwrap()
            .unwrap();
        let (consumed, _cancel) = controls
            .begin_backup("main", "backup-integration", &snapshot_id)
            .unwrap();
        assert!(controls.dispose("main", &snapshot_id, root.path()).is_err());
        let destination = parent.join("library.velbackup");
        let events = std::sync::Mutex::new(Vec::new());
        let publication_race_cancel = AtomicBool::new(false);
        export_retained_snapshot(
            &consumed,
            &destination,
            &publication_race_cancel,
            |stage, bytes, total| {
                events
                    .lock()
                    .unwrap()
                    .push((stage.to_owned(), bytes, total));
                if stage == "publication" {
                    // This is the narrow race after the exporter's last cancel
                    // check; a successful no-replace publish must remain success.
                    publication_race_cancel.store(true, Ordering::Release);
                }
            },
        )
        .unwrap();
        assert!(publication_race_cancel.load(Ordering::Acquire));
        let events = events.into_inner().unwrap();
        for stage in [
            "serialization",
            "manifest-generation",
            "archive-writing",
            "verification",
            "publication",
        ] {
            assert!(
                events.iter().any(|event| event.0 == stage),
                "missing {stage} progress stage"
            );
        }
        assert!(
            events
                .iter()
                .any(|event| event.0 == "archive-writing" && event.1 > 0 && event.2.is_some())
        );
        assert!(
            events
                .iter()
                .any(|event| event.0 == "verification" && event.1 > 0 && event.2.is_some())
        );
        assert!(destination.is_file());
        let archive = zip::ZipArchive::new(std::fs::File::open(&destination).unwrap()).unwrap();
        let mut archive = archive;
        let mut manifest = String::new();
        use std::io::Read;
        archive
            .by_name("manifest.json")
            .unwrap()
            .read_to_string(&mut manifest)
            .unwrap();
        let manifest: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        assert_eq!(manifest["format"], "org.vellum.application-backup");
        assert_eq!(manifest["formatVersion"], 1);
        controls.finish_backup("main", "backup-integration");
        assert!(controls.dispose("main", &snapshot_id, root.path()).unwrap());
        assert!(!staging.exists());
        assert!(root.database().is_file());
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn backup_cancellation_checks_owner_releases_claim_and_allows_retry() {
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-cancel-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let gate = WriterGate::default();
        let _repo = crate::persistence::Repository::initialize(&root, gate.clone()).unwrap();
        let controls = SnapshotControls::default();
        let preparation = controls.begin("main").unwrap();
        let token = controls.start("main", &preparation).unwrap();
        let staging = private_staging_parent(root.path()).unwrap();
        let captured = snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &staging,
            &token,
        )
        .unwrap();
        let snapshot_id = controls
            .finish(&preparation, Some((staging.clone(), captured)))
            .unwrap()
            .unwrap();
        let (consumed, cancelled) = controls
            .begin_backup("main", "backup-op-1", &snapshot_id)
            .unwrap();
        assert!(
            controls
                .begin_backup("main", "backup-op-2", &snapshot_id)
                .is_err()
        );
        assert!(controls.cancel_backup("other", "backup-op-1").is_err());
        assert!(controls.cancel_backup("main", "backup-op-1").unwrap());
        let destination = parent.join("cancelled.velbackup");
        assert!(
            export_retained_snapshot(&consumed, &destination, &cancelled, |_, _, _| {}).is_err()
        );
        assert!(!destination.exists());
        controls.finish_backup("main", "backup-op-1");
        let (retry, retry_token) = controls
            .begin_backup("main", "backup-op-2", &snapshot_id)
            .unwrap();
        assert!(!retry_token.load(Ordering::Acquire));
        let partial_destination = parent.join("interrupted.velbackup");
        let export_result = export_retained_snapshot(
            &retry,
            &partial_destination,
            &retry_token,
            |stage, bytes, _| {
                if stage == "archive-writing" && bytes > 0 {
                    retry_token.store(true, Ordering::Release);
                }
            },
        );
        assert!(export_result.is_err());
        assert!(!partial_destination.exists());
        controls.finish_backup("main", "backup-op-2");
        let (_retry, _retry_token) = controls
            .begin_backup("main", "backup-op-3", &snapshot_id)
            .unwrap();
        controls.finish_backup("main", "backup-op-3");
        assert!(
            !std::fs::read_dir(&parent)
                .unwrap()
                .filter_map(Result::ok)
                .any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".vellum-backup-"))
        );
        assert!(controls.dispose("main", &snapshot_id, root.path()).unwrap());
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn disposal_is_owned_idempotent_and_preserves_library() {
        let root_path =
            std::env::temp_dir().join(format!("vellum-dispose-library-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root_path).unwrap();
        std::fs::write(root_path.join("keep"), b"library").unwrap();
        let staging = private_staging_parent(&root_path).unwrap();
        std::fs::write(staging.join("payload"), b"snapshot").unwrap();
        let controls = SnapshotControls::default();
        let id = controls.begin("main").unwrap();
        controls.start("main", &id).unwrap();
        let snapshot_id = controls
            .finish(&id, Some(retained(staging.clone())))
            .unwrap()
            .unwrap();
        assert!(controls.dispose("other", &snapshot_id, &root_path).is_err());
        controls
            .0
            .lock()
            .unwrap()
            .snapshots
            .get_mut(&snapshot_id)
            .unwrap()
            .consuming = true;
        assert!(controls.dispose("main", &snapshot_id, &root_path).is_err());
        controls
            .0
            .lock()
            .unwrap()
            .snapshots
            .get_mut(&snapshot_id)
            .unwrap()
            .consuming = false;
        assert!(controls.dispose("main", &snapshot_id, &root_path).unwrap());
        assert!(!controls.dispose("main", &snapshot_id, &root_path).unwrap());
        assert!(!staging.exists());
        assert_eq!(std::fs::read(root_path.join("keep")).unwrap(), b"library");
        std::fs::remove_dir_all(root_path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn disposal_rejects_replaced_staging_directory() {
        let root =
            std::env::temp_dir().join(format!("vellum-dispose-root-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let staging = private_staging_parent(&root).unwrap();
        let controls = SnapshotControls::default();
        let lease = controls.begin("main").unwrap();
        controls.start("main", &lease).unwrap();
        let snapshot = controls
            .finish(&lease, Some(retained(staging.clone())))
            .unwrap()
            .unwrap();
        let renamed = staging.with_extension("original");
        std::fs::rename(&staging, &renamed).unwrap();
        std::fs::create_dir(&staging).unwrap();
        std::fs::write(staging.join("keep"), b"not snapshot").unwrap();
        assert!(controls.dispose("main", &snapshot, &root).is_err());
        assert!(staging.join("keep").exists());
        std::fs::remove_dir_all(staging).unwrap();
        std::fs::remove_dir_all(renamed).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn interrupted_capture_keeps_recoverable_record() {
        let parent =
            std::env::temp_dir().join(format!("vellum-interrupt-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&parent).unwrap();
        let library = parent.join("library");
        std::fs::create_dir(&library).unwrap();
        let staging = private_staging_parent(&library).unwrap();
        let controls = SnapshotControls::default();
        let id = controls.begin("main").unwrap();
        controls.start("main", &id).unwrap();
        use std::os::unix::fs::MetadataExt;
        let meta = std::fs::symlink_metadata(&staging).unwrap();
        let db_path = parent.join("control.sqlite3");
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch("CREATE TABLE snapshot_ownership(snapshot_id TEXT PRIMARY KEY, staging_path TEXT, staging_dev INTEGER, staging_ino INTEGER, state TEXT);").unwrap();
        db.execute(
            "INSERT INTO snapshot_ownership VALUES(?1,?2,?3,?4,'preparing')",
            rusqlite::params![
                id,
                staging.to_string_lossy(),
                meta.dev() as i64,
                meta.ino() as i64
            ],
        )
        .unwrap();
        drop(db);
        assert!(staging.exists());
        assert!(remove_verified_staging(&staging, &library, meta.dev(), meta.ino()).unwrap());
        let db = rusqlite::Connection::open(db_path).unwrap();
        db.execute("DELETE FROM snapshot_ownership WHERE snapshot_id=?1", [&id])
            .unwrap();
        assert!(!staging.exists());
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn repeated_disposal_and_recovery_are_idempotent() {
        use std::os::unix::fs::MetadataExt;
        let parent = std::env::temp_dir().join(format!("vellum-repeat-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&parent).unwrap();
        let library = parent.join("library");
        std::fs::create_dir(&library).unwrap();
        let stage = private_staging_parent(&library).unwrap();
        std::fs::write(stage.join("payload"), b"content").unwrap();
        let controls = SnapshotControls::default();
        let lease = controls.begin("main").unwrap();
        controls.start("main", &lease).unwrap();
        let snapshot = controls
            .finish(&lease, Some(retained(stage.clone())))
            .unwrap()
            .unwrap();
        assert!(controls.dispose("main", &snapshot, &library).unwrap());
        assert!(!controls.dispose("main", &snapshot, &library).unwrap());
        let stage2 = private_staging_parent(&library).unwrap();
        let metadata = std::fs::symlink_metadata(&stage2).unwrap();
        let database = parent.join("control.sqlite3");
        let db = rusqlite::Connection::open(&database).unwrap();
        db.execute_batch("CREATE TABLE snapshot_ownership(snapshot_id TEXT PRIMARY KEY, staging_path TEXT, staging_dev INTEGER, staging_ino INTEGER, state TEXT);").unwrap();
        db.execute(
            "INSERT INTO snapshot_ownership VALUES('crash',?1,?2,?3,'preparing')",
            rusqlite::params![
                stage2.to_string_lossy(),
                metadata.dev() as i64,
                metadata.ino() as i64
            ],
        )
        .unwrap();
        drop(db);
        assert!(
            remove_verified_staging(&stage2, &library, metadata.dev(), metadata.ino()).unwrap()
        );
        assert!(!stage2.exists());
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn failed_execution_guard_cleans_owned_staging_and_lease() {
        let root =
            std::env::temp_dir().join(format!("vellum-command-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let controls = SnapshotControls::default();
        let id = controls.begin("main").unwrap();
        controls.start("main", &id).unwrap();
        let stage = private_staging_parent(&root).unwrap();
        std::fs::write(stage.join("partial"), b"partial").unwrap();
        drop(ExecutionGuard {
            controls: controls.clone(),
            id,
            staging: Some(stage.clone()),
            complete: false,
        });
        assert!(!stage.exists());
        assert!(controls.begin("main").is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }
}
