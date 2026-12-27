use crate::persistence::Repository;
use fs2::available_space;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use uuid::Uuid;
use zip::{ZipArchive, read::ZipFile};

const FORMAT: &str = "org.vellum.space-archive";
const VERSION: u32 = 1;
const MAX_ENTRIES: usize = 100_000;
const MAX_MANIFEST: u64 = 4 * 1024 * 1024;
const MAX_FILE: u64 = 16 * 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 100 * 1024 * 1024 * 1024;
const BUFFER: usize = 128 * 1024;

fn has_closing_tick_run(text: &str, expected: usize) -> bool {
    let mut index = 0;
    while index < text.len() {
        if text[index..].starts_with('`') {
            let count = text[index..].bytes().take_while(|byte| *byte == b'`').count();
            if count == expected { return true; }
            index += count;
        } else { index += text[index..].chars().next().unwrap().len_utf8(); }
    }
    false
}

fn remap_wiki_links(content: &str, ids: &HashMap<String, String>, included_notes: &HashSet<String>, missing: &mut HashMap<String, String>) -> String {
    let mut output = String::with_capacity(content.len());
    let mut fence: Option<(u8, usize)> = None;
    let mut inline: Option<usize> = None;
    let mut offset = 0;
    for line in content.split_inclusive('\n') {
        let line_offset = offset;
        offset += line.len();
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();
        let marker = if indent <= 3 {
            let bytes = trimmed.as_bytes();
            let first = bytes.first().copied().unwrap_or_default();
            let count = bytes.iter().take_while(|byte| **byte == first).count();
            if (first == b'`' || first == b'~') && count >= 3 { Some((first, count)) } else { None }
        } else { None };
        if let Some((kind, minimum)) = fence {
            if let Some((found, count)) = marker {
                if found == kind && count >= minimum && trimmed[count..].trim().is_empty() { fence = None; }
            }
            output.push_str(line);
            continue;
        }
        if inline.is_none() {
            if let Some(marker) = marker { fence = Some(marker); output.push_str(line); continue; }
            if indent >= 4 || line.starts_with('\t') { output.push_str(line); continue; }
        }
        let mut index = 0;
        while index < line.len() {
            if let Some(delimiter) = inline {
                if line[index..].starts_with('`') {
                    let count = line[index..].bytes().take_while(|byte| *byte == b'`').count();
                    output.push_str(&line[index..index + count]);
                    index += count;
                    if count == delimiter { inline = None; }
                } else {
                    let character = line[index..].chars().next().unwrap();
                    output.push(character);
                    index += character.len_utf8();
                }
                continue;
            }
            if line[index..].starts_with('`') {
                let count = line[index..].bytes().take_while(|byte| *byte == b'`').count();
                if has_closing_tick_run(&content[line_offset + index + count..], count) { inline = Some(count); }
                output.push_str(&line[index..index + count]); index += count; continue;
            }
            if line[index..].starts_with("[[") {
                if let Some(close) = line[index + 2..].find("]]{#") {
                    let id_start = index + 2 + close + 4;
                    let id_end = id_start + 36;
                    if let Some(id) = line.get(id_start..id_end) {
                        if !line[index + 2..index + 2 + close].contains('[') && !line[index + 2..index + 2 + close].contains(']') && Uuid::parse_str(id).is_ok() && line.get(id_end..id_end + 1) == Some("}") {
                            output.push_str(&line[index..id_start]);
                            let normalized = id.to_ascii_lowercase();
                            let replacement = if included_notes.contains(&normalized) { ids.get(&normalized).cloned().unwrap_or(normalized) } else { missing.entry(normalized).or_insert_with(|| Uuid::new_v4().to_string()).clone() };
                            output.push_str(&replacement);
                            index = id_end;
                            continue;
                        }
                    }
                }
            }
            if line[index..].starts_with("](vellum-pdf/") {
                let id_start = index + "](vellum-pdf/".len();
                let id_end = id_start + 36;
                if let Some(id) = line.get(id_start..id_end) {
                    if Uuid::parse_str(id).is_ok() && line.get(id_end..).is_some_and(|rest| rest.starts_with("#page=") && rest[6..].find(')').is_some_and(|end| end > 0 && rest[6..6 + end].bytes().all(|byte| byte.is_ascii_digit()))) {
                        output.push_str(&line[index..id_start]);
                        let normalized = id.to_ascii_lowercase();
                        let replacement = ids.get(&normalized).cloned().unwrap_or_else(|| missing.entry(normalized).or_insert_with(|| Uuid::new_v4().to_string()).clone());
                        output.push_str(&replacement);
                        index = id_end;
                        continue;
                    }
                }
            }
            let character = line[index..].chars().next().unwrap();
            output.push(character);
            index += character.len_utf8();
        }
    }
    output
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceImportRequest {
    pub import_id: String,
    pub archive_path: String,
    pub new_space_name: Option<String>,
    #[serde(default)]
    pub reference_roots: HashMap<String, String>,
    #[serde(default)]
    pub widget_reference_declarations: Vec<WidgetReferenceDeclaration>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetReferenceDeclaration {
    pub widget_type: String,
    pub widget_version: u32,
    pub reference_contract_version: u32,
    pub references: Vec<WidgetReference>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetReference {
    pub pointer: String,
    pub target: String,
    pub required: bool,
    pub on_missing: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceImportInspection {
    pub archive_id: String,
    pub format_version: u32,
    pub archive_bytes: u64,
    pub reference_roots: Vec<String>,
    pub included_records: Vec<String>,
    pub mode: String,
    pub space_name: String,
    pub entry_count: usize,
    pub uncompressed_bytes: u64,
    pub feature_flags: Vec<String>,
    pub resources: Vec<ImportResourceSummary>,
    pub warnings: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResourceSummary {
    pub kind: String,
    pub title: String,
    pub availability: String,
    pub bytes: u64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceImportPreflight {
    pub inspection: SpaceImportInspection,
    pub space_name_conflict: bool,
    pub required_bytes: u64,
    pub available_bytes: u64,
    pub warnings: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceImportProgress {
    pub import_id: String,
    pub phase: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceImportResult {
    pub import_id: String,
    pub space_id: String,
    pub space_name: String,
    pub remapped_records: usize,
    pub unresolved_resources: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DigestEntry {
    path: String,
    size: u64,
    sha256: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    format_version: u32,
    minimum_reader_version: u32,
    archive_id: String,
    archive_type: String,
    created_at: String,
    export_mode: String,
    features: Vec<String>,
    space_id: String,
    #[serde(default)]
    reference_roots: Vec<Value>,
    files: Vec<DigestEntry>,
    integrity: Value,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    import_id: String,
    sequence: u64,
    archive_sha256: String,
    state: String,
    stage_relative: String,
    files: Vec<JournalFile>,
    space_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalFile {
    staged_relative: String,
    destination_relative: String,
    sha256: String,
    created: bool,
}

fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err("Space import cancelled.".into())
    } else {
        Ok(())
    }
}
pub(crate) fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains('\0')
        && path.split('/').count() <= 32
        && path.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.contains(':')
                && !part.ends_with('.')
                && !part.ends_with(' ')
                && !matches!(
                    part.to_ascii_uppercase().as_str(),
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
                )
        })
}
fn known_package_path(path: &str) -> bool {
    if matches!(
        path,
        "space.json"
            | "records/notes.json"
            | "records/documents.json"
            | "records/workspaces.json"
            | "records/note-templates.json"
            | "records/tasks.json"
            | "records/calendar-events.json"
            | "records/reminders.json"
            | "records/tags.json"
            | "records/resource-tags.json"
            | "records/favorites.json"
            | "records/dashboard.json"
            | "records/study-goals.json"
            | "records/activity/sessions.json"
            | "records/activity/segments.json"
    ) {
        return true;
    }
    let parts = path.split('/').collect::<Vec<_>>();
    if parts.len() == 3 && parts[0] == "resources" && parts[1] == "notes" {
        return parts[2]
            .strip_suffix(".md")
            .is_some_and(|id| Uuid::parse_str(id).is_ok());
    }
    if parts.len() == 5
        && parts[0] == "resources"
        && parts[1] == "documents"
        && parts[2] == "sha256"
        && parts[3].len() == 2
    {
        if let Some((hash, extension)) = parts[4].rsplit_once('.') {
            return hash.len() == 64
                && hash.starts_with(parts[3])
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                && !extension.is_empty()
                && extension.len() <= 16
                && extension.bytes().all(|b| b.is_ascii_alphanumeric());
        }
    }
    false
}
fn hash_path(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0; BUFFER];
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}
fn publish_no_replace(staged: &Path, destination: &Path) -> Result<(), String> {
    let mut last = None;
    for delay in [0u64, 80, 160, 320] {
        if delay > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
        match fs::hard_link(staged, destination) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err("Import destination already exists; no files were overwritten.".into());
            }
            Err(error) => last = Some(error),
        }
    }
    Err(format!(
        "Unable to publish imported content without replacement after bounded retries: {}",
        last.map(|e| e.to_string()).unwrap_or_default()
    ))
}
fn safe_managed_destination(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let parts = relative.split('/').collect::<Vec<_>>();
    let notes_path = parts.len() == 2
        && parts[0] == "notes"
        && parts[1]
            .strip_suffix(".md")
            .is_some_and(|id| Uuid::parse_str(id).is_ok());
    let document_path = parts.len() == 3
        && parts[0] == "documents"
        && parts[1] == "sha256"
        && parts[2].rsplit_once('.').is_some_and(|(hash, ext)| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                && !ext.is_empty()
                && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        });
    if !valid_path(relative) || !(notes_path || document_path) {
        return Err("Import journal contains an unauthorized destination.".into());
    }
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let destination = root.join(relative);
    let parent = destination
        .parent()
        .ok_or("Managed destination has no parent.")?;
    let mut current = root.to_path_buf();
    for component in Path::new(relative).components() {
        if let Component::Normal(part) = component {
            current.push(part);
            if current == destination {
                break;
            }
            if let Ok(metadata) = fs::symlink_metadata(&current) {
                if metadata.file_type().is_symlink() || !metadata.is_dir() {
                    return Err(
                        "Managed destination has a symlink or non-directory component.".into(),
                    );
                }
            }
        }
    }
    let canonical_parent = parent
        .canonicalize()
        .map_err(|e| format!("Managed destination parent is unavailable: {e}"))?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err("Managed destination escaped the application data directory.".into());
    }
    if let Ok(metadata) = fs::symlink_metadata(&destination) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("Managed destination is not a regular file.".into());
        }
    }
    Ok(destination)
}
fn validate_managed_roots(root: &Path) -> Result<(), String> {
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    for name in ["notes", "documents"] {
        let path = root.join(name);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|e| format!("Managed storage directory is unavailable: {e}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("Managed storage directory cannot be a symlink or special file.".into());
        }
        if !path
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(&canonical_root)
        {
            return Err("Managed storage directory escaped the application data directory.".into());
        }
    }
    Ok(())
}
fn archive_digest(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Unable to open archive: {e}"))?;
    let mut sha = Sha256::new();
    let mut buffer = [0; BUFFER];
    loop {
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        sha.update(&buffer[..n]);
    }
    Ok(format!("{:x}", sha.finalize()))
}
fn read_json(zip: &mut ZipArchive<File>, path: &str, max: u64) -> Result<Value, String> {
    let entry = zip
        .by_name(path)
        .map_err(|e| format!("Required package file {path} is missing: {e}"))?;
    if entry.size() > max {
        return Err(format!("Package record {path} exceeds its size limit."));
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max {
        return Err(format!("Package record {path} exceeds its size limit."));
    }
    serde_json::from_slice(&bytes).map_err(|e| format!("Malformed JSON in {path}: {e}"))
}
fn inspect_file(path: &Path) -> Result<(Manifest, BTreeMap<String, DigestEntry>, u64), String> {
    let file = File::open(path).map_err(|e| format!("Unable to open archive: {e}"))?;
    let mut zip = ZipArchive::new(file).map_err(|e| format!("Invalid ZIP archive: {e}"))?;
    if zip.len() == 0 || zip.len() > MAX_ENTRIES {
        return Err("Archive entry count is outside supported limits.".into());
    }
    let manifest_entry = zip
        .by_name("manifest.json")
        .map_err(|e| format!("Manifest missing: {e}"))?;
    if manifest_entry.size() > MAX_MANIFEST {
        return Err("Manifest exceeds 4 MiB.".into());
    }
    drop(manifest_entry);
    let manifest_value = read_json(&mut zip, "manifest.json", MAX_MANIFEST)?;
    let manifest: Manifest =
        serde_json::from_value(manifest_value).map_err(|e| format!("Malformed manifest: {e}"))?;
    validate_private_fields(&json!(manifest.reference_roots))?;
    if manifest.format != FORMAT
        || manifest.format_version != VERSION
        || manifest.minimum_reader_version > VERSION
        || manifest.archive_type != "space"
    {
        return Err("Unsupported .vel format or reader version.".into());
    }
    let supported = [
        "markdown",
        "documents",
        "workspaces",
        "tasks",
        "calendar",
        "dashboard",
        "studyGoals",
        "activityHistory",
        "tagsAndFavorites",
        "noteTemplates",
    ];
    if manifest
        .features
        .iter()
        .any(|feature| !supported.contains(&feature.as_str()))
    {
        return Err("Archive declares an unsupported required feature.".into());
    }
    if Uuid::parse_str(&manifest.archive_id).is_err()
        || Uuid::parse_str(&manifest.space_id).is_err()
    {
        return Err("Manifest contains an invalid UUID.".into());
    }
    if manifest.integrity.get("algorithm").and_then(Value::as_str) != Some("sha256")
        || manifest.integrity.get("scope").and_then(Value::as_str) != Some("all-listed-files")
    {
        return Err("Unsupported archive integrity declaration.".into());
    }
    let mut listed = BTreeMap::new();
    let mut folded = HashSet::new();
    let mut sum = 0u64;
    for entry in &manifest.files {
        if !valid_path(&entry.path)
            || !known_package_path(&entry.path)
            || entry.path == "manifest.json"
            || entry.size > MAX_FILE
            || entry.sha256.len() != 64
            || !entry
                .sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(format!(
                "Manifest contains an unsafe path, size, or digest: {}",
                entry.path
            ));
        }
        if !folded.insert(entry.path.to_lowercase())
            || listed.insert(entry.path.clone(), entry.clone()).is_some()
        {
            return Err("Manifest contains duplicate normalized paths.".into());
        }
        sum = sum
            .checked_add(entry.size)
            .ok_or("Archive size overflow.")?;
        if sum > MAX_TOTAL {
            return Err("Archive exceeds the default 100 GiB payload budget.".into());
        }
    }
    if listed.len() + 1 != zip.len() {
        return Err("ZIP entries and manifest file list do not match.".into());
    }
    let mut zip_paths = HashSet::new();
    let mut zip_folded = HashSet::new();
    for index in 0..zip.len() {
        let entry = zip.by_index(index).map_err(|e| e.to_string())?;
        validate_zip_entry(&entry)?;
        if !matches!(
            entry.compression(),
            zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated
        ) {
            return Err("Archive uses an unsupported compression method.".into());
        }
        let name = entry.name().to_owned();
        if name == "manifest.json" {
            continue;
        }
        if !valid_path(&name)
            || !zip_paths.insert(name.clone())
            || !zip_folded.insert(name.to_lowercase())
            || !listed.contains_key(&name)
        {
            return Err("ZIP contains unsafe, duplicate, or unlisted entries.".into());
        }
        if entry.size() != listed[&name].size {
            return Err("ZIP and manifest uncompressed sizes differ.".into());
        }
    }
    for item in listed.values() {
        let mut entry = zip.by_name(&item.path).map_err(|e| e.to_string())?;
        let mut sha = Sha256::new();
        let mut buffer = [0; BUFFER];
        let mut nbytes = 0u64;
        loop {
            let n = entry
                .read(&mut buffer)
                .map_err(|e| format!("Corrupt ZIP payload {}: {e}", item.path))?;
            if n == 0 {
                break;
            }
            nbytes = nbytes
                .checked_add(n as u64)
                .ok_or("Payload length overflow.")?;
            if nbytes > item.size || nbytes > MAX_FILE {
                return Err("ZIP payload exceeded declared size.".into());
            }
            sha.update(&buffer[..n]);
        }
        if nbytes != item.size || format!("{:x}", sha.finalize()) != item.sha256 {
            return Err(format!("SHA-256 or length check failed for {}.", item.path));
        }
    }
    Ok((manifest, listed, sum))
}
#[cfg(unix)]
pub(crate) fn validate_zip_entry<R: Read>(entry: &ZipFile<'_, R>) -> Result<(), String> {
    let mode = entry.unix_mode().unwrap_or(0);
    if mode != 0 && (mode & 0o170000) != 0 && (mode & 0o170000) != 0o100000 {
        return Err("Archive contains a symlink or special file.".into());
    }
    if entry.encrypted() {
        return Err("Encrypted ZIP entries are unsupported.".into());
    }
    Ok(())
}
#[cfg(not(unix))]
pub(crate) fn validate_zip_entry<R: Read>(entry: &ZipFile<'_, R>) -> Result<(), String> {
    if entry.encrypted() {
        Err("Encrypted ZIP entries are unsupported.".into())
    } else {
        Ok(())
    }
}

