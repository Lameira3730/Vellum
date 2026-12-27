//! Building blocks for future backup coordination. These do not activate a library
//! generation or claim to coordinate the application's existing writers.
use std::{
    path::Path,
    sync::{Arc, Condvar, Mutex},
};

#[derive(Default)]
struct GateState {
    writers: usize,
    snapshot_active: bool,
    snapshot_waiting: bool,
}

/// Coordinates registered writers with one exclusive snapshot. A waiting snapshot
/// blocks new writers, so an uninterrupted stream of writes cannot starve it.
#[derive(Clone, Default)]
pub struct WriterGate(Arc<(Mutex<GateState>, Condvar)>);

pub struct WritePermit(WriterGate);
pub struct SnapshotPermit(WriterGate);

impl WriterGate {
    pub fn writer(&self) -> Result<WritePermit, &'static str> {
        let (lock, wake) = &*self.0;
        let mut state = lock.lock().map_err(|_| "Writer gate is unavailable")?;
        while state.snapshot_active || state.snapshot_waiting {
            state = wake.wait(state).map_err(|_| "Writer gate is unavailable")?;
        }
        state.writers += 1;
        Ok(WritePermit(self.clone()))
    }

    /// Cancellation is supplied by the coordinator before or during draining.
    /// Call `wake` after setting it so a waiting snapshot can observe it promptly.
    pub fn snapshot(
        &self,
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Result<SnapshotPermit, &'static str> {
        use std::sync::atomic::Ordering;
        let (lock, wake) = &*self.0;
        let mut state = lock.lock().map_err(|_| "Writer gate is unavailable")?;
        if state.snapshot_active || state.snapshot_waiting {
            return Err("A snapshot is already in progress");
        }
        state.snapshot_waiting = true;
        while state.writers != 0 && !cancelled.load(Ordering::Acquire) {
            state = match wake.wait(state) {
                Ok(value) => value,
                Err(poisoned) => {
                    let mut value = poisoned.into_inner();
                    value.snapshot_waiting = false;
                    wake.notify_all();
                    return Err("Writer gate is unavailable");
                }
            };
        }
        state.snapshot_waiting = false;
        if cancelled.load(Ordering::Acquire) {
            wake.notify_all();
            return Err("Snapshot cancelled");
        }
        state.snapshot_active = true;
        Ok(SnapshotPermit(self.clone()))
    }

    pub fn wake(&self) {
        // Synchronize notification with the predicate check in `snapshot` to
        // avoid losing cancellation between that check and Condvar::wait.
        let _guard = self.0.0.lock().unwrap_or_else(|error| error.into_inner());
        self.0.1.notify_all();
    }
}

impl Drop for WritePermit {
    fn drop(&mut self) {
        let (lock, wake) = &*self.0.0;
        let mut state = lock.lock().unwrap_or_else(|error| error.into_inner());
        state.writers -= 1;
        wake.notify_all();
    }
}
impl Drop for SnapshotPermit {
    fn drop(&mut self) {
        let (lock, wake) = &*self.0.0;
        let mut state = lock.lock().unwrap_or_else(|error| error.into_inner());
        state.snapshot_active = false;
        wake.notify_all();
    }
}

/// Publish a privately staged, already validated regular file in the same
/// directory. This is a no-replace operation; it never falls back to copying or
/// hard links. Filesystem crash durability still requires platform validation.
pub fn publish_no_replace(staged: &Path, destination: &Path) -> Result<(), String> {
    let source_meta = std::fs::symlink_metadata(staged)
        .map_err(|e| format!("Cannot inspect staged file: {e}"))?;
    if !source_meta.file_type().is_file() {
        return Err("Staged archive must be a regular file.".into());
    }
    let parent = staged
        .parent()
        .ok_or("Staged file has no parent directory.")?;
    let target_parent = destination
        .parent()
        .ok_or("Destination has no parent directory.")?;
    if parent.canonicalize().map_err(|e| e.to_string())?
        != target_parent.canonicalize().map_err(|e| e.to_string())?
    {
        return Err("Staging and destination must be in the same directory.".into());
    }
    if staged.file_name().is_none() || destination.file_name().is_none() {
        return Err("Invalid publication path.".into());
    }
    platform_publish(staged, destination)
}

#[cfg(target_os = "macos")]
fn platform_publish(staged: &Path, destination: &Path) -> Result<(), String> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    const RENAME_EXCL: u32 = 0x00000004;
    let from = CString::new(staged.as_os_str().as_bytes()).map_err(|_| "Invalid staging path")?;
    let to =
        CString::new(destination.as_os_str().as_bytes()).map_err(|_| "Invalid destination path")?;
    // SAFETY: both C strings are NUL-terminated and live through the call.
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_EXCL) } == 0 {
        Ok(())
    } else {
        Err(format!(
            "Unable to publish without replacement: {}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(target_os = "windows")]
fn platform_publish(staged: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    let mut from: Vec<u16> = staged.as_os_str().encode_wide().collect();
    let mut to: Vec<u16> = destination.as_os_str().encode_wide().collect();
    if from.contains(&0) || to.contains(&0) {
        return Err("Publication paths cannot contain NUL.".into());
    }
    from.push(0);
    to.push(0);
    // SAFETY: both wide strings are NUL-terminated and live through the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        Ok(())
    } else {
        Err(format!(
            "Unable to publish without replacement: {}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn platform_publish(_: &Path, _: &Path) -> Result<(), String> {
    Err("Atomic no-replace publication is not supported on this platform.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        time::Duration,
    };
    use uuid::Uuid;

    #[test]
    fn snapshot_waits_for_writers_and_releases_after_drop() {
        let gate = WriterGate::default();
        let writer = gate.writer().unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let other = gate.clone();
        let thread = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            let _snapshot = other.snapshot(&AtomicBool::new(false)).unwrap();
            done_tx.send(()).unwrap();
        });
        started_rx.recv().unwrap();
        assert!(done_rx.recv_timeout(Duration::from_millis(50)).is_err());
        drop(writer);
        done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        thread.join().unwrap();
        assert!(gate.writer().is_ok());
    }

    #[test]
    fn cancellation_unblocks_waiting_snapshot_and_future_writers() {
        let gate = WriterGate::default();
        let writer = gate.writer().unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let other = gate.clone();
        let cancel = cancelled.clone();
        let thread = std::thread::spawn(move || other.snapshot(&cancel).err());
        cancelled.store(true, Ordering::Release);
        gate.wake();
        assert_eq!(thread.join().unwrap(), Some("Snapshot cancelled"));
        drop(writer);
        assert!(gate.writer().is_ok());
    }

    #[test]
    fn publication_never_replaces_existing_file() {
        let root = std::env::temp_dir().join(format!("vellum-publish-{}", Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let stage = root.join("stage");
        let dest = root.join("existing");
        std::fs::write(&stage, b"new").unwrap();
        std::fs::write(&dest, b"old").unwrap();
        assert!(publish_no_replace(&stage, &dest).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        assert_eq!(std::fs::read(&stage).unwrap(), b"new");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn publication_moves_complete_staged_file_without_hard_links() {
        let root = std::env::temp_dir().join(format!("vellum-publish-{}", Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let stage = root.join("stage");
        let dest = root.join("archive.velbackup");
        std::fs::write(&stage, b"payload").unwrap();
        publish_no_replace(&stage, &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"payload");
        assert!(!stage.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
