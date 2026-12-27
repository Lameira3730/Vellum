use crate::persistence::{Repository, Space};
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
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const FORMAT: &str = "org.vellum.space-archive";
const FORMAT_VERSION: u32 = 1;
const DEFAULT_ENTRY_LIMIT: usize = 100_000;
const MANIFEST_LIMIT: u64 = 4 * 1024 * 1024;
const DEFAULT_FILE_LIMIT: u64 = 16 * 1024 * 1024 * 1024;
const DEFAULT_TOTAL_LIMIT: u64 = 100 * 1024 * 1024 * 1024;
const COPY_BUFFER: usize = 128 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SpaceExportMode {
    Full,
    Lightweight,
    Selective,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReferencedDocumentPolicy {
    Embed,
    PortableReference { root_path: String },
    Exclude,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceExportSelection {
    pub note_ids: Option<Vec<String>>,
    pub document_ids: Option<Vec<String>>,
    pub workspace_ids: Option<Vec<String>>,
    pub include_tasks: bool,
    pub include_calendar_events: bool,
    pub include_dashboard: bool,
    pub include_study_goals: bool,
    pub include_activity_history: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceExportRequest {
    pub export_id: String,
    pub space_id: String,
    pub mode: SpaceExportMode,
    #[serde(default)]
    pub selection: SpaceExportSelection,
    #[serde(default)]
    pub referenced_documents: HashMap<String, ReferencedDocumentPolicy>,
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

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceExportPreflight {
    pub space: Space,
    pub notes: usize,
    pub managed_documents: usize,
    pub referenced_documents: Vec<ReferencedDocumentPreflight>,
    pub workspaces: usize,
    pub tasks: usize,
    pub calendar_events: usize,
    pub dashboard_available: bool,
    pub study_goals: usize,
    pub activity_sessions: usize,
    pub binary_bytes: u64,
    pub estimated_archive_bytes: u64,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferencedDocumentPreflight {
    pub id: String,
    pub title: String,
    pub source_available: bool,
    pub size: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceExportProgress {
    pub export_id: String,
    pub phase: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceExportResult {
    pub export_id: String,
    pub destination: String,
    pub archive_bytes: u64,
    pub file_count: usize,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileDigest {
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
    export_mode: SpaceExportMode,
    features: Vec<String>,
    space_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reference_roots: Vec<Value>,
    files: Vec<FileDigest>,
    integrity: Value,
}

#[derive(Clone)]
struct StagedResource {
    archive_path: String,
    staged_path: PathBuf,
    size: u64,
    sha256: String,
    binary: bool,
}

fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err("Space export cancelled.".into())
    } else {
        Ok(())
    }
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn safe_path(path: &str) -> bool {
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
                && !part.ends_with('.')
                && !part.ends_with(' ')
                && !part.contains(':')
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
fn json_records(items: Vec<Value>) -> Value {
    json!({"schemaVersion": 1, "items": items})
}
fn resolve_workspace_resources(
    value: &mut Value,
    notes: &HashSet<String>,
    documents: &HashSet<String>,
    reasons: &HashMap<String, String>,
) {
    match value {
        Value::Array(items) => {
            for item in items {
                resolve_workspace_resources(item, notes, documents, reasons);
            }
        }
        Value::Object(object) => {
            if let Some(kind) = object
                .get("resourceKind")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                if let Some(id) = object
                    .get("resourceId")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                {
                    let valid = match kind.as_str() {
                        "note" => notes.contains(&id),
                        "pdf" | "document" => documents.contains(&id),
                        _ => false,
                    };
                    if !valid {
                        object.insert("resourceId".into(), Value::Null);
                        object.insert(
                            "unresolved".into(),
                            json!({"sourceId":id,"reason":if matches!(kind.as_str(),"note"|"pdf"|"document"){reasons.get(&id).map(String::as_str).unwrap_or("omitted-by-selection")}else{"unsupported-resource-kind"}}),
                        );
                    }
                }
            }
            for child in object.values_mut() {
                resolve_workspace_resources(child, notes, documents, reasons);
            }
        }
        _ => {}
    }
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
        {
            return Err("Widget reference declaration is invalid.".into());
        }
        if !keys.insert((declaration.widget_type.as_str(), declaration.widget_version)) {
            return Err("Duplicate widget reference declaration.".into());
        }
        let mut pointers = HashSet::new();
        for reference in &declaration.references {
            if !reference.pointer.starts_with('/')
                || reference.pointer.len() > 512
                || reference.pointer[1..]
                    .split('/')
                    .any(|part| part.is_empty())
                || !pointers.insert(reference.pointer.as_str())
            {
                return Err("Widget reference pointer is invalid or duplicated.".into());
            }
            if !matches!(
                reference.target.as_str(),
                "space" | "note" | "document" | "task" | "event" | "goal"
            ) || !matches!(reference.on_missing.as_str(), "unresolved" | "omit-widget")
            {
                return Err("Widget reference target or fallback is unsupported.".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn apply_dashboard_references(
    dashboard: &mut Value,
    declarations: &[WidgetReferenceDeclaration],
    ids: &HashMap<String, HashSet<String>>,
) -> Result<(), String> {
    validate_widget_declarations(declarations)?;
    let Some(widgets) = dashboard.get_mut("widgets").and_then(Value::as_array_mut) else {
        return Err("Dashboard layout has no widget list.".into());
    };
    widgets.retain_mut(|widget| {
        let widget_type = widget.get("type").and_then(Value::as_str).unwrap_or("");
        let declaration = declarations
            .iter()
            .find(|item| item.widget_type == widget_type && item.widget_version == 1);
        let Some(declaration) = declaration else {
            widget["configuration"] = Value::Null;
            widget["configurationOmitted"] = json!("unknown-widget-contract");
            return true;
        };
        let mut unresolved = Vec::new();
        let mut omit = false;
        for reference in &declaration.references {
            let parts = reference
                .pointer
                .trim_start_matches('/')
                .split('/')
                .map(|part| part.replace("~1", "/").replace("~0", "~"))
                .collect::<Vec<_>>();
            let found = if let Some(config) = widget.get_mut("configuration") {
                apply_widget_pointer(config, &parts, 0, reference, ids, &mut unresolved)
            } else {
                false
            };
            if !found && reference.required && reference.on_missing == "omit-widget" {
                omit = true;
                break;
            }
        }
        if !unresolved.is_empty() {
            widget["unresolvedReferences"] = Value::Array(unresolved);
        }
        !omit
    });
    Ok(())
}

fn apply_widget_pointer(
    value: &mut Value,
    parts: &[String],
    index: usize,
    reference: &WidgetReference,
    ids: &HashMap<String, HashSet<String>>,
    unresolved: &mut Vec<Value>,
) -> bool {
    if index >= parts.len() {
        return false;
    }
    if parts[index] == "*" {
        if let Some(items) = value.as_array_mut() {
            let mut found = false;
            for item in items {
                found |= apply_widget_pointer(item, parts, index + 1, reference, ids, unresolved);
            }
            return found;
        }
        return false;
    }
    let Some(child) = value.get_mut(&parts[index]) else {
        return false;
    };
    if index + 1 < parts.len() {
        return apply_widget_pointer(child, parts, index + 1, reference, ids, unresolved);
    }
    let Some(source_id) = child.as_str().map(str::to_owned) else {
        return false;
    };
    let valid = ids
        .get(&reference.target)
        .is_some_and(|targets| targets.contains(&source_id));
    if !valid {
        *child = Value::Null;
        unresolved.push(json!({"pointer":reference.pointer,"target":reference.target,"sourceId":source_id,"reason":"omitted-by-selection"}));
    }
    valid
}

fn ids_for(
    tx: &rusqlite::Transaction<'_>,
    sql: &str,
    space: &str,
) -> Result<HashSet<String>, String> {
    let mut statement = tx.prepare(sql).map_err(|e| e.to_string())?;
    statement
        .query_map(params![space], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|e| e.to_string())
}

fn selected(ids: &Option<Vec<String>>, id: &str) -> bool {
    ids.as_ref()
        .map(|list| list.iter().any(|item| item == id))
        .unwrap_or(true)
}
fn file_source(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if path.components().count() != 1
        || !matches!(path.components().next(), Some(Component::Normal(_)))
    {
        return Err("Stored managed resource path is invalid.".into());
    }
    Ok(root.join(path))
}

pub fn preflight(
    repository: &Repository,
    request: &SpaceExportRequest,
) -> Result<SpaceExportPreflight, String> {
    let connection = repository.connection()?;
    let space = connection
        .query_row(
            "SELECT id,name,archived,metadata_json,created_at,updated_at FROM spaces WHERE id=?1",
            params![request.space_id],
            |r| {
                Ok(Space {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    archived: r.get(2)?,
                    metadata_json: r.get(3)?,
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("Space not found.")?;
    let root = repository.data_root();
    let (notes, managed_documents, workspaces, tasks, calendar_events, study_goals, activity_sessions): (usize,usize,usize,usize,usize,usize,usize) = (
        connection.query_row("SELECT COUNT(*) FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='note'", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
        connection.query_row("SELECT COUNT(*) FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='document' AND d.storage_mode='managed'", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
        connection.query_row("SELECT COUNT(*) FROM workspaces WHERE space_id=?1", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
        connection.query_row("SELECT COUNT(*) FROM tasks WHERE space_id=?1", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
        connection.query_row("SELECT COUNT(*) FROM calendar_events WHERE space_id=?1", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
        connection.query_row("SELECT COUNT(*) FROM study_goals WHERE space_id=?1", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
        connection.query_row("SELECT COUNT(*) FROM study_sessions WHERE space_id=?1", params![request.space_id], |r|r.get(0)).map_err(|e|e.to_string())?,
    );
    let mut statement = connection.prepare("SELECT d.id,d.title,d.external_path FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='document' AND d.storage_mode='referenced'").map_err(|e|e.to_string())?;
    let referenced_documents = statement
        .query_map(params![request.space_id], |r| {
            let id: String = r.get(0)?;
            let title: String = r.get(1)?;
            let path: Option<String> = r.get(2)?;
            let metadata = path.as_deref().and_then(|p| fs::metadata(p).ok());
            Ok(ReferencedDocumentPreflight {
                id,
                title,
                source_available: metadata.as_ref().is_some_and(|m| m.is_file()),
                size: metadata.map(|m| m.len()),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut binary_bytes = 0_u64;
    let mut statement = connection.prepare("SELECT d.id,d.relative_path FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='note'").map_err(|e|e.to_string())?;
    let note_sources = statement
        .query_map(params![request.space_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for (id, relative) in note_sources {
        if selected(&request.selection.note_ids, &id) {
            if let Some(relative) = relative {
                if let Ok(path) = file_source(&root.join("notes"), &relative) {
                    binary_bytes = binary_bytes.saturating_add(
                        fs::metadata(path)
                            .map(|metadata| metadata.len())
                            .unwrap_or(0),
                    );
                }
            }
        }
    }
    for row in &referenced_documents {
        if request.mode == SpaceExportMode::Full
            && matches!(
                request.referenced_documents.get(&row.id),
                Some(ReferencedDocumentPolicy::Embed)
            )
        {
            binary_bytes = binary_bytes.saturating_add(row.size.unwrap_or(0));
        }
    }
    let mut statement = connection.prepare("SELECT d.id,d.relative_path FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='document' AND d.storage_mode='managed'").map_err(|e|e.to_string())?;
    for path in statement
        .query_map(params![request.space_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?
    {
        if request.mode != SpaceExportMode::Full {
            continue;
        }
        let (id, relative) = path.map_err(|e| e.to_string())?;
        if selected(&request.selection.document_ids, &id) {
            if let Some(relative) = relative {
                if let Ok(path) = file_source(&root.join("documents"), &relative) {
                    binary_bytes = binary_bytes
                        .saturating_add(fs::metadata(path).map(|m| m.len()).unwrap_or(0));
                }
            }
        }
    }
    let mut warnings = Vec::new();
    if !request.selection.include_activity_history {
        warnings.push("Study activity history is excluded by default.".into());
    }
    for doc in &referenced_documents {
        if !doc.source_available
            && !matches!(
                request.referenced_documents.get(&doc.id),
                Some(
                    ReferencedDocumentPolicy::PortableReference { .. }
                        | ReferencedDocumentPolicy::Exclude
                )
            )
        {
            warnings.push(format!(
                "Referenced document '{}' is missing or inaccessible and will be unresolved.",
                doc.title
            ));
        }
    }
    let _ = root;
    let selected_count = |ids: &Option<Vec<String>>, count: usize| -> usize {
        ids.as_ref()
            .map(|selected| selected.len().min(count))
            .unwrap_or(count)
    };
    let dashboard_available = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM app_preferences WHERE key=?1)",
            params![format!("dashboard.space.{}", request.space_id)],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|e| e.to_string())?;
    let estimated_records = selected_count(&request.selection.note_ids, notes)
        .saturating_add(selected_count(
            &request.selection.document_ids,
            managed_documents.saturating_add(referenced_documents.len()),
        ))
        .saturating_add(selected_count(&request.selection.workspace_ids, workspaces))
        .saturating_add(if request.selection.include_tasks {
            tasks
        } else {
            0
        })
        .saturating_add(if request.selection.include_calendar_events {
            calendar_events
        } else {
            0
        })
        .saturating_add(usize::from(
            request.selection.include_dashboard && dashboard_available,
        ))
        .saturating_add(if request.selection.include_study_goals {
            study_goals
        } else {
            0
        })
        .saturating_add(if request.selection.include_activity_history {
            activity_sessions
        } else {
            0
        });
    let estimated_archive_bytes = binary_bytes.saturating_add(
        (estimated_records as u64)
            .saturating_mul(1024)
            .saturating_add(16 * 1024),
    );
    Ok(SpaceExportPreflight {
        space,
        notes,
        managed_documents,
        referenced_documents,
        workspaces,
        tasks,
        calendar_events,
        dashboard_available,
        study_goals,
        activity_sessions,
        binary_bytes,
        estimated_archive_bytes,
        warnings,
    })
}

pub fn export(
    repository: &Repository,
    request: &SpaceExportRequest,
    destination: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(SpaceExportProgress),
) -> Result<SpaceExportResult, String> {
    if Uuid::parse_str(&request.export_id).is_err() {
        return Err("Export ID must be a UUID.".into());
    }
    if destination
        .extension()
        .and_then(|v| v.to_str())
        .map(|v| v.eq_ignore_ascii_case("vel"))
        != Some(true)
    {
        return Err("Choose a .vel destination.".into());
    }
    let parent = destination
        .parent()
        .ok_or("Export destination has no parent directory.")?;
    if !parent.is_dir() {
        return Err("Export destination directory does not exist.".into());
    }
    if destination.exists() {
        return Err("Export destination already exists.".into());
    }
    let preflight = preflight(repository, request)?;
    if preflight.binary_bytes > DEFAULT_TOTAL_LIMIT {
        return Err("Export exceeds the default 100 GiB archive budget.".into());
    }
    let available =
        available_space(parent).map_err(|e| format!("Unable to check export disk space: {e}"))?;
    let required = preflight
        .binary_bytes
        .saturating_mul(2)
        .saturating_add(128 * 1024 * 1024);
    if available < required {
        return Err("Not enough free disk space for the export and staging files.".into());
    }
    let export_dir = parent.join(format!(".vellum-export-{}", request.export_id));
    fs::create_dir(&export_dir)
        .map_err(|e| format!("Unable to create export staging directory: {e}"))?;
    let result = build_export(
        repository,
        request,
        destination,
        cancel,
        &export_dir,
        &preflight,
        &mut progress,
    );
    let _ = fs::remove_dir_all(&export_dir);
    result
}

fn build_export(
    repository: &Repository,
    request: &SpaceExportRequest,
    destination: &Path,
    cancel: &AtomicBool,
    stage: &Path,
    preflight: &SpaceExportPreflight,
    progress: &mut impl FnMut(SpaceExportProgress),
) -> Result<SpaceExportResult, String> {
    cancelled(cancel)?;
    // Collect metadata in one SQLite read transaction. Note and binary payloads are staged only
    // after this transaction commits; source metadata is checked before and after each stream.
    let mut conn = repository.connection()?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let space = tx
        .query_row(
            "SELECT id,name,archived,metadata_json,created_at,updated_at FROM spaces WHERE id=?1",
            params![request.space_id],
            |r| {
                Ok(Space {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    archived: r.get(2)?,
                    metadata_json: r.get(3)?,
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                })
            },
        )
        .map_err(|error| format!("Unable to snapshot Space: {error}"))?;
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    files.insert("space.json".into(),serde_json::to_vec(&json!({"schemaVersion":1,"id":space.id,"name":space.name,"archived":space.archived,"metadata":serde_json::from_str::<Value>(&space.metadata_json).unwrap_or(json!({})),"createdAt":space.created_at,"updatedAt":space.updated_at})).map_err(|e|e.to_string())?);
    let mut resources = Vec::<(String, PathBuf, bool)>::new();
    let root = repository.data_root();
    let mut note_items = Vec::new();
    let mut included_resource_ids = HashSet::new();
    let mut included_note_ids = HashSet::new();
    let mut included_document_ids = HashSet::new();
    let mut missing_resource_reasons = HashMap::<String, String>::new();
    let mut stmt=tx.prepare("SELECT d.id,d.title,d.relative_path,d.created_at,d.updated_at FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='note'").map_err(|e|e.to_string())?;
    let notes = stmt
        .query_map(params![request.space_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);
    for (id, title, rel, created, updated) in notes {
        if !selected(&request.selection.note_ids, &id) {
            continue;
        }
        if let Some(rel) = rel {
            let src = file_source(&root.join("notes"), &rel)?;
            if src.is_file() {
                let path = format!("resources/notes/{id}.md");
                resources.push((path.clone(), src, false));
                included_resource_ids.insert(id.clone());
                included_note_ids.insert(id.clone());
                note_items.push(json!({"id":id,"title":title,"resourcePath":path,"availability":"included","createdAt":created,"updatedAt":updated}));
            } else {
                missing_resource_reasons.insert(id.clone(), "source-missing".into());
                note_items.push(json!({"id":id,"title":title,"availability":"source-missing","createdAt":created,"updatedAt":updated}));
            }
        }
    }
    let exported_note_ids = note_items.iter().filter_map(|item| item["id"].as_str().map(str::to_owned)).collect::<HashSet<_>>();
    files.insert(
        "records/notes.json".into(),
        serde_json::to_vec(&json_records(note_items)).map_err(|e| e.to_string())?,
    );
    let mut doc_items = Vec::new();
    let mut stmt=tx.prepare("SELECT d.id,d.title,d.storage_mode,d.relative_path,d.external_path,d.metadata_json,d.content_hash,d.created_at,d.updated_at,sd.space_id FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='document'").map_err(|e|e.to_string())?;
    let docs = stmt
        .query_map(params![request.space_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, i64>(8)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);
    let mut ref_roots = BTreeMap::<String, String>::new();
    for (id, title, mode, rel, external, metadata, hash0, created, updated) in docs {
        if !selected(&request.selection.document_ids, &id) {
            continue;
        }
        let meta: Value = serde_json::from_str(&metadata).unwrap_or(json!({}));
        let filename = meta
            .get("originalFilename")
            .and_then(Value::as_str)
            .unwrap_or(&title);
        let kind = meta
            .get("fileType")
            .and_then(Value::as_str)
            .unwrap_or_else(|| {
                Path::new(filename)
                    .extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("bin")
            });
        let mut item = json!({"id":id,"title":title,"originalFilename":filename,"mediaType":meta.get("mediaType").cloned().unwrap_or(Value::Null),"size":meta.get("size").cloned().unwrap_or(Value::Null),"sourceMode":mode,"createdAt":created,"updatedAt":updated});
        if mode == "managed" {
            if let Some(rel) = rel {
                let src = file_source(&root.join("documents"), &rel)?;
                if request.mode == SpaceExportMode::Full && src.is_file() {
                    let resource_path = format!("resources/documents/pending/{id}.{}", kind);
                    resources.push((resource_path.clone(), src, true));
                    item["resourcePath"] = json!(resource_path);
                    item["availability"] = json!("included");
                } else if !src.is_file() {
                    item["availability"] = json!("source-missing");
                } else {
                    item["availability"] = json!("included-omitted");
                }
                if let Some(hash) = hash0 {
                    item["sha256"] = json!(hash);
                }
            }
        } else {
            if matches!(
                request.referenced_documents.get(&id),
                Some(ReferencedDocumentPolicy::Exclude)
            ) {
                continue;
            }
            match request.referenced_documents.get(&id) {
                Some(ReferencedDocumentPolicy::Embed) if request.mode == SpaceExportMode::Full => {
                    if let Some(src) = external {
                        if Path::new(&src).is_file() {
                            let resource_path =
                                format!("resources/documents/pending/{id}.{}", kind);
                            resources.push((resource_path.clone(), PathBuf::from(src), true));
                            item["resourcePath"] = json!(resource_path);
                            item["availability"] = json!("included-copy");
                        } else {
                            item["availability"] = json!("source-missing");
                        }
                    } else {
                        item["availability"] = json!("source-missing");
                    }
                }
                Some(ReferencedDocumentPolicy::PortableReference { root_path }) => {
                    let root_path = PathBuf::from(root_path);
                    if !root_path.is_absolute() || !root_path.is_dir() {
                        return Err("Choose an accessible absolute directory for the portable reference root.".into());
                    }
                    if let Some(src) = external {
                        match Path::new(&src).strip_prefix(&root_path) {
                            Ok(relative) => {
                                let portable = relative
                                    .components()
                                    .filter_map(|c| {
                                        if let Component::Normal(v) = c {
                                            v.to_str()
                                        } else {
                                            None
                                        }
                                    })
                                    .collect::<Vec<_>>()
                                    .join("/");
                                if !safe_path(&portable) {
                                    return Err(
                                        "Portable external reference path is unsafe.".into()
                                    );
                                }
                                let alias = "ref-root-1";
                                ref_roots.insert(alias.into(), "External files".into());
                                item["availability"] = json!("external-reference");
                                item["reference"] = json!({"rootId":alias,"relativePath":portable});
                            }
                            Err(_) => item["availability"] = json!("external-unresolved"),
                        }
                    } else {
                        item["availability"] = json!("external-unresolved");
                    }
                }
                Some(ReferencedDocumentPolicy::Embed) => {
                    item["availability"] = json!("included-omitted");
                }
                _ => item["availability"] = json!("external-unresolved"),
            }
        }
        match item["availability"]
            .as_str()
            .unwrap_or("external-unresolved")
        {
            "included" | "included-copy" | "external-reference" => {
                included_resource_ids.insert(id.clone());
                included_document_ids.insert(id.clone());
            }
            "source-missing" => {
                missing_resource_reasons.insert(id.clone(), "source-missing".into());
            }
            _ => {
                missing_resource_reasons.insert(id.clone(), "external-not-included".into());
            }
        }
        item["annotations"] = json!(crate::persistence::portable_pdf_annotations(&tx, &id)?);
        doc_items.push(item);
    }
    let exported_document_ids = doc_items.iter().filter_map(|item| item["id"].as_str().map(str::to_owned)).collect::<HashSet<_>>();
    files.insert(
        "records/documents.json".into(),
        serde_json::to_vec(&json_records(doc_items)).map_err(|e| e.to_string())?,
    );
    let mut workspaces = Vec::new();
    let mut stmt=tx.prepare("SELECT id,name,version,state_json,created_at,updated_at,last_opened_at FROM workspaces WHERE space_id=?1").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![request.space_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);
    for (id, name, version, state, created, updated, opened) in rows {
        if selected(&request.selection.workspace_ids, &id) {
            let mut layout = serde_json::from_str::<Value>(&state).unwrap_or(json!({}));
            resolve_workspace_resources(
                &mut layout,
                &included_note_ids,
                &included_document_ids,
                &missing_resource_reasons,
            );
            workspaces.push(json!({"id":id,"name":name,"layoutVersion":version,"layout":layout,"createdAt":created,"updatedAt":updated,"lastOpenedAt":opened}));
        }
    }
    let exported_workspace_ids = workspaces.iter().filter_map(|item| item["id"].as_str().map(str::to_owned)).collect::<HashSet<_>>();
    files.insert(
        "records/workspaces.json".into(),
        serde_json::to_vec(&json_records(workspaces)).map_err(|e| e.to_string())?,
    );
    let templates = {
        let mut stmt = tx.prepare("SELECT id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at FROM note_templates WHERE space_id=?1 ORDER BY title COLLATE NOCASE").map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![request.space_id], |r| Ok(json!({"id":r.get::<_,String>(0)?,"spaceId":r.get::<_,String>(1)?,"title":r.get::<_,String>(2)?,"content":r.get::<_,String>(3)?,"favorite":r.get::<_,i64>(4)? != 0,"useCount":r.get::<_,i64>(5)?,"lastUsedAt":r.get::<_,Option<i64>>(6)?,"createdAt":r.get::<_,i64>(7)?,"updatedAt":r.get::<_,i64>(8)?}))).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    let has_note_templates = !templates.is_empty();
    files.insert("records/note-templates.json".into(), serde_json::to_vec(&json_records(templates)).map_err(|e| e.to_string())?);
    let mut tag_ids = HashSet::<String>::new();
    let mut resource_tags = Vec::new();
    let mut favorites = Vec::new();
    {
        let mut stmt = tx.prepare("SELECT resource_kind,resource_id,tag_id FROM resource_tags ORDER BY resource_kind,resource_id,tag_id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?))).map_err(|e| e.to_string())?;
        for row in rows {
            let (kind,id,tag_id) = row.map_err(|e| e.to_string())?;
            if (kind == "note" && exported_note_ids.contains(&id)) || (kind == "document" && exported_document_ids.contains(&id)) { tag_ids.insert(tag_id.clone()); resource_tags.push(json!({"resourceKind":kind,"resourceId":id,"tagId":tag_id})); }
        }
    }
    {
        let mut stmt = tx.prepare("SELECT resource_kind,resource_id FROM favorites ORDER BY resource_kind,resource_id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))).map_err(|e| e.to_string())?;
        for row in rows {
            let (kind,id) = row.map_err(|e| e.to_string())?;
            if (kind == "note" && exported_note_ids.contains(&id)) || (kind == "document" && exported_document_ids.contains(&id)) || (kind == "workspace" && exported_workspace_ids.contains(&id)) { favorites.push(json!({"resourceKind":kind,"resourceId":id})); }
        }
    }
    let mut tags = Vec::new();
    if !tag_ids.is_empty() {
        let mut stmt = tx.prepare("SELECT id,name,color,created_at,updated_at FROM tags ORDER BY name COLLATE NOCASE,id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |row| Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"color":row.get::<_,String>(2)?,"createdAt":row.get::<_,i64>(3)?,"updatedAt":row.get::<_,i64>(4)?}))).map_err(|e| e.to_string())?;
        for row in rows { let tag = row.map_err(|e| e.to_string())?; if tag_ids.contains(tag["id"].as_str().unwrap_or("")) { tags.push(tag); } }
    }
    files.insert("records/tags.json".into(), serde_json::to_vec(&json_records(tags)).map_err(|e| e.to_string())?);
    files.insert("records/resource-tags.json".into(), serde_json::to_vec(&json_records(resource_tags)).map_err(|e| e.to_string())?);
    files.insert("records/favorites.json".into(), serde_json::to_vec(&json_records(favorites)).map_err(|e| e.to_string())?);
    let tasks = if request.selection.include_tasks {
        query_tasks(&tx, &request.space_id)?
    } else {
        vec![]
    };
    files.insert(
        "records/tasks.json".into(),
        serde_json::to_vec(&json_records(tasks)).map_err(|e| e.to_string())?,
    );
    let events = if request.selection.include_calendar_events {
        query_events(&tx, &request.space_id)?
    } else {
        vec![]
    };
    files.insert(
        "records/calendar-events.json".into(),
        serde_json::to_vec(&json_records(events)).map_err(|e| e.to_string())?,
    );
    let reminder_records = query_space_reminders(&tx, &request.space_id, request.selection.include_tasks, request.selection.include_calendar_events)?;
    files.insert("records/reminders.json".into(), serde_json::to_vec(&json_records(reminder_records)).map_err(|e| e.to_string())?);
    if request.selection.include_dashboard {
        if let Some(raw) = tx
            .query_row(
                "SELECT value FROM app_preferences WHERE key=?1",
                params![format!("dashboard.space.{}", request.space_id)],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        {
            let mut dashboard: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            let mut reference_ids = HashMap::<String, HashSet<String>>::new();
            reference_ids.insert("space".into(), HashSet::from([request.space_id.clone()]));
            reference_ids.insert("note".into(), included_note_ids.clone());
            reference_ids.insert("document".into(), included_document_ids.clone());
            for (namespace, enabled, sql) in [
                (
                    "task",
                    request.selection.include_tasks,
                    "SELECT id FROM tasks WHERE space_id=?1",
                ),
                (
                    "event",
                    request.selection.include_calendar_events,
                    "SELECT id FROM calendar_events WHERE space_id=?1",
                ),
                (
                    "goal",
                    request.selection.include_study_goals,
                    "SELECT id FROM study_goals WHERE space_id=?1",
                ),
            ] {
                reference_ids.insert(
                    namespace.into(),
                    if enabled {
                        ids_for(&tx, sql, &request.space_id)?
                    } else {
                        HashSet::new()
                    },
                );
            }
            apply_dashboard_references(
                &mut dashboard,
                &request.widget_reference_declarations,
                &reference_ids,
            )?;
            files.insert(
                "records/dashboard.json".into(),
                serde_json::to_vec(&dashboard).map_err(|e| e.to_string())?,
            );
        }
    }
    if request.selection.include_study_goals {
        let mut s=tx.prepare("SELECT id,name,period,target_duration,enabled,created_at,updated_at FROM study_goals WHERE space_id=?1").map_err(|e|e.to_string())?;
        let items=s.query_map(params![request.space_id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"period":r.get::<_,String>(2)?,"targetDuration":r.get::<_,i64>(3)?,"enabled":r.get::<_,bool>(4)?,"createdAt":r.get::<_,i64>(5)?,"updatedAt":r.get::<_,i64>(6)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        files.insert(
            "records/study-goals.json".into(),
            serde_json::to_vec(&json_records(items)).map_err(|e| e.to_string())?,
        );
    }
    if request.selection.include_activity_history {
        let sessions = query_sessions(&tx, &request.space_id)?;
        if sessions.iter().any(|session| {
            session.get("endedAt").is_some_and(Value::is_null)
                && session.get("source").and_then(Value::as_str) == Some("automatic")
        }) {
            return Err(
                "An automatic study session is still open; finish or recover it before export."
                    .into(),
            );
        }
        let ids = sessions
            .iter()
            .filter_map(|v| v.get("id").and_then(Value::as_str))
            .collect::<Vec<_>>();
        let mut segments = Vec::new();
        for id in ids {
            let mut s=tx.prepare("SELECT id,session_id,started_at,ended_at,last_checkpoint_at FROM study_session_segments WHERE session_id=?1").map_err(|e|e.to_string())?;
            segments.extend(s.query_map(params![id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"sessionId":r.get::<_,String>(1)?,"startedAt":r.get::<_,i64>(2)?,"endedAt":r.get::<_,Option<i64>>(3)?,"lastCheckpointAt":r.get::<_,i64>(4)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?);
        }
        files.insert(
            "records/activity/sessions.json".into(),
            serde_json::to_vec(&json_records(sessions)).map_err(|e| e.to_string())?,
        );
        files.insert(
            "records/activity/segments.json".into(),
            serde_json::to_vec(&json_records(segments)).map_err(|e| e.to_string())?,
        );
    }
    tx.commit().map_err(|e| e.to_string())?;
    fs::create_dir_all(stage).map_err(|e| e.to_string())?;
    let mut staged = Vec::new();
    let mut total = 0_u64;
    for (index, (archive_path, source, binary)) in resources.into_iter().enumerate() {
        cancelled(cancel)?;
        let meta =
            fs::metadata(&source).map_err(|e| format!("Unable to read export resource: {e}"))?;
        if !meta.is_file() {
            continue;
        }
        let (source_digest, source_len) = hash_file(&source, cancel)?;
        if source_len != meta.len() {
            return Err("An export source changed before it was staged.".into());
        }
        let temp = stage.join(format!("resource-{index}"));
        let mut input =
            File::open(&source).map_err(|e| format!("Unable to read export resource: {e}"))?;
        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| e.to_string())?;
        let mut sha = Sha256::new();
        let mut size = 0_u64;
        let mut buf = [0u8; COPY_BUFFER];
        loop {
            cancelled(cancel)?;
            let n = input.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            size = size.checked_add(n as u64).ok_or("Export size overflow.")?;
            if size > DEFAULT_FILE_LIMIT {
                return Err("Export resource exceeds 16 GiB file budget.".into());
            }
            total = total.checked_add(n as u64).ok_or("Export size overflow.")?;
            if total > DEFAULT_TOTAL_LIMIT {
                return Err("Export exceeds 100 GiB total budget.".into());
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            sha.update(&buf[..n]);
            progress(SpaceExportProgress {
                export_id: request.export_id.clone(),
                phase: "staging".into(),
                completed_bytes: total,
                total_bytes: preflight.binary_bytes,
                message: format!("Staging resource {}", index + 1),
            });
        }
        out.sync_all().map_err(|e| e.to_string())?;
        let after = fs::metadata(&source).map_err(|e| e.to_string())?;
        if after.len() != meta.len()
            || after.modified().ok() != meta.modified().ok()
            || size != meta.len()
        {
            return Err("An export source changed while it was being read.".into());
        }
        let staged_digest = format!("{:x}", sha.finalize());
        if staged_digest != source_digest {
            return Err("An export source changed while it was being read.".into());
        }
        staged.push(StagedResource {
            archive_path,
            staged_path: temp,
            size,
            sha256: staged_digest,
            binary,
        });
    }
    // Deduplicate byte-identical binary files by digest and extension-independent content.
    let mut doc_paths = HashMap::<String, String>::new();
    let mut seen = HashMap::<String, String>::new();
    for resource in &mut staged {
        if resource.binary {
            let pending = resource.archive_path.clone();
            let id = Path::new(&pending)
                .file_stem()
                .and_then(|v| v.to_str())
                .unwrap_or("")
                .to_owned();
            if let Some(existing) = seen.get(&resource.sha256) {
                resource.archive_path = existing.clone();
            } else {
                let ext = pending.rsplit('.').next().unwrap_or("bin");
                let path = format!(
                    "resources/documents/sha256/{}/{}.{}",
                    &resource.sha256[..2],
                    resource.sha256,
                    ext
                );
                seen.insert(resource.sha256.clone(), path.clone());
                resource.archive_path = path;
            }
            doc_paths.insert(id, resource.archive_path.clone());
        }
    }
    if let Some(doc_bytes) = files.get_mut("records/documents.json") {
        let mut records: Value = serde_json::from_slice(doc_bytes).map_err(|e| e.to_string())?;
        if let Some(items) = records.get_mut("items").and_then(Value::as_array_mut) {
            for item in items {
                if let Some(id) = item.get("id").and_then(Value::as_str) {
                    if let Some(path) = doc_paths.get(id) {
                        item["resourcePath"] = json!(path);
                        item["availability"] = json!("included");
                    }
                }
            }
        }
        *doc_bytes = serde_json::to_vec(&records).map_err(|e| e.to_string())?;
    }
    let mut unique = HashMap::<String, StagedResource>::new();
    let mut staged_unique = Vec::new();
    for item in staged {
        if item.binary {
            if !unique.contains_key(&item.sha256) {
                unique.insert(item.sha256.clone(), item.clone());
                staged_unique.push(item);
            }
        } else {
            staged_unique.push(item);
        }
    }
    let staged = staged_unique;
    let mut digests = Vec::new();
    for (path, bytes) in &files {
        if !safe_path(path) {
            return Err("Generated archive path is invalid.".into());
        }
        digests.push(FileDigest {
            path: path.clone(),
            size: bytes.len() as u64,
            sha256: hash(bytes),
        });
    }
    for item in &staged {
        digests.push(FileDigest {
            path: item.archive_path.clone(),
            size: item.size,
            sha256: item.sha256.clone(),
        });
    }
    digests.sort_by(|a, b| a.path.cmp(&b.path));
    if digests.len() + 1 > DEFAULT_ENTRY_LIMIT {
        return Err("Export exceeds 100,000 archive entries.".into());
    }
    let mut features = Vec::new();
    if files.contains_key("records/notes.json") {
        features.push("markdown".into());
    }
    if !included_document_ids.is_empty() {
        features.push("documents".into());
    }
    if files.contains_key("records/workspaces.json") {
        features.push("workspaces".into());
    }
    if request.selection.include_tasks {
        features.push("tasks".into());
    }
    if request.selection.include_calendar_events {
        features.push("calendar".into());
    }
    if files.contains_key("records/dashboard.json") {
        features.push("dashboard".into());
    }
    if request.selection.include_study_goals {
        features.push("studyGoals".into());
    }
    if request.selection.include_activity_history {
        features.push("activityHistory".into());
    }
    features.push("tagsAndFavorites".into());
    if has_note_templates { features.push("noteTemplates".into()); }
    let manifest = Manifest {
        format: FORMAT.into(),
        format_version: FORMAT_VERSION,
        minimum_reader_version: 1,
        archive_id: request.export_id.clone(),
        archive_type: "space".into(),
        created_at: iso_utc_now(),
        export_mode: request.mode.clone(),
        features,
        space_id: request.space_id.clone(),
        reference_roots: ref_roots
            .into_iter()
            .map(|(id, label)| json!({"id":id,"label":label}))
            .collect(),
        files: digests,
        integrity: json!({"algorithm":"sha256","scope":"all-listed-files"}),
    };
    let manifest_bytes = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    if manifest_bytes.len() as u64 > MANIFEST_LIMIT {
        return Err("Export manifest exceeds 4 MiB.".into());
    }
    cancelled(cancel)?;
    let parent = destination
        .parent()
        .ok_or("Export destination has no parent.")?;
    let partial = parent.join(format!(".{}.partial", request.export_id));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)
        .map_err(|e| format!("Unable to create temporary archive: {e}"))?;
    let result = (|| {
        let mut writer = ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        writer
            .start_file("manifest.json", options)
            .map_err(|e| e.to_string())?;
        writer
            .write_all(&manifest_bytes)
            .map_err(|e| e.to_string())?;
        for (path, bytes) in &files {
            cancelled(cancel)?;
            writer
                .start_file(path, options)
                .map_err(|e| e.to_string())?;
            writer.write_all(bytes).map_err(|e| e.to_string())?;
        }
        for item in &staged {
            cancelled(cancel)?;
            writer
                .start_file(&item.archive_path, options)
                .map_err(|e| e.to_string())?;
            let mut src = File::open(&item.staged_path).map_err(|e| e.to_string())?;
            copy_cancellable(&mut src, &mut writer, cancel)?;
        }
        let file = writer.finish().map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&partial);
        return Err(error);
    }
    if let Err(error) = validate_archive(&partial, cancel) {
        let _ = fs::remove_file(&partial);
        return Err(error);
    }
    let (digest, size) = match hash_file(&partial, cancel) {
        Ok(value) => value,
        Err(error) => {
            let _ = fs::remove_file(&partial);
            return Err(error);
        }
    };
    if let Err(error) = cancelled(cancel) {
        let _ = fs::remove_file(&partial);
        return Err(error);
    }
    if destination.exists() {
        let _ = fs::remove_file(&partial);
        return Err("Export destination already exists.".into());
    }
    fs::hard_link(&partial, destination).map_err(|e| {
        let _ = fs::remove_file(&partial);
        format!("Unable to publish archive without overwriting an existing file: {e}")
    })?;
    let _ = fs::remove_file(&partial);
    let metadata = fs::metadata(destination).map_err(|e| e.to_string())?;
    progress(SpaceExportProgress {
        export_id: request.export_id.clone(),
        phase: "complete".into(),
        completed_bytes: size,
        total_bytes: size,
        message: "Space archive ready".into(),
    });
    Ok(SpaceExportResult {
        export_id: request.export_id.clone(),
        destination: destination.to_string_lossy().into_owned(),
        archive_bytes: metadata.len(),
        file_count: files.len() + staged.len() + 1,
        sha256: digest,
    })
}

fn iso_utc_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let days = seconds.div_euclid(86400);
    let day_seconds = seconds.rem_euclid(86400);
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1
    }
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        day_seconds / 3600,
        (day_seconds % 3600) / 60,
        day_seconds % 60
    )
}
fn copy_cancellable(
    input: &mut impl Read,
    output: &mut impl Write,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let mut buffer = [0; COPY_BUFFER];
    loop {
        cancelled(cancel)?;
        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        output
            .write_all(&buffer[..count])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn hash_file(path: &Path, cancel: &AtomicBool) -> Result<(String, u64), String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut size = 0;
    let mut b = [0u8; COPY_BUFFER];
    loop {
        cancelled(cancel)?;
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        size += n as u64;
        h.update(&b[..n]);
    }
    Ok((format!("{:x}", h.finalize()), size))
}
fn validate_archive(path: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut zip =
        ZipArchive::new(file).map_err(|e| format!("Unable to validate generated ZIP: {e}"))?;
    if zip.len() > DEFAULT_ENTRY_LIMIT {
        return Err("Generated archive has too many entries.".into());
    }
    let mut names = HashSet::new();
    let mut folded = HashSet::new();
    for i in 0..zip.len() {
        cancelled(cancel)?;
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = f.name().to_owned();
        if !safe_path(&name) || !names.insert(name.clone()) || !folded.insert(name.to_lowercase()) {
            return Err(
                "Generated archive has an invalid, duplicate, or cross-platform colliding path."
                    .into(),
            );
        }
        if f.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            return Err("Generated archive contains a symlink.".into());
        }
        if name == "manifest.json" {
            if f.size() > MANIFEST_LIMIT {
                return Err("Generated manifest exceeds 4 MiB.".into());
            }
        }
        let mut buf = [0; COPY_BUFFER];
        loop {
            cancelled(cancel)?;
            if f.read(&mut buf).map_err(|e| e.to_string())? == 0 {
                break;
            }
        }
    }
    let manifest_file = zip.by_name("manifest.json").map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    manifest_file
        .take(MANIFEST_LIMIT + 1)
        .read_to_end(&mut raw)
        .map_err(|e| e.to_string())?;
    if raw.len() as u64 > MANIFEST_LIMIT {
        return Err("Generated manifest exceeds 4 MiB.".into());
    }
    let manifest: Manifest =
        serde_json::from_slice(&raw).map_err(|e| format!("Generated manifest is invalid: {e}"))?;
    if manifest.format != FORMAT || manifest.format_version != FORMAT_VERSION {
        return Err("Generated archive format version is invalid.".into());
    }
    if manifest.files.len() + 1 != zip.len() {
        return Err("Generated manifest file list does not match ZIP entries.".into());
    }
    let mut listed = HashSet::new();
    for entry in &manifest.files {
        if !safe_path(&entry.path)
            || entry.path == "manifest.json"
            || !listed.insert(entry.path.clone())
        {
            return Err("Generated manifest contains an invalid or duplicate path.".into());
        }
        let mut file = zip
            .by_name(&entry.path)
            .map_err(|_| "Manifest references a missing ZIP entry.")?;
        if file.size() != entry.size {
            return Err("Generated file size does not match the manifest.".into());
        }
        let mut sha = Sha256::new();
        let mut size = 0;
        let mut buf = [0; COPY_BUFFER];
        loop {
            cancelled(cancel)?;
            let n = file.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            size += n as u64;
            sha.update(&buf[..n]);
        }
        if size != entry.size || format!("{:x}", sha.finalize()) != entry.sha256 {
            return Err("Generated archive integrity check failed.".into());
        }
    }
    Ok(())
}

fn query_tasks(tx: &rusqlite::Transaction<'_>, space: &str) -> Result<Vec<Value>, String> {
    let mut s=tx.prepare("SELECT id,title,description,status,priority,due_date,scheduled_start,scheduled_end,created_at,updated_at,completed_at FROM tasks WHERE space_id=?1").map_err(|e|e.to_string())?;
    s.query_map(params![space],|r|Ok(json!({"id":r.get::<_,String>(0)?,"spaceId":space,"title":r.get::<_,String>(1)?,"description":r.get::<_,String>(2)?,"status":r.get::<_,String>(3)?,"priority":r.get::<_,String>(4)?,"dueDate":r.get::<_,Option<String>>(5)?,"scheduledStart":r.get::<_,Option<i64>>(6)?,"scheduledEnd":r.get::<_,Option<i64>>(7)?,"createdAt":r.get::<_,i64>(8)?,"updatedAt":r.get::<_,i64>(9)?,"completedAt":r.get::<_,Option<i64>>(10)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}
fn query_events(tx: &rusqlite::Transaction<'_>, space: &str) -> Result<Vec<Value>, String> {
    let mut s=tx.prepare("SELECT id,title,description,start_at,end_at,all_day,recurrence_json,created_at,updated_at FROM calendar_events WHERE space_id=?1").map_err(|e|e.to_string())?;
    s.query_map(params![space],|r|{let raw:Option<String>=r.get(6)?;let recurrence=raw.map(|v|serde_json::from_str::<Value>(&v).map_err(|e|rusqlite::Error::FromSqlConversionFailure(6,rusqlite::types::Type::Text,e.into()))).transpose()?;Ok(json!({"id":r.get::<_,String>(0)?,"spaceId":space,"title":r.get::<_,String>(1)?,"description":r.get::<_,String>(2)?,"startAt":r.get::<_,i64>(3)?,"endAt":r.get::<_,i64>(4)?,"allDay":r.get::<_,bool>(5)?,"recurrence":recurrence,"createdAt":r.get::<_,i64>(7)?,"updatedAt":r.get::<_,i64>(8)?}))}).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}
fn query_space_reminders(tx: &rusqlite::Transaction<'_>, space: &str, tasks: bool, events: bool) -> Result<Vec<Value>, String> {
    let mut s=tx.prepare("SELECT r.id,r.item_kind,r.item_id,r.trigger_at,r.offset_seconds,r.delivery_state,r.created_at,r.updated_at FROM reminders r WHERE r.delivery_state='pending' AND ((?2=1 AND r.item_kind='task' AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=r.item_id AND t.space_id=?1)) OR (?3=1 AND r.item_kind='event' AND EXISTS(SELECT 1 FROM calendar_events e WHERE e.id=r.item_id AND e.space_id=?1)))").map_err(|e|e.to_string())?;
    s.query_map(params![space,tasks,events],|r|Ok(json!({"id":r.get::<_,String>(0)?,"itemKind":r.get::<_,String>(1)?,"itemId":r.get::<_,String>(2)?,"triggerAt":r.get::<_,i64>(3)?,"offsetSeconds":r.get::<_,Option<i64>>(4)?,"deliveryState":r.get::<_,String>(5)?,"createdAt":r.get::<_,i64>(6)?,"updatedAt":r.get::<_,i64>(7)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}
fn query_sessions(tx: &rusqlite::Transaction<'_>, space: &str) -> Result<Vec<Value>, String> {
    let mut s=tx.prepare("SELECT id,workspace_id,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at FROM study_sessions WHERE space_id=?1").map_err(|e|e.to_string())?;
    s.query_map(params![space],|r|Ok(json!({"id":r.get::<_,String>(0)?,"spaceId":space,"workspaceId":r.get::<_,Option<String>>(1)?,"startedAt":r.get::<_,i64>(2)?,"endedAt":r.get::<_,Option<i64>>(3)?,"activeDuration":r.get::<_,i64>(4)?,"pausedDuration":r.get::<_,i64>(5)?,"source":r.get::<_,String>(6)?,"createdAt":r.get::<_,i64>(7)?,"updatedAt":r.get::<_,i64>(8)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Repository;
    use std::sync::atomic::AtomicBool;

    fn fixture() -> (PathBuf, Repository, Space) {
        let root = std::env::temp_dir().join(format!("vellum-export-test-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::create_dir_all(root.join("documents")).unwrap();
        let repo = Repository::for_path(root.join("vellum.sqlite3")).unwrap();
        let space = repo.create_space("Export test".into()).unwrap();
        (root, repo, space)
    }
    fn request(space: &Space, mode: SpaceExportMode) -> SpaceExportRequest {
        SpaceExportRequest {
            export_id: Uuid::new_v4().to_string(),
            space_id: space.id.clone(),
            mode,
            selection: SpaceExportSelection::default(),
            referenced_documents: HashMap::new(),
            widget_reference_declarations: Vec::new(),
        }
    }
    fn archive(path: &Path) -> ZipArchive<File> {
        ZipArchive::new(File::open(path).unwrap()).unwrap()
    }
    fn json_entry(zip: &mut ZipArchive<File>, path: &str) -> Value {
        let mut bytes = Vec::new();
        zip.by_name(path).unwrap().read_to_end(&mut bytes).unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn writes_valid_manifest_and_preserves_markdown_bytes_without_activity_by_default() {
        let (root, repo, space) = fixture();
        let note = repo.create_note(space.id.clone(), "A note".into()).unwrap();
        repo.save_note(note.id, "# Exact markdown\r\n".into())
            .unwrap();
        let req = request(&space, SpaceExportMode::Full);
        let output = root.join("test.vel");
        let mut progress = Vec::new();
        let result = export(&repo, &req, &output, &AtomicBool::new(false), |item| {
            progress.push(item)
        })
        .unwrap();
        assert!(progress.iter().any(|item| item.phase == "complete"));
        assert!(result.archive_bytes > 0);
        let mut zip = archive(&output);
        let manifest = json_entry(&mut zip, "manifest.json");
        assert_eq!(manifest["format"], FORMAT);
        assert_eq!(manifest["formatVersion"], 1);
        assert!(!zip.file_names().any(|name| name.contains("activity/")));
        let note_path = json_entry(&mut zip, "records/notes.json")["items"][0]["resourcePath"]
            .as_str()
            .unwrap()
            .to_owned();
        let mut contents = Vec::new();
        zip.by_name(&note_path)
            .unwrap()
            .read_to_end(&mut contents)
            .unwrap();
        assert_eq!(contents, b"# Exact markdown\r\n");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn preflight_estimate_tracks_selected_categories_and_reports_resource_counts() {
        let (root, repo, space) = fixture();
        let note = repo
            .create_note(space.id.clone(), "Included note".into())
            .unwrap();
        let all = preflight(&repo, &request(&space, SpaceExportMode::Full)).unwrap();
        assert_eq!(all.notes, 1);
        let mut selective = request(&space, SpaceExportMode::Selective);
        selective.selection.note_ids = Some(Vec::new());
        let omitted = preflight(&repo, &selective).unwrap();
        assert!(omitted.estimated_archive_bytes < all.estimated_archive_bytes);
        assert_eq!(omitted.notes, 1);
        drop(note);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn selective_export_includes_only_space_scoped_selected_categories() {
        let (root, repo, space) = fixture();
        let connection = repo.connection().unwrap();
        connection.execute("INSERT INTO tasks(id,space_id,title,description,status,priority,created_at,updated_at) VALUES('space-task',?1,'Private task','','pending','none',1,1)",params![space.id]).unwrap();
        connection.execute("INSERT INTO tasks(id,space_id,title,description,status,priority,created_at,updated_at) VALUES('global-task',NULL,'Global task','','pending','none',1,1)",[]).unwrap();
        let mut req = request(&space, SpaceExportMode::Selective);
        req.selection.include_tasks = true;
        let output = root.join("selected.vel");
        export(&repo, &req, &output, &AtomicBool::new(false), |_| {}).unwrap();
        let tasks = json_entry(&mut archive(&output), "records/tasks.json");
        assert_eq!(tasks["items"].as_array().unwrap().len(), 1);
        assert_eq!(tasks["items"][0]["id"], "space-task");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_referenced_documents_are_explicit_and_never_serialize_absolute_paths() {
        let (root, repo, space) = fixture();
        let id = Uuid::new_v4().to_string();
        let missing = root.join("outside-private-path.pdf");
        let connection = repo.connection().unwrap();
        connection.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','Unavailable',?2,'{}','referenced',1,1)",params![id,missing.to_string_lossy()]).unwrap();
        connection
            .execute(
                "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)",
                params![space.id, id],
            )
            .unwrap();
        let req = request(&space, SpaceExportMode::Full);
        let output = root.join("missing.vel");
        export(&repo, &req, &output, &AtomicBool::new(false), |_| {}).unwrap();
        let docs = json_entry(&mut archive(&output), "records/documents.json");
        assert_eq!(docs["items"][0]["availability"], "external-unresolved");
        assert!(docs["items"][0].get("externalPath").is_none());
        assert!(
            !fs::read(&output)
                .unwrap()
                .windows(missing.to_string_lossy().len())
                .any(|bytes| bytes == missing.to_string_lossy().as_bytes())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn binary_payloads_are_streamed_and_content_deduplicated() {
        let (root, repo, space) = fixture();
        let bytes = vec![0x5a; 20 * 1024 * 1024];
        let a = root.join("documents/a.pdf");
        let b = root.join("documents/b.pdf");
        fs::write(&a, &bytes).unwrap();
        fs::write(&b, &bytes).unwrap();
        let digest = hash(&bytes);
        let connection = repo.connection().unwrap();
        for (id, file) in [("doc-a", "a.pdf"), ("doc-b", "b.pdf")] {
            connection.execute("INSERT INTO documents(id,kind,title,relative_path,metadata_json,storage_mode,content_hash,created_at,updated_at) VALUES(?1,'document',?1,?2,?3,'managed',?4,1,1)",params![id,file,json!({"originalFilename":file,"fileType":"pdf","size":bytes.len()}).to_string(),digest]).unwrap();
            connection
                .execute(
                    "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)",
                    params![space.id, id],
                )
                .unwrap();
        }
        drop(connection);
        let req = request(&space, SpaceExportMode::Full);
        let output = root.join("large.vel");
        export(&repo, &req, &output, &AtomicBool::new(false), |_| {}).unwrap();
        let mut zip = archive(&output);
        let docs = json_entry(&mut zip, "records/documents.json");
        assert_eq!(
            docs["items"][0]["resourcePath"],
            docs["items"][1]["resourcePath"]
        );
        assert_eq!(
            zip.file_names()
                .filter(|name| name.starts_with("resources/documents/sha256/"))
                .count(),
            1
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cancellation_and_destination_conflicts_leave_no_partial_archive() {
        let (root, repo, space) = fixture();
        let req = request(&space, SpaceExportMode::Full);
        let cancelled_output = root.join("cancelled.vel");
        let cancel = AtomicBool::new(true);
        assert!(
            export(&repo, &req, &cancelled_output, &cancel, |_| {})
                .unwrap_err()
                .contains("cancelled")
        );
        assert!(!cancelled_output.exists());
        let existing = root.join("existing.vel");
        fs::write(&existing, b"keep").unwrap();
        assert!(export(&repo, &req, &existing, &AtomicBool::new(false), |_| {}).is_err());
        assert_eq!(fs::read(existing).unwrap(), b"keep");
        assert!(!fs::read_dir(&root).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".partial")
        }));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn portable_reference_uses_only_a_user_selected_root_relative_locator() {
        let (root, repo, space) = fixture();
        let ref_root = root.join("shared");
        fs::create_dir_all(ref_root.join("papers")).unwrap();
        let source = ref_root.join("papers/original.pdf");
        fs::write(&source, b"pdf source").unwrap();
        let id = Uuid::new_v4().to_string();
        let connection = repo.connection().unwrap();
        connection.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','Paper',?2,'{}','referenced',1,1)",params![id,source.to_string_lossy()]).unwrap();
        connection
            .execute(
                "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)",
                params![space.id, id],
            )
            .unwrap();
        drop(connection);
        let mut req = request(&space, SpaceExportMode::Full);
        req.referenced_documents.insert(
            id.clone(),
            ReferencedDocumentPolicy::PortableReference {
                root_path: ref_root.to_string_lossy().into_owned(),
            },
        );
        let output = root.join("portable.vel");
        export(&repo, &req, &output, &AtomicBool::new(false), |_| {}).unwrap();
        let doc = json_entry(&mut archive(&output), "records/documents.json");
        assert_eq!(doc["items"][0]["availability"], "external-reference");
        assert_eq!(
            doc["items"][0]["reference"]["relativePath"],
            "papers/original.pdf"
        );
        assert!(
            !fs::read(&output)
                .unwrap()
                .windows(source.to_string_lossy().len())
                .any(|bytes| bytes == source.to_string_lossy().as_bytes())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn widget_declarations_resolve_references_and_unknown_widgets_lose_configuration() {
        let mut dashboard = json!({"schemaVersion":1,"widgets":[
            {"instanceId":"goal-widget","type":"studyGoalProgress","position":{"x":0,"y":0,"width":4,"height":2},"configuration":{"goalId":"selected-goal","spaceId":"space-a"}},
            {"instanceId":"unknown","type":"community-unknown","position":{"x":4,"y":0,"width":4,"height":2},"configuration":{"path":"/Users/private/file"}}
        ]});
        let declarations = vec![WidgetReferenceDeclaration {
            widget_type: "studyGoalProgress".into(),
            widget_version: 1,
            reference_contract_version: 1,
            references: vec![WidgetReference {
                pointer: "/goalId".into(),
                target: "goal".into(),
                required: false,
                on_missing: "unresolved".into(),
            }],
        }];
        let ids = HashMap::from([("goal".into(), HashSet::from(["selected-goal".into()]))]);
        apply_dashboard_references(&mut dashboard, &declarations, &ids).unwrap();
        assert_eq!(
            dashboard["widgets"][0]["configuration"]["goalId"],
            "selected-goal"
        );
        assert!(dashboard["widgets"][1]["configuration"].is_null());
        assert_eq!(
            dashboard["widgets"][1]["configurationOmitted"],
            "unknown-widget-contract"
        );
    }
}
