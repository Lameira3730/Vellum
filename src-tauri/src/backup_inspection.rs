//! Read-only inspection and complete validation for version 1 `.velbackup` files.
use crate::{backup_export, backup_manifest::BuiltManifest, backup_records::BackupRecords};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use zip::{ZipArchive, read::ZipFile};

const MAX_ENTRIES: usize = 100_000;
const MAX_MANIFEST: u64 = 4 * 1024 * 1024;
const MAX_FILE: u64 = 16 * 1024 * 1024 * 1024;
const MAX_RECORD_FILE: u64 = 256 * 1024 * 1024;
const MAX_RECORD_TOTAL: u64 = 512 * 1024 * 1024;
const BUFFER: usize = 64 * 1024;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupResourceCounts {
    pub spaces: usize,
    pub collections: usize,
    pub notes: usize,
    pub documents: usize,
    pub workspaces: usize,
    pub tasks: usize,
    pub calendar_events: usize,
    pub dashboards: usize,
    pub study_goals: usize,
    pub study_sessions: usize,
    pub activity_segments: usize,
    pub themes: usize,
    pub theme_assets: usize,
    pub css_snippets: usize,
    pub unresolved_external_references: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub archive_type: String,
    pub format_version: u32,
    pub application_version: Option<String>,
    pub created_at: String,
    pub archive_size: u64,
    pub included_categories: Vec<String>,
    pub resource_counts: BackupResourceCounts,
    pub omissions: Vec<Value>,
    /// False for lightweight inspection. Full validation verifies each payload.
    pub payload_integrity_verified: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupValidationProgress {
    pub stage: String,
    pub bytes_completed: u64,
    pub bytes_total: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupValidationReport {
    pub inspection: BackupInspection,
    pub files_verified: usize,
    pub bytes_verified: u64,
}

/// A complete validation result. Only the validation pipeline can construct it.
/// The archive can change after validation: payloads must be read with their
/// size and SHA-256 checked again before use, even when this value is retained.
#[derive(Debug)]
pub(crate) struct ValidatedBackup {
    manifest: Value,
    records: BackupRecords,
    files: BTreeMap<String, (u64, String)>,
    report: BackupValidationReport,
}

#[allow(dead_code)] // Consumed by the future reconstruction engine.
impl ValidatedBackup {
    pub(crate) fn manifest(&self) -> &Value {
        &self.manifest
    }
    pub(crate) fn records(&self) -> &BackupRecords {
        &self.records
    }
    pub(crate) fn report(&self) -> &BackupValidationReport {
        &self.report
    }
    pub(crate) fn reference_roots(&self) -> &[Value] {
        self.manifest["referenceRoots"]
            .as_array()
            .expect("validated reference roots")
    }
    pub(crate) fn omissions(&self) -> &[Value] {
        &self.report.inspection.omissions
    }
    /// Archive paths and their validated (uncompressed length, SHA-256).
    /// This is a verification expectation, not permission to trust a later read.
    pub(crate) fn payloads(&self) -> &BTreeMap<String, (u64, String)> {
        &self.files
    }
    /// Note and document records retain resourcePath, availability and reference
    /// metadata, including unresolved resources and shared payload mappings.
    pub(crate) fn resources(&self) -> impl Iterator<Item = &Value> {
        ["records/notes.json", "records/documents.json"]
            .into_iter()
            .flat_map(|path| {
                self.records[path]["items"]
                    .as_array()
                    .expect("validated resource records")
            })
    }
}

struct OpenManifest {
    manifest: Value,
    files: BTreeMap<String, (u64, String)>,
}

fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        Err("Backup inspection cancelled.".into())
    } else {
        Ok(())
    }
}

fn identify_archive(manifest: &Value) -> Result<(), String> {
    let format = manifest.get("format").and_then(Value::as_str).unwrap_or("");
    let archive_type = manifest
        .get("archiveType")
        .and_then(Value::as_str)
        .unwrap_or("");
    if format == "org.vellum.space-archive" || archive_type == "space" {
        return Err("This is a .vel Space archive, not a full-library .velbackup.".into());
    }
    if manifest.get("compatibleThemeApiVersion").is_some() && manifest.get("stylesheet").is_some() {
        return Err("This is a .veltheme package, not a full-library .velbackup.".into());
    }
    if format != "org.vellum.application-backup" || archive_type != "application-backup" {
        return Err("Archive is not a Vellum full-library .velbackup package.".into());
    }
    if manifest.get("formatVersion").and_then(Value::as_u64) != Some(1) {
        return Err("Unsupported .velbackup format version.".into());
    }
    if manifest
        .get("minimumReaderVersion")
        .and_then(Value::as_u64)
        .is_none_or(|version| version > 1)
    {
        return Err("This .velbackup requires a newer Vellum reader.".into());
    }
    if manifest.get("applicationVersion").is_some_and(|version| {
        !version
            .as_str()
            .is_some_and(|value| !value.is_empty() && value.len() <= 128)
    }) {
        return Err("Backup applicationVersion is invalid.".into());
    }
    Ok(())
}

fn validate_zip_entry<R: Read>(entry: &ZipFile<'_, R>) -> Result<(), String> {
    if entry.encrypted() {
        return Err("Encrypted ZIP entries are unsupported.".into());
    }
    #[cfg(unix)]
    {
        let mode = entry.unix_mode().unwrap_or(0);
        let kind = mode & 0o170000;
        if kind != 0 && kind != 0o100000 && kind != 0o040000 {
            return Err("Archive contains a symlink or special file.".into());
        }
    }
    if !matches!(
        entry.compression(),
        zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated
    ) {
        return Err(".velbackup uses an unsupported compression method.".into());
    }
    let safe_name = if entry.is_dir() {
        entry
            .name()
            .strip_suffix('/')
            .ok_or("Invalid ZIP directory entry.")?
    } else {
        entry.name()
    };
    if !crate::space_import::valid_path(safe_name) {
        return Err(".velbackup contains an unsafe archive path.".into());
    }
    Ok(())
}

fn open_manifest(path: &Path) -> Result<(ZipArchive<File>, OpenManifest), String> {
    let file =
        File::open(path).map_err(|error| format!("Unable to open backup archive: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| {
        format!("Invalid ZIP archive; it may be truncated or corrupted: {error}")
    })?;
    if archive.is_empty() || archive.len() > MAX_ENTRIES {
        return Err(".velbackup entry count is empty or exceeds the supported limit.".into());
    }

    let mut exact = HashSet::new();
    let mut normalized = HashSet::new();
    let mut has_manifest = false;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| {
            format!("Invalid ZIP central directory; archive may be truncated: {error}")
        })?;
        validate_zip_entry(&entry)?;
        let name = entry.name();
        let safe_name = if entry.is_dir() {
            name.strip_suffix('/')
                .ok_or("Invalid ZIP directory entry.")?
        } else {
            name
        };
        if !crate::space_import::valid_path(safe_name) {
            return Err(".velbackup contains an unsafe archive path.".into());
        }
        if !exact.insert(safe_name.to_owned()) {
            return Err(format!("Duplicate ZIP entry '{name}'."));
        }
        let folded = safe_name.nfd().case_fold().nfd().collect::<String>();
        if !normalized.insert(folded) {
            return Err(format!(
                "ZIP path collision after Unicode normalization and case folding: '{name}'."
            ));
        }
        if !entry.is_dir() && name == "manifest.json" {
            has_manifest = true;
        }
    }
    if !has_manifest {
        return Err(".velbackup manifest.json is missing.".into());
    }
    let manifest_entry = archive
        .by_name("manifest.json")
        .map_err(|_| ".velbackup manifest.json is missing.")?;
    if manifest_entry.size() > MAX_MANIFEST {
        return Err(".velbackup manifest exceeds 4 MiB.".into());
    }
    let mut manifest_bytes = Vec::with_capacity(manifest_entry.size() as usize);
    manifest_entry
        .take(MAX_MANIFEST + 1)
        .read_to_end(&mut manifest_bytes)
        .map_err(|error| format!("Unable to read .velbackup manifest: {error}"))?;
    if manifest_bytes.len() as u64 > MAX_MANIFEST {
        return Err(".velbackup manifest exceeds 4 MiB.".into());
    }
    let manifest: Value = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("Invalid .velbackup manifest JSON: {error}"))?;
    identify_archive(&manifest)?;
    let files = backup_export::manifest_files(&manifest)?;
    let mut file_entries = 0;
    for index in 0..archive.len() {
        if !archive
            .by_index(index)
            .map_err(|error| format!("Invalid ZIP entry: {error}"))?
            .is_dir()
        {
            file_entries += 1;
        }
    }
    if files.len() + 1 != file_entries {
        return Err(".velbackup contains missing or unexpected ZIP entries.".into());
    }
    for (name, (size, _)) in &files {
        let entry = archive
            .by_name(name)
            .map_err(|_| format!("Manifest payload '{name}' is missing from the ZIP."))?;
        if entry.size() != *size {
            return Err(format!("ZIP size for '{name}' differs from the manifest."));
        }
    }
    if !archive
        .file_names()
        .filter(|name| *name != "manifest.json")
        .filter(|name| !name.ends_with('/'))
        .all(|name| files.contains_key(name))
    {
        return Err(".velbackup contains an unlisted ZIP payload.".into());
    }
    for required in required_record_paths() {
        if !files.contains_key(*required) {
            return Err(format!("Required backup record '{required}' is missing."));
        }
    }
    Ok((archive, OpenManifest { manifest, files }))
}

