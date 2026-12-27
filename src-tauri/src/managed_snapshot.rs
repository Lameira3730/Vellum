//! Vellum-coordinated managed-file copying with best-effort external change detection.
//! A permit is only effective when all application writers use the same gate.
use crate::{backup_foundation::SnapshotPermit, space_import::valid_path};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use uuid::Uuid;

const ROOTS: [&str; 5] = ["notes", "documents", "themes", "snippets", "configuration-schemes"];
const RESERVE: u64 = 32 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct ManagedFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[cfg(unix)]
#[derive(Clone, Debug, PartialEq, Eq)]
struct Identity {
    dev: u64,
    inode: u64,
    size: u64,
    mtime: i64,
    mtime_ns: i64,
    ctime: i64,
    ctime_ns: i64,
}

#[cfg(unix)]
fn identity(metadata: &fs::Metadata) -> Identity {
    use std::os::unix::fs::MetadataExt;
    Identity {
        dev: metadata.dev(),
        inode: metadata.ino(),
        size: metadata.len(),
        mtime: metadata.mtime(),
        mtime_ns: metadata.mtime_nsec(),
        ctime: metadata.ctime(),
        ctime_ns: metadata.ctime_nsec(),
    }
}

#[cfg(unix)]
fn open_root(path: &Path) -> Result<File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(|error| format!("Cannot open managed root safely: {error}"))
}

#[cfg(unix)]
fn open_relative(root: &File, relative: &str) -> Result<File, String> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    let mut current = root.try_clone().map_err(|error| error.to_string())?;
    let parts: Vec<_> = relative.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        let component = CString::new(*part).map_err(|_| "Invalid path component.")?;
        let flags = libc::O_RDONLY
            | libc::O_CLOEXEC
            | libc::O_NOFOLLOW
            | libc::O_NONBLOCK
            | if index + 1 < parts.len() {
                libc::O_DIRECTORY
            } else {
                0
            };
        // SAFETY: the directory descriptor and NUL-terminated component remain valid.
        let fd = unsafe { libc::openat(current.as_raw_fd(), component.as_ptr(), flags) };
        if fd < 0 {
            return Err(format!(
                "Cannot open managed path safely ({relative}): {}",
                std::io::Error::last_os_error()
            ));
        }
        // SAFETY: openat returned a new descriptor owned by this function.
        current = unsafe { File::from_raw_fd(fd) };
    }
    if !current
        .metadata()
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err(format!("Managed path is not a regular file: {relative}"));
    }
    Ok(current)
}

#[cfg(unix)]
fn digest(file: &mut File, limit: u64, cancelled: &AtomicBool) -> Result<(u64, String), String> {
    file.seek(SeekFrom::Start(0))
        .map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut total = 0u64;
    let mut buffer = [0; 65536];
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err("Managed-file snapshot cancelled.".into());
        }
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        total = total
            .checked_add(count as u64)
            .ok_or("Managed-file size overflow.")?;
        if total > limit {
            return Err("Managed file exceeded its expected size.".into());
        }
        hash.update(&buffer[..count]);
    }
    Ok((total, format!("{:x}", hash.finalize())))
}

fn portable_path(path: &str) -> bool {
    valid_path(path)
        && path.split('/').all(|part| {
            let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            !matches!(
                stem.as_str(),
                "CON"
                    | "PRN"
                    | "AUX"
                    | "NUL"
                    | "COM1"
                    | "COM2"
                    | "COM3"
                    | "COM4"
                    | "COM5"
                    | "COM6"
                    | "COM7"
                    | "COM8"
                    | "COM9"
                    | "LPT1"
                    | "LPT2"
                    | "LPT3"
                    | "LPT4"
                    | "LPT5"
                    | "LPT6"
                    | "LPT7"
                    | "LPT8"
                    | "LPT9"
            ) && !part
                .chars()
                .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
        })
}