fn package_json(zip_path: &Path, path: &str) -> Result<Value, String> {
    let mut zip = ZipArchive::new(File::open(zip_path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    read_json(&mut zip, path, MAX_FILE.min(256 * 1024 * 1024))
}
fn records(value: Value, path: &str) -> Result<Vec<Value>, String> {
    if value.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err(format!("Unsupported record schema in {path}."));
    }
    let items = value
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Record list missing in {path}."))?;
    Ok(items.clone())
}
pub(crate) fn validate_private_fields(value: &Value) -> Result<(), String> {
    match value {
        Value::Array(items) => {
            for item in items {
                validate_private_fields(item)?;
            }
        }
        Value::Object(object) => {
            for (key, item) in object {
                let normalized = key.to_ascii_lowercase();
                if [
                    "externalpath",
                    "absolutepath",
                    "sourcepath",
                    "rootpath",
                    "machinename",
                    "dataroot",
                ]
                .contains(&normalized.as_str())
                    || ["credential", "password", "secret", "access_token"]
                        .iter()
                        .any(|needle| normalized.contains(needle))
                {
                    return Err(format!(
                        "Archive contains a prohibited machine path or secret field: {key}"
                    )
                    .into());
                }
                validate_private_fields(item)?;
            }
        }
        Value::String(text) => {
            let windows_absolute = text.as_bytes().get(1) == Some(&b':')
                && text
                    .as_bytes()
                    .get(2)
                    .is_some_and(|b| *b == b'/' || *b == b'\\');
            if text.starts_with("file://") || text.starts_with('/') || windows_absolute {
                return Err("Archive contains an absolute machine path.".into());
            }
        }
        _ => {}
    }
    Ok(())
}
pub(crate) fn validate_workspace_references(
    value: &Value,
    notes: &HashSet<String>,
    documents: &HashSet<String>,
) -> Result<(), String> {
    match value {
        Value::Array(items) => {
            for item in items {
                validate_workspace_references(item, notes, documents)?;
            }
        }
        Value::Object(object) => {
            if let Some(kind) = object.get("resourceKind").and_then(Value::as_str) {
                match object.get("resourceId") {
                    Some(Value::String(source)) => {
                        if Uuid::parse_str(source).is_err() {
                            return Err("Workspace contains a malformed resource UUID.".into());
                        }
                        let valid = match kind {
                            "note" => notes.contains(source),
                            "pdf" | "document" => documents.contains(source),
                            _ => false,
                        };
                        if !valid {
                            return Err(
                                "Workspace resource reference has a missing or mismatched target."
                                    .into(),
                            );
                        }
                        if object.contains_key("unresolved") {
                            return Err(
                                "Workspace resource cannot be both resolved and unresolved.".into(),
                            );
                        }
                    }
                    Some(Value::Null) => {
                        let unresolved =
                            object.get("unresolved").and_then(Value::as_object).ok_or(
                                "Workspace has a dangling reference without an unresolved marker.",
                            )?;
                        let source = unresolved
                            .get("sourceId")
                            .and_then(Value::as_str)
                            .ok_or("Unresolved workspace reference has no source ID.")?;
                        Uuid::parse_str(source)
                            .map_err(|_| "Unresolved workspace source ID is malformed.")?;
                    }
                    _ => return Err("Workspace resource reference is malformed.".into()),
                }
            }
            for child in object.values() {
                validate_workspace_references(child, notes, documents)?;
            }
        }
        _ => {}
    }
    Ok(())
}
pub(crate) fn validate_record_shapes(
    notes: &[Value],
    docs: &[Value],
    workspaces: &[Value],
    tasks: &[Value],
    events: &[Value],
    goals: &[Value],
    sessions: &[Value],
    segments: &[Value],
) -> Result<(), String> {
    for note in notes {
        if note.get("title").and_then(Value::as_str).is_none()
            || note.get("createdAt").and_then(Value::as_i64).is_none()
            || note.get("updatedAt").and_then(Value::as_i64).is_none()
        {
            return Err("Malformed note record.".into());
        }
    }
    for doc in docs {
        if doc.get("title").and_then(Value::as_str).is_none()
            || !matches!(
                doc.get("sourceMode").and_then(Value::as_str),
                Some("managed" | "referenced")
            )
            || doc.get("availability").and_then(Value::as_str).is_none()
        {
            return Err("Malformed document record.".into());
        }
    }
    for workspace in workspaces {
        if workspace.get("name").and_then(Value::as_str).is_none()
            || workspace.get("layout").is_none()
            || workspace
                .get("layoutVersion")
                .and_then(Value::as_i64)
                .is_none()
        {
            return Err("Malformed workspace record.".into());
        }
    }
    for task in tasks {
        if task.get("title").and_then(Value::as_str).is_none()
            || task.get("description").and_then(Value::as_str).is_none()
            || !matches!(
                task.get("status").and_then(Value::as_str),
                Some("pending" | "in_progress" | "completed")
            )
            || !matches!(
                task.get("priority").and_then(Value::as_str),
                Some("none" | "low" | "medium" | "high")
            )
        {
            return Err("Malformed task record.".into());
        }
    }
    for event in events {
        let start = event
            .get("startAt")
            .and_then(Value::as_i64)
            .ok_or("Calendar event has no valid start time.")?;
        let end = event
            .get("endAt")
            .and_then(Value::as_i64)
            .ok_or("Calendar event has no valid end time.")?;
        let all_day = event
            .get("allDay")
            .and_then(Value::as_bool)
            .ok_or("Calendar event has no all-day flag.")?;
        if (all_day && end < start) || (!all_day && end <= start) {
            return Err("Calendar event time range is invalid.".into());
        }
        if let Some(rule) = event.get("recurrence").filter(|value| !value.is_null()) {
            let rule = serde_json::from_value::<crate::planning::RecurrenceRule>(rule.clone()).map_err(|_| "Calendar event recurrence is invalid.")?;
            crate::planning::validate_recurrence(Some(&rule))?;
        }
    }
    for goal in goals {
        let period = goal
            .get("period")
            .and_then(Value::as_str)
            .ok_or("Study goal period missing.")?;
        let target = goal
            .get("targetDuration")
            .and_then(Value::as_i64)
            .ok_or("Study goal target missing.")?;
        if !matches!(period, "daily" | "weekly")
            || target <= 0
            || target > if period == "daily" { 86_400 } else { 604_800 }
        {
            return Err("Study goal target is invalid.".into());
        }
    }
    for session in sessions {
        let start = session
            .get("startedAt")
            .and_then(Value::as_i64)
            .ok_or("Session start missing.")?;
        if session
            .get("endedAt")
            .is_some_and(|end| !end.is_null() && end.as_i64().is_none())
            || session
                .get("endedAt")
                .and_then(Value::as_i64)
                .is_some_and(|end| end < start)
            || session
                .get("activeDuration")
                .and_then(Value::as_i64)
                .is_none_or(|value| value < 0)
            || session
                .get("pausedDuration")
                .and_then(Value::as_i64)
                .is_none_or(|value| value < 0)
            || !matches!(
                session.get("source").and_then(Value::as_str),
                Some("automatic" | "manual")
            )
        {
            return Err("Study session record is invalid.".into());
        }
    }
    for segment in segments {
        let start = segment
            .get("startedAt")
            .and_then(Value::as_i64)
            .ok_or("Segment start missing.")?;
        let checkpoint = segment
            .get("lastCheckpointAt")
            .and_then(Value::as_i64)
            .ok_or("Segment checkpoint missing.")?;
        if checkpoint < start
            || segment
                .get("endedAt")
                .and_then(Value::as_i64)
                .is_some_and(|end| end < start)
        {
            return Err("Activity segment range is invalid.".into());
        }
    }
    Ok(())
}
fn id(item: &Value) -> Result<String, String> {
    let value = item
        .get("id")
        .and_then(Value::as_str)
        .ok_or("Record has no ID.")?
        .to_owned();
    Uuid::parse_str(&value).map_err(|_| format!("Invalid record UUID {value}."))?;
    Ok(value)
}
fn collect_ids(
    items: &[Value],
    map: &mut HashMap<String, String>,
    count: &mut usize,
) -> Result<(), String> {
    for item in items {
        let old = id(item)?;
        if map.contains_key(&old) {
            return Err(format!("Duplicate source ID {old}."));
        }
        map.insert(old, Uuid::new_v4().to_string());
        *count += 1;
    }
    Ok(())
}
fn collect_layout_ids(
    value: &Value,
    map: &mut HashMap<String, String>,
    count: &mut usize,
    dashboard: bool,
) -> Result<(), String> {
    match value {
        Value::Array(items) => {
            for item in items {
                collect_layout_ids(item, map, count, dashboard)?;
            }
        }
        Value::Object(object) => {
            let source = if dashboard {
                object.get("instanceId").and_then(Value::as_str)
            } else if object.get("kind").and_then(Value::as_str) == Some("pane")
                || object.contains_key("resourceKind")
            {
                object.get("id").and_then(Value::as_str)
            } else {
                None
            };
            if let Some(source) = source {
                if Uuid::parse_str(source).is_err() {
                    return Err("Workspace or widget contains a malformed UUID.".into());
                }
                if map.contains_key(source) {
                    return Err("Archive reuses an ID across record or layout namespaces.".into());
                }
                map.insert(source.to_owned(), Uuid::new_v4().to_string());
                *count += 1;
            }
            for (key, child) in object {
                if key == "configuration" || key == "viewState" || key == "unresolved" {
                    continue;
                }
                collect_layout_ids(child, map, count, dashboard)?;
            }
        }
        _ => {}
    }
    Ok(())
}
fn remap_layout(
    value: &mut Value,
    map: &HashMap<String, String>,
    resource_ids: &HashMap<String, String>,
) -> Result<(), String> {
    match value {
        Value::Array(a) => {
            for item in a {
                remap_layout(item, map, resource_ids)?
            }
        }
        Value::Object(o) => {
            for key in ["id", "activeTabId", "paneId", "tabId"] {
                if let Some(source) = o.get(key).and_then(Value::as_str) {
                    if let Some(target) = map.get(source) {
                        o.insert(key.into(), json!(target));
                    } else if key == "activeTabId" {
                        o.remove(key);
                    }
                }
            }
            let kind = o
                .get("resourceKind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if let Some(source) = o
                .get("resourceId")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                if let Some(target) = resource_ids.get(&source) {
                    o.insert("resourceId".into(), json!(target));
                } else if o.contains_key("unresolved") {
                    o.insert("resourceId".into(), Value::Null);
                } else {
                    return Err(format!(
                        "Workspace references undeclared resource {source} ({kind})."
                    ));
                }
            }
            for (key, child) in o.iter_mut() {
                if key == "viewState" || key == "unresolved" {
                    continue;
                }
                remap_layout(child, map, resource_ids)?
            }
        }
        _ => {}
    }
    Ok(())
}
fn remap_dashboard(
    value: &mut Value,
    map: &HashMap<String, String>,
    declarations: &[WidgetReferenceDeclaration],
    target_ids: &HashMap<String, HashSet<String>>,
) -> Result<(), String> {
    validate_widget_declarations(declarations)?;
    let Some(widgets) = value.get_mut("widgets").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    let empty_ids = HashSet::new();
    for widget in widgets {
        if let Some(source) = widget
            .get("instanceId")
            .and_then(Value::as_str)
            .map(str::to_owned)
        {
            if let Some(target) = map.get(&source) {
                widget["instanceId"] = json!(target);
            }
        }
        let kind = widget.get("type").and_then(Value::as_str).unwrap_or("");
        let version = widget.get("version").and_then(Value::as_u64).unwrap_or(1) as u32;
        let Some(declaration) = declarations
            .iter()
            .find(|d| d.widget_type == kind && d.widget_version == version)
        else {
            widget["configuration"] = Value::Null;
            widget["configurationOmitted"] = json!("unknown-widget-contract");
            continue;
        };
        for reference in &declaration.references {
            if !reference.pointer.starts_with('/')
                || reference.pointer.len() > 512
                || reference.pointer.contains("~2")
            {
                return Err("Widget reference pointer is invalid.".into());
            }
            let parts = reference.pointer[1..]
                .split('/')
                .map(|part| part.replace("~1", "/").replace("~0", "~"))
                .collect::<Vec<_>>();
            let mut unresolved = false;
            let found = remap_pointer(
                widget.get_mut("configuration"),
                &parts,
                0,
                map,
                target_ids.get(&reference.target).unwrap_or(&empty_ids),
                &mut unresolved,
            );
            if !found && reference.required && reference.on_missing == "omit-widget" {
                widget["configuration"] = Value::Null;
                widget["configurationOmitted"] = json!("unresolved-required-reference");
                break;
            }
            if unresolved {
                widget["unresolvedReferences"] =
                    json!([{"pointer":reference.pointer,"target":reference.target}]);
            }
        }
    }
    Ok(())
}
fn validate_widget_declarations(declarations: &[WidgetReferenceDeclaration]) -> Result<(), String> {
    if declarations.len() > 4096 {
        return Err("Too many widget reference declarations.".into());
    }
    let mut keys = HashSet::new();
    for declaration in declarations {
        if declaration.widget_type.is_empty()
            || declaration.widget_type.len() > 160
            || declaration.widget_version == 0
            || declaration.reference_contract_version == 0
            || declaration.references.len() > 128
            || !keys.insert((&declaration.widget_type, declaration.widget_version))
        {
            return Err("Widget reference declaration is invalid or duplicated.".into());
        }
        let mut pointers = HashSet::new();
        for reference in &declaration.references {
            let pointer = reference.pointer.as_str();
            let decoded = pointer.replace("~0", "").replace("~1", "");
            if !pointer.starts_with('/')
                || pointer.len() > 512
                || pointer[1..].split('/').any(str::is_empty)
                || decoded.contains('~')
                || pointers.iter().any(|other: &&String| {
                    pointer.starts_with(&format!("{other}/"))
                        || other.starts_with(&format!("{pointer}/"))
                })
                || !pointers.insert(&reference.pointer)
                || !matches!(
                    reference.target.as_str(),
                    "space" | "note" | "document" | "task" | "event" | "goal"
                )
                || !matches!(reference.on_missing.as_str(), "unresolved" | "omit-widget")
            {
                return Err("Widget reference pointer, target, or fallback is invalid.".into());
            }
        }
    }
    Ok(())
}
fn remap_pointer(
    value: Option<&mut Value>,
    parts: &[String],
    index: usize,
    map: &HashMap<String, String>,
    target_ids: &HashSet<String>,
    unresolved: &mut bool,
) -> bool {
    let Some(value) = value else {
        return false;
    };
    if index >= parts.len() {
        return false;
    }
    if parts[index] == "*" {
        if let Some(items) = value.as_array_mut() {
            let mut found = false;
            for item in items {
                found |= remap_pointer(Some(item), parts, index + 1, map, target_ids, unresolved);
            }
            return found;
        }
        return false;
    }
    let Some(child) = value.get_mut(&parts[index]) else {
        return false;
    };
    if index + 1 < parts.len() {
        return remap_pointer(Some(child), parts, index + 1, map, target_ids, unresolved);
    }
    if let Some(source) = child.as_str() {
        if target_ids.contains(source)
            && let Some(target) = map.get(source)
        {
            *child = json!(target);
            true
        } else {
            *child = Value::Null;
            *unresolved = true;
            false
        }
    } else {
        false
    }
}

fn write_journal(root: &Path, journal: &mut Journal) -> Result<(), String> {
    let dir = root.join("import-journals");
    if !dir.exists() {
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
    }
    let metadata = fs::symlink_metadata(&dir).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink()
        || !metadata.is_dir()
        || !dir
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("Import journal directory is unsafe.".into());
    }
    journal.sequence = journal.sequence.saturating_add(1);
    let path = dir.join(format!(
        "{}-{:020}.json",
        journal.import_id, journal.sequence
    ));
    let bytes = serde_json::to_vec(journal).map_err(|e| e.to_string())?;
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    if let Err(error) = f.write_all(&bytes).and_then(|_| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(path);
        return Err(error.to_string());
    }
    Ok(())
}