fn required_record_paths() -> &'static [&'static str] {
    &[
        "records/spaces.json",
        "records/collections.json",
        "records/notes.json",
        "records/documents.json",
        "records/space-documents.json",
        "records/workspaces.json",
        "records/tasks.json",
        "records/calendar-events.json",
        "records/dashboards.json",
        "records/study-goals.json",
        "records/activity/sessions.json",
        "records/activity/segments.json",
        "settings/preferences.json",
        "settings/snippets.json",
    ]
}

fn read_bounded_entry(
    archive: &mut ZipArchive<File>,
    path: &str,
    max: u64,
) -> Result<Vec<u8>, String> {
    let entry = archive
        .by_name(path)
        .map_err(|_| format!("Required backup payload '{path}' is missing."))?;
    if entry.size() > max {
        return Err(format!(
            "Backup record '{path}' exceeds the inspection memory limit."
        ));
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Unable to read '{path}': {error}"))?;
    if bytes.len() as u64 > max {
        return Err(format!(
            "Backup record '{path}' exceeds the inspection memory limit."
        ));
    }
    Ok(bytes)
}

fn parse_records(
    archive: &mut ZipArchive<File>,
    files: &BTreeMap<String, (u64, String)>,
    verified: Option<&AtomicBool>,
) -> Result<BackupRecords, String> {
    let mut records = BackupRecords::new();
    let mut total = 0u64;
    for path in files
        .keys()
        .filter(|path| path.starts_with("records/") || path.starts_with("settings/"))
    {
        let (size, _) = &files[path];
        if *size > MAX_RECORD_FILE {
            return Err(format!("Backup record '{path}' exceeds 256 MiB."));
        }
        total = total
            .checked_add(*size)
            .ok_or("Backup record size overflow.")?;
        if total > MAX_RECORD_TOTAL {
            return Err(
                "Combined backup records exceed the 512 MiB inspection memory limit.".into(),
            );
        }
        let bytes = if let Some(flag) = verified {
            let mut entry = archive.by_name(path).map_err(|e| e.to_string())?;
            let mut bytes = Vec::new();
            let mut digest = Sha256::new();
            let mut buffer = [0u8; BUFFER];
            loop {
                cancelled(flag)?;
                let count = entry
                    .read(&mut buffer)
                    .map_err(|e| format!("Unable to read '{path}': {e}"))?;
                if count == 0 {
                    break;
                }
                if (bytes.len() as u64)
                    .checked_add(count as u64)
                    .is_none_or(|n| n > *size)
                {
                    return Err(format!("Backup record '{path}' exceeds its declared size."));
                }
                digest.update(&buffer[..count]);
                bytes.extend_from_slice(&buffer[..count]);
            }
            if bytes.len() as u64 != *size || format!("{:x}", digest.finalize()) != files[path].1 {
                return Err(format!(
                    "Backup record '{path}' failed SHA-256 verification."
                ));
            }
            bytes
        } else {
            read_bounded_entry(archive, path, MAX_RECORD_FILE)?
        };
        let value = serde_json::from_slice(&bytes)
            .map_err(|error| format!("Invalid JSON in backup record '{path}': {error}"))?;
        records.insert(path.clone(), value);
    }
    Ok(records)
}

fn item_count(records: &BackupRecords, path: &str) -> Result<usize, String> {
    let value = records
        .get(path)
        .ok_or_else(|| format!("Required backup record '{path}' is missing."))?;
    if value.as_object().is_none_or(|object| object.len() != 2)
        || value.get("schemaVersion").and_then(Value::as_u64) != Some(1)
    {
        return Err(format!("Unsupported schema in '{path}'."));
    }
    value
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::len)
        .ok_or_else(|| format!("Invalid items array in '{path}'."))
}

fn inspection_from(
    path: &Path,
    manifest: &Value,
    records: &BackupRecords,
    files: &BTreeMap<String, (u64, String)>,
    integrity_verified: bool,
) -> Result<BackupInspection, String> {
    let features = manifest
        .get("features")
        .and_then(Value::as_array)
        .ok_or("Backup feature list is missing.")?
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or("Backup feature must be a string.")
        })
        .collect::<Result<Vec<_>, _>>()?;
    let omissions = manifest
        .get("omissions")
        .and_then(Value::as_array)
        .ok_or("Backup omission list is missing.")?
        .clone();
    validate_omissions(&omissions, manifest["completeness"].as_str().unwrap_or(""))?;
    let docs = records["records/documents.json"]["items"]
        .as_array()
        .ok_or("Document items are invalid.")?;
    let unresolved_external_references = docs
        .iter()
        .filter(|doc| {
            doc["storageMode"] == "referenced"
                && matches!(
                    doc["availability"].as_str(),
                    Some("unresolved" | "external-reference")
                )
        })
        .count();
    let themes = files
        .keys()
        .filter_map(|path| path.strip_prefix("appearance/themes/")?.split('/').next())
        .collect::<HashSet<_>>()
        .len();
    let theme_assets = files
        .keys()
        .filter(|path| path.starts_with("appearance/themes/") && path.contains("/assets/"))
        .count();
    let snippets = records
        .get("settings/snippets.json")
        .and_then(|value| value["items"].as_array())
        .map(Vec::len)
        .unwrap_or(0);
    let created_at = manifest
        .get("createdAt")
        .and_then(Value::as_str)
        .ok_or("Backup creation date is missing.")?
        .to_owned();
    let format_version = manifest["formatVersion"]
        .as_u64()
        .and_then(|version| u32::try_from(version).ok())
        .ok_or("Backup format version is invalid.")?;
    let application_version = manifest
        .get("applicationVersion")
        .and_then(Value::as_str)
        .map(str::to_owned);
    validate_timestamp(&created_at)?;
    if let Some(snapshot_at) = manifest.get("snapshotAt").and_then(Value::as_str) {
        validate_timestamp(snapshot_at)?;
    } else {
        return Err("Backup snapshot date is missing.".into());
    }
    let supported_features = [
        "spaces",
        "markdown",
        "documents",
        "workspaces",
        "planning",
        "dashboards",
        "study-history",
        "appearance",
        "css-snippets",
    ];
    let mut feature_set = HashSet::new();
    for feature in &features {
        if !supported_features.contains(&feature.as_str()) || !feature_set.insert(feature.as_str())
        {
            return Err(format!(
                "Unsupported or duplicate backup feature '{feature}'."
            ));
        }
    }
    if supported_features
        .iter()
        .any(|feature| !feature_set.contains(*feature))
    {
        return Err("The version 1 backup feature list is incomplete.".into());
    }
    Ok(BackupInspection {
        archive_type: "application-backup".into(),
        format_version,
        application_version,
        created_at,
        archive_size: std::fs::metadata(path)
            .map_err(|error| error.to_string())?
            .len(),
        included_categories: features,
        resource_counts: BackupResourceCounts {
            spaces: item_count(records, "records/spaces.json")?,
            collections: item_count(records, "records/collections.json")?,
            notes: item_count(records, "records/notes.json")?,
            documents: item_count(records, "records/documents.json")?,
            workspaces: item_count(records, "records/workspaces.json")?,
            tasks: item_count(records, "records/tasks.json")?,
            calendar_events: item_count(records, "records/calendar-events.json")?,
            dashboards: item_count(records, "records/dashboards.json")?,
            study_goals: item_count(records, "records/study-goals.json")?,
            study_sessions: item_count(records, "records/activity/sessions.json")?,
            activity_segments: item_count(records, "records/activity/segments.json")?,
            themes,
            theme_assets,
            css_snippets: snippets,
            unresolved_external_references,
        },
        omissions,
        payload_integrity_verified: integrity_verified,
    })
}

/// Read the manifest and bounded record metadata without hashing every payload.
pub fn inspect_backup(path: &Path) -> Result<BackupInspection, String> {
    let (mut archive, opened) = open_manifest(path)?;
    let records = parse_records(&mut archive, &opened.files, None)?;
    validate_reference_roots(&records, &opened.manifest)?;
    inspection_from(path, &opened.manifest, &records, &opened.files, false)
}

fn validate_timestamp(value: &str) -> Result<(), String> {
    let bytes = value.as_bytes();
    if bytes.len() != 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'Z'
        || bytes.iter().enumerate().any(|(index, byte)| {
            !matches!(index, 4 | 7 | 10 | 13 | 16 | 19) && !byte.is_ascii_digit()
        })
    {
        return Err("Backup timestamps must use UTC RFC 3339 whole seconds.".into());
    }
    Ok(())
}