fn scan(root: &Path, relative: &str, files: &mut Vec<String>) -> Result<(), String> {
    let path = root.join(relative);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && ROOTS.contains(&relative) => {
            return Ok(());
        }
        Err(error) => return Err(format!("Cannot inspect managed source: {error}")),
    };
    if metadata.file_type().is_symlink() {
        return Err("Managed source contains a symlink.".into());
    }
    if metadata.is_file() {
        files.push(relative.to_owned());
        return Ok(());
    }
    if !metadata.is_dir() {
        return Err("Managed source contains a special file.".into());
    }
    for entry in fs::read_dir(path).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| "Managed path is not UTF-8.")?;
        let child = format!("{relative}/{name}");
        if !portable_path(&child) {
            return Err(format!("Unsafe managed path: {child}"));
        }
        scan(root, &child, files)?;
    }
    Ok(())
}

/// Build an inventory while the caller holds the shared snapshot permit. The
/// copy step revalidates the inventory and source identities before publication.
#[cfg(unix)]
pub(crate) fn inventory_managed_files(
    source: &Path,
    _permit: &SnapshotPermit,
    cancelled: &AtomicBool,
) -> Result<Vec<ManagedFile>, String> {
    let root = open_root(source)?;
    let mut paths = Vec::new();
    for directory in ROOTS {
        scan(source, directory, &mut paths)?;
    }
    paths.sort();
    let mut result = Vec::with_capacity(paths.len());
    for path in paths {
        if cancelled.load(Ordering::Acquire) {
            return Err("Managed-file inventory cancelled.".into());
        }
        let mut file = open_relative(&root, &path)?;
        let before = identity(&file.metadata().map_err(|error| error.to_string())?);
        let (size, sha256) = digest(&mut file, before.size, cancelled)?;
        if identity(&file.metadata().map_err(|error| error.to_string())?) != before
            || size != before.size
        {
            return Err(format!("Managed file changed during inventory: {path}"));
        }
        result.push(ManagedFile { path, size, sha256 });
    }
    Ok(result)
}

/// Copy the complete allowlisted managed-file inventory to an exclusive private
/// child of `staging_parent` while a snapshot permit remains held. All Vellum
/// writers must use that same gate; external writers are only change-checked.
/// The caller owns the returned directory. External references are never read.
#[cfg(windows)]
pub fn copy_managed_files(
    _source: &Path,
    _permit: &SnapshotPermit,
    _staging_parent: &Path,
    _inventory: &[ManagedFile],
    _cancelled: &AtomicBool,
) -> Result<PathBuf, String> {
    // Fail before opening or inspecting the source: Windows staging requires a
    // protected DACL and handle-relative reparse-point checks, neither of which
    // is implemented yet. Do not fall back to inherited ACLs or path traversal.
    Err("Windows managed-file staging is unavailable until private DACL and safe traversal support is implemented.".into())
}

#[cfg(not(windows))]
pub fn copy_managed_files(
    source: &Path,
    permit: &SnapshotPermit,
    staging_parent: &Path,
    inventory: &[ManagedFile],
    cancelled: &AtomicBool,
) -> Result<PathBuf, String> {
    copy_managed_files_impl(
        source,
        permit,
        staging_parent,
        inventory,
        cancelled,
        &mut |_, _| {},
    )
}