pub fn inspect(request: &SpaceImportRequest) -> Result<SpaceImportInspection, String> {
    let (manifest, files, _) = inspect_file(Path::new(&request.archive_path))?;
    let mut resources = Vec::new();
    for (path, kind) in [
        ("records/notes.json", "note"),
        ("records/documents.json", "document"),
    ] {
        if files.contains_key(path) {
            let list = records(package_json(Path::new(&request.archive_path), path)?, path)?;
            for item in list {
                resources.push(ImportResourceSummary {
                    kind: kind.into(),
                    title: item
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    availability: item
                        .get("availability")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown")
                        .into(),
                    bytes: item.get("size").and_then(Value::as_u64).unwrap_or(0),
                });
            }
        }
    }
    let space = package_json(Path::new(&request.archive_path), "space.json")?;
    Ok(SpaceImportInspection {
        archive_id: manifest.archive_id,
        format_version: manifest.format_version,
        archive_bytes: std::fs::metadata(&request.archive_path)
            .map_err(|e| e.to_string())?
            .len(),
        reference_roots: manifest
            .reference_roots
            .iter()
            .filter_map(|root| root.get("id").and_then(Value::as_str).map(str::to_owned))
            .collect(),
        included_records: files
            .keys()
            .filter(|path| path.starts_with("records/") && path.ends_with(".json"))
            .cloned()
            .collect(),
        mode: manifest.export_mode,
        space_name: space
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Imported Space")
            .into(),
        entry_count: files.len() + 1,
        uncompressed_bytes: files.values().map(|f| f.size).sum(),
        feature_flags: manifest.features,
        warnings: vec![],
        resources,
    })
}
pub fn preflight(
    repository: &Repository,
    request: &SpaceImportRequest,
) -> Result<SpaceImportPreflight, String> {
    let inspection = inspect(request)?;
    let connection = repository.connection()?;
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE name=?1 COLLATE NOCASE)",
            params![
                request
                    .new_space_name
                    .as_deref()
                    .unwrap_or(&inspection.space_name)
            ],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let root = repository.data_root();
    validate_managed_roots(&root)?;
    let available =
        available_space(&root).map_err(|e| format!("Unable to query free disk space: {e}"))?;
    let required = inspection
        .uncompressed_bytes
        .saturating_mul(2)
        .saturating_add(32 * 1024 * 1024);
    if required > available {
        return Err("Not enough disk space for staging and installation.".into());
    }
    Ok(SpaceImportPreflight {
        inspection,
        space_name_conflict: exists,
        required_bytes: required,
        available_bytes: available,
        warnings: if exists {
            vec!["Choose a distinct Space name before import; existing Spaces are never merged or replaced.".into()]
        } else {
            vec![]
        },
    })
}