fn stream_verify(
    archive: &mut ZipArchive<File>,
    files: &BTreeMap<String, (u64, String)>,
    cancelled_flag: &AtomicBool,
    progress: &mut impl FnMut(BackupValidationProgress),
) -> Result<u64, String> {
    let total = files.values().try_fold(0u64, |sum, (size, _)| {
        sum.checked_add(*size)
            .ok_or_else(|| "Backup size overflow.".to_owned())
    })?;
    let mut completed = 0u64;
    for (path, expected) in files {
        cancelled(cancelled_flag)?;
        let mut entry = archive
            .by_name(path)
            .map_err(|_| format!("Backup payload '{path}' is missing."))?;
        let mut hasher = Sha256::new();
        let mut bytes = 0u64;
        let mut buffer = [0u8; BUFFER];
        loop {
            cancelled(cancelled_flag)?;
            let count = entry
                .read(&mut buffer)
                .map_err(|error| format!("Unable to verify '{path}': {error}"))?;
            if count == 0 {
                break;
            }
            bytes = bytes
                .checked_add(count as u64)
                .ok_or("Payload length overflow.")?;
            if bytes > expected.0 || bytes > MAX_FILE {
                return Err(format!("Payload '{path}' exceeds its declared size."));
            }
            hasher.update(&buffer[..count]);
            completed = completed
                .checked_add(count as u64)
                .ok_or("Backup verification progress overflow.")?;
            progress(BackupValidationProgress {
                stage: "payload-verification".into(),
                bytes_completed: completed,
                bytes_total: total,
            });
        }
        if bytes != expected.0 || format!("{:x}", hasher.finalize()) != expected.1 {
            return Err(format!(
                "Payload '{path}' failed SHA-256 or size validation."
            ));
        }
    }
    Ok(completed)
}

/// Stream and verify every file, then validate records, references and appearance payloads.
pub fn validate_backup(
    path: &Path,
    cancelled_flag: &AtomicBool,
    progress: impl FnMut(BackupValidationProgress),
) -> Result<BackupValidationReport, String> {
    Ok(load_validated_backup(path, cancelled_flag, progress)?.report)
}

/// Fully validate and retain portable records. No archive payload bytes are
/// retained, and any subsequent payload read must verify length and digest.
pub(crate) fn load_validated_backup(
    path: &Path,
    cancelled_flag: &AtomicBool,
    mut progress: impl FnMut(BackupValidationProgress),
) -> Result<ValidatedBackup, String> {
    cancelled(cancelled_flag)?;
    let (mut archive, opened) = open_manifest(path)?;
    progress(BackupValidationProgress {
        stage: "payload-verification".into(),
        bytes_completed: 0,
        bytes_total: opened.files.values().map(|(size, _)| *size).sum(),
    });
    let bytes_verified = stream_verify(&mut archive, &opened.files, cancelled_flag, &mut progress)?;
    cancelled(cancelled_flag)?;
    let records = parse_records(&mut archive, &opened.files, Some(cancelled_flag))?;
    let resources = opened
        .files
        .keys()
        .filter(|name| name.starts_with("resources/") || name.starts_with("appearance/"))
        .map(|name| (name.clone(), name.clone()))
        .collect::<BTreeMap<_, _>>();
    for workspace in values(&records, "records/workspaces.json")? {
        validate_workspace_layout(
            workspace
                .get("layout")
                .ok_or("Workspace layout is missing.")?,
        )?;
    }
    let plan = BuiltManifest {
        manifest: opened.manifest.clone(),
        records,
        resources,
    };
    backup_export::validate_records(&plan)
        .map_err(|error| format!("Backup records are invalid: {error}"))?;
    validate_resource_completeness(&plan.records, &opened.files)?;
    validate_reference_roots(&plan.records, &opened.manifest)?;
    validate_space_ownership(&plan.records)?;
    validate_dashboards(&plan.records)?;
    validate_preferences(&plan.records)?;
    validate_appearance_payloads(&mut archive, &opened.files, &plan.records)?;
    cancelled(cancelled_flag)?;
    let inspection = inspection_from(path, &opened.manifest, &plan.records, &opened.files, true)?;
    Ok(ValidatedBackup {
        manifest: opened.manifest,
        records: plan.records,
        report: BackupValidationReport {
            inspection,
            files_verified: opened.files.len(),
            bytes_verified,
        },
        files: opened.files,
    })
}

/// Extract validated portable payloads into a new private, empty directory.
/// Every payload is reopened and checked again so a changed archive cannot
/// borrow the earlier validation result. The returned paths are library
/// relative and generated from portable IDs and hashes, never archive titles.
pub(crate) fn extract_validated_payloads(
    archive_path: &Path,
    backup: &ValidatedBackup,
    destination: &Path,
    cancelled_flag: &AtomicBool,
) -> Result<Vec<crate::managed_snapshot::ManagedFile>, String> {
    use sha2::{Digest, Sha256};
    use std::{fs, fs::OpenOptions, io::Write};

    cancelled(cancelled_flag)?;
    let metadata = fs::symlink_metadata(destination).map_err(|e| e.to_string())?;
    if !metadata.file_type().is_dir() {
        return Err("Payload extraction requires an owned staging directory.".into());
    }
    for entry in fs::read_dir(destination).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let metadata = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        if name == "vellum.sqlite3" {
            if !metadata.file_type().is_file() {
                return Err("Staged SQLite database is not a regular file.".into());
            }
        } else if ["notes", "documents", "themes", "snippets", "cache"]
            .iter()
            .any(|allowed| name == *allowed)
        {
            if !metadata.file_type().is_dir()
                || fs::read_dir(entry.path())
                    .map_err(|e| e.to_string())?
                    .next()
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .is_some()
            {
                return Err(
                    "Resource staging directories must be empty regular directories.".into(),
                );
            }
        } else {
            return Err("Payload extraction staging directory has unexpected contents.".into());
        }
    }
    let (mut archive, opened) = open_manifest(archive_path)?;
    if opened.manifest != backup.manifest || opened.files != backup.files {
        return Err("Backup archive changed after validation; validate it again.".into());
    }

    let mut targets = BTreeMap::<String, String>::new();
    for (record_path, directory) in [
        ("records/notes.json", "notes"),
        ("records/documents.json", "documents"),
    ] {
        for item in values(&backup.records, record_path)? {
            let Some(payload) = item.get("resourcePath").and_then(Value::as_str) else {
                continue;
            };
            let id = item["id"].as_str().ok_or("Resource ID missing.")?;
            let relative = if directory == "notes" {
                format!("notes/{id}.md")
            } else {
                let digest = item["sha256"].as_str().ok_or("Document digest missing.")?;
                format!("documents/sha256/{digest}.bin")
            };
            if let Some(existing) = targets.get(payload) {
                if existing != &relative {
                    return Err("Shared resource payload maps to conflicting staged paths.".into());
                }
            } else {
                targets.insert(payload.to_owned(), relative);
            }
        }
    }
    for path in backup.files.keys() {
        if let Some(relative) = path.strip_prefix("appearance/themes/") {
            if !crate::space_import::valid_path(relative) {
                return Err("Invalid theme payload path.".into());
            }
            if targets
                .insert(path.clone(), format!("themes/{relative}"))
                .is_some()
            {
                return Err("Duplicate theme payload mapping.".into());
            }
        } else if let Some(relative) = path.strip_prefix("appearance/snippets/") {
            crate::themes::validate_snippet_id(relative)?;
            if targets
                .insert(path.clone(), format!("snippets/{relative}"))
                .is_some()
            {
                return Err("Duplicate snippet payload mapping.".into());
            }
        } else if let Some(relative) = path.strip_prefix("appearance/configuration-schemes/") {
            if !crate::space_import::valid_path(relative) || relative.contains('/') || std::path::Path::new(relative).extension().and_then(|e|e.to_str())!=Some("json") { return Err("Invalid configuration scheme payload path.".into()); }
            if targets.insert(path.clone(), format!("configuration-schemes/{relative}")).is_some() { return Err("Duplicate configuration scheme payload mapping.".into()); }
        }
    }

    let canonical_root = destination.canonicalize().map_err(|e| e.to_string())?;
    let mut inventory = Vec::new();
    for (archive_path, relative) in targets {
        cancelled(cancelled_flag)?;
        let (expected_size, expected_hash) = backup
            .files
            .get(&archive_path)
            .ok_or_else(|| format!("Validated backup is missing payload {archive_path}."))?;
        let output = destination.join(&relative);
        let parent = output
            .parent()
            .ok_or("Payload destination has no parent.")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        if !parent
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(&canonical_root)
        {
            return Err("Payload destination escaped its staging directory.".into());
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&output)
            .map_err(|e| format!("Cannot create staged payload: {e}"))?;
        let mut entry = archive
            .by_name(&archive_path)
            .map_err(|e| format!("Cannot reopen validated payload {archive_path}: {e}"))?;
        let mut hasher = Sha256::new();
        let mut size = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            cancelled(cancelled_flag)?;
            let read = entry.read(&mut buffer).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            size = size
                .checked_add(read as u64)
                .ok_or("Payload size overflow.")?;
            if size > *expected_size {
                return Err(format!(
                    "Payload size changed after validation: {archive_path}"
                ));
            }
            hasher.update(&buffer[..read]);
            file.write_all(&buffer[..read]).map_err(|e| e.to_string())?;
        }
        let hash = format!("{:x}", hasher.finalize());
        if size != *expected_size || hash != *expected_hash {
            return Err(format!(
                "Payload integrity changed after validation: {archive_path}"
            ));
        }
        file.sync_all().map_err(|e| e.to_string())?;
        inventory.push(crate::managed_snapshot::ManagedFile {
            path: relative,
            size,
            sha256: hash,
        });
    }
    Ok(inventory)
}