#[cfg(not(windows))]
fn copy_managed_files_impl(
    source: &Path,
    _permit: &SnapshotPermit,
    staging_parent: &Path,
    inventory: &[ManagedFile],
    cancelled: &AtomicBool,
    hook: &mut dyn FnMut(&str, u8),
) -> Result<PathBuf, String> {
    let source_meta = fs::symlink_metadata(source).map_err(|error| error.to_string())?;
    if !source_meta.file_type().is_dir() {
        return Err("Stable source root is not a directory.".into());
    }
    let parent_meta = fs::symlink_metadata(staging_parent).map_err(|error| error.to_string())?;
    if !parent_meta.file_type().is_dir() {
        return Err("Staging parent is not a directory.".into());
    }
    let source_path = source.canonicalize().map_err(|error| error.to_string())?;
    let staging_path = staging_parent
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if staging_path.starts_with(&source_path) {
        return Err("Staging must be outside the source library.".into());
    }
    let mut expected = BTreeMap::new();
    let mut folded = HashSet::new();
    let mut required = RESERVE;
    for item in inventory {
        let root = item.path.split('/').next().unwrap_or("");
        if !portable_path(&item.path)
            || !ROOTS.contains(&root)
            || !item.path.contains('/')
            || item.sha256.len() != 64
            || !item
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || !folded.insert(item.path.to_lowercase())
            || expected.insert(item.path.clone(), item).is_some()
        {
            return Err("Invalid or duplicate managed-file inventory entry.".into());
        }
        required = required
            .checked_add(item.size)
            .ok_or("Managed snapshot size overflow.")?;
    }
    let mut actual = Vec::new();
    for root in ROOTS {
        scan(source, root, &mut actual)?;
    }
    if actual.len() != expected.len() || actual.iter().any(|path| !expected.contains_key(path)) {
        return Err("Managed source contains missing or unexpected files.".into());
    }
    if fs2::available_space(staging_parent)
        .map_err(|error| format!("Cannot check free space: {error}"))?
        < required
    {
        return Err("Not enough space for managed-file staging.".into());
    }
    let stage = staging_parent.join(format!(".vellum-managed-{}", Uuid::new_v4()));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    // Windows ACL isolation has not yet been implemented and verified.
    #[cfg(not(unix))]
    {
        let _ = (&source, &stage, &mut builder, cancelled, hook);
        return Err("Private managed-file staging is not supported on this platform yet.".into());
    }
    #[cfg(unix)]
    {
        builder
            .create(&stage)
            .map_err(|error| format!("Cannot create private staging: {error}"))?;
        let result = (|| {
            use std::os::unix::fs::OpenOptionsExt;
            let root = open_root(source)?;
            let root_identity = identity(&root.metadata().map_err(|error| error.to_string())?);
            if identity(&source_meta) != root_identity {
                return Err("Managed source root changed before copying.".into());
            }
            let mut verified = Vec::new();
            for (relative, item) in &expected {
                if cancelled.load(Ordering::Acquire) {
                    return Err("Managed-file snapshot cancelled.".into());
                }
                let mut input = open_relative(&root, relative)?;
                let before = identity(&input.metadata().map_err(|error| error.to_string())?);
                if before.size != item.size {
                    return Err(format!("Managed file size changed: {relative}"));
                }
                let (size, initial_hash) = digest(&mut input, item.size, cancelled)?;
                if size != item.size
                    || initial_hash != item.sha256
                    || identity(&input.metadata().map_err(|error| error.to_string())?) != before
                {
                    return Err(format!("Managed file changed before copying: {relative}"));
                }
                hook(relative, 1);
                if identity(
                    &open_relative(&root, relative)?
                        .metadata()
                        .map_err(|error| error.to_string())?,
                ) != before
                {
                    return Err(format!("Managed file was replaced: {relative}"));
                }
                input
                    .seek(SeekFrom::Start(0))
                    .map_err(|error| error.to_string())?;
                let to = stage.join(relative);
                fs::create_dir_all(to.parent().ok_or("Invalid staged path")?)
                    .map_err(|error| error.to_string())?;
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&to)
                    .map_err(|error| error.to_string())?;
                let mut hash = Sha256::new();
                let mut total = 0u64;
                let mut buffer = [0; 65536];
                loop {
                    if cancelled.load(Ordering::Acquire) {
                        return Err("Managed-file snapshot cancelled.".into());
                    }
                    let count = input.read(&mut buffer).map_err(|error| error.to_string())?;
                    if count == 0 {
                        break;
                    }
                    total = total
                        .checked_add(count as u64)
                        .ok_or("Managed-file size overflow.")?;
                    if total > item.size {
                        return Err(format!("Managed file changed: {relative}"));
                    }
                    hash.update(&buffer[..count]);
                    output
                        .write_all(&buffer[..count])
                        .map_err(|error| error.to_string())?;
                }
                if total != item.size || format!("{:x}", hash.finalize()) != initial_hash {
                    return Err(format!("Managed file changed during copying: {relative}"));
                }
                output.sync_all().map_err(|error| error.to_string())?;
                drop(output);
                let mut staged = File::open(&to).map_err(|error| error.to_string())?;
                let (staged_size, staged_hash) = digest(&mut staged, item.size, cancelled)?;
                if staged_size != item.size || staged_hash != initial_hash {
                    return Err(format!(
                        "Staged file failed integrity verification: {relative}"
                    ));
                }
                hook(relative, 2);
                if identity(&input.metadata().map_err(|error| error.to_string())?) != before
                    || identity(
                        &open_relative(&root, relative)?
                            .metadata()
                            .map_err(|error| error.to_string())?,
                    ) != before
                {
                    return Err(format!("Managed file changed or was replaced: {relative}"));
                }
                let (final_size, final_hash) = digest(&mut input, item.size, cancelled)?;
                if final_size != item.size
                    || final_hash != initial_hash
                    || identity(&input.metadata().map_err(|error| error.to_string())?) != before
                {
                    return Err(format!("Managed file changed after copying: {relative}"));
                }
                verified.push((relative.clone(), before));
            }
            hook("", 3);
            let mut final_inventory = Vec::new();
            for directory in ROOTS {
                scan(source, directory, &mut final_inventory)?;
            }
            if final_inventory.len() != expected.len()
                || final_inventory
                    .iter()
                    .any(|path| !expected.contains_key(path))
            {
                return Err("Managed inventory changed during copying.".into());
            }
            let root_now = fs::symlink_metadata(source).map_err(|error| error.to_string())?;
            if !root_now.file_type().is_dir() || identity(&root_now) != root_identity {
                return Err("Managed source root changed during copying.".into());
            }
            for (path, initial) in verified {
                if identity(
                    &open_relative(&root, &path)?
                        .metadata()
                        .map_err(|error| error.to_string())?,
                ) != initial
                {
                    return Err(format!(
                        "Managed file changed before snapshot completion: {path}"
                    ));
                }
            }
            Ok(())
        })();
        if let Err(error) = result {
            // The caller must provide a private parent unavailable to other writers.
            // Delete only the newly created child; if cleanup fails, report its path.
            if let Err(cleanup) = fs::remove_dir_all(&stage) {
                return Err(format!(
                    "{error} Incomplete private staging remains at {}: {cleanup}",
                    stage.display()
                ));
            }
            return Err(error);
        }
        Ok(stage)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, PathBuf, Vec<ManagedFile>) {
        let parent = std::env::temp_dir().join(format!("vellum-managed-test-{}", Uuid::new_v4()));
        let source_root = parent.join("source");
        fs::create_dir_all(&source_root).unwrap();
        let mut inventory = Vec::new();
        for (path, data) in [
            ("notes/a.md", b"# Note\r\n".as_slice()),
            ("documents/paper.pdf", b"pdf"),
            ("themes/t/assets/image.png", b"image"),
            ("themes/t/theme.css", b"css"),
            ("snippets/custom.css", b"snippet"),
        ] {
            let dest = source_root.join(path);
            fs::create_dir_all(dest.parent().unwrap()).unwrap();
            fs::write(dest, data).unwrap();
            inventory.push(ManagedFile {
                path: path.into(),
                size: data.len() as u64,
                sha256: format!("{:x}", Sha256::digest(data)),
            });
        }
        (parent, source_root, inventory)
    }
    #[test]
    fn preserves_inventory_and_excludes_external_files() {
        let (parent, source, inventory) = fixture();
        let gate = crate::backup_foundation::WriterGate::default();
        let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        fs::write(parent.join("external.pdf"), b"external").unwrap();
        let staged = copy_managed_files(
            &source,
            &permit,
            &parent,
            &inventory,
            &AtomicBool::new(false),
        )
        .unwrap();
        for item in &inventory {
            assert_eq!(
                fs::read(staged.join(&item.path)).unwrap(),
                fs::read(source.join(&item.path)).unwrap()
            );
        }
        assert!(!staged.join("external.pdf").exists());
        assert_eq!(fs::read(parent.join("external.pdf")).unwrap(), b"external");
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn rejects_unsafe_and_unexpected_files_and_staging_inside_source() {
        let (parent, source, mut inventory) = fixture();
        let gate = crate::backup_foundation::WriterGate::default();
        let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        let good = inventory.clone();
        inventory[0].path = "notes/../outside".into();
        assert!(
            copy_managed_files(
                &source,
                &permit,
                &parent,
                &inventory,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert!(!portable_path("notes/CON.txt"));
        fs::write(source.join("notes/extra"), b"extra").unwrap();
        assert!(
            copy_managed_files(&source, &permit, &parent, &good, &AtomicBool::new(false)).is_err()
        );
        assert!(
            copy_managed_files(&source, &permit, &source, &good, &AtomicBool::new(false)).is_err()
        );
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn changed_source_and_cancellation_clean_staging() {
        let (parent, source, inventory) = fixture();
        let gate = crate::backup_foundation::WriterGate::default();
        let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        fs::write(source.join("notes/a.md"), b"changed").unwrap();
        assert!(
            copy_managed_files(
                &source,
                &permit,
                &parent,
                &inventory,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert!(
            copy_managed_files(
                &source,
                &permit,
                &parent,
                &inventory,
                &AtomicBool::new(true)
            )
            .is_err()
        );
        assert!(fs::read_dir(&parent).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".vellum-managed-")
        }));
        assert_eq!(fs::read(source.join("notes/a.md")).unwrap(), b"changed");
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn rejects_file_replacement_during_capture_even_with_identical_bytes() {
        let (parent, source, inventory) = fixture();
        let gate = crate::backup_foundation::WriterGate::default();
        let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        let original = source.join("notes/a.md");
        let saved = parent.join("original-note");
        let mut changed = false;
        let result = copy_managed_files_impl(
            &source,
            &permit,
            &parent,
            &inventory,
            &AtomicBool::new(false),
            &mut |path, phase| {
                if path == "notes/a.md" && phase == 1 {
                    fs::rename(&original, &saved).unwrap();
                    fs::write(&original, b"# Note\r\n").unwrap();
                    changed = true;
                }
            },
        );
        assert!(changed && result.is_err());
        assert_eq!(fs::read(saved).unwrap(), b"# Note\r\n");
        assert!(fs::read_dir(&parent).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".vellum-managed-")
        }));
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn detects_change_after_copy_and_inventory_changes() {
        for change_inventory in [false, true] {
            let (parent, source, inventory) = fixture();
            let gate = crate::backup_foundation::WriterGate::default();
            let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
            let result = copy_managed_files_impl(
                &source,
                &permit,
                &parent,
                &inventory,
                &AtomicBool::new(false),
                &mut |path, phase| {
                    if !change_inventory && path == "notes/a.md" && phase == 2 {
                        fs::write(source.join("notes/a.md"), b"different").unwrap();
                    }
                    if change_inventory && phase == 3 {
                        fs::write(source.join("notes/new.md"), b"new").unwrap();
                    }
                },
            );
            assert!(result.is_err());
            assert!(fs::read_dir(&parent).unwrap().all(|entry| {
                !entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".vellum-managed-")
            }));
            fs::remove_dir_all(parent).unwrap();
        }
    }

    #[test]
    fn rejects_symlinks_without_following_them() {
        use std::os::unix::fs::symlink;
        let (parent, source, inventory) = fixture();
        let gate = crate::backup_foundation::WriterGate::default();
        let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        symlink(parent.join("external"), source.join("notes/link")).unwrap();
        assert!(
            copy_managed_files(
                &source,
                &permit,
                &parent,
                &inventory,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        fs::remove_dir_all(parent).unwrap();
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use crate::backup_foundation::WriterGate;

    #[test]
    fn staging_fails_closed_before_touching_invalid_paths() {
        let cancelled = AtomicBool::new(false);
        let gate = WriterGate::default();
        let permit = gate.snapshot(&cancelled).unwrap();
        let error = copy_managed_files(
            Path::new("Z:\\not-present\\source"),
            &permit,
            Path::new("Z:\\not-present\\stage"),
            &[],
            &cancelled,
        )
        .unwrap_err();
        assert!(error.contains("private DACL"));
    }
}