pub fn import(
    repository: &Repository,
    request: &SpaceImportRequest,
    cancel: &AtomicBool,
    mut progress: impl FnMut(SpaceImportProgress),
) -> Result<SpaceImportResult, String> {
    let _permit = repository.write_permit()?;
    progress(SpaceImportProgress {
        import_id: request.import_id.clone(),
        phase: "validating".into(),
        completed_bytes: 0,
        total_bytes: 0,
        message: "Validating archive manifest and payloads".into(),
    });
    if Uuid::parse_str(&request.import_id).is_err() {
        return Err("Import ID must be a UUID.".into());
    }
    let pre = preflight(repository, request)?;
    progress(SpaceImportProgress {
        import_id: request.import_id.clone(),
        phase: "preparing".into(),
        completed_bytes: 0,
        total_bytes: pre.inspection.uncompressed_bytes,
        message: "Preparing private staging area".into(),
    });
    if pre.space_name_conflict {
        return Err("Space name already exists; choose another name explicitly.".into());
    }
    let root = repository.data_root();
    let archive = PathBuf::from(&request.archive_path);
    let archive_hash = archive_digest(&archive)?;
    let stage_name = format!(".vellum-import-{}", request.import_id);
    let stage = root.join(&stage_name);
    fs::create_dir(&stage)
        .map_err(|e| format!("Unable to create private import staging directory: {e}"))?;
    let mut journal = Journal {
        import_id: request.import_id.clone(),
        sequence: 0,
        archive_sha256: archive_hash.clone(),
        state: "validating".into(),
        stage_relative: stage_name.clone(),
        files: vec![],
        space_id: None,
    };
    if let Err(error) = write_journal(&root, &mut journal) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    let result = (|| {
        cancelled(cancel)?;
        let (manifest, listed, _) = inspect_file(&archive)?;
        let mut zip = ZipArchive::new(File::open(&archive).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        journal.state = "staging".into();
        write_journal(&root, &mut journal)?;
        progress(SpaceImportProgress {
            import_id: request.import_id.clone(),
            phase: "staging".into(),
            completed_bytes: 0,
            total_bytes: pre.inspection.uncompressed_bytes,
            message: "Staging validated resources".into(),
        });
        let mut completed_bytes = 0u64;
        for (index, item) in listed.values().enumerate() {
            cancelled(cancel)?;
            let target = stage.join(format!("payload-{index}"));
            let mut src = zip.by_name(&item.path).map_err(|e| e.to_string())?;
            let mut out = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|e| e.to_string())?;
            let mut sha = Sha256::new();
            let mut buffer = [0; BUFFER];
            let mut bytes = 0u64;
            loop {
                cancelled(cancel)?;
                let n = src.read(&mut buffer).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                bytes += n as u64;
                completed_bytes = completed_bytes.saturating_add(n as u64);
                out.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
                sha.update(&buffer[..n]);
                progress(SpaceImportProgress {
                    import_id: request.import_id.clone(),
                    phase: "staging".into(),
                    completed_bytes,
                    total_bytes: pre.inspection.uncompressed_bytes,
                    message: format!("Staging {}", item.path),
                });
            }
            out.sync_all().map_err(|e| e.to_string())?;
            if bytes != item.size || format!("{:x}", sha.finalize()) != item.sha256 {
                return Err("Staged payload integrity check failed.".into());
            }
            journal.files.push(JournalFile {
                staged_relative: format!("{stage_name}/payload-{index}"),
                destination_relative: String::new(),
                sha256: item.sha256.clone(),
                created: false,
            });
            write_journal(&root, &mut journal)?;
        }
        journal.state = "staged".into();
        write_journal(&root, &mut journal)?;
        let space_record = package_json(&archive, "space.json")?;
        let mut notes = if listed.contains_key("records/notes.json") {
            records(
                package_json(&archive, "records/notes.json")?,
                "records/notes.json",
            )?
        } else {
            vec![]
        };
        let mut docs = if listed.contains_key("records/documents.json") {
            records(
                package_json(&archive, "records/documents.json")?,
                "records/documents.json",
            )?
        } else {
            vec![]
        };
        let mut workspaces = if listed.contains_key("records/workspaces.json") {
            records(
                package_json(&archive, "records/workspaces.json")?,
                "records/workspaces.json",
            )?
        } else {
            vec![]
        };
        let mut note_templates = if listed.contains_key("records/note-templates.json") { records(package_json(&archive, "records/note-templates.json")?, "records/note-templates.json")? } else { vec![] };
        let mut tasks = if listed.contains_key("records/tasks.json") {
            records(
                package_json(&archive, "records/tasks.json")?,
                "records/tasks.json",
            )?
        } else {
            vec![]
        };
        let mut events = if listed.contains_key("records/calendar-events.json") {
            records(
                package_json(&archive, "records/calendar-events.json")?,
                "records/calendar-events.json",
            )?
        } else {
            vec![]
        };
        let reminders = if listed.contains_key("records/reminders.json") { records(package_json(&archive, "records/reminders.json")?, "records/reminders.json")? } else { vec![] };
        let tags = if listed.contains_key("records/tags.json") { records(package_json(&archive, "records/tags.json")?, "records/tags.json")? } else { vec![] };
        let resource_tags = if listed.contains_key("records/resource-tags.json") { records(package_json(&archive, "records/resource-tags.json")?, "records/resource-tags.json")? } else { vec![] };
        let favorites = if listed.contains_key("records/favorites.json") { records(package_json(&archive, "records/favorites.json")?, "records/favorites.json")? } else { vec![] };
        let mut goals = if listed.contains_key("records/study-goals.json") {
            records(
                package_json(&archive, "records/study-goals.json")?,
                "records/study-goals.json",
            )?
        } else {
            vec![]
        };
        let mut sessions = if listed.contains_key("records/activity/sessions.json") {
            records(
                package_json(&archive, "records/activity/sessions.json")?,
                "records/activity/sessions.json",
            )?
        } else {
            vec![]
        };
        let mut segments = if listed.contains_key("records/activity/segments.json") {
            records(
                package_json(&archive, "records/activity/segments.json")?,
                "records/activity/segments.json",
            )?
        } else {
            vec![]
        };
        validate_private_fields(&space_record)?;
        for value in [
            &notes,
            &docs,
            &workspaces,
            &note_templates,
            &tasks,
            &events,
            &goals,
            &sessions,
            &segments,
            &reminders,
            &tags,
            &resource_tags,
            &favorites,
        ] {
            for record in value {
                validate_private_fields(record)?;
            }
        }
        validate_record_shapes(
            &notes,
            &docs,
            &workspaces,
            &tasks,
            &events,
            &goals,
            &sessions,
            &segments,
        )?;
        for template in &note_templates { if template.get("title").and_then(Value::as_str).is_none() || template.get("content").and_then(Value::as_str).is_none() || template.get("spaceId").and_then(Value::as_str) != Some(manifest.space_id.as_str()) { return Err("Note template record is invalid or scoped to another Space.".into()); } }
        let task_ids = tasks.iter().filter_map(|item| item.get("id").and_then(Value::as_str)).collect::<HashSet<_>>();
        let event_ids = events.iter().filter_map(|item| item.get("id").and_then(Value::as_str)).collect::<HashSet<_>>();
        for reminder in &reminders {
            let kind = reminder.get("itemKind").and_then(Value::as_str).ok_or("Reminder kind missing.")?;
            let id = reminder.get("itemId").and_then(Value::as_str).ok_or("Reminder item missing.")?;
            let valid_item = (kind == "task" && task_ids.contains(id)) || (kind == "event" && event_ids.contains(id));
            if !valid_item || reminder.get("triggerAt").and_then(Value::as_i64).is_none() || reminder.get("offsetSeconds").is_some_and(|value| !value.is_null() && value.as_i64().is_none()) { return Err("Reminder record is invalid or references an omitted item.".into()); }
        }
        if space_record.get("id").and_then(Value::as_str) != Some(manifest.space_id.as_str()) {
            return Err("Space record ID does not match the manifest.".into());
        }
        for record in notes.iter().chain(docs.iter()) {
            if let Some(path) = record.get("resourcePath").and_then(Value::as_str) {
                if !valid_path(path) || !listed.contains_key(path) {
                    return Err(
                        "Resource record points to an unsafe or absent package path.".into(),
                    );
                }
            }
        }
        let declared_roots = manifest
            .reference_roots
            .iter()
            .filter_map(|root| root.get("id").and_then(Value::as_str))
            .collect::<HashSet<_>>();
        if declared_roots.len() != manifest.reference_roots.len() {
            return Err("Manifest contains an invalid or duplicate reference root.".into());
        }
        for document in &docs {
            let annotations = crate::persistence::parse_portable_pdf_annotations(document.get("annotations"), document.get("id").and_then(Value::as_str).ok_or("Document ID missing.")?)?;
            if !annotations.is_empty() && !document.get("originalFilename").and_then(Value::as_str).is_some_and(|name| name.to_ascii_lowercase().ends_with(".pdf")) { return Err("PDF annotations require a PDF document.".into()); }
            if let Some(reference) = document.get("reference") {
                let root_id = reference
                    .get("rootId")
                    .and_then(Value::as_str)
                    .ok_or("Portable reference has no root ID.")?;
                let relative = reference
                    .get("relativePath")
                    .and_then(Value::as_str)
                    .ok_or("Portable reference has no relative path.")?;
                if !declared_roots.contains(root_id) || !valid_path(relative) {
                    return Err(
                        "Portable document reference is unsafe or names an unknown root.".into(),
                    );
                }
            }
        }
        let note_ids = notes
            .iter()
            .filter(|item| item.get("resourcePath").and_then(Value::as_str).is_some())
            .map(id)
            .collect::<Result<HashSet<_>, _>>()?;
        let document_ids = docs
            .iter()
            .filter(|item| {
                item.get("resourcePath").and_then(Value::as_str).is_some()
                    || matches!(
                        item.get("availability").and_then(Value::as_str),
                        Some("external-reference")
                    )
            })
            .map(id)
            .collect::<Result<HashSet<_>, _>>()?;
        for workspace in &workspaces {
            if let Some(layout) = workspace.get("layout") {
                validate_workspace_references(layout, &note_ids, &document_ids)?;
            }
        }
        let tag_sources = tags.iter().map(id).collect::<Result<HashSet<_>, _>>()?;
        if tag_sources.len() != tags.len() { return Err("Archive contains duplicate tag IDs.".into()); }
        for tag in &tags {
            let name = tag.get("name").and_then(Value::as_str).ok_or("Tag name is missing.")?.trim();
            let color = tag.get("color").and_then(Value::as_str).ok_or("Tag color is missing.")?;
            if name.is_empty() || name.chars().count() > 48 || name.chars().any(char::is_control) || color.len() != 7 || !color.starts_with('#') || !color[1..].bytes().all(|byte| byte.is_ascii_hexdigit()) { return Err("Tag record is invalid.".into()); }
        }
        for association in &resource_tags {
            let kind = association.get("resourceKind").and_then(Value::as_str).ok_or("Tag association kind is missing.")?;
            association.get("resourceId").and_then(Value::as_str).ok_or("Tag association resource is missing.")?;
            let tag = association.get("tagId").and_then(Value::as_str).ok_or("Tag association tag is missing.")?;
            if !matches!(kind, "note" | "document") || !tag_sources.contains(tag) { return Err("Tag association references a missing resource or tag.".into()); }
        }
        for favorite in &favorites {
            let kind = favorite.get("resourceKind").and_then(Value::as_str).ok_or("Favorite kind is missing.")?;
            favorite.get("resourceId").and_then(Value::as_str).ok_or("Favorite resource is missing.")?;
            if !matches!(kind, "note" | "document" | "workspace") { return Err("Favorite references a missing resource.".into()); }
        }
        let mut map = HashMap::new();
        let mut remapped = 0;
        for list in [
            &notes,
            &docs,
            &workspaces,
            &note_templates,
            &tasks,
            &events,
            &goals,
            &sessions,
            &segments,
        ] {
            collect_ids(list, &mut map, &mut remapped)?
        }
        for workspace in &workspaces {
            if let Some(layout) = workspace.get("layout") {
                collect_layout_ids(layout, &mut map, &mut remapped, false)?;
            }
        }
        for association in &resource_tags { if !map.contains_key(association["resourceId"].as_str().unwrap_or("")) { return Err("Tag association references a resource omitted from this Space archive.".into()); } }
        for favorite in &favorites { if !map.contains_key(favorite["resourceId"].as_str().unwrap_or("")) { return Err("Favorite references a resource omitted from this Space archive.".into()); } }
        let mut dashboard = if listed.contains_key("records/dashboard.json") {
            Some(package_json(&archive, "records/dashboard.json")?)
        } else {
            None
        };
        if let Some(value) = dashboard.as_ref() {
            collect_layout_ids(value, &mut map, &mut remapped, true)?;
        }
        let new_space = Uuid::new_v4().to_string();
        if map.contains_key(&manifest.space_id) {
            return Err("Space ID collides with another archive entity.".into());
        }
        map.insert(manifest.space_id.clone(), new_space.clone());
        let name = request
            .new_space_name
            .as_deref()
            .unwrap_or(
                space_record
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Imported Space"),
            )
            .trim();
        if name.is_empty() || name.chars().count() > 80 {
            return Err("Imported Space name must contain 1 to 80 characters.".into());
        }
        // Validate every portable record's required fields before installation.
        for note in &notes {
            if note.get("title").and_then(Value::as_str).is_none() {
                return Err("Malformed note record.".into());
            }
        }
        let resource_map: HashMap<String, String> = notes
            .iter()
            .chain(docs.iter())
            .map(|r| Ok((id(r)?, map[&id(r)?].clone())))
            .collect::<Result<_, String>>()?;
        for w in &mut workspaces {
            if let Some(layout) = w.get_mut("layout") {
                remap_layout(layout, &map, &resource_map)?
            }
        }
        for session in &mut sessions {
            if let Some(workspace) = session
                .get("workspaceId")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                if let Some(new) = map.get(&workspace) {
                    session["workspaceId"] = json!(new)
                } else {
                    session["workspaceId"] = Value::Null;
                    session["unresolvedWorkspaceId"] = json!(workspace);
                }
            }
        }
        for segment in &mut segments {
            let source = segment
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or("Activity segment has no session ID.")?
                .to_owned();
            segment["sessionId"] = json!(
                map.get(&source)
                    .ok_or("Activity segment references an absent session.")?
            );
        }
        // Resolve dashboard references only through registered declarations; unknown widget config is inert.
        if let Some(value) = dashboard.as_mut() {
            let target_ids = HashMap::from([
                (
                    "space".to_owned(),
                    HashSet::from([manifest.space_id.clone()]),
                ),
                ("note".to_owned(), note_ids.clone()),
                ("document".to_owned(), document_ids.clone()),
                (
                    "task".to_owned(),
                    tasks.iter().map(id).collect::<Result<HashSet<_>, _>>()?,
                ),
                (
                    "event".to_owned(),
                    events.iter().map(id).collect::<Result<HashSet<_>, _>>()?,
                ),
                (
                    "goal".to_owned(),
                    goals.iter().map(id).collect::<Result<HashSet<_>, _>>()?,
                ),
            ]);
            remap_dashboard(
                value,
                &map,
                &request.widget_reference_declarations,
                &target_ids,
            )?;
        }
        progress(SpaceImportProgress {
            import_id: request.import_id.clone(),
            phase: "committing".into(),
            completed_bytes: pre.inspection.uncompressed_bytes,
            total_bytes: pre.inspection.uncompressed_bytes,
            message: "Committing imported Space".into(),
        });
        let mut connection = repository.connection()?;
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let conflict: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM spaces WHERE name=?1 COLLATE NOCASE)",
                params![name],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if conflict {
            return Err("Space name became unavailable; choose another name explicitly.".into());
        }
        cancelled(cancel)?;
        let timestamp = space_record
            .get("createdAt")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let updated = space_record
            .get("updatedAt")
            .and_then(Value::as_i64)
            .unwrap_or(timestamp);
        let metadata = space_record.get("metadata").cloned().unwrap_or(json!({}));
        tx.execute("INSERT INTO spaces(id,name,archived,metadata_json,created_at,updated_at) VALUES(?1,?2,0,?3,?4,?5)",params![new_space,name,metadata.to_string(),timestamp,updated]).map_err(|e|e.to_string())?;
        journal.space_id = Some(new_space.clone());
        journal.state = "installing".into();
        write_journal(&root, &mut journal)?;
        let mut content_by_source = HashMap::new();
        let mut staged_by_path = HashMap::new();
        for (i, item) in listed.values().enumerate() {
            staged_by_path.insert(item.path.clone(), stage.join(format!("payload-{i}")));
        }
        let mut missing_wiki_targets = HashMap::new();
        for note in &mut notes {
            cancelled(cancel)?;
            let old = id(note)?;
            note["id"] = json!(map[&old]);
            let source = note
                .get("resourcePath")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let mut relative = None;
            if let Some(src) = source {
                let payload = staged_by_path
                    .get(&src)
                    .ok_or("Note resource is absent from archive.")?;
                let original = fs::read_to_string(payload).map_err(|error| error.to_string())?;
                let rewritten = remap_wiki_links(&original, &map, &note_ids, &mut missing_wiki_targets);
                if rewritten != original { fs::write(payload, rewritten).map_err(|error| error.to_string())?; }
                let installed_hash = hash_path(payload)?;
                let dest_rel = format!("notes/{}.md", map[&old]);
                let dest = safe_managed_destination(&root, &dest_rel)?;
                if dest.exists() {
                    return Err("Generated note destination unexpectedly exists.".into());
                }
                journal.files.push(JournalFile {
                    staged_relative: payload
                        .strip_prefix(&root)
                        .unwrap()
                        .to_string_lossy()
                        .to_string(),
                    destination_relative: dest_rel.clone(),
                    sha256: installed_hash,
                    created: true,
                });
                write_journal(&root, &mut journal)?;
                publish_no_replace(payload, &dest)?;
                relative = Some(format!("{}.md", map[&old]));
                content_by_source.insert(old.clone(), dest_rel);
            }
            let availability = note
                .get("availability")
                .and_then(Value::as_str)
                .unwrap_or("source-missing");
            tx.execute("INSERT INTO documents(id,kind,title,relative_path,external_path,metadata_json,created_at,updated_at,storage_mode,content_hash,source_metadata_json) VALUES(?1,'note',?2,?3,NULL,?4,?5,?6,'managed',NULL,'{}')", params![map[&old], note["title"].as_str().unwrap_or("Untitled note"), relative, json!({"availability":availability}).to_string(), note["createdAt"].as_i64().unwrap_or(timestamp), note["updatedAt"].as_i64().unwrap_or(timestamp)]).map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,?3)",
                params![new_space, map[&old], timestamp],
            )
            .map_err(|e| e.to_string())?;
        }
        let mut unresolved_documents = 0;
        for doc in &mut docs {
            cancelled(cancel)?;
            let old = id(doc)?;
            doc["id"] = json!(map[&old]);
            let availability = doc
                .get("availability")
                .and_then(Value::as_str)
                .unwrap_or("external-unresolved");
            let source = doc
                .get("resourcePath")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let source_size = source
                .as_ref()
                .and_then(|path| listed.get(path))
                .map(|entry| entry.size);
            let mode = if source.is_some() {
                "managed"
            } else {
                "referenced"
            };
            let mut rel = None;
            let mut external = None;
            let mut hash_value = doc.get("sha256").and_then(Value::as_str).map(str::to_owned);
            if let Some(src) = source {
                let item = &listed[&src];
                let resource_hash = item.sha256.clone();
                hash_value = Some(resource_hash.clone());
                let existing:Option<String>=tx.query_row("SELECT relative_path FROM documents WHERE content_hash=?1 AND storage_mode='managed' LIMIT 1",params![resource_hash],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
                let existing = existing.filter(|relative| {
                    hash_path(&root.join("documents").join(relative))
                        .ok()
                        .as_deref()
                        == Some(resource_hash.as_str())
                });
                if let Some(existing) = existing {
                    rel = Some(existing)
                } else {
                    let ext = Path::new(
                        doc.get("originalFilename")
                            .and_then(Value::as_str)
                            .unwrap_or("document.bin"),
                    )
                    .extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("bin");
                    let stored_rel = format!("sha256/{}.{}", resource_hash, ext);
                    let dest_rel = format!("documents/{stored_rel}");
                    fs::create_dir_all(root.join("documents/sha256")).map_err(|e| e.to_string())?;
                    let dest = safe_managed_destination(&root, &dest_rel)?;
                    if !dest.exists() {
                        fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
                        let staged = staged_by_path
                            .get(&src)
                            .ok_or("Document payload missing.")?;
                        journal.files.push(JournalFile {
                            staged_relative: staged
                                .strip_prefix(&root)
                                .unwrap()
                                .to_string_lossy()
                                .to_string(),
                            destination_relative: dest_rel.clone(),
                            sha256: resource_hash.clone(),
                            created: true,
                        });
                        write_journal(&root, &mut journal)?;
                        publish_no_replace(staged, &dest)?;
                    } else if hash_path(&dest)?.as_str() != resource_hash {
                        return Err(
                            "A content-addressed destination exists with different bytes.".into(),
                        );
                    }
                    rel = Some(stored_rel)
                }
                content_by_source.insert(old.clone(), rel.clone().unwrap());
            } else if availability == "external-reference" {
                if let Some(locator) = doc.get("reference") {
                    let root_id = locator.get("rootId").and_then(Value::as_str).unwrap_or("");
                    let relative = locator
                        .get("relativePath")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if valid_path(relative) {
                        if let Some(root_path) = request.reference_roots.get(root_id) {
                            let base = Path::new(root_path);
                            if base.is_absolute() && base.is_dir() {
                                let canonical_base =
                                    base.canonicalize().map_err(|e| e.to_string())?;
                                let candidate = base.join(relative);
                                if let Ok(canonical_candidate) = candidate.canonicalize() {
                                    if canonical_candidate.starts_with(&canonical_base)
                                        && canonical_candidate.is_file()
                                    {
                                        external =
                                            Some(canonical_candidate.to_string_lossy().into_owned())
                                    }
                                }
                            }
                        }
                    }
                }
            }
            content_by_source
                .entry(old.clone())
                .or_insert_with(String::new);
            let original_filename = doc
                .get("originalFilename")
                .and_then(Value::as_str)
                .unwrap_or("document.bin");
            let file_type = Path::new(original_filename)
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("bin");
            let size = source_size
                .or_else(|| doc.get("size").and_then(Value::as_u64))
                .unwrap_or(0);
            let import_resolution = if rel.is_some() {
                "embedded"
            } else if external.is_some() {
                "portable-reference-resolved"
            } else {
                "unresolved"
            };
            if import_resolution == "unresolved" {
                unresolved_documents += 1;
            }
            let metadata = json!({"originalFilename":original_filename,"fileType":file_type,"size":size,"availability":availability,"reference":doc.get("reference"),"importResolution":import_resolution,"sha256":hash_value});
            tx.execute("INSERT INTO documents(id,kind,title,relative_path,external_path,metadata_json,created_at,updated_at,storage_mode,content_hash,source_metadata_json) VALUES(?1,'document',?2,?3,?4,?5,?6,?7,?8,?9,'{}')",params![map[&old],doc.get("title").and_then(Value::as_str).unwrap_or("Untitled document"),rel,external,metadata.to_string(),doc.get("createdAt").and_then(Value::as_i64).unwrap_or(0),doc.get("updatedAt").and_then(Value::as_i64).unwrap_or(0),mode,hash_value]).map_err(|e|e.to_string())?;
            let annotations = crate::persistence::parse_portable_pdf_annotations(doc.get("annotations"), &old)?;
            crate::persistence::insert_portable_pdf_annotations(&tx, &annotations, &map[&old], true)?;
            tx.execute(
                "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,?3)",
                params![new_space, map[&old], timestamp],
            )
            .map_err(|e| e.to_string())?;
        }
        for list in [
            &mut workspaces,
            &mut note_templates,
            &mut tasks,
            &mut events,
            &mut goals,
            &mut sessions,
            &mut segments,
        ] {
            for item in list.iter_mut() {
                if let Some(source) = item.get("id").and_then(Value::as_str).map(str::to_owned) {
                    item["id"] = json!(map[&source]);
                }
            }
        }
        for template in note_templates { tx.execute("INSERT INTO note_templates(id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![template["id"].as_str().ok_or("Template has no ID.")?,new_space,template["title"].as_str().unwrap_or("Template"),template["content"].as_str().unwrap_or(""),template["favorite"].as_bool().unwrap_or(false) as i64,template["useCount"].as_i64().unwrap_or(0),template["lastUsedAt"].as_i64(),template["createdAt"].as_i64().unwrap_or(timestamp),template["updatedAt"].as_i64().unwrap_or(timestamp)]).map_err(|e|e.to_string())?; }
        let mut first_workspace = None;
        for w in workspaces {
            let workspace_id = w["id"].as_str().ok_or("Workspace has no ID.")?.to_owned();
            tx.execute("INSERT INTO workspaces(id,space_id,name,version,state_json,created_at,updated_at,last_opened_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![w["id"].as_str().unwrap(),new_space,w["name"].as_str().unwrap_or("Imported"),w["layoutVersion"].as_i64().unwrap_or(1),w["layout"].to_string(),w["createdAt"].as_i64().unwrap_or(timestamp),w["updatedAt"].as_i64().unwrap_or(timestamp),w["lastOpenedAt"].as_i64().unwrap_or(timestamp)]).map_err(|e|e.to_string())?;
            first_workspace.get_or_insert(workspace_id);
        }
        if let Some(workspace_id) = first_workspace {
            tx.execute("INSERT INTO space_workspace_preferences(space_id,last_opened_workspace_id) VALUES(?1,?2)", params![new_space, workspace_id]).map_err(|e| e.to_string())?;
        }
        let mut imported_tag_ids = HashMap::<String,String>::new();
        for tag in &tags {
            let source_id = id(tag)?;
            let name = tag["name"].as_str().ok_or("Tag name is missing.")?.trim();
            let normalized = crate::tags::normalized_name(name);
            let existing: Option<String> = tx.query_row("SELECT id FROM tags WHERE normalized_name=?1", [&normalized], |row| row.get(0)).optional().map_err(|e| e.to_string())?;
            let target_id = if let Some(existing) = existing { existing } else {
                let id_exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM tags WHERE id=?1)", [&source_id], |row| row.get(0)).map_err(|e| e.to_string())?;
                let target = if id_exists { Uuid::new_v4().to_string() } else { source_id.clone() };
                tx.execute("INSERT INTO tags(id,name,normalized_name,color,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6)", params![target,name,normalized,tag["color"].as_str().unwrap_or("#858585"),tag["createdAt"].as_i64().unwrap_or(timestamp),tag["updatedAt"].as_i64().unwrap_or(timestamp)]).map_err(|e| e.to_string())?;
                target
            };
            imported_tag_ids.insert(source_id, target_id);
        }
        for association in &resource_tags {
            let kind = association["resourceKind"].as_str().unwrap_or("note");
            let resource_id = association["resourceId"].as_str().ok_or("Tag association resource is missing.")?;
            let tag_id = association["tagId"].as_str().and_then(|source| imported_tag_ids.get(source)).ok_or("Tag association references an absent tag.")?;
            tx.execute("INSERT OR IGNORE INTO resource_tags(resource_kind,resource_id,tag_id,created_at) VALUES(?1,?2,?3,?4)", params![kind,map[resource_id],tag_id,timestamp]).map_err(|e| e.to_string())?;
        }
        for favorite in &favorites {
            let kind = favorite["resourceKind"].as_str().ok_or("Favorite kind is missing.")?;
            let resource_id = favorite["resourceId"].as_str().ok_or("Favorite resource is missing.")?;
            tx.execute("INSERT OR IGNORE INTO favorites(resource_kind,resource_id,created_at) VALUES(?1,?2,?3)", params![kind,map[resource_id],timestamp]).map_err(|e| e.to_string())?;
        }
        for t in tasks {
            tx.execute("INSERT INTO tasks(id,space_id,title,description,status,priority,due_date,scheduled_start,scheduled_end,created_at,updated_at,completed_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![t["id"].as_str().unwrap(),new_space,t["title"].as_str().unwrap_or("Untitled task"),t["description"].as_str().unwrap_or(""),t["status"].as_str().unwrap_or("pending"),t["priority"].as_str().unwrap_or("none"),t["dueDate"].as_str(),t["scheduledStart"].as_i64(),t["scheduledEnd"].as_i64(),t["createdAt"].as_i64().unwrap_or(timestamp),t["updatedAt"].as_i64().unwrap_or(timestamp),t["completedAt"].as_i64()]).map_err(|e|e.to_string())?;
        }
        for e in events {
            tx.execute("INSERT INTO calendar_events(id,space_id,title,description,start_at,end_at,all_day,created_at,updated_at,recurrence_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![e["id"].as_str().unwrap(),new_space,e["title"].as_str().unwrap_or("Untitled event"),e["description"].as_str().unwrap_or(""),e["startAt"].as_i64().ok_or("Event startAt missing.")?,e["endAt"].as_i64().ok_or("Event endAt missing.")?,e["allDay"].as_bool().unwrap_or(false),e["createdAt"].as_i64().unwrap_or(timestamp),e["updatedAt"].as_i64().unwrap_or(timestamp), e.get("recurrence").filter(|value| !value.is_null()).map(Value::to_string)]).map_err(|e|e.to_string())?;
        }
        for reminder in reminders {
            let source_id = reminder["itemId"].as_str().ok_or("Reminder item ID missing.")?;
            let item_id = map.get(source_id).ok_or("Reminder references an item omitted from this Space archive.")?;
            let kind = reminder["itemKind"].as_str().filter(|kind| matches!(*kind, "task" | "event")).ok_or("Reminder kind is invalid.")?;
            tx.execute("INSERT OR IGNORE INTO reminders(id,item_kind,item_id,trigger_at,offset_seconds,delivery_state,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,'pending',?6,?6)",params![Uuid::new_v4().to_string(),kind,item_id,reminder["triggerAt"].as_i64().ok_or("Reminder time is invalid.")?,reminder["offsetSeconds"].as_i64(),timestamp]).map_err(|e|e.to_string())?;
        }
        for g in goals {
            tx.execute("INSERT INTO study_goals(id,name,space_id,period,target_duration,enabled,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![g["id"].as_str().unwrap(),g["name"].as_str().unwrap_or("Study goal"),new_space,g["period"].as_str().unwrap_or("daily"),g["targetDuration"].as_i64().ok_or("Goal target missing.")?,g["enabled"].as_bool().unwrap_or(true),g["createdAt"].as_i64().unwrap_or(timestamp),g["updatedAt"].as_i64().unwrap_or(timestamp)]).map_err(|e|e.to_string())?;
        }
        for s in &sessions {
            let session_metadata = s.get("unresolvedWorkspaceId").map(|source| json!({"unresolvedWorkspace":{"sourceId":source,"reason":"omitted-by-selection"}}).to_string()).unwrap_or_else(|| "{}".into());
            tx.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,workspace_id,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at,metadata_json,legacy_source) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,NULL)",params![s["id"].as_str().unwrap(),new_space,name,s["workspaceId"].as_str(),s["startedAt"].as_i64().ok_or("Session start missing.")?,s["endedAt"].as_i64(),s["activeDuration"].as_i64().unwrap_or(0),s["pausedDuration"].as_i64().unwrap_or(0),s["source"].as_str().unwrap_or("manual"),s["createdAt"].as_i64().unwrap_or(timestamp),s["updatedAt"].as_i64().unwrap_or(timestamp),session_metadata]).map_err(|e|e.to_string())?;
        }
        for segment in segments {
            tx.execute("INSERT INTO study_session_segments(id,session_id,started_at,ended_at,last_checkpoint_at) VALUES(?1,?2,?3,?4,?5)",params![segment["id"].as_str().unwrap(),segment["sessionId"].as_str().unwrap(),segment["startedAt"].as_i64().ok_or("Segment start missing.")?,segment["endedAt"].as_i64(),segment["lastCheckpointAt"].as_i64().ok_or("Segment checkpoint missing.")?]).map_err(|e|e.to_string())?;
        }
        if let Some(dashboard) = dashboard {
            tx.execute(
                "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,?3)",
                params![
                    format!("dashboard.space.{new_space}"),
                    dashboard.to_string(),
                    timestamp
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        cancelled(cancel)?;
        write_journal(&root, &mut journal)?;
        tx.execute("INSERT INTO import_commits(import_id,archive_sha256,space_id,committed_at) VALUES(?1,?2,?3,strftime('%s','now'))",params![request.import_id,archive_hash,new_space]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        journal.state = "database-committed".into();
        // The commit marker is authoritative even if a journal update fails after commit.
        // Recovery can identify the committed import from the preceding journal.
        let _ = write_journal(&root, &mut journal);
        progress(SpaceImportProgress {
            import_id: request.import_id.clone(),
            phase: "complete".into(),
            completed_bytes: pre.inspection.uncompressed_bytes,
            total_bytes: pre.inspection.uncompressed_bytes,
            message: "Space import complete".into(),
        });
        Ok(SpaceImportResult {
            import_id: request.import_id.clone(),
            space_id: new_space,
            space_name: name.into(),
            remapped_records: remapped,
            unresolved_resources: unresolved_documents
                + notes
                    .iter()
                    .filter(|note| note.get("resourcePath").is_none())
                    .count(),
        })
    })();
    match result {
        Ok(result) => {
            journal.state = "cleanup".into();
            let _ = write_journal(&root, &mut journal);
            if fs::remove_dir_all(&stage).is_ok() || !stage.exists() {
                cleanup_journals(&root, &request.import_id);
            }
            Ok(result)
        }
        Err(error) => {
            if journal.state != "database-committed" {
                journal.state = "rollback-required".into();
                let _ = write_journal(&root, &mut journal);
                rollback(repository, &root, &journal);
                if fs::remove_dir_all(&stage).is_ok() || !stage.exists() {
                    cleanup_journals(&root, &request.import_id);
                }
            }
            Err(error)
        }
    }
}

fn rollback(repository: &Repository, root: &Path, journal: &Journal) {
    let committed = repository
        .connection()
        .ok()
        .and_then(|c| {
            c.query_row(
                "SELECT EXISTS(SELECT 1 FROM import_commits WHERE import_id=?1)",
                params![journal.import_id],
                |r| r.get::<_, bool>(0),
            )
            .optional()
            .ok()
            .flatten()
        })
        .unwrap_or(false);
    if committed {
        return;
    }
    for item in &journal.files {
        if !item.created {
            continue;
        }
        let Ok(dest) = safe_managed_destination(root, &item.destination_relative) else {
            continue;
        };
        if !dest.is_file() {
            continue;
        }
        let referenced = repository
            .connection()
            .ok()
            .and_then(|connection| {
                connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM documents WHERE relative_path=?1)",
                        params![
                            item.destination_relative
                                .strip_prefix("documents/")
                                .unwrap_or(&item.destination_relative)
                        ],
                        |row| row.get::<_, bool>(0),
                    )
                    .ok()
            })
            .unwrap_or(true);
        if !referenced && hash_path(&dest).ok().as_deref() == Some(item.sha256.as_str()) {
            let _ = fs::remove_file(dest);
        }
    }
}
fn cleanup_journals(root: &Path, import_id: &str) {
    let Some(directory) = root.join("import-journals").canonicalize().ok() else {
        return;
    };
    let Some(canonical_root) = root.canonicalize().ok() else {
        return;
    };
    if !directory.starts_with(canonical_root) {
        return;
    }
    let Ok(entries) = fs::read_dir(&directory) else {
        return;
    };
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(&format!("{import_id}-"))
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}
pub fn recover(repository: &Repository) -> Result<(), String> {
    let _permit = repository.write_permit()?;
    let root = repository.data_root();
    let journal_dir = root.join("import-journals");
    if !journal_dir.exists() {
        return Ok(());
    }
    let metadata = fs::symlink_metadata(&journal_dir).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink()
        || !metadata.is_dir()
        || !journal_dir
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err(
            "Import journal directory is unsafe; recovery stopped without deleting files.".into(),
        );
    }
    let mut latest = HashMap::<String, (u64, PathBuf, Journal)>::new();
    for entry in fs::read_dir(&journal_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.path().extension().and_then(|v| v.to_str()) != Some("json") {
            continue;
        }
        let journal: Journal = match serde_json::from_slice(
            &fs::read(entry.path()).map_err(|e| e.to_string())?,
        ) {
            Ok(j) => j,
            Err(error) => {
                return Err(format!(
                    "Import journal is damaged; recovery stopped without deleting files: {error}"
                ));
            }
        };
        if Uuid::parse_str(&journal.import_id).is_err()
            || journal.stage_relative != format!(".vellum-import-{}", journal.import_id)
            || !matches!(
                journal.state.as_str(),
                "validating"
                    | "staging"
                    | "staged"
                    | "installing"
                    | "database-committed"
                    | "cleanup"
                    | "complete"
                    | "rollback-required"
            )
            || journal.files.iter().any(|file| {
                !valid_path(&file.staged_relative)
                    || !file
                        .staged_relative
                        .starts_with(&format!("{}/payload-", journal.stage_relative))
                    || (file.created
                        && safe_managed_destination(&root, &file.destination_relative).is_err())
            })
        {
            return Err(
                "Import journal failed safety checks; recovery stopped without deleting files."
                    .into(),
            );
        }
        let replace = latest
            .get(&journal.import_id)
            .is_none_or(|(sequence, _, _)| journal.sequence > *sequence);
        if replace {
            latest.insert(
                journal.import_id.clone(),
                (journal.sequence, entry.path(), journal),
            );
        }
    }
    for (import_id, (_, _, journal)) in latest {
        let committed: bool = repository
            .connection()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM import_commits WHERE import_id=?1)",
                params![import_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !committed {
            rollback(repository, &root, &journal);
        }
        let stage = root.join(&journal.stage_relative);
        if !stage.starts_with(&root) {
            return Err("Import journal contains an unsafe staging path.".into());
        }
        if let Err(error) = fs::remove_dir_all(&stage) {
            if stage.exists() {
                return Err(format!(
                    "Import recovery could not clean its staging directory: {error}"
                ));
            }
        }
        cleanup_journals(&root, &import_id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Repository;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn wiki_links_remap_included_targets_and_orphan_excluded_targets() {
        let included = Uuid::new_v4().to_string();
        let excluded = Uuid::new_v4().to_string();
        let mapped = Uuid::new_v4().to_string();
        let input = format!("[[Old]]{{#{included}}} [[Missing|Label]]{{#{excluded}}}\n```md\n[[Code]]{{#{included}}}\n```\n`[[Inline]]{{#{included}}}`\n``[[Double]]{{#{included}}}``\n~~~~md\n[[Tilde]]{{#{included}}}\n~~~~\n    [[Indented]]{{#{included}}}\n`begin\n[[Multiline]]{{#{included}}}\nend`\n[[After]]{{#{included}}}");
        let result = remap_wiki_links(&input, &HashMap::from([(included.clone(), mapped.clone())]), &HashSet::from([included.clone()]), &mut HashMap::new());
        assert!(result.contains(&format!("[[Old]]{{#{mapped}}}")));
        assert!(!result.contains(&excluded));
        assert!(result.contains(&format!("[[Code]]{{#{included}}}")));
        assert!(result.contains(&format!("`[[Inline]]{{#{included}}}`")));
        assert!(result.contains(&format!("``[[Double]]{{#{included}}}``")));
        assert!(result.contains(&format!("[[Tilde]]{{#{included}}}")));
        assert!(result.contains(&format!("[[Indented]]{{#{included}}}")));
        assert!(result.contains(&format!("[[Multiline]]{{#{included}}}")));
        assert!(result.contains(&format!("[[After]]{{#{mapped}}}")));
    }

    fn digest(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }
    fn archive(root: &Path) -> PathBuf {
        let archive = root.join("roundtrip.vel");
        let space_id = Uuid::new_v4().to_string();
        let note_id = Uuid::new_v4().to_string();
        let document_id = Uuid::new_v4().to_string();
        let task_id = Uuid::new_v4().to_string();
        let event_id = Uuid::new_v4().to_string();
        let goal_id = Uuid::new_v4().to_string();
        let session_id = Uuid::new_v4().to_string();
        let segment_id = Uuid::new_v4().to_string();
        let widget_id = Uuid::new_v4().to_string();
        let note_resource = format!("resources/notes/{note_id}.md");
        let document_hash = digest(b"binary-pdf-bytes");
        let document_resource = format!(
            "resources/documents/sha256/{}/{}.pdf",
            &document_hash[..2],
            document_hash
        );
        let files = vec![
            ("space.json", json!({"schemaVersion":1,"id":space_id,"name":"Imported","archived":false,"metadata":{},"createdAt":10,"updatedAt":11}).to_string().into_bytes()),
            ("records/notes.json", json!({"schemaVersion":1,"items":[{"id":note_id,"title":"Note","resourcePath":format!("resources/notes/{note_id}.md"),"availability":"included","createdAt":10,"updatedAt":11}]}).to_string().into_bytes()),
            ("records/documents.json", json!({"schemaVersion":1,"items":[{"id":document_id,"title":"Paper","originalFilename":"paper.pdf","mediaType":"application/pdf","size":16,"sourceMode":"managed","availability":"included","resourcePath":document_resource,"sha256":digest(b"binary-pdf-bytes"),"createdAt":10,"updatedAt":11}]}).to_string().into_bytes()),
            ("records/workspaces.json", json!({"schemaVersion":1,"items":[{"id":Uuid::new_v4().to_string(),"name":"Default","layoutVersion":1,"layout":{"version":1,"root":{"kind":"pane","id":Uuid::new_v4().to_string(),"tabs":[{"id":Uuid::new_v4().to_string(),"resourceKind":"note","resourceId":note_id,"title":"Note"}],"activeTabId":Uuid::new_v4().to_string()},"recentlyClosed":[]},"createdAt":10,"updatedAt":11,"lastOpenedAt":11}]}).to_string().into_bytes()),
            ("records/tasks.json", json!({"schemaVersion":1,"items":[{"id":task_id,"title":"Task","description":"","status":"pending","priority":"none","dueDate":null,"scheduledStart":null,"scheduledEnd":null,"createdAt":10,"updatedAt":11,"completedAt":null}]}).to_string().into_bytes()),
            ("records/calendar-events.json", json!({"schemaVersion":1,"items":[{"id":event_id,"title":"Event","description":"","startAt":100,"endAt":200,"allDay":false,"createdAt":10,"updatedAt":11}]}).to_string().into_bytes()),
            ("records/study-goals.json", json!({"schemaVersion":1,"items":[{"id":goal_id,"name":"Daily","period":"daily","targetDuration":3600,"enabled":true,"createdAt":10,"updatedAt":11}]}).to_string().into_bytes()),
            ("records/activity/sessions.json", json!({"schemaVersion":1,"items":[{"id":session_id,"workspaceId":null,"startedAt":100,"endedAt":200,"activeDuration":100,"pausedDuration":0,"source":"manual","createdAt":10,"updatedAt":11}]}).to_string().into_bytes()),
            ("records/activity/segments.json", json!({"schemaVersion":1,"items":[{"id":segment_id,"sessionId":session_id,"startedAt":100,"endedAt":200,"lastCheckpointAt":200}]}).to_string().into_bytes()),
            ("records/dashboard.json", json!({"version":1,"widgets":[{"instanceId":widget_id,"type":"future","configuration":{"data":"inert"},"x":0,"y":0,"w":2,"h":2}]}).to_string().into_bytes()),
            (note_resource.as_str(), format!("# Preserved\r\n[[Note]]{{#{note_id}}}\r\n").into_bytes()),
            (document_resource.as_str(), b"binary-pdf-bytes".to_vec()),
        ];
        let entries = files
            .iter()
            .map(|(path, bytes)| json!({"path":path,"size":bytes.len(),"sha256":digest(bytes)}))
            .collect::<Vec<_>>();
        let manifest = json!({"format":FORMAT,"formatVersion":1,"minimumReaderVersion":1,"archiveId":Uuid::new_v4().to_string(),"archiveType":"space","createdAt":"2026-01-01T00:00:00Z","exportMode":"full","features":["markdown","workspaces","tasks","calendar","dashboard","studyGoals","activityHistory"],"spaceId":space_id,"files":entries,"integrity":{"algorithm":"sha256","scope":"all-listed-files"}});
        let file = File::create(&archive).unwrap();
        let mut writer = ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        writer.start_file("manifest.json", options).unwrap();
        writer.write_all(manifest.to_string().as_bytes()).unwrap();
        for (path, bytes) in files {
            writer.start_file(path, options).unwrap();
            writer.write_all(&bytes).unwrap();
        }
        writer.finish().unwrap();
        archive
    }
    fn request(path: &Path) -> SpaceImportRequest {
        SpaceImportRequest {
            import_id: Uuid::new_v4().to_string(),
            archive_path: path.to_string_lossy().into_owned(),
            new_space_name: None,
            reference_roots: HashMap::new(),
            widget_reference_declarations: vec![],
        }
    }
    fn repo(root: &Path) -> Repository {
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::create_dir_all(root.join("documents")).unwrap();
        Repository::for_path(root.join("vellum.sqlite3")).unwrap()
    }

    #[test]
    fn imports_categories_preserves_markdown_remaps_ids_and_keeps_unknown_widget_inert() {
        let root = std::env::temp_dir().join(format!("vellum-import-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let repository = repo(&root);
        let archive = archive(&root);
        let source_note_id = records(
            package_json(&archive, "records/notes.json").unwrap(),
            "notes",
        )
        .unwrap()[0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let source_workspace = records(
            package_json(&archive, "records/workspaces.json").unwrap(),
            "workspaces",
        )
        .unwrap()[0]
            .clone();
        let source_tab_id = source_workspace["layout"]["root"]["tabs"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let request = request(&archive);
        let result = import(&repository, &request, &AtomicBool::new(false), |_| {}).unwrap();
        assert_ne!(result.space_id, "00000000-0000-0000-0000-000000000000");
        assert_eq!(result.remapped_records, 11);
        let connection = repository.connection().unwrap();
        let counts: Vec<i64> = [
            "documents",
            "space_documents",
            "workspaces",
            "tasks",
            "calendar_events",
            "study_goals",
            "study_sessions",
            "study_session_segments",
        ]
        .iter()
        .map(|table| {
            connection
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap()
        })
        .collect();
        assert_eq!(counts, vec![2, 2, 1, 1, 1, 1, 1, 1]);
        let note_path: String = connection
            .query_row(
                "SELECT relative_path FROM documents WHERE kind='note'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let imported_note_id: String = connection
            .query_row("SELECT id FROM documents WHERE kind='note'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_ne!(imported_note_id, source_note_id);
        assert_eq!(fs::read_to_string(root.join("notes").join(note_path)).unwrap(), format!("# Preserved\r\n[[Note]]{{#{imported_note_id}}}\r\n"));
        let workspace_state: String = connection
            .query_row("SELECT state_json FROM workspaces", [], |r| r.get(0))
            .unwrap();
        let layout: Value = serde_json::from_str(&workspace_state).unwrap();
        assert_eq!(
            layout["root"]["tabs"][0]["resourceId"].as_str(),
            Some(imported_note_id.as_str())
        );
        assert_ne!(
            layout["root"]["tabs"][0]["id"].as_str(),
            Some(source_tab_id.as_str())
        );
        let binary_path: String = connection
            .query_row(
                "SELECT relative_path FROM documents WHERE kind='document'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            fs::read(root.join("documents").join(binary_path)).unwrap(),
            b"binary-pdf-bytes"
        );
        let dashboard: String = connection
            .query_row(
                "SELECT value FROM app_preferences WHERE key=?1",
                params![format!("dashboard.space.{}", result.space_id)],
                |r| r.get(0),
            )
            .unwrap();
        assert!(dashboard.contains("unknown-widget-contract"));
        assert!(!dashboard.contains("inert"));
        drop(connection);
        let mut second = request.clone();
        second.import_id = Uuid::new_v4().to_string();
        second.new_space_name = Some("Imported Copy".into());
        import(&repository, &second, &AtomicBool::new(false), |_| {}).unwrap();
        let connection = repository.connection().unwrap();
        let binary_rows: i64 = connection
            .query_row(
                "SELECT count(*) FROM documents WHERE kind='document'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let binary_paths: i64 = connection
            .query_row(
                "SELECT count(DISTINCT relative_path) FROM documents WHERE kind='document'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(binary_rows, 2);
        assert_eq!(binary_paths, 1);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn exported_space_archive_round_trips_through_the_import_engine() {
        let root =
            std::env::temp_dir().join(format!("vellum-import-export-roundtrip-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let repository = repo(&root);
        let original = repository.create_space("Original Space".into()).unwrap();
        let note = repository
            .create_note(original.id.clone(), "Round trip note".into())
            .unwrap();
        let template = repository.create_note_template(Some(original.id.clone()), "Imported outline".into(), "# {{title}}\n{{cursor}}".into()).unwrap();
        repository
            .save_note(note.id.clone(), "Preserved content".into())
            .unwrap();
        let task = repository.create_task(crate::planning::CreateTaskInput { space_id: Some(original.id.clone()), title: "Review chapter".into(), description: None, status: None, priority: None, due_date: Some("2026-12-27".into()), scheduled_start: None, scheduled_end: None }).unwrap();
        repository.replace_reminders("task".into(), task.id.clone(), vec![crate::planning::ReminderInput { trigger_at: 1_900_000_000, offset_seconds: Some(-3600) }]).unwrap();
        let recurring = repository.create_calendar_event(crate::planning::CreateCalendarEventInput { space_id: Some(original.id.clone()), title: "Weekly seminar".into(), description: None, start_at: 1_900_000_000, end_at: 1_900_003_600, all_day: Some(false), recurrence: Some(crate::planning::RecurrenceRule { frequency: "weekly".into(), interval: 1, weekdays: vec![1], end_date: Some("2027-01-31".into()), excluded_dates: vec![], overrides: BTreeMap::new() }) }).unwrap();
        repository.replace_reminders("event".into(), recurring.id.clone(), vec![crate::planning::ReminderInput { trigger_at: 1_899_999_100, offset_seconds: Some(-900) }]).unwrap();
        let pdf_path = root.join("paper.pdf");
        fs::write(&pdf_path, b"%PDF-1.4\n%%EOF\n").unwrap();
        let pdf = repository.import_documents(original.id.clone(), vec![pdf_path.to_string_lossy().into_owned()]).unwrap().remove(0);
        let tag = repository.create_tag("Course reading".into(), "#627f9d".into()).unwrap();
        repository.set_resource_tags(crate::tags::SetResourceTagsInput { resource_kind:"note".into(), resource_id:note.id.clone(), tag_ids:vec![tag.id.clone()] }).unwrap();
        repository.set_resource_tags(crate::tags::SetResourceTagsInput { resource_kind:"document".into(), resource_id:pdf.id.clone(), tag_ids:vec![tag.id.clone()] }).unwrap();
        repository.set_favorite("note".into(), note.id.clone(), true).unwrap();
        repository.set_favorite("document".into(), pdf.id.clone(), true).unwrap();
        repository.save_note(note.id, format!("Preserved content\n\n[Paper](vellum-pdf/{}#page=3)", pdf.id)).unwrap();
        let source_annotation = repository.create_pdf_annotation(crate::persistence::CreatePdfAnnotationInput { document_id: pdf.id.clone(), page_number: 3, kind: "underline".into(), color: "green".into(), selected_text: "A passage".into(), comment: "Review".into(), rects: vec![[0.12, 0.3, 0.45, 0.025]] }).unwrap();
        repository.set_archived(original.id.clone(), true).unwrap();
        let archive_path = root.join("original.vel");
        let export_request = crate::space_export::SpaceExportRequest {
            export_id: Uuid::new_v4().to_string(),
            space_id: original.id.clone(),
            mode: crate::space_export::SpaceExportMode::Full,
            selection: crate::space_export::SpaceExportSelection { include_tasks: true, include_calendar_events: true, ..Default::default() },
            referenced_documents: HashMap::new(),
            widget_reference_declarations: vec![],
        };
        crate::space_export::export(
            &repository,
            &export_request,
            &archive_path,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let mut import_request = request(&archive_path);
        import_request.new_space_name = Some("Imported Round Trip".into());
        assert_eq!(
            inspect(&import_request).unwrap().space_name,
            "Original Space"
        );
        assert!(
            !preflight(&repository, &import_request)
                .unwrap()
                .space_name_conflict
        );
        let mut conflict = import_request.clone();
        conflict.new_space_name = Some("Original Space".into());
        assert!(
            preflight(&repository, &conflict)
                .unwrap()
                .space_name_conflict
        );
        let result = import(
            &repository,
            &import_request,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        assert_ne!(result.space_id, original.id);
        let imported_notes = repository.list_notes(result.space_id.clone()).unwrap();
        let imported_template = repository.list_note_templates(Some(result.space_id.clone())).unwrap().into_iter().find(|item| item.title == template.title).unwrap();
        assert_ne!(imported_template.id, template.id);
        assert_eq!(imported_template.content, template.content);
        let imported_template = repository.list_note_templates(Some(result.space_id.clone())).unwrap().into_iter().find(|item| item.title == template.title).unwrap();
        assert_ne!(imported_template.id, template.id);
        assert_eq!(imported_template.content, template.content);
        assert_eq!(imported_notes.len(), 1);
        assert!(imported_notes[0].content.starts_with("Preserved content"));
        let imported_tag = repository.list_tags().unwrap().into_iter().find(|item| item.name == "Course reading").unwrap();
        assert_eq!(repository.list_resource_tags().unwrap().iter().filter(|item| item.tag_id == imported_tag.id).count(), 4);
        assert!(repository.list_favorites().unwrap().iter().any(|item| item.resource_kind == "note" && item.resource_id == imported_notes[0].id));
        let imported_pdf = repository.list_documents(result.space_id.clone()).unwrap().into_iter().find(|item| item.file_type == "pdf").unwrap();
        assert_ne!(imported_pdf.id, pdf.id);
        assert!(repository.list_resource_tags().unwrap().iter().any(|item| item.resource_kind == "document" && item.resource_id == imported_pdf.id && item.tag_id == imported_tag.id));
        assert!(repository.list_favorites().unwrap().iter().any(|item| item.resource_kind == "document" && item.resource_id == imported_pdf.id));
        assert!(imported_notes[0].content.contains(&format!("vellum-pdf/{}#page=3", imported_pdf.id)));
        let imported_annotations = repository.list_pdf_annotations(imported_pdf.id).unwrap();
        assert_eq!(imported_annotations.len(), 1);
        assert_ne!(imported_annotations[0].id, source_annotation.id);
        assert_eq!(imported_annotations[0].page_number, 3);
        assert_eq!(imported_annotations[0].rects, vec![[0.12, 0.3, 0.45, 0.025]]);
        let imported_tasks = repository.list_tasks(Some(result.space_id.clone()), true).unwrap();
        assert_eq!(imported_tasks.len(), 1);
        assert_eq!(repository.list_reminders("task".into(), imported_tasks[0].id.clone()).unwrap().len(), 1);
        let imported_event = repository.list_calendar_events(Some(result.space_id.clone()), None, None).unwrap().into_iter().find(|event| event.title == "Weekly seminar").unwrap();
        assert_eq!(imported_event.recurrence.as_ref().map(|rule| rule.frequency.as_str()), Some("weekly"));
        assert_eq!(repository.list_reminders("event".into(), imported_event.id).unwrap().len(), 1);
        assert_eq!(repository.list_spaces(true).unwrap().len(), 2);
        assert_eq!(
            repository.list_spaces(false).unwrap()[0].id,
            result.space_id
        );
        drop(repository);
        let reopened = repo(&root);
        assert_eq!(reopened.list_spaces(false).unwrap()[0].id, result.space_id);
        assert_eq!(
            reopened.list_notes(result.space_id).unwrap()[0].content,
            imported_notes[0].content
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_corruption_and_cancellation_without_leaving_journal_or_space() {
        let root = std::env::temp_dir().join(format!("vellum-import-fail-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let repository = repo(&root);
        let archive = archive(&root);
        let mut request = request(&archive);
        let cancel = AtomicBool::new(true);
        assert!(import(&repository, &request, &cancel, |_| {}).is_err());
        assert!(repository.list_spaces(true).unwrap().is_empty());
        request.import_id = Uuid::new_v4().to_string();
        fs::write(&archive, b"corrupt").unwrap();
        assert!(inspect(&request).is_err());
        assert!(repository.list_spaces(true).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn startup_recovery_rolls_back_only_digest_matching_unreferenced_files_and_keeps_committed_imports()
     {
        let root = std::env::temp_dir().join(format!("vellum-import-recovery-{}", Uuid::new_v4()));
        let repository = repo(&root);
        let import_id = Uuid::new_v4().to_string();
        let stage = format!(".vellum-import-{import_id}");
        fs::create_dir_all(root.join(&stage)).unwrap();
        let rel = format!("notes/{}.md", Uuid::new_v4());
        let bytes = b"recovery";
        fs::write(root.join(&rel), bytes).unwrap();
        let mut journal = Journal {
            import_id: import_id.clone(),
            sequence: 0,
            archive_sha256: "a".repeat(64),
            state: "installing".into(),
            stage_relative: stage.clone(),
            files: vec![JournalFile {
                staged_relative: format!("{stage}/payload-0"),
                destination_relative: rel.clone(),
                sha256: digest(bytes),
                created: true,
            }],
            space_id: None,
        };
        write_journal(&root, &mut journal).unwrap();
        recover(&repository).unwrap();
        assert!(!root.join(&rel).exists());
        assert!(repository.list_spaces(true).unwrap().is_empty());
        let committed_id = Uuid::new_v4().to_string();
        let space = repository
            .create_space("Committed recovery".into())
            .unwrap();
        let connection = repository.connection().unwrap();
        connection.execute("INSERT INTO import_commits(import_id,archive_sha256,space_id,committed_at) VALUES(?1,?2,?3,1)", params![committed_id, "b".repeat(64), space.id]).unwrap();
        drop(connection);
        fs::write(root.join(&rel), bytes).unwrap();
        let committed_stage = format!(".vellum-import-{committed_id}");
        fs::create_dir_all(root.join(&committed_stage)).unwrap();
        let mut committed_journal = Journal {
            import_id: committed_id.clone(),
            sequence: 0,
            archive_sha256: "b".repeat(64),
            state: "database-committed".into(),
            stage_relative: committed_stage.clone(),
            files: vec![JournalFile {
                staged_relative: format!("{committed_stage}/payload-0"),
                destination_relative: rel.clone(),
                sha256: digest(bytes),
                created: true,
            }],
            space_id: Some(space.id),
        };
        write_journal(&root, &mut committed_journal).unwrap();
        recover(&repository).unwrap();
        assert_eq!(fs::read(root.join(&rel)).unwrap(), bytes);
        assert_eq!(repository.list_spaces(true).unwrap().len(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_path_traversal_before_extraction() {
        let root = std::env::temp_dir().join(format!("vellum-import-malicious-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("malicious.vel");
        let manifest = json!({"format":FORMAT,"formatVersion":1,"minimumReaderVersion":1,"archiveId":Uuid::new_v4().to_string(),"archiveType":"space","createdAt":"2026-01-01T00:00:00Z","exportMode":"full","features":[],"spaceId":Uuid::new_v4().to_string(),"files":[{"path":"../escape","size":0,"sha256":digest(b"")}],"integrity":{"algorithm":"sha256","scope":"all-listed-files"}});
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("manifest.json", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(manifest.to_string().as_bytes()).unwrap();
        writer.finish().unwrap();
        assert!(
            inspect(&request(&path))
                .unwrap_err()
                .contains("unsafe path")
        );
        fs::remove_dir_all(root).unwrap();
    }
}