fn validate_resource_completeness(
    records: &BackupRecords,
    files: &BTreeMap<String, (u64, String)>,
) -> Result<(), String> {
    let mut referenced = HashSet::new();
    for path in ["records/notes.json", "records/documents.json"] {
        for item in values(records, path)? {
            if let Some(resource_path) = item.get("resourcePath").and_then(Value::as_str) {
                if !resource_path.starts_with("resources/") {
                    return Err(format!(
                        "Record resource path '{resource_path}' is not an archive resource."
                    ));
                }
                referenced.insert(resource_path.to_owned());
            }
        }
    }
    let available = files
        .keys()
        .filter(|path| path.starts_with("resources/"))
        .cloned()
        .collect::<HashSet<_>>();
    if available != referenced {
        let missing = referenced.difference(&available).next();
        if let Some(path) = missing {
            return Err(format!(
                "Required record resource '{path}' is missing from the archive."
            ));
        }
        return Err(
            "Backup contains resource payloads not referenced by any note or document record."
                .into(),
        );
    }
    Ok(())
}

fn validate_reference_roots(records: &BackupRecords, manifest: &Value) -> Result<(), String> {
    let roots = manifest
        .get("referenceRoots")
        .and_then(Value::as_array)
        .ok_or("Backup referenceRoots is missing.")?;
    let ids = roots
        .iter()
        .map(|root| {
            let label = root
                .get("label")
                .and_then(Value::as_str)
                .ok_or("Backup reference root label is missing.")?;
            if label.is_empty()
                || label.len() > 200
                || label.contains('/')
                || label.contains('\\')
                || label.contains(':')
            {
                return Err("Backup reference root label is invalid.");
            }
            root.get("id")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .ok_or("Backup reference root ID is missing.")
        })
        .collect::<Result<Vec<_>, _>>()?;
    crate::backup_manifest::validate_reference_roots(records, &ids)
}

fn validate_omissions(omissions: &[Value], completeness: &str) -> Result<(), String> {
    for omission in omissions {
        match omission.get("kind").and_then(Value::as_str) {
            Some("note" | "document") => {
                uuid::Uuid::parse_str(
                    omission
                        .get("resourceId")
                        .and_then(Value::as_str)
                        .ok_or("Resource omission ID is missing.")?,
                )
                .map_err(|_| "Resource omission ID is invalid.")?;
                let reason = omission
                    .get("reason")
                    .and_then(Value::as_str)
                    .ok_or("Resource omission reason is missing.")?;
                if !["source-missing", "unreadable", "external-not-embedded"].contains(&reason) {
                    return Err("Unsupported resource omission reason.".into());
                }
                if reason != "external-not-embedded" && completeness != "incomplete" {
                    return Err("Missing managed content requires an incomplete backup.".into());
                }
            }
            Some("preference") => {
                let key = omission
                    .get("preferenceKey")
                    .and_then(Value::as_str)
                    .ok_or("Preference diagnostic key is missing.")?;
                let space = omission
                    .get("spaceId")
                    .and_then(Value::as_str)
                    .ok_or("Preference diagnostic Space ID is missing.")?;
                uuid::Uuid::parse_str(space)
                    .map_err(|_| "Preference diagnostic Space ID is invalid.")?;
                if !(key.starts_with("view.tasks.space.")
                    || key.starts_with("view.calendar.space.")
                    || key.starts_with("dashboard.space."))
                    || !key.ends_with(space)
                    || omission.get("reason").and_then(Value::as_str)
                        != Some("orphaned-space-scope")
                {
                    return Err("Invalid orphaned-preference diagnostic.".into());
                }
            }
            _ => return Err("Unsupported backup omission kind.".into()),
        }
    }
    Ok(())
}

fn values<'a>(records: &'a BackupRecords, path: &str) -> Result<&'a [Value], String> {
    records
        .get(path)
        .and_then(|record| record["items"].as_array())
        .map(Vec::as_slice)
        .ok_or_else(|| format!("Backup record '{path}' has no items array."))
}

fn optional_space(
    record: &Value,
    id_key: &str,
    spaces: &HashSet<String>,
    description: &str,
) -> Result<Option<String>, String> {
    match record.get(id_key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) if spaces.contains(id) => Ok(Some(id.clone())),
        _ => Err(format!("{description} references a missing Space.")),
    }
}

fn validate_space_ownership(records: &BackupRecords) -> Result<(), String> {
    let spaces = values(records, "records/spaces.json")?
        .iter()
        .map(|space| {
            space["id"]
                .as_str()
                .map(str::to_owned)
                .ok_or("Space ID missing.")
        })
        .collect::<Result<HashSet<_>, _>>()?;
    for (path, label) in [
        ("records/tasks.json", "Task"),
        ("records/calendar-events.json", "Calendar event"),
        ("records/study-goals.json", "Study goal"),
    ] {
        for item in values(records, path)? {
            optional_space(item, "spaceId", &spaces, label)?;
        }
    }
    for association in values(records, "records/space-documents.json")? {
        let owner = optional_space(association, "spaceId", &spaces, "Document association")?
            .ok_or("Document association has no Space.")?;
        if let Some(collection) = association.get("collectionId").and_then(Value::as_str) {
            let record = values(records, "records/collections.json")?
                .iter()
                .find(|candidate| candidate["id"] == collection)
                .ok_or("Document association collection is missing.")?;
            if record["spaceId"] != owner.as_str() {
                return Err("Document association collection belongs to a different Space.".into());
            }
        }
    }
    for collection in values(records, "records/collections.json")? {
        let owner = optional_space(collection, "spaceId", &spaces, "Collection")?
            .ok_or("Collection has no Space.")?;
        if let Some(parent) = collection.get("parentId").and_then(Value::as_str) {
            let parent_record = values(records, "records/collections.json")?
                .iter()
                .find(|candidate| candidate["id"] == parent)
                .ok_or("Collection parent is missing.")?;
            if parent_record["spaceId"] != owner {
                return Err("Collection parent belongs to a different Space.".into());
            }
        }
    }
    let workspace_by_id = values(records, "records/workspaces.json")?
        .iter()
        .map(|workspace| {
            Ok((
                workspace["id"]
                    .as_str()
                    .ok_or("Workspace ID missing.")?
                    .to_owned(),
                workspace["spaceId"]
                    .as_str()
                    .ok_or("Workspace Space missing.")?
                    .to_owned(),
            ))
        })
        .collect::<Result<HashMap<_, _>, String>>()?;
    for session in values(records, "records/activity/sessions.json")? {
        if let Some(workspace) = session.get("workspaceId").and_then(Value::as_str) {
            let owner = workspace_by_id
                .get(workspace)
                .ok_or("Study session workspace is missing.")?;
            if session.get("spaceId").and_then(Value::as_str) != Some(owner) {
                return Err("Study session workspace belongs to a different Space.".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_workspace_layout(layout: &Value) -> Result<(), String> {
    if layout.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("Unsupported workspace layout version.".into());
    }
    let root = layout.get("root").ok_or("Workspace root is missing.")?;
    let mut node_ids = HashSet::new();
    let mut tab_ids = HashSet::new();
    fn node(
        value: &Value,
        node_ids: &mut HashSet<String>,
        tab_ids: &mut HashSet<String>,
    ) -> Result<(), String> {
        if value.is_null() {
            return Ok(());
        }
        let id = value
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or("Workspace pane or split ID is missing.")?;
        if !node_ids.insert(id.to_owned()) {
            return Err(format!("Workspace layout reuses node ID '{id}'."));
        }
        if let Some(tabs) = value.get("tabs").and_then(Value::as_array) {
            let mut active_exists = false;
            for tab in tabs {
                let id = tab
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .ok_or("Workspace tab ID is missing.")?;
                if !tab_ids.insert(id.to_owned()) {
                    return Err(format!("Workspace layout reuses tab ID '{id}'."));
                }
                let kind = tab
                    .get("resourceKind")
                    .and_then(Value::as_str)
                    .ok_or("Workspace resource kind is missing.")?;
                if !["note", "pdf", "document"].contains(&kind) {
                    return Err(format!("Unsupported workspace resource kind '{kind}'."));
                }
                if tab.get("viewState").is_some_and(|state| !state.is_object()) {
                    return Err("Workspace tab view state must be an object.".into());
                }
                if let Some(view) = tab.get("viewState").and_then(Value::as_object) {
                    for field in ["scrollTop", "scrollLeft", "cursor"] {
                        if view.get(field).is_some_and(|value| {
                            !value
                                .as_f64()
                                .is_some_and(|number| number.is_finite() && number >= 0.0)
                        }) {
                            return Err(format!("Workspace tab {field} reading state is invalid."));
                        }
                    }
                    if ["pdfPage", "page"].iter().any(|field| {
                        view.get(*field)
                            .is_some_and(|value| value.as_u64().is_none_or(|page| page == 0))
                    }) {
                        return Err("PDF reading page must be a positive integer.".into());
                    }
                    if view.get("zoom").is_some_and(|value| {
                        !value
                            .as_f64()
                            .is_some_and(|zoom| zoom.is_finite() && (0.1..=5.0).contains(&zoom))
                    }) || view.get("zoomMode").is_some_and(|value| {
                        !matches!(value.as_str(), Some("fit-page" | "fit-width" | "manual"))
                    }) {
                        return Err("PDF reading zoom state is invalid.".into());
                    }
                    if view.get("editorMode").is_some_and(|value| {
                        !matches!(value.as_str(), Some("source" | "live" | "reading"))
                    }) {
                        return Err("Note editor view mode is invalid.".into());
                    }
                }
                if tab.get("resourceId").and_then(Value::as_str).is_some() {
                    if tab.get("unresolved").is_some() {
                        return Err("Workspace tab cannot be both resolved and unresolved.".into());
                    }
                } else if tab.get("unresolved").is_none() {
                    return Err(
                        "Workspace tab resource is missing without an unresolved marker.".into(),
                    );
                }
            }
            match value.get("activeTabId") {
                None | Some(Value::Null) if tabs.is_empty() => {}
                Some(Value::String(active)) => {
                    active_exists = tabs.iter().any(|tab| tab["id"] == active.as_str());
                }
                _ => return Err("Workspace active tab ID is invalid.".into()),
            }
            if !tabs.is_empty() && !active_exists {
                return Err("Workspace active tab does not exist in its pane.".into());
            }
            return Ok(());
        }
        if value.get("kind").and_then(Value::as_str) == Some("split") {
            if !matches!(
                value.get("axis").and_then(Value::as_str),
                Some("horizontal" | "vertical")
            ) || !value
                .get("ratio")
                .and_then(Value::as_f64)
                .is_some_and(|ratio| ratio.is_finite() && (0.0..=1.0).contains(&ratio))
            {
                return Err("Workspace split axis or ratio is invalid.".into());
            }
            node(
                value
                    .get("first")
                    .ok_or("Workspace split first child is missing.")?,
                node_ids,
                tab_ids,
            )?;
            node(
                value
                    .get("second")
                    .ok_or("Workspace split second child is missing.")?,
                node_ids,
                tab_ids,
            )?;
            return Ok(());
        }
        Err("Workspace contains an invalid pane or split node.".into())
    }
    node(root, &mut node_ids, &mut tab_ids)?;
    if let Some(closed) = layout.get("recentlyClosed") {
        if !closed.is_array() {
            return Err("Workspace recentlyClosed state must be an array.".into());
        }
        for entry in closed.as_array().unwrap() {
            if let Some(tab) = entry.get("tab") {
                node(
                    &serde_json::json!({"id":"closed-pane","tabs":[tab],"activeTabId":tab["id"]}),
                    &mut HashSet::new(),
                    &mut HashSet::new(),
                )?;
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_dashboards(records: &BackupRecords) -> Result<(), String> {
    let spaces = values(records, "records/spaces.json")?
        .iter()
        .filter_map(|space| space["id"].as_str().map(str::to_owned))
        .collect::<HashSet<_>>();
    let declarations = crate::backup_records::backup_widget_declarations(&[]);
    let mut goal_scope = HashMap::<String, Option<String>>::new();
    for goal in values(records, "records/study-goals.json")? {
        goal_scope.insert(
            goal["id"].as_str().ok_or("Goal ID missing.")?.to_owned(),
            goal["spaceId"].as_str().map(str::to_owned),
        );
    }
    let mut note_scope = HashMap::<String, HashSet<String>>::new();
    let mut document_scope = HashMap::<String, HashSet<String>>::new();
    for association in values(records, "records/space-documents.json")? {
        let space = association["spaceId"]
            .as_str()
            .ok_or("Association Space missing.")?;
        let id = association["documentId"]
            .as_str()
            .ok_or("Association document missing.")?;
        let is_note = values(records, "records/notes.json")?
            .iter()
            .any(|item| item["id"] == id);
        let scopes = if is_note {
            &mut note_scope
        } else {
            &mut document_scope
        };
        scopes
            .entry(id.to_owned())
            .or_default()
            .insert(space.to_owned());
    }
    let mut widget_ids = HashSet::new();
    for dashboard in values(records, "records/dashboards.json")? {
        let scope = match dashboard.get("spaceId") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) if spaces.contains(id) => Some(id.as_str()),
            _ => return Err("Dashboard references a missing Space.".into()),
        };
        let layout = dashboard
            .get("layout")
            .ok_or("Dashboard layout is missing.")?;
        if layout
            .get("schemaVersion")
            .is_some_and(|version| version != 1)
        {
            return Err("Unsupported dashboard layout version.".into());
        }
        let widgets = layout["widgets"]
            .as_array()
            .ok_or("Dashboard has no widget list.")?;
        for widget in widgets {
            let instance = widget
                .get("instanceId")
                .or_else(|| widget.get("id"))
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or("Dashboard widget instance ID is missing.")?;
            if !widget_ids.insert((
                dashboard["spaceId"].as_str().map(str::to_owned),
                instance.to_owned(),
            )) {
                return Err(format!(
                    "Dashboard contains duplicate widget instance ID '{instance}'."
                ));
            }
            let widget_type = widget["type"]
                .as_str()
                .ok_or("Dashboard widget type is missing.")?;
            let declaration = declarations
                .iter()
                .find(|item| item.widget_type == widget_type && item.widget_version == 1);
            let Some(declaration) = declaration else {
                if widget["configurationOmitted"] == "unknown-widget-contract"
                    && widget["configuration"].is_null()
                {
                    continue;
                }
                return Err(format!(
                    "Dashboard widget '{instance}' ({widget_type}) has undeclared configuration."
                ));
            };
            if let Some(unresolved) = widget.get("unresolvedReferences") {
                let unresolved = unresolved.as_array().ok_or_else(|| {
                    format!("Dashboard widget '{instance}' unresolved references must be an array.")
                })?;
                for item in unresolved {
                    let pointer = item.get("pointer").and_then(Value::as_str).ok_or_else(|| {
                        format!(
                            "Dashboard widget '{instance}' unresolved reference has no pointer."
                        )
                    })?;
                    let source = item.get("sourceId").and_then(Value::as_str).ok_or_else(|| format!("Dashboard widget '{instance}' unresolved reference has no source ID."))?;
                    uuid::Uuid::parse_str(source).map_err(|_| {
                        format!("Dashboard widget '{instance}' unresolved source ID is invalid.")
                    })?;
                    if !declaration
                        .references
                        .iter()
                        .any(|reference| reference.pointer == pointer)
                        || ![
                            "missing-or-out-of-scope",
                            "omitted-by-selection",
                            "source-missing",
                            "unsupported-resource-kind",
                        ]
                        .contains(&item.get("reason").and_then(Value::as_str).unwrap_or(""))
                    {
                        return Err(format!(
                            "Dashboard widget '{instance}' has an invalid unresolved reference."
                        ));
                    }
                }
            }
            for reference in &declaration.references {
                let pointer = reference
                    .pointer
                    .trim_start_matches('/')
                    .split('/')
                    .collect::<Vec<_>>();
                let mut target = widget.get("configuration");
                for part in &pointer {
                    target = target.and_then(|value| value.get(*part));
                }
                let Some(target) = target else {
                    if reference.required {
                        return Err(format!(
                            "Dashboard widget '{instance}' ({widget_type}) is missing required reference '{}'.",
                            reference.pointer
                        ));
                    }
                    continue;
                };
                if target.is_null() {
                    let unresolved =
                        widget["unresolvedReferences"]
                            .as_array()
                            .is_some_and(|items| {
                                items.iter().any(|item| {
                                    item["pointer"] == reference.pointer
                                        && item["sourceId"].as_str().is_some()
                                })
                            });
                    if !unresolved && reference.required {
                        return Err(format!(
                            "Dashboard widget '{instance}' ({widget_type}) has an unresolved required reference '{}'.",
                            reference.pointer
                        ));
                    }
                    continue;
                }
                let id = target.as_str().ok_or_else(|| format!("Dashboard widget '{instance}' ({widget_type}) has a non-string reference at '{}'.", reference.pointer))?;
                let allowed = match reference.target.as_str() {
                    "space" => spaces.contains(id) && scope.is_none_or(|owner| owner == id),
                    "goal" => goal_scope.get(id).is_some_and(|owner| {
                        scope.is_none_or(|scope_id| owner.as_deref() == Some(scope_id))
                    }),
                    "note" => note_scope.get(id).is_some_and(|owners| {
                        scope.is_none_or(|scope_id| owners.contains(scope_id))
                    }),
                    "document" | "pdf" => document_scope.get(id).is_some_and(|owners| {
                        scope.is_none_or(|scope_id| owners.contains(scope_id))
                    }),
                    "task" => values(records, "records/tasks.json")?.iter().any(|item| {
                        item["id"] == id
                            && scope.is_none_or(|owner| item["spaceId"].as_str() == Some(owner))
                    }),
                    "event" => {
                        values(records, "records/calendar-events.json")?
                            .iter()
                            .any(|item| {
                                item["id"] == id
                                    && scope
                                        .is_none_or(|owner| item["spaceId"].as_str() == Some(owner))
                            })
                    }
                    _ => {
                        return Err(format!(
                            "Dashboard widget '{instance}' declares unsupported reference target '{}'.",
                            reference.target
                        ));
                    }
                };
                if !allowed {
                    let unresolved =
                        widget["unresolvedReferences"]
                            .as_array()
                            .is_some_and(|items| {
                                items.iter().any(|item| {
                                    item["pointer"] == reference.pointer && item["sourceId"] == id
                                })
                            });
                    if !unresolved {
                        return Err(format!(
                            "Dashboard widget '{instance}' ({widget_type}) references missing or out-of-scope {} '{id}'.",
                            reference.target
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

fn validate_preferences(records: &BackupRecords) -> Result<(), String> {
    let envelope = records
        .get("settings/preferences.json")
        .ok_or("Portable preferences are missing.")?;
    if envelope.as_object().is_none_or(|object| object.len() != 2)
        || ![1, 2].contains(&envelope["schemaVersion"].as_u64().unwrap_or(0))
    {
        return Err("Unsupported portable preference schema.".into());
    }
    let values = envelope["values"]
        .as_object()
        .ok_or("Portable preference values are missing.")?;
    if values.contains_key("shortcutOverrides") && envelope["schemaVersion"] != 2 {
        return Err("Shortcut overrides require portable preference schema version 2.".into());
    }
    let allowed = [
        "activeSpaceId",
        "appearance",
        "activityTracking",
        "tasksGlobal",
        "tasksBySpace",
        "calendarGlobal",
        "calendarBySpace",
        "lastWorkspaceBySpace",
        "sidebar",
        "spaceFolders",
        "shortcutOverrides",
        "notifications",
        "libraryView",
    ];
    if values.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("Portable preferences contain an unsupported field.".into());
    }
    let spaces = values_for_records(records, "records/spaces.json")?
        .iter()
        .map(|item| {
            item["id"]
                .as_str()
                .ok_or("Space ID missing.")
                .map(str::to_owned)
        })
        .collect::<Result<HashSet<_>, _>>()?;
    if let Some(active) = values.get("activeSpaceId")
        && !active.is_null() && !active.as_str().is_some_and(|id| spaces.contains(id)) {
            return Err("Active Space preference references a missing Space.".into());
        }
    for (key, calendar) in [("tasksGlobal", false), ("calendarGlobal", true)] {
        if let Some(value) = values.get(key) {
            crate::backup_records::validate_view_settings(value, calendar, &spaces)
                .map_err(|error| format!("Invalid {key} preference: {error}"))?;
        }
    }
    for (key, calendar) in [("tasksBySpace", false), ("calendarBySpace", true)] {
        if let Some(map) = values.get(key) {
            let map = map
                .as_object()
                .ok_or_else(|| format!("{key} preference must be an object."))?;
            for (space, preference) in map {
                uuid::Uuid::parse_str(space)
                    .map_err(|_| format!("{key} contains invalid Space ID '{space}'."))?;
                if !spaces.contains(space) {
                    return Err(format!("{key} references missing Space '{space}'."));
                }
                crate::backup_records::validate_view_settings(preference, calendar, &spaces)
                    .map_err(|error| {
                        format!("Invalid {key} preference for Space '{space}': {error}")
                    })?;
            }
        }
    }
    if let Some(activity) = values.get("activityTracking") {
        crate::persistence::validate_activity_tracking_preferences(activity)?;
    }
    if let Some(shortcuts) = values.get("shortcutOverrides") {
        crate::persistence::validate_shortcut_preferences(shortcuts)?;
    }
    if let Some(notifications) = values.get("notifications") {
        crate::persistence::validate_notification_preferences(notifications)?;
    }
    if let Some(library_view) = values.get("libraryView") { crate::persistence::validate_library_view_preferences(library_view)?; }
    if let Some(sidebar) = values.get("sidebar")
        && (!sidebar["open"].is_boolean()
            || !sidebar["width"]
                .as_f64()
                .is_some_and(|width| (176.0..=320.0).contains(&width)))
        {
            return Err("Portable sidebar preferences are invalid.".into());
        }
    if let Some(folders) = values.get("spaceFolders") {
        crate::persistence::validate_space_folder_preferences(folders)?;
        if folders["spaces"].as_array().is_some_and(|items| items.iter().any(|item| item["id"].as_str().is_some_and(|id| !spaces.contains(id)))) {
            return Err("Portable Space folders reference missing Spaces.".into());
        }
    }
    if let Some(map) = values.get("lastWorkspaceBySpace") {
        let map = map
            .as_object()
            .ok_or("lastWorkspaceBySpace must be an object.")?;
        let workspaces = values_for_records(records, "records/workspaces.json")?;
        for (space, workspace_id) in map {
            if !spaces.contains(space) || !uuid::Uuid::parse_str(space).is_ok() {
                return Err(format!(
                    "Last workspace preference references missing Space '{space}'."
                ));
            }
            let workspace = workspace_id
                .as_str()
                .ok_or("Last workspace ID is invalid.")?;
            if !workspaces
                .iter()
                .any(|item| item["id"] == workspace && item["spaceId"] == space.as_str())
            {
                return Err(format!(
                    "Last workspace '{workspace}' does not belong to Space '{space}'."
                ));
            }
        }
    }
    Ok(())
}

fn values_for_records<'a>(records: &'a BackupRecords, path: &str) -> Result<&'a [Value], String> {
    values(records, path)
}

fn validate_appearance_payloads(
    archive: &mut ZipArchive<File>,
    files: &BTreeMap<String, (u64, String)>,
    records: &BackupRecords,
) -> Result<(), String> {
    let mut theme_files = BTreeMap::<String, HashSet<String>>::new();
    for path in files
        .keys()
        .filter(|path| path.starts_with("appearance/themes/"))
    {
        let remainder = path.strip_prefix("appearance/themes/").unwrap();
        let (id, _) = remainder
            .split_once('/')
            .ok_or("Invalid theme payload path.")?;
        theme_files
            .entry(id.to_owned())
            .or_default()
            .insert(path.clone());
    }
    for (id, paths) in &theme_files {
        let manifest_path = format!("appearance/themes/{id}/manifest.json");
        let css_path = format!("appearance/themes/{id}/theme.css");
        let manifest_bytes = read_bounded_entry(archive, &manifest_path, 20 * 1024 * 1024)?;
        let theme: crate::themes::ThemeManifest = serde_json::from_slice(&manifest_bytes)
            .map_err(|error| format!("Invalid theme manifest for '{id}': {error}"))?;
        crate::themes::validate_manifest(&theme)
            .map_err(|error| format!("Invalid theme '{id}': {error}"))?;
        if theme.id != *id {
            return Err(format!(
                "Theme directory '{id}' does not match its manifest ID."
            ));
        }
        let css = read_bounded_entry(archive, &css_path, 20 * 1024 * 1024)?;
        let css =
            std::str::from_utf8(&css).map_err(|_| format!("Theme '{id}' CSS is not UTF-8."))?;
        crate::themes::validate_css(css, &theme.assets)?;
        let mut expected = HashSet::from([manifest_path, css_path]);
        if let Some(preview) = &theme.preview {
            let path = format!("appearance/themes/{id}/{preview}");
            let bytes = read_bounded_entry(archive, &path, 20 * 1024 * 1024)?;
            if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(format!("Theme '{id}' preview is not a PNG."));
            }
            expected.insert(path);
        }
        for asset in &theme.assets {
            let path = format!("appearance/themes/{id}/{asset}");
            let bytes = read_bounded_entry(archive, &path, 20 * 1024 * 1024)?;
            crate::themes::validate_asset(asset, &bytes)?;
            expected.insert(path);
        }
        if expected != *paths {
            return Err(format!(
                "Theme '{id}' has missing or undeclared package files."
            ));
        }
    }
    let appearance = records
        .get("settings/preferences.json")
        .and_then(|record| record["values"]["appearance"].as_object());
    if let Some(appearance) = appearance {
        let appearance_fields = [
            "version",
            "activeThemeId",
            "theme",
            "material",
            "opacity",
            "blurLevel",
            "wallpaperSource",
            "customWallpaperPath",
            "opacityOverride",
            "materialOverride",
            "blurOverride",
        ];
        if appearance
            .keys()
            .any(|key| !appearance_fields.contains(&key.as_str()))
            || appearance.get("wallpaperSource").and_then(Value::as_str) != Some("theme")
            || !appearance
                .get("customWallpaperPath")
                .is_some_and(Value::is_null)
            || ["opacityOverride", "materialOverride", "blurOverride"]
                .iter()
                .any(|key| {
                    appearance
                        .get(*key)
                        .is_some_and(|value| !value.is_boolean())
                })
        {
            return Err("Portable appearance preferences contain invalid fields.".into());
        }
        let active = appearance
            .get("activeThemeId")
            .and_then(Value::as_str)
            .ok_or("Appearance active theme ID is missing.")?;
        if active != "vellum-default" && !theme_files.contains_key(active) {
            return Err(format!(
                "Selected theme '{active}' is missing from the backup."
            ));
        }
        let theme = appearance.get("theme").and_then(Value::as_str);
        if !matches!(theme, Some("light" | "dark" | "system"))
            || !matches!(
                appearance.get("material").and_then(Value::as_str),
                Some("solid" | "translucent")
            )
            || !appearance
                .get("opacity")
                .and_then(Value::as_f64)
                .is_some_and(|value| (0.0..=1.0).contains(&value))
            || !appearance
                .get("blurLevel")
                .and_then(Value::as_f64)
                .is_some_and(|value| (0.0..=20.0).contains(&value))
            || appearance.get("version").and_then(Value::as_u64) != Some(1)
        {
            return Err("Portable appearance preferences are invalid.".into());
        }
    }
    let snippets = records
        .get("settings/snippets.json")
        .ok_or("CSS snippet settings are missing.")?;
    if snippets.as_object().is_none_or(|object| object.len() != 2) || snippets["schemaVersion"] != 1
    {
        return Err("Unsupported CSS snippet schema.".into());
    }
    let items = snippets["items"]
        .as_array()
        .ok_or("CSS snippets must be an array.")?;
    let preference = serde_json::json!({"version":1,"items":items});
    crate::persistence::validate_css_snippet_preferences(&preference)?;
    let mut expected_snippets = HashSet::new();
    for item in items {
        let id = item["id"].as_str().ok_or("CSS snippet ID is missing.")?;
        crate::themes::validate_snippet_id(id)?;
        let path = format!("appearance/snippets/{id}");
        let bytes = read_bounded_entry(archive, &path, 10 * 1024 * 1024)?;
        crate::themes::validate_snippet_file_bytes(id, &bytes)?;
        expected_snippets.insert(path);
    }
    let actual_snippets = files
        .keys()
        .filter(|path| path.starts_with("appearance/snippets/"))
        .cloned()
        .collect::<HashSet<_>>();
    if actual_snippets != expected_snippets {
        return Err("Backup has missing or unreferenced CSS snippet payloads.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        backup_foundation::WriterGate, backup_manifest::build_manifest, library_root::LibraryRoot,
        persistence::Repository,
    };
    use std::{fs, io::Write, sync::atomic::AtomicBool};
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn workspace_validation_allows_multiple_tab_instances_of_one_resource() {
        let resource_id = uuid::Uuid::new_v4().to_string();
        let note_id = uuid::Uuid::new_v4().to_string();
        let layout = serde_json::json!({
            "version": 1,
            "root": {
                "kind": "pane",
                "id": "pane",
                "activeTabId": "tab-note",
                "tabs": [
                    {"id":"tab-one","resourceKind":"pdf","resourceId":resource_id,"title":"Paper.pdf","viewState":{"pdfPage":2,"zoom":1.25}},
                    {"id":"tab-two","resourceKind":"pdf","resourceId":resource_id,"title":"Paper.pdf","viewState":{"pdfPage":11,"zoom":1.8}},
                    {"id":"tab-note","resourceKind":"note","resourceId":note_id,"title":"Notes","viewState":{"cursor":18,"selectionAnchor":9,"editorMode":"live"}}
                ]
            },
            "recentlyClosed": []
        });
        assert!(validate_workspace_layout(&layout).is_ok());

        let mut invalid_mode = layout.clone();
        invalid_mode["root"]["tabs"][2]["viewState"]["editorMode"] = serde_json::json!("unknown");
        assert!(validate_workspace_layout(&invalid_mode).is_err());
    }

    fn fixture_plan(label: &str) -> (std::path::PathBuf, BuiltManifest) {
        let parent = std::env::temp_dir().join(format!(
            "vellum-inspection-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        repo.create_space("Inspection fixture".into()).unwrap();
        let built = build_manifest(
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
        (parent, built)
    }

    fn record_payloads(plan: &BuiltManifest) -> BTreeMap<String, Vec<u8>> {
        plan.records
            .iter()
            .map(|(path, record)| (path.clone(), serde_json::to_vec(record).unwrap()))
            .collect()
    }

    fn write_archive(path: &Path, mut manifest: Value, mut payloads: BTreeMap<String, Vec<u8>>) {
        if let Some(files) = manifest["files"].as_array_mut() {
            for entry in files {
                if entry["path"].as_str().is_some_and(|path| {
                    path.starts_with("records/") || path.starts_with("settings/")
                }) && let Some(bytes) = payloads.get(entry["path"].as_str().unwrap())
                {
                    entry["size"] = Value::from(bytes.len() as u64);
                    entry["sha256"] = Value::String(format!("{:x}", Sha256::digest(bytes)));
                }
            }
        }
        let file = File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("manifest.json", options).unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        for (name, bytes) in payloads.iter_mut() {
            zip.start_file(name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    fn export_fixture(parent: &Path, plan: &BuiltManifest) -> std::path::PathBuf {
        let destination = parent.join("fixture.velbackup");
        write_archive(&destination, plan.manifest.clone(), record_payloads(plan));
        destination
    }

    #[cfg(unix)]
    fn export_staged_fixture(parent: &Path, plan: &BuiltManifest) -> std::path::PathBuf {
        let destination = parent.join("fixture-with-resources.velbackup");
        backup_export::export_backup(
            plan,
            &parent.join("library"),
            &destination,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        destination
    }

    #[test]
    fn inspects_and_validates_generated_backup() {
        let (parent, plan) = fixture_plan("valid");
        let destination = export_fixture(&parent, &plan);
        let archive_before = fs::read(&destination).unwrap();
        let inspection = inspect_backup(&destination).unwrap();
        assert_eq!(inspection.archive_type, "application-backup");
        assert_eq!(inspection.format_version, 1);
        assert_eq!(
            inspection.application_version.as_deref(),
            Some(env!("CARGO_PKG_VERSION"))
        );
        assert_eq!(inspection.resource_counts.spaces, 1);
        assert!(!inspection.payload_integrity_verified);
        let report = validate_backup(&destination, &AtomicBool::new(false), |_| {}).unwrap();
        assert!(report.inspection.payload_integrity_verified);
        let validated =
            load_validated_backup(&destination, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(validated.report(), &report);
        assert_eq!(validated.records(), &plan.records);
        assert_eq!(validated.manifest(), &plan.manifest);
        assert_eq!(fs::read(&destination).unwrap(), archive_before);
        assert_eq!(
            report.files_verified,
            plan.manifest["files"].as_array().unwrap().len()
        );
        assert_eq!(report.inspection.resource_counts.spaces, 1);
        fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn extracts_note_and_document_payloads_and_rechecks_changed_archive_bytes() {
        use crate::backup_records::PortableReferenceSelection;
        let parent =
            std::env::temp_dir().join(format!("vellum-extract-payloads-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&parent).unwrap();
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let gate = WriterGate::default();
        let repository = Repository::initialize(&root, gate.clone()).unwrap();
        let space = repository.create_space("Payload fixture".into()).unwrap();
        let note = repository
            .create_note(space.id.clone(), "Portable note".into())
            .unwrap();
        let other_space = repository.create_space("Linked Space".into()).unwrap();
        let target = repository.create_note(other_space.id, "Linked note".into()).unwrap();
        let linked_markdown = format!("portable markdown bytes\n[[Linked note]]{{#{}}}\n", target.id);
        repository
            .save_note(note.id.clone(), linked_markdown.clone())
            .unwrap();
        let source_document = parent.join("source.pdf");
        fs::write(&source_document, b"portable pdf bytes").unwrap();
        repository
            .import_documents(
                space.id.clone(),
                vec![source_document.to_string_lossy().into_owned()],
            )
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
                serde_json::json!({"version":1,"activeThemeId":"my-vellum-theme","theme":"dark","material":"solid","opacity":1,"blurLevel":0}).to_string(),
            )
            .unwrap();
        repository
            .save_view_preferences(
                "appearance.css-snippets".into(),
                serde_json::json!({"version":1,"items":[{"id":"portable.css","enabled":true,"order":0}]}).to_string(),
            )
            .unwrap();
        let _permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        let inventory = crate::managed_snapshot::inventory_managed_files(
            root.path(),
            &_permit,
            &AtomicBool::new(false),
        )
        .unwrap();
        let plan = build_manifest(
            &root.database(),
            root.path(),
            &inventory,
            &[],
            &HashMap::<String, PortableReferenceSelection>::new(),
            &[],
            "2026-12-26T00:00:00Z",
            false,
        )
        .unwrap();
        drop(_permit);
        let archive_path = export_staged_fixture(&parent, &plan);
        let validated =
            load_validated_backup(&archive_path, &AtomicBool::new(false), |_| {}).unwrap();
        let extracted = parent.join("extracted");
        fs::create_dir(&extracted).unwrap();
        let inventory = extract_validated_payloads(
            &archive_path,
            &validated,
            &extracted,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(
            fs::read(extracted.join(format!("notes/{}.md", note.id))).unwrap(),
            linked_markdown.as_bytes()
        );
        assert_eq!(
            fs::read(extracted.join("themes/my-vellum-theme/assets/example-wallpaper.svg"))
                .unwrap(),
            include_bytes!("../../theme-template/assets/example-wallpaper.svg")
        );
        assert_eq!(
            fs::read(extracted.join("snippets/portable.css")).unwrap(),
            b".portable { color: red; }"
        );
        assert!(
            inventory
                .iter()
                .any(|entry| entry.path.starts_with("documents/sha256/"))
        );
        let document = validated.records()["records/documents.json"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["storageMode"] == "managed")
            .unwrap();
        assert_eq!(
            fs::read(extracted.join(format!(
                "documents/sha256/{}.bin",
                document["sha256"].as_str().unwrap()
            )))
            .unwrap(),
            b"portable pdf bytes"
        );

        let mut archive = ZipArchive::new(File::open(&archive_path).unwrap()).unwrap();
        let mut payloads = BTreeMap::new();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            let name = entry.name().to_owned();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            payloads.insert(name, bytes);
        }
        drop(archive);
        payloads.remove("manifest.json");
        let payload_path = document["resourcePath"].as_str().unwrap();
        payloads.insert(payload_path.into(), b"changed PDF bytes!".to_vec());
        let corrupted_archive = parent.join("changed-after-validation.velbackup");
        write_archive(&corrupted_archive, validated.manifest().clone(), payloads);
        let corrupted_destination = parent.join("corrupted-extraction");
        fs::create_dir(&corrupted_destination).unwrap();
        let changed_error = extract_validated_payloads(
            &corrupted_archive,
            &validated,
            &corrupted_destination,
            &AtomicBool::new(false),
        )
        .unwrap_err();
        assert!(
            changed_error.contains("changed after validation"),
            "{changed_error}"
        );
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn accepts_safe_optional_directory_entries() {
        let (parent, plan) = fixture_plan("directories");
        let destination = parent.join("directories.velbackup");
        let mut zip = ZipWriter::new(File::create(&destination).unwrap());
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.add_directory("records/", options).unwrap();
        zip.add_directory("settings/", options).unwrap();
        zip.start_file("manifest.json", options).unwrap();
        zip.write_all(&serde_json::to_vec(&plan.manifest).unwrap())
            .unwrap();
        for (path, bytes) in record_payloads(&plan) {
            zip.start_file(path, options).unwrap();
            zip.write_all(&bytes).unwrap();
        }
        zip.finish().unwrap();
        validate_backup(&destination, &AtomicBool::new(false), |_| {}).unwrap();
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn rejects_truncated_and_corrupt_archives() {
        let (parent, plan) = fixture_plan("corrupt");
        let valid = export_fixture(&parent, &plan);
        let truncated = parent.join("truncated.velbackup");
        fs::write(&truncated, b"PK\x03\x04truncated").unwrap();
        assert!(
            inspect_backup(&truncated)
                .unwrap_err()
                .contains("Invalid ZIP archive")
        );

        let mut payloads = record_payloads(&plan);
        payloads.insert("resources/test.bin".into(), b"bad".to_vec());
        let mut manifest = plan.manifest.clone();
        let files = manifest["files"].as_array_mut().unwrap();
        files.push(serde_json::json!({"path":"resources/test.bin","size":3,"sha256":format!("{:x}",Sha256::digest(b"good"))}));
        let corrupt = parent.join("corrupt.velbackup");
        write_archive(&corrupt, manifest, payloads);
        assert!(
            validate_backup(&corrupt, &AtomicBool::new(false), |_| {})
                .unwrap_err()
                .contains("SHA-256")
        );
        assert!(load_validated_backup(&corrupt, &AtomicBool::new(false), |_| {}).is_err());
        assert_eq!(inspect_backup(&valid).unwrap().resource_counts.spaces, 1);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn rejects_incompatible_archive_versions_and_distinguishes_package_types() {
        let parent =
            std::env::temp_dir().join(format!("vellum-inspection-types-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&parent).unwrap();
        let base = serde_json::json!({"format":"org.vellum.application-backup","formatVersion":1,"minimumReaderVersion":1,"archiveType":"application-backup","archiveId":uuid::Uuid::new_v4().to_string(),"externalDocuments":"selected-only","completeness":"complete","integrity":{"algorithm":"sha256","scope":"all-listed-files"},"files":[]});
        let wrong_version = parent.join("future.velbackup");
        let mut future = base.clone();
        future["formatVersion"] = Value::from(2);
        write_archive(&wrong_version, future, BTreeMap::new());
        assert!(
            inspect_backup(&wrong_version)
                .unwrap_err()
                .contains("Unsupported .velbackup format version")
        );
        let space = parent.join("space.vel");
        let mut space_manifest = base.clone();
        space_manifest["format"] = Value::String("org.vellum.space-archive".into());
        space_manifest["archiveType"] = Value::String("space".into());
        write_archive(&space, space_manifest, BTreeMap::new());
        assert!(
            inspect_backup(&space)
                .unwrap_err()
                .contains(".vel Space archive")
        );
        let theme = parent.join("theme.veltheme");
        let theme_manifest = serde_json::json!({"formatVersion":1,"id":"sample","compatibleThemeApiVersion":"1","stylesheet":"theme.css"});
        let mut zip = ZipWriter::new(File::create(&theme).unwrap());
        zip.start_file("manifest.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&theme_manifest).unwrap())
            .unwrap();
        zip.finish().unwrap();
        assert!(
            inspect_backup(&theme)
                .unwrap_err()
                .contains(".veltheme package")
        );
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn rejects_traversal_and_normalized_path_collisions() {
        let parent =
            std::env::temp_dir().join(format!("vellum-inspection-paths-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&parent).unwrap();
        let base = serde_json::json!({"format":"org.vellum.application-backup","formatVersion":1,"minimumReaderVersion":1,"archiveType":"application-backup","archiveId":uuid::Uuid::new_v4().to_string(),"externalDocuments":"selected-only","completeness":"complete","integrity":{"algorithm":"sha256","scope":"all-listed-files"}});
        for (name, paths) in [
            ("traversal.velbackup", vec!["../outside"]),
            (
                "collision.velbackup",
                vec![
                    "appearance/snippets/café.css",
                    "appearance/snippets/cafe\u{301}.css",
                ],
            ),
            (
                "case.velbackup",
                vec!["appearance/snippets/A.css", "appearance/snippets/a.css"],
            ),
        ] {
            let mut manifest = base.clone();
            manifest["files"] = Value::Array(paths.iter().map(|path| serde_json::json!({"path":path,"size":0,"sha256":format!("{:x}",Sha256::digest(b""))})).collect());
            let payloads = paths
                .iter()
                .map(|path| (path.to_string(), Vec::new()))
                .collect();
            let archive = parent.join(name);
            write_archive(&archive, manifest, payloads);
            assert!(inspect_backup(&archive).is_err(), "{name}");
        }
        #[cfg(unix)]
        {
            let symlink = parent.join("symlink.velbackup");
            let mut zip = ZipWriter::new(File::create(&symlink).unwrap());
            zip.start_file("manifest.json", SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"{}").unwrap();
            zip.start_file(
                "payload",
                SimpleFileOptions::default().unix_permissions(0o120777),
            )
            .unwrap();
            zip.write_all(b"target").unwrap();
            zip.finish().unwrap();
            let mut bytes = fs::read(&symlink).unwrap();
            let mut index = 0;
            let mut patched = false;
            while index + 46 <= bytes.len() {
                if &bytes[index..index + 4] == b"PK\x01\x02" {
                    let name_len =
                        u16::from_le_bytes([bytes[index + 28], bytes[index + 29]]) as usize;
                    let name = &bytes[index + 46..index + 46 + name_len];
                    if name == b"payload" {
                        bytes[index + 5] = 3;
                        let attrs = ((0o120777u32) << 16).to_le_bytes();
                        bytes[index + 38..index + 42].copy_from_slice(&attrs);
                        patched = true;
                        break;
                    }
                    index += 46 + name_len;
                } else {
                    index += 1;
                }
            }
            assert!(patched);
            fs::write(&symlink, bytes).unwrap();
            assert!(
                inspect_backup(&symlink)
                    .unwrap_err()
                    .contains("symlink or special")
            );
        }
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn rejects_missing_and_unexpected_zip_entries() {
        let (parent, plan) = fixture_plan("entry-set");
        let manifest = plan.manifest.clone();
        let mut missing = record_payloads(&plan);
        missing.remove("records/tasks.json");
        let missing_path = parent.join("missing-entry.velbackup");
        write_archive(&missing_path, manifest.clone(), missing);
        assert!(
            inspect_backup(&missing_path)
                .unwrap_err()
                .contains("missing or unexpected ZIP entries")
        );

        let mut unexpected = record_payloads(&plan);
        unexpected.insert("unlisted.bin".into(), b"extra".to_vec());
        let unexpected_path = parent.join("unexpected-entry.velbackup");
        write_archive(&unexpected_path, manifest, unexpected);
        assert!(
            inspect_backup(&unexpected_path)
                .unwrap_err()
                .contains("missing or unexpected ZIP entries")
        );
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn rejects_invalid_record_relationship_and_supports_cancellation() {
        let (parent, plan) = fixture_plan("records");
        let mut payloads = record_payloads(&plan);
        payloads.get_mut("records/tasks.json").map(|bytes| {
            let mut value: Value = serde_json::from_slice(bytes).unwrap();
            value["items"].as_array_mut().unwrap().push(serde_json::json!({"id":uuid::Uuid::new_v4().to_string(),"spaceId":uuid::Uuid::new_v4().to_string(),"title":"Bad scope","description":"","status":"pending","priority":"none","createdAt":1,"updatedAt":1,"completedAt":null,"dueDate":null,"scheduledStart":null,"scheduledEnd":null}));
            *bytes = serde_json::to_vec(&value).unwrap();
        });
        let invalid = parent.join("bad-relationship.velbackup");
        write_archive(&invalid, plan.manifest.clone(), payloads);
        assert!(
            validate_backup(&invalid, &AtomicBool::new(false), |_| {})
                .unwrap_err()
                .contains("Task references a missing Space")
        );
        assert!(load_validated_backup(&invalid, &AtomicBool::new(false), |_| {}).is_err());

        let valid = export_fixture(&parent, &plan);
        let cancel = AtomicBool::new(false);
        let report = validate_backup(&valid, &cancel, |progress| {
            if progress.bytes_completed > 0 {
                cancel.store(true, Ordering::Release);
            }
        });
        assert!(report.unwrap_err().contains("cancelled"));
        assert!(
            load_validated_backup(&valid, &cancel, |_| {})
                .unwrap_err()
                .contains("cancelled")
        );
        let cancel_during_load = AtomicBool::new(false);
        assert!(
            load_validated_backup(&valid, &cancel_during_load, |progress| {
                if progress.bytes_completed > 0 {
                    cancel_during_load.store(true, Ordering::Release);
                }
            })
            .unwrap_err()
            .contains("cancelled")
        );
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn inspection_never_changes_active_library_files() {
        let (parent, plan) = fixture_plan("preserve");
        let active = parent.join("library/active-marker");
        fs::write(&active, b"library data").unwrap();
        let before = fs::read(&active).unwrap();
        let archive = export_fixture(&parent, &plan);
        validate_backup(&archive, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(fs::read(active).unwrap(), before);
        fs::remove_dir_all(parent).unwrap();
    }
}
