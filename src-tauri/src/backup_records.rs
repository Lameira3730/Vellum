//! Versioned portable records extracted from a staged SQLite snapshot.
use crate::space_export::{WidgetReferenceDeclaration, apply_dashboard_references};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

/// Record envelopes keyed by their backup-format paths.
pub type BackupRecords = BTreeMap<String, Value>;

fn rows(db: &Connection, sql: &str) -> Result<Vec<Value>, String> {
    let mut statement = db.prepare(sql).map_err(|e| e.to_string())?;
    let result = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    result
        .map(|row| {
            serde_json::from_str(&row.map_err(|e| e.to_string())?)
                .map_err(|e| format!("Invalid portable record: {e}"))
        })
        .collect()
}

fn inventory_file(
    inventory: Option<(&Path, &[crate::managed_snapshot::ManagedFile])>,
    relative: &str,
) -> Result<Vec<u8>, String> {
    use sha2::{Digest, Sha256};
    let (root, entries) = inventory.ok_or("Staged inventory is required.")?;
    let mut matching = entries.iter().filter(|e| e.path == relative);
    let entry = matching
        .next()
        .ok_or("Referenced staged file is missing.")?;
    if matching.next().is_some() || entry.size > 20 * 1024 * 1024 {
        return Err("Invalid staged inventory entry.".into());
    }
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let path = root.join(relative);
    let meta = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file()
        || meta.len() != entry.size
        || !path
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(&root)
    {
        return Err("Invalid staged file.".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() as u64 != entry.size || format!("{:x}", Sha256::digest(&bytes)) != entry.sha256 {
        return Err("Staged file digest mismatch.".into());
    }
    Ok(bytes)
}
pub(crate) fn validate_theme(
    id: &str,
    inventory: Option<(&Path, &[crate::managed_snapshot::ManagedFile])>,
) -> Result<(), String> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("Invalid theme ID.".into());
    }
    let base = format!("themes/{id}/");
    let manifest: crate::themes::ThemeManifest =
        serde_json::from_slice(&inventory_file(inventory, &format!("{base}manifest.json"))?)
            .map_err(|e| e.to_string())?;
    crate::themes::validate_manifest(&manifest)?;
    if manifest.id != id {
        return Err("Theme ID does not match manifest.".into());
    }
    let css = inventory_file(inventory, &format!("{base}{}", manifest.stylesheet))?;
    crate::themes::validate_css(
        std::str::from_utf8(&css).map_err(|e| e.to_string())?,
        &manifest.assets,
    )?;
    if let Some(preview) = &manifest.preview {
        let bytes = inventory_file(inventory, &format!("{base}{preview}"))?;
        if bytes.len() > 5 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("Invalid theme preview.".into());
        }
    }
    for asset in &manifest.assets {
        let bytes = inventory_file(inventory, &format!("{base}{asset}"))?;
        crate::themes::validate_asset(asset, &bytes)?;
    }
    Ok(())
}

pub(crate) fn validate_view_settings(
    value: &Value,
    calendar: bool,
    spaces: &HashSet<String>,
) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or("View preferences must be an object.")?;
    if obj.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("Unsupported view preference version.".into());
    }
    let check_enum = |key: &str, allowed: &[&str]| -> Result<(), String> {
        if obj
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|v| allowed.contains(&v))
        {
            Ok(())
        } else {
            Err(format!("Invalid preference {key}."))
        }
    };
    let check_bool = |key: &str| -> Result<(), String> {
        if obj.get(key).is_some_and(Value::is_boolean) {
            Ok(())
        } else {
            Err(format!("Invalid preference {key}."))
        }
    };
    check_enum("density", &["compact", "comfortable"])?;
    if calendar {
        let fields = [
            "version",
            "defaultView",
            "density",
            "showWeekends",
            "showWeekNumbers",
            "startHour",
            "endHour",
            "timeFormat",
            "showEvents",
            "showTaskDeadlines",
            "showScheduledTasks",
            "spaceFilter",
        ];
        if obj.len() != fields.len() || fields.iter().any(|key| !obj.contains_key(*key)) {
            return Err("Invalid calendar preference fields.".into());
        }
        check_enum("defaultView", &["month", "week", "day"])?;
        check_enum("timeFormat", &["system", "12-hour", "24-hour"])?;
        for key in [
            "showWeekends",
            "showWeekNumbers",
            "showEvents",
            "showTaskDeadlines",
            "showScheduledTasks",
        ] {
            check_bool(key)?;
        }
        if !obj
            .get("startHour")
            .and_then(Value::as_u64)
            .is_some_and(|v| v <= 23)
            || !obj
                .get("endHour")
                .and_then(Value::as_u64)
                .is_some_and(|v| (1..=24).contains(&v))
        {
            return Err("Invalid calendar hours.".into());
        }
        let filter = obj
            .get("spaceFilter")
            .and_then(Value::as_str)
            .ok_or("Invalid calendar Space filter.")?;
        if filter != "all" && filter != "none" && !spaces.contains(filter) {
            return Err("Calendar filter references an unsupported or missing Space.".into());
        }
    } else {
        let fields = [
            "version",
            "groupBy",
            "sortBy",
            "sortDirection",
            "density",
            "visible",
            "showCompleted",
        ];
        if obj.len() != fields.len() || fields.iter().any(|key| !obj.contains_key(*key)) {
            return Err("Invalid task preference fields.".into());
        }
        check_enum(
            "groupBy",
            &["none", "dueDate", "space", "priority", "status"],
        )?;
        check_enum("sortBy", &["dueDate", "priority", "title", "createdAt"])?;
        check_enum("sortDirection", &["ascending", "descending"])?;
        check_bool("showCompleted")?;
        let visible = obj
            .get("visible")
            .and_then(Value::as_object)
            .ok_or("Invalid task visibility.")?;
        if visible.len() != 4
            || ["dueDate", "priority", "space", "description"]
                .iter()
                .any(|key| !visible.get(*key).is_some_and(Value::is_boolean))
        {
            return Err("Invalid task visibility.".into());
        }
    }
    Ok(())
}

fn reference_presence(value: &Value, parts: &[String]) -> Option<bool> {
    if parts.is_empty() {
        if value.is_null() {
            return None;
        }
        return Some(value.is_string());
    }
    if parts[0] == "*" {
        let values = value.as_array()?;
        let mut found = false;
        for item in values {
            match reference_presence(item, &parts[1..]) {
                Some(false) => return Some(false),
                Some(true) => found = true,
                None => {}
            }
        }
        return found.then_some(true);
    }
    reference_presence(value.get(&parts[0])?, &parts[1..])
}

/// Built-in declarations mirror the dashboard model's current portable
/// reference contract. Caller declarations extend this for registered custom
/// widgets and override matching built-ins.
pub(crate) fn backup_widget_declarations(
    supplied: &[WidgetReferenceDeclaration],
) -> Vec<WidgetReferenceDeclaration> {
    let builtins = [
        "continueWorking",
        "upcomingTasks",
        "agenda",
        "recentNotes",
        "recentDocuments",
        "favorites",
        "spaces",
        "quickActions",
        "studyTime",
        "studyStreak",
        "studyGoalProgress",
        "studyActivityChart",
        "activityHeatmap",
        "recentStudySessions",
    ];
    let mut result = Vec::new();
    for widget_type in builtins {
        if supplied
            .iter()
            .any(|item| item.widget_type == widget_type && item.widget_version == 1)
        {
            continue;
        }
        let mut references = vec![crate::space_export::WidgetReference {
            pointer: "/spaceId".into(),
            target: "space".into(),
            required: false,
            on_missing: "unresolved".into(),
        }];
        if widget_type == "studyGoalProgress" {
            references.push(crate::space_export::WidgetReference {
                pointer: "/goalId".into(),
                target: "goal".into(),
                required: false,
                on_missing: "unresolved".into(),
            });
        }
        result.push(WidgetReferenceDeclaration {
            widget_type: widget_type.into(),
            widget_version: 1,
            reference_contract_version: 1,
            references,
        });
    }
    result.extend_from_slice(supplied);
    result
}

/// Read records from a SQLite snapshot. Filesystem paths and opaque source metadata
/// are intentionally excluded; external documents remain unresolved references.
pub fn serialize_records(snapshot_database: &Path) -> Result<BackupRecords, String> {
    serialize_records_with_declarations(snapshot_database, &[])
}

pub fn serialize_records_with_declarations(
    snapshot_database: &Path,
    declarations: &[WidgetReferenceDeclaration],
) -> Result<BackupRecords, String> {
    serialize_records_with_inventory(snapshot_database, declarations, None)
}

pub fn serialize_records_with_inventory(
    snapshot_database: &Path,
    declarations: &[WidgetReferenceDeclaration],
    inventory: Option<(&Path, &[crate::managed_snapshot::ManagedFile])>,
) -> Result<BackupRecords, String> {
    serialize_records_with_selected_references(
        snapshot_database,
        declarations,
        inventory,
        &HashMap::new(),
    )
}

/// Explicitly selected, package-local locators for referenced documents.
#[derive(Clone, Debug)]
pub struct PortableReferenceSelection {
    pub root_id: String,
    pub relative_path: String,
}

pub fn serialize_records_with_selected_references(
    snapshot_database: &Path,
    declarations: &[WidgetReferenceDeclaration],
    inventory: Option<(&Path, &[crate::managed_snapshot::ManagedFile])>,
    references: &HashMap<String, PortableReferenceSelection>,
) -> Result<BackupRecords, String> {
    serialize_records_with_selected_references_and_diagnostics(
        snapshot_database,
        declarations,
        inventory,
        references,
    )
    .map(|(records, _)| records)
}

/// Serialize records and return non-fatal diagnostics for the backup manifest.
/// Orphaned scoped preferences are excluded, but remain visible to the user in
/// the manifest's omissions list. The staged database is never modified.
pub(crate) fn serialize_records_with_selected_references_and_diagnostics(
    snapshot_database: &Path,
    declarations: &[WidgetReferenceDeclaration],
    inventory: Option<(&Path, &[crate::managed_snapshot::ManagedFile])>,
    references: &HashMap<String, PortableReferenceSelection>,
) -> Result<(BackupRecords, Vec<Value>), String> {
    let declarations = backup_widget_declarations(declarations);
    let mut diagnostics = Vec::new();
    let db = Connection::open_with_flags(snapshot_database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let integrity: String = db
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if integrity != "ok" {
        return Err("Snapshot database failed integrity validation.".into());
    }
    let mut foreign_keys = db
        .prepare("PRAGMA foreign_key_check")
        .map_err(|e| e.to_string())?;
    if foreign_keys
        .query([])
        .map_err(|e| e.to_string())?
        .next()
        .map_err(|e| e.to_string())?
        .is_some()
    {
        return Err("Snapshot database has invalid relationships.".into());
    }
    let invalid_workspace_scope: i64 = db.query_row("SELECT count(*) FROM study_sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.space_id IS NOT NULL AND w.space_id != s.space_id", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if invalid_workspace_scope != 0 {
        return Err("Study session workspace belongs to a different Space.".into());
    }
    let invalid_collection_scope: i64 = db.query_row("SELECT count(*) FROM space_documents sd JOIN space_collections c ON c.id=sd.collection_id WHERE sd.space_id != c.space_id", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if invalid_collection_scope != 0 {
        return Err("Document collection belongs to a different Space.".into());
    }
    let specs = [
        (
            "records/spaces.json",
            "SELECT json_object('id',id,'name',name,'archived',json(CASE archived WHEN 1 THEN 'true' ELSE 'false' END),'metadata',json(metadata_json),'createdAt',created_at,'updatedAt',updated_at) FROM spaces ORDER BY id",
        ),
        (
            "records/collections.json",
            "SELECT json_object('id',id,'spaceId',space_id,'name',name,'parentId',parent_id,'createdAt',created_at,'updatedAt',updated_at) FROM space_collections ORDER BY id",
        ),
        (
            "records/notes.json",
            "SELECT json_object('id',id,'title',title,'resourcePath','resources/notes/'||id||'.md','createdAt',created_at,'updatedAt',updated_at) FROM documents WHERE kind='note' ORDER BY id",
        ),
        (
            "records/documents.json",
            "SELECT json_object('id',id,'title',title,'storageMode',storage_mode,'sha256',content_hash,'availability',CASE storage_mode WHEN 'referenced' THEN 'unresolved' ELSE 'managed' END,'createdAt',created_at,'updatedAt',updated_at) FROM documents WHERE kind='document' ORDER BY id",
        ),
        (
            "records/space-documents.json",
            "SELECT json_object('spaceId',space_id,'documentId',document_id,'collectionId',collection_id,'createdAt',created_at) FROM space_documents ORDER BY space_id,document_id",
        ),
        (
            "records/tasks.json",
            "SELECT json_object('id',id,'spaceId',space_id,'title',title,'description',description,'status',status,'priority',priority,'dueDate',due_date,'scheduledStart',scheduled_start,'scheduledEnd',scheduled_end,'createdAt',created_at,'updatedAt',updated_at,'completedAt',completed_at) FROM tasks ORDER BY id",
        ),
        (
            "records/calendar-events.json",
            "SELECT json_object('id',id,'spaceId',space_id,'title',title,'description',description,'startAt',start_at,'endAt',end_at,'allDay',json(CASE all_day WHEN 1 THEN 'true' ELSE 'false' END),'recurrence',json(COALESCE(recurrence_json,'null')),'createdAt',created_at,'updatedAt',updated_at) FROM calendar_events ORDER BY id",
        ),
        (
            "records/reminders.json",
            "SELECT json_object('id',id,'itemKind',item_kind,'itemId',item_id,'triggerAt',trigger_at,'offsetSeconds',offset_seconds,'deliveryState',delivery_state,'createdAt',created_at,'updatedAt',updated_at) FROM reminders ORDER BY item_kind,item_id,trigger_at",
        ),
        ("records/tags.json", "SELECT json_object('id',id,'name',name,'color',color,'createdAt',created_at,'updatedAt',updated_at) FROM tags ORDER BY id"),
        ("records/resource-tags.json", "SELECT json_object('resourceKind',resource_kind,'resourceId',resource_id,'tagId',tag_id,'createdAt',created_at) FROM resource_tags ORDER BY resource_kind,resource_id,tag_id"),
        ("records/favorites.json", "SELECT json_object('resourceKind',resource_kind,'resourceId',resource_id,'createdAt',created_at) FROM favorites ORDER BY resource_kind,resource_id"),
        ("records/note-templates.json", "SELECT json_object('id',id,'spaceId',space_id,'title',title,'content',content,'favorite',json(CASE favorite WHEN 1 THEN 'true' ELSE 'false' END),'useCount',use_count,'lastUsedAt',last_used_at,'createdAt',created_at,'updatedAt',updated_at) FROM note_templates ORDER BY id"),
        (
            "records/study-goals.json",
            "SELECT json_object('id',id,'spaceId',space_id,'name',name,'period',period,'targetDuration',target_duration,'enabled',json(CASE enabled WHEN 1 THEN 'true' ELSE 'false' END),'createdAt',created_at,'updatedAt',updated_at) FROM study_goals ORDER BY id",
        ),
        (
            "records/activity/sessions.json",
            "SELECT json_object('id',id,'spaceId',space_id,'spaceNameSnapshot',space_name_snapshot,'workspaceId',workspace_id,'startedAt',started_at,'endedAt',ended_at,'activeDuration',active_duration,'pausedDuration',paused_duration,'source',source,'metadata',json(metadata_json),'legacySource',legacy_source,'createdAt',created_at,'updatedAt',updated_at) FROM study_sessions ORDER BY id",
        ),
        (
            "records/activity/segments.json",
            "SELECT json_object('id',id,'sessionId',session_id,'startedAt',started_at,'endedAt',ended_at,'lastCheckpointAt',last_checkpoint_at) FROM study_session_segments ORDER BY id",
        ),
    ];
    let mut out = BTreeMap::new();
    for (path, sql) in specs {
        out.insert(
            path.to_owned(),
            json!({"schemaVersion":1,"items":rows(&db, sql)?}),
        );
    }
    for path in ["records/spaces.json", "records/activity/sessions.json"] {
        for item in out[path]["items"].as_array().ok_or("Invalid record list")? {
            crate::space_import::validate_private_fields(item)?;
        }
    }
    // Imported notes may have no local file. Preserve their explicit state
    // instead of inventing a resource path for content that is not present.
    let mut statement = db
        .prepare("SELECT id,relative_path,metadata_json FROM documents WHERE kind='note'")
        .map_err(|e| e.to_string())?;
    let notes = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut note_states = HashMap::new();
    for note in notes {
        let (id, path, raw) = note.map_err(|e| e.to_string())?;
        let metadata: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid note metadata: {e}"))?;
        let recorded = metadata.get("availability").and_then(Value::as_str);
        if let Some(value) = recorded
            && !["included", "included-omitted", "source-missing"].contains(&value) {
                return Err("Unsupported note availability.".into());
            }
        note_states.insert(
            id,
            if path.is_none() {
                recorded
                    .filter(|v| *v != "included")
                    .unwrap_or("source-missing")
                    .to_owned()
            } else {
                "included".to_owned()
            },
        );
    }
    let notes = out
        .get_mut("records/notes.json")
        .and_then(|v| v["items"].as_array_mut())
        .ok_or("Note records unavailable.")?;
    for note in notes {
        let id = note["id"].as_str().ok_or("Invalid note ID")?;
        let state = note_states.get(id).ok_or("Note state missing")?;
        if state != "included" {
            note.as_object_mut()
                .ok_or("Invalid note record")?
                .remove("resourcePath");
        }
        note["availability"] = json!(state);
    }
    // Only documented document metadata is portable; source paths and reference
    // roots require a separate explicit selection and are not copied here.
    let mut statement = db
        .prepare("SELECT id,metadata_json FROM documents WHERE kind='document'")
        .map_err(|e| e.to_string())?;
    let metadata_rows = statement
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut metadata_by_id = HashMap::new();
    for row in metadata_rows {
        let (id, raw) = row.map_err(|e| e.to_string())?;
        let value: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid document metadata: {e}"))?;
        let object = value
            .as_object()
            .ok_or("Document metadata must be an object.")?;
        let mut portable = serde_json::Map::new();
        for key in [
            "originalFilename",
            "fileType",
            "mediaType",
            "size",
            "importResolution",
        ] {
            if let Some(value) = object.get(key) {
                match key {
                    "originalFilename" => {
                        let name = value.as_str().ok_or("Invalid document filename.")?;
                        if name.is_empty()
                            || name.contains('/')
                            || name.contains('\\')
                            || name.contains(':')
                            || name == "."
                            || name == ".."
                        {
                            return Err("Document filename is not portable.".into());
                        }
                    }
                    "fileType" | "mediaType" => {
                        if !value.is_null() && !value.is_string() {
                            return Err("Invalid document metadata string.".into());
                        }
                    }
                    "size" => {
                        if !value.is_null() && value.as_u64().is_none() {
                            return Err("Invalid document size.".into());
                        }
                    }
                    "importResolution" => {
                        if ![
                            "replacement",
                            "recovered",
                            "unresolved",
                            "embedded",
                            "portable-reference-resolved",
                        ]
                        .contains(&value.as_str().unwrap_or(""))
                        {
                            return Err("Unsupported document resolution.".into());
                        }
                    }
                    _ => unreachable!(),
                }
                portable.insert(key.into(), value.clone());
            }
        }
        metadata_by_id.insert(id, portable);
    }
    let documents = out
        .get_mut("records/documents.json")
        .and_then(|v| v["items"].as_array_mut())
        .ok_or("Document records unavailable.")?;
    for document in documents {
        let id = document["id"]
            .as_str()
            .ok_or("Invalid document ID.")?
            .to_owned();
        document["annotations"] = json!(crate::persistence::portable_pdf_annotations(&db, &id)?);
        if let Some(fields) = metadata_by_id.remove(&id) {
            for (key, value) in fields {
                document[key] = value;
            }
        }
    }
    let documents = out
        .get_mut("records/documents.json")
        .and_then(|v| v["items"].as_array_mut())
        .ok_or("Document records unavailable.")?;
    for (id, selected) in references {
        if uuid::Uuid::parse_str(id).is_err()
            || selected.root_id.is_empty()
            || selected.root_id.len() > 128
            || !selected
                .root_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || !crate::space_import::valid_path(&selected.relative_path)
        {
            return Err("Invalid portable reference selection.".into());
        }
        let document = documents
            .iter_mut()
            .find(|doc| doc["id"].as_str() == Some(id.as_str()))
            .ok_or("Selected referenced document was not found.")?;
        if document["storageMode"] != "referenced" {
            return Err("Portable reference selection requires a referenced document.".into());
        }
        document["reference"] =
            json!({"rootId":selected.root_id,"relativePath":selected.relative_path});
        document["availability"] = json!("external-reference");
    }
    let mut workspaces = Vec::new();
    let mut stmt = db.prepare("SELECT id,space_id,name,version,state_json,created_at,updated_at,last_opened_at FROM workspaces ORDER BY id").map_err(|e| e.to_string())?;
    let items = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, i64>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for item in items {
        let (id, space, name, version, raw, created, updated, opened) =
            item.map_err(|e| e.to_string())?;
        let layout: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid workspace layout: {e}"))?;
        let mut ids = db.prepare("SELECT d.id,d.kind FROM documents d JOIN space_documents sd ON d.id=sd.document_id WHERE sd.space_id=?1").map_err(|e| e.to_string())?;
        let resources = ids
            .query_map([&space], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut notes = HashSet::new();
        let mut documents = HashSet::new();
        for resource in resources {
            let (id, kind) = resource.map_err(|e| e.to_string())?;
            if kind == "note" {
                notes.insert(id);
            } else if kind == "document" {
                documents.insert(id);
            }
        }
        crate::space_import::validate_workspace_references(&layout, &notes, &documents)?;
        workspaces.push(json!({"id":id,"spaceId":space,"name":name,"layoutVersion":version,"layout":layout,"createdAt":created,"updatedAt":updated,"lastOpenedAt":opened}));
    }
    let mut dashboards = Vec::new();
    let mut stmt = db.prepare("SELECT key,value FROM app_preferences WHERE key='dashboard.global' OR key LIKE 'dashboard.space.%' ORDER BY key").map_err(|e| e.to_string())?;
    let entries = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for item in entries {
        let (key, raw) = item.map_err(|e| e.to_string())?;
        let space = key.strip_prefix("dashboard.space.");
        let dashboard_label = match space {
            Some(id) => format!("Space dashboard {id}"),
            None => "Global dashboard".to_owned(),
        };
        let mut refs: HashMap<String, HashSet<String>> = HashMap::new();
        let global_queries = [
            ("space", "SELECT id FROM spaces"),
            ("note", "SELECT id FROM documents WHERE kind='note'"),
            ("document", "SELECT id FROM documents WHERE kind='document'"),
            ("task", "SELECT id FROM tasks"),
            ("event", "SELECT id FROM calendar_events"),
            ("goal", "SELECT id FROM study_goals"),
        ];
        let scoped_queries = [
            ("space", "SELECT id FROM spaces WHERE id=?1"),
            (
                "note",
                "SELECT d.id FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE d.kind='note' AND sd.space_id=?1",
            ),
            (
                "document",
                "SELECT d.id FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE d.kind='document' AND sd.space_id=?1",
            ),
            ("task", "SELECT id FROM tasks WHERE space_id=?1"),
            ("event", "SELECT id FROM calendar_events WHERE space_id=?1"),
            ("goal", "SELECT id FROM study_goals WHERE space_id=?1"),
        ];
        for (namespace, sql) in if space.is_some() {
            scoped_queries
        } else {
            global_queries
        } {
            let mut query = db.prepare(sql).map_err(|e| e.to_string())?;
            let values = if let Some(id) = space {
                query
                    .query_map([id], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?
                    .collect::<Result<HashSet<_>, _>>()
            } else {
                query
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?
                    .collect::<Result<HashSet<_>, _>>()
            }
            .map_err(|e| e.to_string())?;
            refs.insert(namespace.into(), values);
        }
        if let Some(id) = space
            && !refs["space"].contains(id) {
                return Err(format!("{dashboard_label} references a missing Space."));
            }
        let mut layout: Value =
            serde_json::from_str(&raw).map_err(|e| format!("{dashboard_label} is invalid: {e}"))?;
        for widget in layout
            .get("widgets")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("{dashboard_label} has no widget list."))?
        {
            if let Some(declaration) = declarations.iter().find(|d| {
                d.widget_type == widget.get("type").and_then(Value::as_str).unwrap_or("")
                    && d.widget_version == 1
            }) {
                for reference in &declaration.references {
                    let parts: Vec<String> = reference
                        .pointer
                        .trim_start_matches('/')
                        .split('/')
                        .map(|v| v.replace("~1", "/").replace("~0", "~"))
                        .collect();
                    let presence = widget
                        .get("configuration")
                        .and_then(|v| reference_presence(v, &parts));
                    if presence == Some(false) || (reference.required && presence.is_none()) {
                        let instance = widget
                            .get("instanceId")
                            .or_else(|| widget.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or("unknown-instance");
                        let widget_type = widget
                            .get("type")
                            .and_then(Value::as_str)
                            .unwrap_or("unknown-type");
                        return Err(format!(
                            "{dashboard_label}, widget '{instance}' ({widget_type}), has a missing or malformed reference at '{}'.",
                            reference.pointer
                        ));
                    }
                }
            }
        }
        let original = layout.clone();
        apply_dashboard_references(&mut layout, &declarations, &refs)
            .map_err(|error| format!("{dashboard_label}: {error}"))?;
        // Full-library backups have no category selection. Missing or
        // out-of-scope targets are unresolved dependencies, not selected-out
        // content; retain their source IDs with the backup-specific reason.
        if let Some(widgets) = layout.get_mut("widgets").and_then(Value::as_array_mut) {
            for widget in widgets {
                if let Some(unresolved) = widget
                    .get_mut("unresolvedReferences")
                    .and_then(Value::as_array_mut)
                {
                    for reference in unresolved {
                        if reference["reason"] == "omitted-by-selection" {
                            reference["reason"] = json!("missing-or-out-of-scope");
                        }
                    }
                }
            }
        }
        let before = original["widgets"]
            .as_array()
            .map(|widgets| widgets.len())
            .unwrap_or(0);
        let after = layout["widgets"]
            .as_array()
            .map(|widgets| widgets.len())
            .unwrap_or(0);
        if after != before {
            let omitted = original["widgets"].as_array().and_then(|original_widgets| {
                let retained = layout["widgets"].as_array()?;
                original_widgets.iter().find(|widget| {
                    let id = widget.get("instanceId").or_else(|| widget.get("id"));
                    !retained
                        .iter()
                        .any(|kept| kept.get("instanceId").or_else(|| kept.get("id")) == id)
                })
            });
            let instance = omitted
                .and_then(|widget| widget.get("instanceId").or_else(|| widget.get("id")))
                .and_then(Value::as_str)
                .unwrap_or("unknown-instance");
            let widget_type = omitted
                .and_then(|widget| widget.get("type"))
                .and_then(Value::as_str)
                .unwrap_or("unknown-type");
            return Err(format!(
                "{dashboard_label}, widget '{instance}' ({widget_type}), has a required reference that cannot be resolved without omitting the widget."
            ));
        }
        dashboards.push(json!({"spaceId":space,"layout":layout}));
    }
    out.insert(
        "records/workspaces.json".into(),
        json!({"schemaVersion":1,"items":workspaces}),
    );
    out.insert(
        "records/dashboards.json".into(),
        json!({"schemaVersion":1,"items":dashboards}),
    );
    let active: Option<String> = db.query_row("SELECT s.id FROM app_preferences p JOIN spaces s ON s.id=p.value WHERE p.key='active_space_id' AND s.archived=0", [], |r| r.get(0)).ok();
    let mut values = json!({"activeSpaceId":active});
    // A restored sidebar value is kept generation-scoped in SQLite until the
    // shell is migrated away from WebView localStorage.
    let sidebar: Option<String> = db
        .query_row(
            "SELECT value FROM app_preferences WHERE key='sidebar.global'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(raw) = sidebar {
        let value: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid sidebar preferences: {e}"))?;
        if !value["open"].is_boolean()
            || !value["width"]
                .as_f64()
                .is_some_and(|width| (176.0..=320.0).contains(&width))
        {
            return Err("Invalid sidebar preferences.".into());
        }
        values["sidebar"] = value;
    }
    let space_folders: Option<String> = db.query_row("SELECT value FROM app_preferences WHERE key='sidebar.space-folders'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if let Some(raw) = space_folders {
        let value: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid Space folder preferences: {e}"))?;
        crate::persistence::validate_space_folder_preferences(&value)?;
        values["spaceFolders"] = value;
    }
    let appearance: Option<String> = db
        .query_row(
            "SELECT value FROM app_preferences WHERE key='appearance.global'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(raw) = appearance {
        let source: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid appearance preferences: {e}"))?;
        let object = source
            .as_object()
            .ok_or("Appearance preferences must be an object.")?;
        let theme_id = object
            .get("activeThemeId")
            .and_then(Value::as_str)
            .ok_or("Missing theme ID.")?;
        if theme_id != "vellum-default" {
            validate_theme(theme_id, inventory)?;
        }
        let mode = object
            .get("theme")
            .and_then(Value::as_str)
            .filter(|v| ["light", "dark", "system"].contains(v))
            .ok_or("Invalid appearance theme.")?;
        let material = object
            .get("material")
            .and_then(Value::as_str)
            .filter(|v| ["solid", "translucent"].contains(v))
            .ok_or("Invalid material.")?;
        let opacity = object
            .get("opacity")
            .and_then(Value::as_f64)
            .filter(|v| (0.0..=1.0).contains(v))
            .ok_or("Invalid opacity.")?;
        let blur = object
            .get("blurLevel")
            .and_then(Value::as_f64)
            .filter(|v| (0.0..=20.0).contains(v))
            .ok_or("Invalid blur.")?;
        if object.get("version").and_then(Value::as_u64) != Some(1) {
            return Err("Unsupported appearance version.".into());
        }
        let mut appearance = json!({"version":1,"activeThemeId":theme_id,"theme":mode,"material":material,"opacity":opacity,"blurLevel":blur,"wallpaperSource":"theme","customWallpaperPath":null});
        for key in ["opacityOverride", "materialOverride", "blurOverride"] {
            if let Some(value) = object.get(key) {
                if !value.is_boolean() {
                    return Err(format!("Invalid appearance setting {key}."));
                }
                appearance[key] = value.clone();
            }
        }
        values["appearance"] = appearance;
    }
    let shortcuts: Option<String> = db.query_row("SELECT value FROM app_preferences WHERE key='shortcuts.global'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if let Some(raw) = shortcuts {
        let preference: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid shortcut preferences: {e}"))?;
        crate::persistence::validate_shortcut_preferences(&preference)?;
        values["shortcutOverrides"] = preference;
    }
    let notifications: Option<String> = db.query_row("SELECT value FROM app_preferences WHERE key='notifications.global'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if let Some(raw) = notifications {
        let preference: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid notification preferences: {e}"))?;
        crate::persistence::validate_notification_preferences(&preference)?;
        values["notifications"] = preference;
    }
    let library_view: Option<String> = db.query_row("SELECT value FROM app_preferences WHERE key='view.library.global'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if let Some(raw) = library_view { let preference: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid library view preferences: {e}"))?; crate::persistence::validate_library_view_preferences(&preference)?; values["libraryView"] = preference; }
    let snippets: Option<String> = db
        .query_row(
            "SELECT value FROM app_preferences WHERE key='appearance.css-snippets'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(raw) = snippets {
        let preference: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        crate::persistence::validate_css_snippet_preferences(&preference)?;
        for item in preference["items"].as_array().ok_or("Invalid snippets")? {
            let id = item["id"].as_str().ok_or("Invalid snippet ID")?;
            crate::themes::validate_snippet_id(id)?;
            let bytes = inventory_file(inventory, &format!("snippets/{id}"))?;
            crate::themes::validate_snippet_file_bytes(id, &bytes)?;
        }
        out.insert(
            "settings/snippets.json".into(),
            json!({"schemaVersion":1,"items":preference["items"]}),
        );
    }
    let mut spaces_statement = db
        .prepare("SELECT id FROM spaces")
        .map_err(|e| e.to_string())?;
    let spaces: HashSet<String> = spaces_statement
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let mut pref_statement = db.prepare("SELECT key,value FROM app_preferences WHERE key LIKE 'view.tasks.%' OR key LIKE 'view.calendar.%' ORDER BY key").map_err(|e| e.to_string())?;
    let preferences = pref_statement
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for entry in preferences {
        let (key, raw) = entry.map_err(|e| e.to_string())?;
        let (calendar, suffix) = if let Some(s) = key.strip_prefix("view.tasks.") {
            (false, s)
        } else if let Some(s) = key.strip_prefix("view.calendar.") {
            (true, s)
        } else {
            return Err("Unsupported view preference key.".into());
        };
        let value: Value = if suffix == "global" {
            serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid view preferences for '{key}': {e}"))?
        } else if let Some(id) = suffix.strip_prefix("space.") {
            if uuid::Uuid::parse_str(id).is_err() {
                return Err(format!("View preference '{key}' has an invalid Space ID."));
            }
            if !spaces.contains(id) {
                diagnostics.push(json!({
                    "kind":"preference",
                    "preferenceKey":key,
                    "spaceId":id,
                    "reason":"orphaned-space-scope"
                }));
                continue;
            }
            serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid view preferences for '{key}': {e}"))?
        } else {
            return Err(format!("Unsupported view preference key '{key}'."));
        };
        validate_view_settings(&value, calendar, &spaces)
            .map_err(|error| format!("Invalid view preference '{key}': {error}"))?;
        if suffix == "global" {
            values[if calendar {
                "calendarGlobal"
            } else {
                "tasksGlobal"
            }] = value;
        } else if let Some(id) = suffix.strip_prefix("space.") {
            let field = if calendar {
                "calendarBySpace"
            } else {
                "tasksBySpace"
            };
            if values.get(field).is_none() {
                values[field] = json!({});
            }
            values[field][id] = value;
        } else {
            return Err("Unsupported view preference key.".into());
        }
    }
    let activity: Option<String> = db
        .query_row(
            "SELECT value FROM app_preferences WHERE key='activity-tracking.global'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(raw) = activity {
        let mut preference: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid activity preferences: {e}"))?;
        crate::persistence::validate_activity_tracking_preferences(&preference)?;
        let object = preference
            .as_object_mut()
            .ok_or("Invalid activity preferences")?;
        object.entry("idleDetectionEnabled").or_insert(json!(true));
        object.entry("idleThresholdMinutes").or_insert(json!(5));
        values["activityTracking"] = preference;
    }
    let mut statement = db.prepare("SELECT p.space_id,p.last_opened_workspace_id,w.space_id FROM space_workspace_preferences p LEFT JOIN workspaces w ON w.id=p.last_opened_workspace_id ORDER BY p.space_id").map_err(|e| e.to_string())?;
    let entries = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut mapping = serde_json::Map::new();
    for entry in entries {
        let (space, workspace, owner) = entry.map_err(|e| e.to_string())?;
        if owner.as_deref() != Some(space.as_str()) {
            return Err("Last workspace does not belong to its Space.".into());
        }
        mapping.insert(space, json!(workspace));
    }
    if !mapping.is_empty() {
        values["lastWorkspaceBySpace"] = Value::Object(mapping);
    }
    out.insert(
        "settings/preferences.json".into(),
        json!({"schemaVersion":2,"values":values}),
    );
    Ok((out, diagnostics))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        backup_foundation::WriterGate, library_root::LibraryRoot, persistence::Repository,
    };
    use std::io::Read;

    /// Run explicitly with `cargo test real_library_backup_round_trip -- --ignored --nocapture`.
    /// The instance lock makes this fail closed while Vellum is running; nothing under the
    /// resolved library root is opened for writing or registered as a restore destination.
    #[cfg(unix)]
    #[cfg(unix)]
    #[test]
    #[ignore = "reads the current user library; run explicitly for real-library verification"]
    fn real_library_backup_round_trip() {
        use sha2::{Digest, Sha256};
        use std::{
            fs::{self, OpenOptions},
            os::unix::fs::DirBuilderExt,
            path::PathBuf,
            sync::atomic::AtomicBool,
        };

        let digest = |bytes: &[u8]| format!("{:x}", Sha256::digest(bytes));

        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier =
            serde_json::from_str::<Value>(include_str!("../tauri.conf.json"))
                .expect("parse the repository Tauri config")["identifier"]
                .as_str()
                .expect("configured bundle identifier")
                .to_owned();
        let app = tauri::test::mock_builder()
            .build(context)
            .expect("build resolver-only Tauri test app");
        let root = crate::library_root::LibraryRoot::resolve(app.handle())
            .expect("resolve current Vellum library using its application resolver");
        assert!(
            fs::symlink_metadata(root.database())
                .is_ok_and(|metadata| metadata.file_type().is_file()),
            "resolved Vellum library has no regular SQLite database: {}",
            root.database().display()
        );

        let parent = root.path().parent().expect("resolved library parent");
        let name = root.path().file_name().expect("resolved library name");
        let mut control_name = name.to_os_string();
        control_name.push(".control");
        let lock_path = parent.join(control_name).join("instance.lock");
        let instance_lock = OpenOptions::new()
            .read(true)
            .open(&lock_path)
            .expect("existing Vellum instance lock; refusing to create or alter one");
        fs2::FileExt::try_lock_exclusive(&instance_lock)
            .expect("Vellum must be closed for an isolated consistent real-library snapshot");

        let temp =
            std::env::temp_dir().join(format!("vellum-real-backup-{}", uuid::Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&temp)
            .expect("create private isolated verification directory");
        struct OwnedTemp(PathBuf);
        impl Drop for OwnedTemp {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _owned_temp = OwnedTemp(temp.clone());

        let cancelled = AtomicBool::new(false);
        let gate = WriterGate::default();
        let source_database_before =
            fs::read(root.database()).expect("read source DB for preservation check");
        let snapshot = crate::snapshot_coordinator::create_snapshot_from_library(
            &gate,
            root.path(),
            &temp,
            &cancelled,
        )
        .expect("capture source using owned safe snapshot infrastructure");
        let plan = crate::backup_manifest::build_manifest(
            &snapshot.database,
            &snapshot.managed_files,
            &snapshot.inventory,
            &[],
            &std::collections::HashMap::new(),
            &[],
            "2026-12-26T00:00:00Z",
            false,
        )
        .expect("build backup from captured real-library snapshot");
        let archive = temp.join("real-library.velbackup");
        crate::backup_export::export_backup(
            &plan,
            &snapshot.managed_files,
            &archive,
            &cancelled,
            |_| {},
        )
        .expect("publish validated real-library backup into private temp directory");
        let archive_size = fs::metadata(&archive).expect("archive metadata").len();
        let archive_bytes_before =
            fs::read(&archive).expect("read generated archive for preservation check");
        let archive_digest_before = digest(&archive_bytes_before);
        let validated =
            crate::backup_inspection::load_validated_backup(&archive, &cancelled, |_| {})
                .expect("fully inspect and validate generated real-library backup");

        let isolated_root =
            crate::library_root::LibraryRoot::from_path(temp.join("restore-library"))
                .expect("isolated staged control root");
        fs::create_dir(isolated_root.path())
            .expect("create only the isolated temporary library root");
        let control = crate::library_control::LibraryControl::open(isolated_root)
            .expect("initialize control state only under private temp directory");
        let reconstruction =
            crate::backup_restore::reconstruct_staged_database(&control, &validated, &cancelled)
                .expect(
                    "reconstruct real library into isolated staging and prove portable equivalence",
                );
        let database = reconstruction
            .database()
            .connection()
            .expect("staged database connection");
        let integrity: String = database
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .expect("SQLite integrity result");
        let foreign_key_violations: i64 = database
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .expect("foreign-key check result");
        let dashboard_records = validated.records()["records/dashboards.json"]["items"]
            .as_array()
            .expect("validated dashboard records");
        let global_dashboards_expected = dashboard_records
            .iter()
            .filter(|item| item["spaceId"].is_null())
            .count();
        let space_dashboards_expected = dashboard_records.len() - global_dashboards_expected;
        let global_dashboards_actual: i64 = database
            .query_row(
                "SELECT count(*) FROM app_preferences WHERE key='dashboard.global'",
                [],
                |row| row.get(0),
            )
            .expect("global dashboard count");
        let space_dashboards_actual: i64 = database
            .query_row(
                "SELECT count(*) FROM app_preferences WHERE key LIKE 'dashboard.space.%'",
                [],
                |row| row.get(0),
            )
            .expect("Space dashboard count");
        assert_eq!(integrity, "ok");
        assert_eq!(foreign_key_violations, 0);
        assert!(reconstruction.equivalence().equivalent());

        let expected_inventory = snapshot.inventory.clone();
        let source_database_after = fs::read(root.database()).expect("source DB after snapshot");
        let archive_bytes_after = fs::read(&archive).expect("archive after reconstruction");
        let mut report = serde_json::json!({
            "archiveSizeBytes": archive_size,
            "verifiedPayloadCount": validated.payloads().len(),
            "unresolvedExternalReferences": validated.report().inspection.resource_counts.unresolved_external_references,
            "databaseIntegrity": integrity,
            "foreignKeyViolations": foreign_key_violations,
            "recordCounts": reconstruction.equivalence().counts,
            "dashboardCounts": {
                "globalExpected": global_dashboards_expected,
                "globalReconstructed": global_dashboards_actual,
                "spaceExpected": space_dashboards_expected,
                "spaceReconstructed": space_dashboards_actual,
            },
            "documentedTransformations": reconstruction.equivalence().transformations,
            "omissions": reconstruction.equivalence().omissions,
            "unexpectedDifferences": reconstruction.equivalence().differences,
        });
        assert!(reconstruction.equivalence().differences.is_empty());
        drop(database);
        reconstruction
            .cleanup()
            .expect("clean owned staged reconstruction");

        let permit = gate
            .snapshot(&cancelled)
            .expect("acquire source preservation snapshot permit");
        let inventory_after =
            crate::managed_snapshot::inventory_managed_files(root.path(), &permit, &cancelled)
                .expect("re-inventory source managed files");
        assert_eq!(
            source_database_after, source_database_before,
            "source database changed during read-only verification"
        );
        assert_eq!(
            inventory_after.len(),
            expected_inventory.len(),
            "source managed-file inventory changed"
        );
        for (before, after) in expected_inventory.iter().zip(inventory_after.iter()) {
            assert_eq!(
                (&before.path, before.size, &before.sha256),
                (&after.path, after.size, &after.sha256)
            );
        }
        assert_eq!(
            digest(&archive_bytes_after),
            archive_digest_before,
            "reconstruction must not modify the source backup"
        );
        drop(permit);
        report["sourceLibraryPreservationVerified"] = json!(true);
        report["sourceArchivePreservationVerified"] = json!(true);
        println!(
            "REAL_LIBRARY_ROUND_TRIP_REPORT={}",
            serde_json::to_string_pretty(&report).unwrap()
        );
    }
    #[test]
    fn preserves_missing_and_omitted_note_states_without_resource_paths() {
        let parent =
            std::env::temp_dir().join(format!("vellum-unresolved-notes-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let _repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        for state in ["source-missing", "included-omitted"] {
            db.execute("INSERT INTO documents(id,kind,title,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'note','Missing',?2,'managed',1,1)", rusqlite::params![uuid::Uuid::new_v4().to_string(),json!({"availability":state}).to_string()]).unwrap();
        }
        let records = serialize_records(&root.database()).unwrap();
        let items = records["records/notes.json"]["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        for state in ["source-missing", "included-omitted"] {
            assert!(items.iter().any(|item| item["availability"] == state && item.get("resourcePath").is_none()));
        }
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn preserves_space_and_session_metadata_and_unresolved_resolution() {
        let parent =
            std::env::temp_dir().join(format!("vellum-metadata-record-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        let metadata = json!({"icon":"book","color":"gray"});
        db.execute(
            "UPDATE spaces SET metadata_json=?1 WHERE id=?2",
            rusqlite::params![metadata.to_string(), space.id],
        )
        .unwrap();
        let session = uuid::Uuid::new_v4().to_string();
        db.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at,metadata_json,legacy_source) VALUES(?1,?2,'Research',10,20,10,0,'manual',10,20,?3,'legacy')",rusqlite::params![session,space.id,json!({"label":"reading"}).to_string()]).unwrap();
        let doc = uuid::Uuid::new_v4().to_string();
        db.execute("INSERT INTO documents(id,kind,title,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','Unresolved',?2,'referenced',1,1)",rusqlite::params![doc,json!({"originalFilename":"paper.pdf","fileType":"pdf","size":3,"importResolution":"unresolved"}).to_string()]).unwrap();
        let records = serialize_records(&root.database()).unwrap();
        assert_eq!(
            records["records/spaces.json"]["items"][0]["metadata"],
            metadata
        );
        assert_eq!(
            records["records/activity/sessions.json"]["items"][0]["metadata"],
            json!({"label":"reading"})
        );
        assert_eq!(
            records["records/activity/sessions.json"]["items"][0]["legacySource"],
            "legacy"
        );
        assert_eq!(
            records["records/documents.json"]["items"][0]["importResolution"],
            "unresolved"
        );
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn selected_reference_uses_only_validated_portable_locator() {
        let parent =
            std::env::temp_dir().join(format!("vellum-reference-records-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let _repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        db.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','Ref','/private/original.pdf','{}','referenced',1,1)", [&id]).unwrap();
        let mut selected = HashMap::new();
        selected.insert(
            id.clone(),
            PortableReferenceSelection {
                root_id: "selected-root".into(),
                relative_path: "papers/original.pdf".into(),
            },
        );
        let result =
            serialize_records_with_selected_references(&root.database(), &[], None, &selected)
                .unwrap();
        let document = &result["records/documents.json"]["items"][0];
        assert_eq!(
            document["reference"],
            json!({"rootId":"selected-root","relativePath":"papers/original.pdf"})
        );
        assert!(!document.to_string().contains("/private/"));
        selected.get_mut(&id).unwrap().relative_path = "../private".into();
        assert!(
            serialize_records_with_selected_references(&root.database(), &[], None, &selected)
                .is_err()
        );
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn preserves_portable_document_metadata_and_excludes_paths() {
        let parent = std::env::temp_dir().join(format!("vellum-metadata-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let _repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let metadata = json!({"originalFilename":"paper.pdf","fileType":"pdf","mediaType":"application/pdf","size":456,"importResolution":"replacement","reference":{"rootId":"private","relativePath":"secret.pdf"}});
        db.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,content_hash,created_at,updated_at) VALUES(?1,'document','Paper','/private/paper.pdf',?2,'referenced','digest',10,20)",rusqlite::params![id,metadata.to_string()]).unwrap();
        let records = serialize_records(&root.database()).unwrap();
        let item = &records["records/documents.json"]["items"][0];
        assert_eq!(item["originalFilename"], "paper.pdf");
        assert_eq!(item["fileType"], "pdf");
        assert_eq!(item["mediaType"], "application/pdf");
        assert_eq!(item["size"], 456);
        assert_eq!(item["importResolution"], "replacement");
        assert_eq!(item["storageMode"], "referenced");
        assert_eq!(item["createdAt"], 10);
        assert_eq!(item["updatedAt"], 20);
        assert!(!item.to_string().contains("/private/"));
        assert!(item.get("reference").is_none());
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn calendar_none_filter_is_portable() {
        let parent =
            std::env::temp_dir().join(format!("vellum-none-filter-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let calendar = json!({"version":1,"defaultView":"week","density":"compact","showWeekends":false,"showWeekNumbers":true,"startHour":6,"endHour":21,"timeFormat":"24-hour","showEvents":true,"showTaskDeadlines":false,"showScheduledTasks":true,"spaceFilter":"none"});
        repo.save_view_preferences("view.calendar.global".into(), calendar.to_string())
            .unwrap();
        let records = serialize_records(&root.database()).unwrap();
        assert_eq!(
            records["settings/preferences.json"]["values"]["calendarGlobal"]["spaceFilter"],
            "none"
        );
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn serializes_scoped_view_preferences_and_rejects_missing_spaces() {
        let parent =
            std::env::temp_dir().join(format!("vellum-view-backup-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let tasks = json!({"version":1,"groupBy":"priority","sortBy":"title","sortDirection":"descending","density":"compact","visible":{"dueDate":false,"priority":true,"space":false,"description":true},"showCompleted":true});
        let calendar = json!({"version":1,"defaultView":"week","density":"compact","showWeekends":false,"showWeekNumbers":true,"startHour":6,"endHour":21,"timeFormat":"24-hour","showEvents":true,"showTaskDeadlines":false,"showScheduledTasks":true,"spaceFilter":space.id});
        for (key, value) in [
            ("view.tasks.global".to_owned(), tasks.clone()),
            (format!("view.tasks.space.{}", space.id), tasks.clone()),
            ("view.calendar.global".to_owned(), calendar.clone()),
            (
                format!("view.calendar.space.{}", space.id),
                calendar.clone(),
            ),
        ] {
            repo.save_view_preferences(key, value.to_string()).unwrap();
        }
        let records = serialize_records(&root.database()).unwrap();
        let values = &records["settings/preferences.json"]["values"];
        assert_eq!(values["tasksGlobal"], tasks);
        assert_eq!(values["tasksBySpace"][&space.id], tasks);
        assert_eq!(values["calendarGlobal"], calendar);
        assert_eq!(values["calendarBySpace"][&space.id], calendar);
        let bad = uuid::Uuid::new_v4().to_string();
        let mut invalid = calendar.clone();
        invalid["spaceFilter"] = json!(bad);
        repo.save_view_preferences("view.calendar.global".into(), invalid.to_string())
            .unwrap();
        assert!(serialize_records(&root.database()).is_err());
        repo.save_view_preferences("view.calendar.global".into(), calendar.to_string())
            .unwrap();
        repo.save_view_preferences(format!("view.tasks.space.{bad}"), tasks.to_string())
            .unwrap();
        let (records, diagnostics) = serialize_records_with_selected_references_and_diagnostics(
            &root.database(),
            &[],
            None,
            &HashMap::new(),
        )
        .unwrap();
        assert!(
            records["settings/preferences.json"]["values"]["tasksBySpace"]
                .get(&bad)
                .is_none()
        );
        assert_eq!(
            diagnostics,
            vec![
                json!({"kind":"preference","preferenceKey":format!("view.tasks.space.{bad}"),"spaceId":bad,"reason":"orphaned-space-scope"})
            ]
        );
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn backup_excludes_orphaned_preferences_with_diagnostics_without_mutating_source() {
        let parent =
            std::env::temp_dir().join(format!("vellum-orphan-backup-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Valid settings".into()).unwrap();
        let tasks = json!({"version":1,"groupBy":"priority","sortBy":"title","sortDirection":"descending","density":"compact","visible":{"dueDate":true,"priority":true,"space":false,"description":true},"showCompleted":true});
        let calendar = json!({"version":1,"defaultView":"week","density":"compact","showWeekends":false,"showWeekNumbers":true,"startHour":6,"endHour":21,"timeFormat":"24-hour","showEvents":true,"showTaskDeadlines":false,"showScheduledTasks":true,"spaceFilter":"none"});
        repo.save_view_preferences("view.tasks.global".into(), tasks.to_string())
            .unwrap();
        repo.save_view_preferences("view.calendar.global".into(), calendar.to_string())
            .unwrap();
        repo.save_view_preferences(format!("view.tasks.space.{}", space.id), tasks.to_string())
            .unwrap();
        repo.save_view_preferences(
            format!("view.calendar.space.{}", space.id),
            calendar.to_string(),
        )
        .unwrap();
        let missing = uuid::Uuid::new_v4().to_string();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        for key in [
            format!("view.tasks.space.{missing}"),
            format!("view.calendar.space.{missing}"),
        ] {
            db.execute(
                "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,'intentionally malformed stale value',1)",
                [key],
            )
                .unwrap();
        }
        let before: i64 = db
            .query_row("SELECT count(*) FROM app_preferences", [], |row| row.get(0))
            .unwrap();
        drop(db);

        let built = crate::backup_manifest::build_manifest(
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
        let values = &built.records["settings/preferences.json"]["values"];
        assert_eq!(values["tasksGlobal"], tasks);
        assert_eq!(values["calendarGlobal"], calendar);
        assert_eq!(values["tasksBySpace"][&space.id], tasks);
        assert_eq!(values["calendarBySpace"][&space.id], calendar);
        assert_eq!(
            built.manifest["omissions"],
            json!([
                {"kind":"preference","preferenceKey":format!("view.calendar.space.{missing}"),"spaceId":missing,"reason":"orphaned-space-scope"},
                {"kind":"preference","preferenceKey":format!("view.tasks.space.{missing}"),"spaceId":missing,"reason":"orphaned-space-scope"}
            ])
        );
        #[cfg(unix)]
        let destination = parent.join("orphan-preferences.velbackup");
        #[cfg(unix)]
        crate::backup_export::export_backup(
            &built,
            root.path(),
            &destination,
            &std::sync::atomic::AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        #[cfg(unix)]
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&destination).unwrap()).unwrap();
        #[cfg(unix)]
        let mut manifest = String::new();
        #[cfg(unix)]
        archive
            .by_name("manifest.json")
            .unwrap()
            .read_to_string(&mut manifest)
            .unwrap();
        #[cfg(unix)]
        let manifest: Value = serde_json::from_str(&manifest).unwrap();
        #[cfg(unix)]
        assert_eq!(manifest["omissions"], built.manifest["omissions"]);
        #[cfg(unix)]
        assert_eq!(manifest["completeness"], "complete");
        let db = rusqlite::Connection::open(root.database()).unwrap();
        let after: i64 = db
            .query_row("SELECT count(*) FROM app_preferences", [], |row| row.get(0))
            .unwrap();
        assert_eq!(after, before, "backup serialization must be read-only");
        drop(db);
        drop(repo);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn portable_library_records_serialize_without_private_backup_staging() {
        use sha2::{Digest, Sha256};
        let parent = std::env::temp_dir().join(format!(
            "vellum-portable-records-{}",
            uuid::Uuid::new_v4()
        ));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repository = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repository.create_space("Portable records".into()).unwrap();
        let note = repository.create_note(space.id.clone(), "Draft".into()).unwrap();
        repository
            .save_note(note.id.clone(), "# Portable markdown\r\n".into())
            .unwrap();

        let relative_note_path: String = repository
            .connection()
            .unwrap()
            .query_row(
                "SELECT relative_path FROM documents WHERE id=?1 AND kind='note'",
                [&note.id],
                |row| row.get(0),
            )
            .unwrap();
        let note_bytes = std::fs::read(root.notes().join(&relative_note_path)).unwrap();
        let inventory = vec![crate::managed_snapshot::ManagedFile {
            path: format!("notes/{relative_note_path}"),
            size: note_bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(&note_bytes)),
        }];

        let built = crate::backup_manifest::build_manifest(
            &root.database(),
            root.path(),
            &inventory,
            &[],
            &HashMap::new(),
            &[],
            "2026-01-01T12:00:00Z",
            false,
        )
        .unwrap();
        assert_eq!(built.manifest["archiveType"], "application-backup");
        assert_eq!(built.records["records/spaces.json"]["items"][0]["id"], space.id);
        assert_eq!(built.records["records/notes.json"]["items"][0]["id"], note.id);
        assert_eq!(
            built.records["records/notes.json"]["items"][0]["availability"],
            "included"
        );
        assert_eq!(
            built.resources[&("resources/notes/".to_owned() + &note.id + ".md")],
            format!("notes/{relative_note_path}")
        );
        assert_eq!(
            built.manifest["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|entry| entry["path"] == format!("resources/notes/{}.md", note.id))
                .unwrap()["sha256"],
            format!("{:x}", Sha256::digest(&note_bytes))
        );
        drop(repository);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn complete_library_backup_round_trip_and_serialization() {
        use crate::space_export::{WidgetReference, WidgetReferenceDeclaration};
        use sha2::{Digest, Sha256};
        let parent =
            std::env::temp_dir().join(format!("vellum-complete-records-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let first = repo.create_space("First".into()).unwrap();
        let second = repo.create_space("Second".into()).unwrap();
        let note = repo.create_note(first.id.clone(), "Draft".into()).unwrap();
        let note_template = repo.create_note_template(Some(first.id.clone()), "Portable outline".into(), "# {{title}}\n{{cursor}}".into()).unwrap();
        repo.save_note(note.id.clone(), "# Staged note\r\n".into())
            .unwrap();
        let tag = repo.create_tag("Portable tag".into(), "#8198aa".into()).unwrap();
        repo.set_resource_tags(crate::tags::SetResourceTagsInput { resource_kind:"note".into(), resource_id:note.id.clone(), tag_ids:vec![tag.id.clone()] }).unwrap();
        repo.set_favorite("note".into(), note.id.clone(), true).unwrap();
        let workspace = repo
            .create_workspace(first.id.clone(), "Workspace".into())
            .unwrap();
        let workspace_two = repo
            .create_workspace(first.id.clone(), "Second workspace".into())
            .unwrap();
        repo.set_favorite("workspace".into(), workspace.id.clone(), true).unwrap();
        let (collection, pdf, external, missing_note, task, event, goal, session, segment) = (
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
        );
        let duplicate_pdf = uuid::Uuid::new_v4().to_string();
        let child_collection = uuid::Uuid::new_v4().to_string();
        let missing_document = uuid::Uuid::new_v4().to_string();
        let global_task = uuid::Uuid::new_v4().to_string();
        let global_event = uuid::Uuid::new_v4().to_string();
        let weekly_goal = uuid::Uuid::new_v4().to_string();
        let interrupted_session = uuid::Uuid::new_v4().to_string();
        let interrupted_segment = uuid::Uuid::new_v4().to_string();
        let historical_session = uuid::Uuid::new_v4().to_string();
        let deleted_space = uuid::Uuid::new_v4().to_string();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        db.execute(
            "UPDATE spaces SET metadata_json=?1 WHERE id=?2",
            rusqlite::params![
                json!({"label":"research","nested":{"rank":2}}).to_string(),
                first.id
            ],
        )
        .unwrap();
        db.execute("INSERT INTO space_collections(id,space_id,name,created_at,updated_at) VALUES(?1,?2,'Collection',1,2)",rusqlite::params![collection,first.id]).unwrap();
        db.execute("INSERT INTO space_collections(id,space_id,name,parent_id,created_at,updated_at) VALUES(?1,?2,'Child',?3,3,4)",rusqlite::params![child_collection,first.id,collection]).unwrap();
        db.execute("INSERT INTO documents(id,kind,title,relative_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','PDF','file.pdf',?2,'managed',1,2)",rusqlite::params![pdf,json!({"originalFilename":"file.pdf","fileType":"pdf","size":3}).to_string()]).unwrap();
        db.execute("INSERT INTO documents(id,kind,title,relative_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','PDF copy','file.pdf',?2,'managed',1,2)", rusqlite::params![duplicate_pdf,json!({"originalFilename":"copy.pdf","fileType":"pdf","size":3}).to_string()]).unwrap();
        db.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','External','/private/external.pdf',?2,'referenced',1,2)",rusqlite::params![external,json!({"originalFilename":"external.pdf","fileType":"pdf","size":3,"importResolution":"unresolved","reference":{"rootId":"root-1","relativePath":"papers/external.pdf"}}).to_string()]).unwrap();
        db.execute("INSERT INTO documents(id,kind,title,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'note','Missing',?2,'managed',1,2)",rusqlite::params![missing_note,json!({"availability":"source-missing"}).to_string()]).unwrap();
        db.execute("INSERT INTO documents(id,kind,title,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','Missing document',?2,'managed',3,4)",rusqlite::params![missing_document,json!({"originalFilename":"missing.pdf","fileType":"pdf","size":3}).to_string()]).unwrap();
        for (space, id) in [
            (&first.id, &pdf),
            (&second.id, &pdf),
            (&second.id, &duplicate_pdf),
            (&second.id, &external),
            (&first.id, &missing_note),
            (&first.id, &missing_document),
        ] {
            db.execute(
                "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)",
                rusqlite::params![space, id],
            )
            .unwrap();
        }
        let annotation = repo.create_pdf_annotation(crate::persistence::CreatePdfAnnotationInput { document_id: pdf.clone(), page_number: 4, kind: "highlight".into(), color: "pink".into(), selected_text: "Backup passage".into(), comment: "Keep this".into(), rects: vec![[0.2, 0.4, 0.3, 0.02]] }).unwrap();
        db.execute(
            "UPDATE space_documents SET collection_id=?1 WHERE space_id=?2 AND document_id=?3",
            rusqlite::params![collection, first.id, pdf],
        )
        .unwrap();
        let unresolved_id = uuid::Uuid::new_v4().to_string();
        let layout = json!({"version":1,"root":{"kind":"split","id":"split-1","axis":"horizontal","ratio":0.37,"first":{"kind":"pane","id":"pane-1","tabs":[{"id":"tab-1","title":"PDF","resourceKind":"pdf","resourceId":pdf,"viewState":{"pdfPage":7,"zoom":1.25,"scrollTop":120,"scrollLeft":3}},{"id":"tab-note","title":"Note","resourceKind":"note","resourceId":note.id,"viewState":{"cursor":9,"scrollTop":4}}],"activeTabId":"tab-note"},"second":{"kind":"split","id":"split-2","axis":"vertical","ratio":0.61,"first":{"kind":"pane","id":"pane-2","tabs":[{"id":"tab-2","title":"PDF","resourceKind":"pdf","resourceId":pdf,"viewState":{"pdfPage":12,"zoom":0.8,"scrollTop":300}}],"activeTabId":"tab-2"},"second":{"kind":"pane","id":"pane-3","tabs":[{"id":"tab-missing","title":"Missing","resourceKind":"document","resourceId":null,"unresolved":{"sourceId":unresolved_id,"reason":"source-missing"},"viewState":{"scrollTop":0}}],"activeTabId":"tab-missing"}}},"recentlyClosed":[{"kind":"tab","paneId":"pane-1","index":0,"tab":{"id":"closed-tab","title":"PDF","resourceKind":"pdf","resourceId":pdf,"viewState":{"pdfPage":3,"zoom":1.1,"scrollTop":12}}},{"kind":"pane","pane":{"kind":"pane","id":"closed-pane","tabs":[{"id":"closed-pane-tab","title":"PDF","resourceKind":"pdf","resourceId":pdf,"viewState":{"pdfPage":5,"scrollTop":55}}],"activeTabId":"closed-pane-tab"},"parentSplitId":"old-split","axis":"vertical","ratio":0.4,"position":"first","siblingId":"pane-1"}]});
        db.execute(
            "UPDATE workspaces SET state_json=?1 WHERE id=?2",
            rusqlite::params![layout.to_string(), workspace.id],
        )
        .unwrap();
        let other_layout = json!({"version":1,"root":{"kind":"pane","id":"second-pane","tabs":[{"id":"second-tab","title":"PDF","resourceKind":"pdf","resourceId":pdf,"viewState":{"pdfPage":21,"zoomMode":"fit-width","scrollTop":42}}],"activeTabId":"second-tab"},"recentlyClosed":[]});
        db.execute("UPDATE workspaces SET state_json=?1,created_at=11,updated_at=12,last_opened_at=13 WHERE id=?2", rusqlite::params![other_layout.to_string(),workspace_two.id]).unwrap();
        db.execute(
            "INSERT INTO tasks(id,space_id,title,created_at,updated_at) VALUES(?1,?2,'Task',1,2)",
            rusqlite::params![task, first.id],
        )
        .unwrap();
        let recurrence = json!({"frequency":"weekly","interval":1,"weekdays":[2],"endDate":null,"excludedDates":[],"overrides":{}}).to_string();
        db.execute("INSERT INTO calendar_events(id,space_id,title,start_at,end_at,created_at,updated_at,recurrence_json) VALUES(?1,?2,'Event',10,20,1,2,?3)",rusqlite::params![event,second.id,recurrence]).unwrap();
        db.execute("INSERT INTO reminders(id,item_kind,item_id,trigger_at,offset_seconds,delivery_state,created_at,updated_at) VALUES(?1,'task',?2,1000,-60,'pending',1,2)",rusqlite::params![uuid::Uuid::new_v4().to_string(),task]).unwrap();
        db.execute("INSERT INTO reminders(id,item_kind,item_id,trigger_at,offset_seconds,delivery_state,created_at,updated_at) VALUES(?1,'event',?2,2000,-900,'delivered',1,2)",rusqlite::params![uuid::Uuid::new_v4().to_string(),event]).unwrap();
        db.execute("INSERT INTO study_goals(id,name,space_id,period,target_duration,enabled,created_at,updated_at) VALUES(?1,'Goal',?2,'daily',60,1,1,2)",rusqlite::params![goal,first.id]).unwrap();
        db.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,workspace_id,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at,metadata_json) VALUES(?1,?2,'First',?3,10,20,10,0,'manual',1,2,?4)",rusqlite::params![session,first.id,workspace.id,json!({"label":"reading"}).to_string()]).unwrap();
        db.execute("INSERT INTO study_session_segments(id,session_id,started_at,ended_at,last_checkpoint_at) VALUES(?1,?2,10,20,20)",rusqlite::params![segment,session]).unwrap();
        db.execute("INSERT INTO tasks(id,space_id,title,description,status,priority,due_date,scheduled_start,scheduled_end,created_at,updated_at,completed_at) VALUES(?1,NULL,'Global task','Details','completed','high','2026-03-29',100,200,11,12,13)", [&global_task]).unwrap();
        db.execute("INSERT INTO calendar_events(id,space_id,title,description,start_at,end_at,all_day,created_at,updated_at) VALUES(?1,NULL,'Global event','All day',100,100,1,11,12)", [&global_event]).unwrap();
        db.execute("INSERT INTO study_goals(id,name,space_id,period,target_duration,enabled,created_at,updated_at) VALUES(?1,'Weekly',NULL,'weekly',600,0,11,12)", [&weekly_goal]).unwrap();
        db.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,workspace_id,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at,metadata_json,legacy_source) VALUES(?1,?2,'First',?3,100,NULL,15,4,'automatic',100,120,?4,'legacy')",rusqlite::params![interrupted_session,first.id,workspace.id,json!({"label":"interrupted"}).to_string()]).unwrap();
        db.execute("INSERT INTO study_session_segments(id,session_id,started_at,ended_at,last_checkpoint_at) VALUES(?1,?2,105,NULL,118)",rusqlite::params![interrupted_segment,interrupted_session]).unwrap();
        db.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,started_at,ended_at,active_duration,paused_duration,source,created_at,updated_at,metadata_json) VALUES(?1,?2,'Deleted Space',1,5,4,0,'manual',1,5,'{}')",rusqlite::params![historical_session,deleted_space]).unwrap();
        let missing_space = uuid::Uuid::new_v4().to_string();
        let dashboard = json!({"widgets":[{"id":"widget-1","type":"studyGoalProgress","x":1,"y":2,"width":3,"height":2,"title":"My goal","configuration":{"goalId":goal,"display":"compact"}},{"id":"widget-older","type":"studyTime","x":7,"y":1,"width":2,"height":3,"configuration":{"spaceId":missing_space,"period":"week"}},{"id":"widget-unknown","type":"community-missing","x":2,"y":9,"width":2,"height":2,"title":"Custom","configuration":{"custom":"private"}}]});
        for key in [
            "dashboard.global".to_owned(),
            format!("dashboard.space.{}", first.id),
        ] {
            db.execute(
                "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,1)",
                rusqlite::params![key, dashboard.to_string()],
            )
            .unwrap();
        }
        let declaration = WidgetReferenceDeclaration {
            widget_type: "studyGoalProgress".into(),
            widget_version: 1,
            reference_contract_version: 1,
            references: vec![WidgetReference {
                pointer: "/goalId".into(),
                target: "goal".into(),
                required: true,
                on_missing: "unresolved".into(),
            }],
        };
        let tasks = json!({"version":1,"groupBy":"priority","sortBy":"title","sortDirection":"descending","density":"compact","visible":{"dueDate":false,"priority":true,"space":false,"description":true},"showCompleted":true});
        let calendar = json!({"version":1,"defaultView":"week","density":"compact","showWeekends":false,"showWeekNumbers":true,"startHour":6,"endHour":21,"timeFormat":"24-hour","showEvents":true,"showTaskDeadlines":false,"showScheduledTasks":true,"spaceFilter":"none"});
        let appearance = json!({"version":1,"activeThemeId":"my-vellum-theme","theme":"system","material":"translucent","opacity":0.7,"blurLevel":4});
        let snippets = json!({"version":1,"items":[{"id":"a.css","enabled":true,"order":1},{"id":"b.css","enabled":false,"order":0}]});
        for (key, value) in [
            ("view.tasks.global", tasks.clone()),
            ("view.calendar.global", calendar.clone()),
            ("appearance.global", appearance.clone()),
            ("appearance.css-snippets", snippets.clone()),
            (
                "activity-tracking.global",
                json!({"version":1,"trackingEnabled":true,"idleDetectionEnabled":true,"idleThresholdMinutes":10}),
            ),
        ] {
            repo.save_view_preferences(key.into(), value.to_string())
                .unwrap();
        }
        repo.save_view_preferences(format!("view.tasks.space.{}", first.id), tasks.to_string())
            .unwrap();
        repo.save_view_preferences(
            format!("view.calendar.space.{}", first.id),
            calendar.to_string(),
        )
        .unwrap();
        let mut tasks_two = tasks.clone();
        tasks_two["sortDirection"] = json!("ascending");
        repo.save_view_preferences(
            format!("view.tasks.space.{}", second.id),
            tasks_two.to_string(),
        )
        .unwrap();
        let mut calendar_two = calendar.clone();
        calendar_two["defaultView"] = json!("day");
        repo.save_view_preferences(
            format!("view.calendar.space.{}", second.id),
            calendar_two.to_string(),
        )
        .unwrap();
        db.execute(
            "INSERT INTO app_preferences(key,value,updated_at) VALUES('sidebar.global',?1,5)",
            [json!({"open":false,"width":260}).to_string()],
        )
        .unwrap();
        repo.set_last_opened_workspace(first.id.clone(), workspace.id.clone())
            .unwrap();
        let stage = parent.join("staged");
        std::fs::create_dir_all(&stage).unwrap();
        let staged_database = stage.join("vellum.sqlite3");
        crate::legacy_snapshot::snapshot_database(&root.database(), &staged_database).unwrap();
        let note_path: String = db
            .query_row(
                "SELECT relative_path FROM documents WHERE id=?1",
                [&note.id],
                |r| r.get(0),
            )
            .unwrap();
        let note_bytes = std::fs::read(root.notes().join(&note_path)).unwrap();
        let mut inventory = Vec::new();
        for (path, bytes) in [
            (format!("notes/{note_path}"), note_bytes.as_slice()),
            ("documents/file.pdf".to_owned(), b"pdf".as_slice()),
        ] {
            let dest = stage.join(&path);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::write(dest, bytes).unwrap();
            inventory.push(crate::managed_snapshot::ManagedFile {
                path,
                size: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(bytes)),
            });
        }
        let scheme_bytes = serde_json::to_vec(&serde_json::json!({"manifest":{"format":"org.vellum.configuration-scheme","formatVersion":1,"id":"backup-check","name":"Backup check","author":"","description":""},"categories":{"sidebar":{"open":true,"width":220}}})).unwrap();
        std::fs::create_dir_all(stage.join("configuration-schemes")).unwrap();
        std::fs::write(stage.join("configuration-schemes/backup-check.json"), &scheme_bytes).unwrap();
        inventory.push(crate::managed_snapshot::ManagedFile { path:"configuration-schemes/backup-check.json".into(), size:scheme_bytes.len() as u64, sha256:format!("{:x}",Sha256::digest(&scheme_bytes)) });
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
                "themes/my-vellum-theme/preview.png",
                include_bytes!("../../theme-template/preview.png").as_slice(),
            ),
            (
                "themes/my-vellum-theme/assets/example-logo.svg",
                include_bytes!("../../theme-template/assets/example-logo.svg").as_slice(),
            ),
            (
                "themes/my-vellum-theme/assets/example-wallpaper.svg",
                include_bytes!("../../theme-template/assets/example-wallpaper.svg").as_slice(),
            ),
            ("snippets/a.css", b".a { color: red; }".as_slice()),
            ("snippets/b.css", b".b { color: blue; }".as_slice()),
        ] {
            let dest = stage.join(path);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::write(dest, bytes).unwrap();
            inventory.push(crate::managed_snapshot::ManagedFile {
                path: path.into(),
                size: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(bytes)),
            });
        }
        let index = crate::backup_manifest::index_inventory(&stage, &inventory).unwrap();
        assert!(
            index
                .values()
                .flatten()
                .any(|path| path == "documents/file.pdf")
        );
        assert!(
            index
                .values()
                .flatten()
                .any(|path| path == "snippets/a.css")
        );
        let records = serialize_records_with_inventory(
            &staged_database,
            &[declaration.clone()],
            Some((&stage, &inventory)),
        )
        .unwrap();
        for (path, count) in [
            ("records/spaces.json", 2),
            ("records/collections.json", 2),
            ("records/notes.json", 2),
            ("records/documents.json", 4),
            ("records/workspaces.json", 2),
            ("records/dashboards.json", 2),
            ("records/tasks.json", 2),
            ("records/calendar-events.json", 2),
            ("records/reminders.json", 2),
            ("records/tags.json", 1),
            ("records/resource-tags.json", 1),
            ("records/favorites.json", 2),
            ("records/note-templates.json", 1),
            ("records/study-goals.json", 2),
            ("records/activity/sessions.json", 3),
            ("records/activity/segments.json", 2),
        ] {
            assert_eq!(
                records[path]["items"].as_array().unwrap().len(),
                count,
                "{path}"
            );
        }
        assert_eq!(
            records["records/collections.json"]["items"][0]["spaceId"],
            first.id
        );
        assert_eq!(records["records/note-templates.json"]["items"][0]["id"], note_template.id);
        assert_eq!(records["records/note-templates.json"]["items"][0]["content"], "# {{title}}\n{{cursor}}");
        assert!(
            records["records/space-documents.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a["documentId"] == pdf
                    && a["spaceId"] == first.id
                    && a["collectionId"] == collection)
        );
        assert!(
            records["records/tasks.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["id"] == task)
        );
        assert!(
            records["records/calendar-events.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["id"] == event)
        );
        assert_eq!(records["records/calendar-events.json"]["items"].as_array().unwrap().iter().find(|r| r["id"] == event).unwrap()["recurrence"]["frequency"], "weekly");
        assert_eq!(records["records/reminders.json"]["items"].as_array().unwrap().len(), 2);
        assert!(
            records["records/study-goals.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["id"] == goal)
        );
        assert_eq!(
            records["records/activity/sessions.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == session)
                .unwrap()["metadata"],
            json!({"label":"reading"})
        );
        assert!(
            records["records/dashboards.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|d| d["layout"]["widgets"][0] == dashboard["widgets"][0]
                    && d["layout"]["widgets"][1]["unresolvedReferences"][0]["sourceId"]
                        == missing_space
                    && d["layout"]["widgets"][2]["configurationOmitted"]
                        == "unknown-widget-contract")
        );
        assert!(
            records["records/documents.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|d| d["id"] == pdf && d["originalFilename"] == "file.pdf" && d["size"] == 3)
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["tasksBySpace"][&first.id],
            tasks
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["calendarBySpace"][&first.id],
            calendar
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["lastWorkspaceBySpace"][&first.id],
            workspace.id
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["activityTracking"]["idleThresholdMinutes"],
            10
        );
        assert_eq!(
            records["records/workspaces.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["id"] == workspace.id)
                .unwrap()["layout"],
            layout
        );
        assert_eq!(
            records["records/activity/segments.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == segment)
                .unwrap()["sessionId"],
            session
        );
        assert!(
            records["records/notes.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["id"] == missing_note && v["availability"] == "source-missing")
        );
        assert!(
            records["records/documents.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["id"] == external && v["availability"] == "unresolved")
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["tasksGlobal"],
            tasks
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["calendarGlobal"],
            calendar
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["appearance"]["activeThemeId"],
            "my-vellum-theme"
        );
        assert_eq!(
            records["settings/snippets.json"]["items"],
            snippets["items"]
        );
        assert!(
            !serde_json::to_string(&records)
                .unwrap()
                .contains("/private/")
        );
        let selected = HashMap::from([(
            external.clone(),
            PortableReferenceSelection {
                root_id: "root-1".into(),
                relative_path: "papers/external.pdf".into(),
            },
        )]);
        let built = crate::backup_manifest::build_manifest(
            &staged_database,
            &stage,
            &inventory,
            &[declaration.clone()],
            &selected,
            &[("root-1".into(), "External documents".into())],
            "2026-01-01T12:00:00Z",
            true,
        )
        .unwrap();
        assert_eq!(built.manifest["format"], "org.vellum.application-backup");
        assert_eq!(built.manifest["completeness"], "incomplete");
        assert_eq!(built.manifest["referenceRoots"][0]["id"], "root-1");
        assert!(
            built.manifest["omissions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["resourceId"] == missing_note && v["reason"] == "source-missing")
        );
        assert!(
            built.manifest["omissions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["resourceId"] == external && v["reason"] == "external-not-embedded")
        );
        assert!(
            built.records["records/documents.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["id"] == external && v["reference"]["rootId"] == "root-1")
        );
        for (archive, source) in &built.resources {
            let original = inventory.iter().find(|v| &v.path == source).unwrap();
            assert!(
                built.manifest["files"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v["path"] == *archive
                        && v["sha256"] == original.sha256
                        && v["size"] == original.size)
            );
        }
        assert!(built.resources.contains_key("appearance/snippets/b.css"));
        assert!(built.resources.contains_key("appearance/configuration-schemes/backup-check.json"));
        assert!(
            built
                .resources
                .contains_key("appearance/themes/my-vellum-theme/assets/example-logo.svg")
        );
        // Exercise the same plan through the actual archive writer and verify
        // every listed payload against the manifest after reopening it.
        use std::io::Read;
        let destination = parent.join("complete.velbackup");
        let cancel = std::sync::atomic::AtomicBool::new(false);
        crate::backup_export::export_backup(&built, &stage, &destination, &cancel, |_| {}).unwrap();
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&destination).unwrap()).unwrap();
        assert_eq!(
            zip.len(),
            built.manifest["files"].as_array().unwrap().len() + 1
        );
        let mut raw = Vec::new();
        zip.by_name("manifest.json")
            .unwrap()
            .read_to_end(&mut raw)
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&raw).unwrap(),
            built.manifest
        );
        for entry in built.manifest["files"].as_array().unwrap() {
            let name = entry["path"].as_str().unwrap();
            let mut payload = Vec::new();
            zip.by_name(name)
                .unwrap()
                .read_to_end(&mut payload)
                .unwrap();
            assert_eq!(payload.len() as u64, entry["size"].as_u64().unwrap());
            assert_eq!(
                format!("{:x}", Sha256::digest(&payload)),
                entry["sha256"].as_str().unwrap()
            );
            if let Some(record) = built.records.get(name) {
                assert_eq!(serde_json::from_slice::<Value>(&payload).unwrap(), *record);
            }
        }
        let pdf_path = built.records["records/documents.json"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["id"] == pdf)
            .unwrap()["resourcePath"]
            .as_str()
            .unwrap();
        let duplicate_path = built.records["records/documents.json"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["id"] == duplicate_pdf)
            .unwrap()["resourcePath"]
            .as_str()
            .unwrap();
        assert_eq!(pdf_path, duplicate_path);
        assert_eq!(
            built
                .resources
                .keys()
                .filter(|path| path.starts_with("resources/documents/sha256/"))
                .count(),
            1
        );
        let mut pdf_bytes = Vec::new();
        zip.by_name(pdf_path)
            .unwrap()
            .read_to_end(&mut pdf_bytes)
            .unwrap();
        assert_eq!(pdf_bytes, b"pdf");
        let mut markdown = Vec::new();
        zip.by_name(&format!("resources/notes/{}.md", note.id))
            .unwrap()
            .read_to_end(&mut markdown)
            .unwrap();
        assert_eq!(markdown, b"# Staged note\r\n");
        drop(zip);
        let report = crate::backup_inspection::validate_backup(
            &destination,
            &std::sync::atomic::AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let validated =
            crate::backup_inspection::load_validated_backup(&destination, &cancel, |_| {}).unwrap();
        assert_eq!(validated.report(), &report);
        assert_eq!(validated.manifest(), &built.manifest);
        assert_eq!(validated.records(), &built.records);
        assert_eq!(
            validated.reference_roots(),
            built.manifest["referenceRoots"].as_array().unwrap()
        );
        assert_eq!(
            validated.omissions(),
            built.manifest["omissions"].as_array().unwrap()
        );
        let loaded_pdf = validated.resources().find(|r| r["id"] == pdf).unwrap();
        assert_eq!(loaded_pdf["resourcePath"], pdf_path);
        assert_eq!(loaded_pdf["originalFilename"], "file.pdf");
        let loaded_external = validated.resources().find(|r| r["id"] == external).unwrap();
        assert_eq!(loaded_external["reference"]["rootId"], "root-1");
        assert_eq!(loaded_external["availability"], "external-reference");
        assert_eq!(
            validated
                .resources()
                .find(|r| r["id"] == missing_note)
                .unwrap()["availability"],
            "source-missing"
        );
        let (size, digest) = &validated.payloads()[pdf_path];
        assert_eq!(*size, 3);
        assert_eq!(*digest, format!("{:x}", Sha256::digest(b"pdf")));
        #[cfg(unix)]
        {
            // Reconstruct from the actual all-category archive into a separate library stage.
            let active_root = LibraryRoot::from_path(parent.join("active-library")).unwrap();
            let active_repo = Repository::initialize(&active_root, WriterGate::default()).unwrap();
            active_repo.create_space("Active sentinel".into()).unwrap();
            drop(active_repo);
            let active_before = std::fs::read(active_root.database()).unwrap();
            let archive_before = std::fs::read(&destination).unwrap();
            let control =
                crate::library_control::LibraryControl::open(active_root.clone()).unwrap();
            let coordinated =
                crate::backup_restore::reconstruct_staged_database(&control, &validated, &cancel)
                    .unwrap();
            let coordinated_path = coordinated.database().directory().to_path_buf();
            let coordinated_db = coordinated.database().connection().unwrap();
            for (table, count) in [
                ("spaces", 2),
                ("documents", 6),
                ("pdf_annotations", 1),
                ("workspaces", 2),
                ("tasks", 2),
                ("calendar_events", 2),
                ("study_goals", 2),
                ("study_sessions", 3),
                ("study_session_segments", 2),
            ] {
                assert_eq!(
                    coordinated_db
                        .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                            .get::<_, i64>(0))
                        .unwrap(),
                    count,
                    "{table}"
                );
            }
            assert_eq!(coordinated_db.query_row("SELECT comment FROM pdf_annotations WHERE id=?1", [&annotation.id], |r| r.get::<_, String>(0)).unwrap(), "Keep this");
            assert_eq!(coordinated_db.query_row("SELECT count(*) FROM app_preferences WHERE key='dashboard.global' OR key LIKE 'dashboard.space.%'", [], |r|r.get::<_,i64>(0)).unwrap(), 2);
            assert_eq!(
                coordinated_db
                    .query_row(
                        "SELECT count(*) FROM app_preferences WHERE key='appearance.global'",
                        [],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                1
            );
            let baseline = coordinated.equivalence();
            assert!(baseline.equivalent(), "{:?}", baseline.differences);
            assert_eq!(baseline.omissions, validated.omissions());
            assert!(
                baseline
                    .transformations
                    .iter()
                    .any(|t| t.contains("checkpoints"))
            );
            assert!(
                baseline
                    .counts
                    .iter()
                    .any(|c| c.category == "records/workspaces.json"
                        && c.expected == 2
                        && c.actual == 2)
            );
            let raw: String = coordinated_db
                .query_row(
                    "SELECT state_json FROM workspaces WHERE id=?1",
                    [&workspace.id],
                    |r| r.get(0),
                )
                .unwrap();
            let original_layout: Value = serde_json::from_str(&raw).unwrap();
            let pretty = serde_json::to_string_pretty(&original_layout).unwrap();
            coordinated_db
                .execute(
                    "UPDATE workspaces SET state_json=?1 WHERE id=?2",
                    rusqlite::params![pretty, workspace.id],
                )
                .unwrap();
            assert!(
                coordinated
                    .database()
                    .compare_portable_records(&validated, &cancel)
                    .unwrap()
                    .equivalent()
            );
            let mut swapped: Value = original_layout.clone();
            swapped["root"]["first"]["tabs"]
                .as_array_mut()
                .unwrap()
                .swap(0, 1);
            coordinated_db
                .execute(
                    "UPDATE workspaces SET state_json=?1 WHERE id=?2",
                    rusqlite::params![swapped.to_string(), workspace.id],
                )
                .unwrap();
            let reordered_tabs = coordinated
                .database()
                .compare_portable_records(&validated, &cancel)
                .unwrap();
            assert!(
                reordered_tabs
                    .differences
                    .iter()
                    .any(|d| d.category == "records/workspaces.json"
                        && d.field.starts_with("/layout/root/first/tabs/0/")),
                "array ordering must remain meaningful: {:?}",
                reordered_tabs.differences
            );
            coordinated_db
                .execute(
                    "UPDATE workspaces SET state_json=?1 WHERE id=?2",
                    rusqlite::params![raw, workspace.id],
                )
                .unwrap();
            let snippets_json_string: String = coordinated_db
                .query_row(
                    "SELECT value FROM app_preferences WHERE key='appearance.css-snippets'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let mut reordered_snippets: Value =
                serde_json::from_str(&snippets_json_string).unwrap();
            reordered_snippets["items"]
                .as_array_mut()
                .unwrap()
                .swap(0, 1);
            coordinated_db
                .execute(
                    "UPDATE app_preferences SET value=?1 WHERE key='appearance.css-snippets'",
                    [reordered_snippets.to_string()],
                )
                .unwrap();
            let reordered_preferences = coordinated
                .database()
                .compare_portable_records(&validated, &cancel)
                .unwrap();
            assert!(
                reordered_preferences
                    .differences
                    .iter()
                    .any(|d| d.category == "preferences" && d.field.starts_with("/items/0/")),
                "preference array ordering must remain meaningful: {:?}",
                reordered_preferences.differences
            );
            coordinated_db
                .execute(
                    "UPDATE app_preferences SET value=?1 WHERE key='appearance.css-snippets'",
                    [snippets_json_string.clone()],
                )
                .unwrap();
            // Tamper with independent categories without changing the source backup.
            coordinated_db
                .execute("DELETE FROM tasks WHERE id=?1", [&global_task])
                .unwrap();
            coordinated_db.execute("INSERT INTO tasks(id,title,description,status,priority,created_at,updated_at) VALUES('unexpected-task','Extra','','pending','none',1,1)", []).unwrap();
            coordinated_db.execute("UPDATE spaces SET metadata_json=json_set(metadata_json,'$.label','changed'),updated_at=updated_at+1 WHERE id=?1", [&first.id]).unwrap();
            coordinated_db.execute("UPDATE documents SET metadata_json=json_set(metadata_json,'$.originalFilename','different.pdf') WHERE id=?1", [&pdf]).unwrap();
            coordinated_db.execute("UPDATE workspaces SET state_json=json_set(state_json,'$.root.ratio',0.81,'$.root.first.tabs[0].id','changed-tab','$.root.first.tabs[0].viewState.pdfPage',99) WHERE id=?1", [&workspace.id]).unwrap();
            coordinated_db.execute("UPDATE app_preferences SET value=json_set(value,'$.widgets[0].configuration.display','changed','$.widgets[0].x',6) WHERE key='dashboard.global'", []).unwrap();
            coordinated_db.execute("UPDATE app_preferences SET value=json_set(value,'$.opacity',0.99) WHERE key='appearance.global'", []).unwrap();
            coordinated_db
                .execute(
                    "UPDATE study_sessions SET ended_at=ended_at+1 WHERE id=?1",
                    [&interrupted_session],
                )
                .unwrap();
            let differences = coordinated
                .database()
                .compare_portable_records(&validated, &cancel)
                .unwrap();
            assert!(!differences.equivalent());
            for (category, field) in [
                ("records/tasks.json", "/"),
                ("records/spaces.json", "/metadata/label"),
                ("records/spaces.json", "/updatedAt"),
                ("records/documents.json", "/metadata/originalFilename"),
                ("records/workspaces.json", "/layout/root/ratio"),
                ("records/workspaces.json", "/layout/root/first/tabs/0/id"),
                (
                    "records/workspaces.json",
                    "/layout/root/first/tabs/0/viewState/pdfPage",
                ),
                ("preferences", "/widgets/0/x"),
                ("preferences", "/widgets/0/configuration/display"),
                ("preferences", "/opacity"),
                ("records/activity/sessions.json", "/endedAt"),
            ] {
                assert!(
                    differences
                        .differences
                        .iter()
                        .any(|d| d.category == category && d.field == field),
                    "missing {category} {field}: {:?}",
                    differences.differences
                );
            }
            assert!(
                differences
                    .differences
                    .iter()
                    .any(|d| d.kind == "missing record" && d.record == global_task)
            );
            assert!(
                differences
                    .differences
                    .iter()
                    .any(|d| d.kind == "unexpected record" && d.record == "unexpected-task")
            );
            drop(coordinated_db);
            coordinated.cleanup().unwrap();
            assert!(!coordinated_path.exists());
            let mut reconstructed =
                crate::backup_restore::StagedDatabase::initialize(&control, &cancel).unwrap();
            assert!(
                reconstructed
                    .reconstruct_workspaces_and_dashboards(&validated, &cancel)
                    .unwrap_err()
                    .contains("Core records")
            );
            let db = reconstructed.connection().unwrap();
            // A post-insert corruption is caught before commit, and every prior insert rolls back.
            db.execute_batch(&format!("CREATE TRIGGER corrupt_owner AFTER INSERT ON space_documents WHEN NEW.collection_id IS NOT NULL BEGIN UPDATE space_collections SET space_id='{}' WHERE id=NEW.collection_id; END;", second.id)).unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_core(&validated, &cancel)
                    .unwrap_err()
                    .contains("ownership")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM spaces", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute_batch("DROP TRIGGER corrupt_owner").unwrap();
            db.execute_batch("CREATE TRIGGER cycle_collection AFTER INSERT ON space_documents WHEN NEW.collection_id IS NOT NULL BEGIN UPDATE space_collections SET parent_id=id WHERE id=NEW.collection_id; END;").unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_core(&validated, &cancel)
                    .unwrap_err()
                    .contains("cycle")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM spaces", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute_batch("DROP TRIGGER cycle_collection").unwrap();
            db.execute_batch("CREATE TRIGGER reject_document BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'injected insertion failure'); END;").unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_core(&validated, &cancel)
                    .unwrap_err()
                    .contains("injected insertion failure")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM spaces", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute_batch("DROP TRIGGER reject_document").unwrap();
            drop(db);
            let late_cancel = std::sync::atomic::AtomicBool::new(false);
            let calls = std::cell::Cell::new(0);
            assert!(
                reconstructed
                    .reconstruct_core_with_progress(&validated, &late_cancel, || {
                        calls.set(calls.get() + 1);
                        if calls.get() == 3 {
                            late_cancel.store(true, std::sync::atomic::Ordering::Release);
                        }
                    })
                    .unwrap_err()
                    .contains("cancelled")
            );
            assert_eq!(
                reconstructed
                    .connection()
                    .unwrap()
                    .query_row("SELECT count(*) FROM spaces", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            reconstructed.reconstruct_core(&validated, &cancel).unwrap();
            assert!(reconstructed.reconstruct_core(&validated, &cancel).is_err());
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM spaces", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                2
            );
            let space: (String, i64, i64) = db
                .query_row(
                    "SELECT metadata_json,created_at,updated_at FROM spaces WHERE id=?1",
                    [&first.id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            let portable_space = built.records["records/spaces.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == first.id)
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&space.0).unwrap(),
                portable_space["metadata"]
            );
            assert_eq!(space.1, portable_space["createdAt"].as_i64().unwrap());
            assert_eq!(space.2, portable_space["updatedAt"].as_i64().unwrap());
            assert_eq!(
                db.query_row(
                    "SELECT parent_id FROM space_collections WHERE id=?1",
                    [&child_collection],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                collection
            );
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM space_documents WHERE document_id=?1",
                    [&pdf],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                2
            );
            assert_eq!(db.query_row("SELECT collection_id,created_at FROM space_documents WHERE document_id=?1 AND space_id=?2", rusqlite::params![pdf,first.id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).unwrap(), (collection.clone(), 1));
            for table in [
                "workspaces",
                "tasks",
                "calendar_events",
                "study_sessions",
                "study_goals",
                "app_preferences",
            ] {
                assert_eq!(
                    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                        .get::<_, i64>(0))
                        .unwrap(),
                    0
                );
            }
            let read_document = |id: &str| {
                db.query_row("SELECT relative_path,external_path,metadata_json,content_hash,created_at,updated_at,storage_mode FROM documents WHERE id=?1", [id], |r| Ok((r.get::<_,Option<String>>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?,r.get::<_,String>(6)?))).unwrap()
            };
            let one = read_document(&pdf);
            let two = read_document(&duplicate_pdf);
            assert_eq!(one.0, two.0);
            assert_eq!(one.3, two.3);
            assert_eq!((one.4, one.5), (1, 2));
            assert_eq!(
                serde_json::from_str::<Value>(&one.2).unwrap()["originalFilename"],
                "file.pdf"
            );
            assert_eq!(
                serde_json::from_str::<Value>(&one.2).unwrap()["fileType"],
                "pdf"
            );
            assert_eq!(serde_json::from_str::<Value>(&one.2).unwrap()["size"], 3);
            let external_row = read_document(&external);
            assert_eq!(external_row.6, "referenced");
            assert_eq!(external_row.1, None);
            let external_metadata: Value = serde_json::from_str(&external_row.2).unwrap();
            assert_eq!(external_metadata["reference"]["rootId"], "root-1");
            assert_eq!(external_metadata["importResolution"], "unresolved");
            assert_eq!(read_document(&missing_note).0, None);
            let missing = read_document(&missing_document);
            assert_eq!(missing.0, None);
            assert_eq!(
                serde_json::from_str::<Value>(&missing.2).unwrap()["availability"],
                "source-missing"
            );
            assert!(
                !reconstructed
                    .directory()
                    .join("notes")
                    .join(format!("{}.md", note.id))
                    .exists()
            );
            assert!(
                !reconstructed
                    .directory()
                    .join("documents")
                    .join(one.0.unwrap())
                    .exists()
            );
            drop(db);
            // A different fully validated archive must not be mixed with these core records.
            let other_plan = crate::backup_manifest::build_manifest(
                &staged_database,
                &stage,
                &inventory,
                &[declaration.clone()],
                &selected,
                &[("root-1".into(), "External documents".into())],
                "2026-01-02T12:00:00Z",
                true,
            )
            .unwrap();
            let other_archive = parent.join("other.velbackup");
            crate::backup_export::export_backup(
                &other_plan,
                &stage,
                &other_archive,
                &cancel,
                |_| {},
            )
            .unwrap();
            let other_backup =
                crate::backup_inspection::load_validated_backup(&other_archive, &cancel, |_| {})
                    .unwrap();
            assert!(
                reconstructed
                    .reconstruct_workspaces_and_dashboards(&other_backup, &cancel)
                    .unwrap_err()
                    .contains("same validated backup")
            );

            // Removing the scoped association simulates a corrupted stage. No workspace is committed.
            let db = reconstructed.connection().unwrap();
            db.execute(
                "DELETE FROM space_documents WHERE space_id=?1 AND document_id=?2",
                rusqlite::params![first.id, pdf],
            )
            .unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_workspaces_and_dashboards(&validated, &cancel)
                    .unwrap_err()
                    .contains("reference")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM workspaces", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute("INSERT INTO space_documents(space_id,document_id,collection_id,created_at) VALUES(?1,?2,?3,1)", rusqlite::params![first.id,pdf,collection]).unwrap();
            db.execute_batch("CREATE TRIGGER reject_dashboard BEFORE INSERT ON app_preferences BEGIN SELECT RAISE(ABORT,'dashboard failure'); END;").unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_workspaces_and_dashboards(&validated, &cancel)
                    .unwrap_err()
                    .contains("dashboard failure")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM workspaces", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute_batch("DROP TRIGGER reject_dashboard").unwrap();
            drop(db);
            let stop = std::sync::atomic::AtomicBool::new(false);
            let steps = std::cell::Cell::new(0);
            assert!(
                reconstructed
                    .reconstruct_workspaces_and_dashboards_with_progress(&validated, &stop, || {
                        steps.set(steps.get() + 1);
                        if steps.get() == 2 {
                            stop.store(true, std::sync::atomic::Ordering::Release);
                        }
                    })
                    .unwrap_err()
                    .contains("cancelled")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM workspaces", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                db.query_row("SELECT count(*) FROM app_preferences", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            drop(db);
            reconstructed
                .reconstruct_workspaces_and_dashboards(&validated, &cancel)
                .unwrap();
            assert!(
                reconstructed
                    .reconstruct_workspaces_and_dashboards(&validated, &cancel)
                    .is_err()
            );
            let db = reconstructed.connection().unwrap();
            for record in built.records["records/workspaces.json"]["items"]
                .as_array()
                .unwrap()
            {
                let (owner, name, version, raw, created, updated, opened): (String,String,i64,String,i64,i64,i64) = db.query_row("SELECT space_id,name,version,state_json,created_at,updated_at,last_opened_at FROM workspaces WHERE id=?1", [record["id"].as_str().unwrap()], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).unwrap();
                assert_eq!(owner, record["spaceId"].as_str().unwrap());
                assert_eq!(name, record["name"].as_str().unwrap());
                assert_eq!(version, record["layoutVersion"].as_i64().unwrap());
                assert_eq!(
                    serde_json::from_str::<Value>(&raw).unwrap(),
                    record["layout"]
                );
                assert_eq!(
                    (created, updated, opened),
                    (
                        record["createdAt"].as_i64().unwrap(),
                        record["updatedAt"].as_i64().unwrap(),
                        record["lastOpenedAt"].as_i64().unwrap()
                    )
                );
            }
            for record in built.records["records/dashboards.json"]["items"]
                .as_array()
                .unwrap()
            {
                let key = record["spaceId"]
                    .as_str()
                    .map(|id| format!("dashboard.space.{id}"))
                    .unwrap_or("dashboard.global".into());
                let raw: String = db
                    .query_row(
                        "SELECT value FROM app_preferences WHERE key=?1",
                        [&key],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&raw).unwrap(),
                    record["layout"]
                );
            }
            let global_dashboard: String = db
                .query_row(
                    "SELECT value FROM app_preferences WHERE key='dashboard.global'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let global_dashboard: Value = serde_json::from_str(&global_dashboard).unwrap();
            assert_eq!(
                global_dashboard["widgets"][0]["configuration"]["goalId"],
                goal
            );
            assert_eq!(global_dashboard["widgets"][0]["title"], "My goal");
            assert_eq!(
                global_dashboard["widgets"][1]["unresolvedReferences"][0]["sourceId"],
                missing_space
            );
            assert_eq!(
                global_dashboard["widgets"][2]["configurationOmitted"],
                "unknown-widget-contract"
            );
            for table in ["tasks", "calendar_events", "study_goals", "study_sessions"] {
                assert_eq!(
                    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                        .get::<_, i64>(0))
                        .unwrap(),
                    0
                );
            }
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM space_workspace_preferences",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_planning_activity_preferences(&other_backup, &cancel)
                    .unwrap_err()
                    .contains("same validated backup")
            );
            let db = reconstructed.connection().unwrap();
            db.execute(
                "UPDATE workspaces SET space_id=?1 WHERE id=?2",
                rusqlite::params![second.id, workspace.id],
            )
            .unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_planning_activity_preferences(&validated, &cancel)
                    .unwrap_err()
                    .contains("Space")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM tasks", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute(
                "UPDATE workspaces SET space_id=?1 WHERE id=?2",
                rusqlite::params![first.id, workspace.id],
            )
            .unwrap();
            db.execute_batch(&format!("CREATE TRIGGER wrong_goal_scope AFTER INSERT ON study_goals WHEN NEW.id='{goal}' BEGIN UPDATE study_goals SET space_id='{}' WHERE id=NEW.id; END;",second.id)).unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_planning_activity_preferences(&validated, &cancel)
                    .unwrap_err()
                    .contains("out-of-scope")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM study_goals", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute_batch("DROP TRIGGER wrong_goal_scope; CREATE TRIGGER reject_session BEFORE INSERT ON study_sessions BEGIN SELECT RAISE(ABORT,'session failure'); END;").unwrap();
            drop(db);
            assert!(
                reconstructed
                    .reconstruct_planning_activity_preferences(&validated, &cancel)
                    .unwrap_err()
                    .contains("session failure")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM tasks", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            db.execute_batch("DROP TRIGGER reject_session").unwrap();
            drop(db);
            let stop = std::sync::atomic::AtomicBool::new(false);
            let steps = std::cell::Cell::new(0);
            assert!(
                reconstructed
                    .reconstruct_planning_activity_preferences_with_progress(
                        &validated,
                        &stop,
                        || {
                            steps.set(steps.get() + 1);
                            if steps.get() == 12 {
                                stop.store(true, std::sync::atomic::Ordering::Release);
                            }
                        }
                    )
                    .unwrap_err()
                    .contains("cancelled")
            );
            let db = reconstructed.connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM tasks", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM app_preferences WHERE key='appearance.global'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
            drop(db);
            reconstructed
                .reconstruct_planning_activity_preferences(&validated, &cancel)
                .unwrap();
            assert!(
                reconstructed
                    .reconstruct_planning_activity_preferences(&validated, &cancel)
                    .is_err()
            );
            let db = reconstructed.connection().unwrap();
            let global_task_row: (Option<String>,String,String,String,Option<String>,i64,i64,i64) = db.query_row("SELECT space_id,description,status,priority,due_date,scheduled_start,scheduled_end,completed_at FROM tasks WHERE id=?1",[&global_task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))).unwrap();
            assert_eq!(
                global_task_row,
                (
                    None,
                    "Details".into(),
                    "completed".into(),
                    "high".into(),
                    Some("2026-03-29".into()),
                    100,
                    200,
                    13
                )
            );
            let event_row:(Option<String>,String,i64,i64,bool)=db.query_row("SELECT space_id,description,start_at,end_at,all_day FROM calendar_events WHERE id=?1",[&global_event],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).unwrap();
            assert_eq!(event_row, (None, "All day".into(), 100, 100, true));
            assert_eq!(
                db.query_row(
                    "SELECT period,target_duration,enabled FROM study_goals WHERE id=?1",
                    [&weekly_goal],
                    |r| Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, bool>(2)?
                    ))
                )
                .unwrap(),
                ("weekly".into(), 600, false)
            );
            let interrupted:(i64,i64,i64,i64,String,String)=db.query_row("SELECT ended_at,active_duration,paused_duration,updated_at,metadata_json,legacy_source FROM study_sessions WHERE id=?1",[&interrupted_session],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).unwrap();
            assert_eq!(
                (interrupted.0, interrupted.1, interrupted.2, interrupted.3),
                (120, 15, 4, 120)
            );
            assert_eq!(
                serde_json::from_str::<Value>(&interrupted.4).unwrap(),
                json!({"label":"interrupted"})
            );
            assert_eq!(interrupted.5, "legacy");
            assert_eq!(
                db.query_row(
                    "SELECT ended_at,last_checkpoint_at FROM study_session_segments WHERE id=?1",
                    [&interrupted_segment],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
                )
                .unwrap(),
                (118, 118)
            );
            assert_eq!(
                db.query_row(
                    "SELECT space_id FROM study_sessions WHERE id=?1",
                    [&historical_session],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                deleted_space
            );
            let preference = |key: &str| -> Value {
                serde_json::from_str(
                    &db.query_row::<String, _, _>(
                        "SELECT value FROM app_preferences WHERE key=?1",
                        [key],
                        |r| r.get(0),
                    )
                    .unwrap(),
                )
                .unwrap()
            };
            assert_eq!(
                preference("appearance.global"),
                built.records["settings/preferences.json"]["values"]["appearance"]
            );
            assert_eq!(
                preference("appearance.css-snippets"),
                serde_json::from_str::<Value>(&snippets_json_string).unwrap()
            );
            assert_eq!(
                preference("activity-tracking.global"),
                built.records["settings/preferences.json"]["values"]["activityTracking"]
            );
            assert_eq!(
                preference(&format!("view.tasks.space.{}", second.id)),
                tasks_two
            );
            assert_eq!(
                preference(&format!("view.calendar.space.{}", second.id)),
                calendar_two
            );
            assert_eq!(
                preference("sidebar.global"),
                json!({"open":false,"width":260})
            );
            assert_eq!(
                db.query_row(
                    "SELECT value FROM app_preferences WHERE key='active_space_id'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                built.records["settings/preferences.json"]["values"]["activeSpaceId"]
                    .as_str()
                    .unwrap()
            );
            assert_eq!(db.query_row("SELECT last_opened_workspace_id FROM space_workspace_preferences WHERE space_id=?1",[&first.id],|r|r.get::<_,String>(0)).unwrap(),workspace.id);
            drop(db);
            reconstructed
                .verify_staged_integrity(&validated, &cancel)
                .unwrap();
            let db = reconstructed.connection().unwrap();
            db.execute(
                "UPDATE workspaces SET state_json='{}' WHERE id=?1",
                [&workspace.id],
            )
            .unwrap();
            drop(db);
            assert!(
                reconstructed
                    .verify_staged_integrity(&validated, &cancel)
                    .unwrap_err()
                    .contains("Workspace")
            );
            let db = reconstructed.connection().unwrap();
            db.execute(
                "UPDATE workspaces SET state_json=?1 WHERE id=?2",
                rusqlite::params![layout.to_string(), workspace.id],
            )
            .unwrap();
            drop(db);
            reconstructed
                .verify_staged_integrity(&validated, &cancel)
                .unwrap();
            reconstructed.cleanup().unwrap();
            drop(control);
            assert_eq!(
                std::fs::read(active_root.database()).unwrap(),
                active_before
            );
            assert_eq!(std::fs::read(&destination).unwrap(), archive_before);
        }
        assert!(report.inspection.payload_integrity_verified);
        assert_eq!(report.inspection.resource_counts.spaces, 2);
        assert_eq!(report.inspection.resource_counts.notes, 2);
        assert_eq!(report.inspection.resource_counts.documents, 4);
        assert_eq!(report.inspection.resource_counts.workspaces, 2);
        assert_eq!(report.inspection.resource_counts.dashboards, 2);
        assert_eq!(report.inspection.resource_counts.study_sessions, 3);
        assert_eq!(report.inspection.resource_counts.themes, 1);
        assert_eq!(report.inspection.resource_counts.css_snippets, 2);
        assert_eq!(
            report
                .inspection
                .resource_counts
                .unresolved_external_references,
            1
        );
        let original_pdf = stage.join("documents/file.pdf");
        std::fs::write(&original_pdf, b"bad").unwrap();
        let corrupt_destination = parent.join("corrupt.velbackup");
        assert!(
            crate::backup_export::export_backup(
                &built,
                &stage,
                &corrupt_destination,
                &cancel,
                |_| {}
            )
            .is_err()
        );
        assert!(!corrupt_destination.exists());
        std::fs::remove_file(&original_pdf).unwrap();
        let missing_destination = parent.join("missing.velbackup");
        assert!(
            crate::backup_export::export_backup(
                &built,
                &stage,
                &missing_destination,
                &cancel,
                |_| {}
            )
            .is_err()
        );
        assert!(!missing_destination.exists());
        std::fs::write(&original_pdf, b"pdf").unwrap();
        let invalid = b"@import url(https://example.com/tracking.css);";
        std::fs::write(stage.join("snippets/b.css"), invalid).unwrap();
        let disabled = inventory
            .iter_mut()
            .find(|e| e.path == "snippets/b.css")
            .unwrap();
        disabled.size = invalid.len() as u64;
        disabled.sha256 = format!("{:x}", Sha256::digest(invalid));
        assert!(
            crate::backup_manifest::build_manifest(
                &staged_database,
                &stage,
                &inventory,
                &[declaration.clone()],
                &selected,
                &[("root-1".into(), "External documents".into())],
                "2026-01-01T12:00:00Z",
                true
            )
            .is_err()
        );
        let valid = b".b { color: blue; }";
        std::fs::write(stage.join("snippets/b.css"), valid).unwrap();
        let disabled = inventory
            .iter_mut()
            .find(|e| e.path == "snippets/b.css")
            .unwrap();
        disabled.size = valid.len() as u64;
        disabled.sha256 = format!("{:x}", Sha256::digest(valid));
        let selected_records = serialize_records_with_selected_references(
            &staged_database,
            &[declaration],
            Some((&stage, &inventory)),
            &selected,
        )
        .unwrap();
        assert!(
            selected_records["records/documents.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|d| d["id"] == external
                    && d["reference"]
                        == json!({"rootId":"root-1","relativePath":"papers/external.pdf"}))
        );
        assert!(
            records["records/notes.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|n| n["id"] == note.id && n["availability"] == "included")
        );
        assert_eq!(
            std::fs::read(stage.join("notes").join(note_path)).unwrap(),
            b"# Staged note\r\n"
        );
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn preserves_installed_theme_and_ordered_snippets_with_inventory() {
        use sha2::{Digest, Sha256};
        let parent =
            std::env::temp_dir().join(format!("vellum-pref-inventory-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let stage = parent.join("staged");
        let mut inventory = Vec::new();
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
            ("snippets/a.css", b".a { color: red; }".as_slice()),
            ("snippets/b.css", b".b { color: blue; }".as_slice()),
        ] {
            let dest = stage.join(path);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::write(dest, bytes).unwrap();
            inventory.push(crate::managed_snapshot::ManagedFile {
                path: path.into(),
                size: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(bytes)),
            });
        }
        let appearance = json!({"version":1,"activeThemeId":"my-vellum-theme","theme":"dark","material":"translucent","opacity":0.7,"blurLevel":4});
        let snippets = json!({"version":1,"items":[{"id":"a.css","enabled":false,"order":1},{"id":"b.css","enabled":true,"order":0}]});
        repo.save_view_preferences("appearance.global".into(), appearance.to_string())
            .unwrap();
        repo.save_view_preferences("appearance.css-snippets".into(), snippets.to_string())
            .unwrap();
        let records =
            serialize_records_with_inventory(&root.database(), &[], Some((&stage, &inventory)))
                .unwrap();
        assert_eq!(
            records["settings/preferences.json"]["values"]["appearance"]["activeThemeId"],
            "my-vellum-theme"
        );
        assert_eq!(
            records["settings/snippets.json"]["items"],
            snippets["items"]
        );
        inventory.retain(|entry| entry.path != "snippets/b.css");
        assert!(
            serialize_records_with_inventory(&root.database(), &[], Some((&stage, &inventory)))
                .is_err()
        );
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn serializes_default_theme_appearance_without_custom_path() {
        let parent =
            std::env::temp_dir().join(format!("vellum-appearance-backup-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let value = json!({"version":1,"activeThemeId":"vellum-default","theme":"system","material":"translucent","opacity":0.72,"blurLevel":12,"wallpaperSource":"custom","customWallpaperPath":"/private/example.png","opacityOverride":true});
        repo.save_view_preferences("appearance.global".into(), value.to_string())
            .unwrap();
        let records = serialize_records(&root.database()).unwrap();
        let appearance = &records["settings/preferences.json"]["values"]["appearance"];
        assert_eq!(appearance["theme"], "system");
        assert_eq!(appearance["material"], "translucent");
        assert_eq!(appearance["blurLevel"], 12.0);
        assert!(appearance["customWallpaperPath"].is_null());
        assert!(!appearance.to_string().contains("/private/"));
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn serializes_activity_and_last_workspace_preferences() {
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-prefs-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let workspace = repo
            .create_workspace(space.id.clone(), "Study".into())
            .unwrap();
        repo.set_last_opened_workspace(space.id.clone(), workspace.id.clone())
            .unwrap();
        let preferences = json!({"version":1,"trackingEnabled":true,"idleDetectionEnabled":false,"idleThresholdMinutes":15});
        repo.save_view_preferences("activity-tracking.global".into(), preferences.to_string())
            .unwrap();
        let shortcuts = json!({"version":1,"overrides":{"search.open":{"key":"j","primary":true,"shift":true},"navigation.tasks":null}});
        repo.save_view_preferences("shortcuts.global".into(), shortcuts.to_string()).unwrap();
        let folders = json!({"version":1,"folders":[{"id":uuid::Uuid::new_v4().to_string(),"name":"Research","order":0,"expanded":false}],"spaces":[{"id":space.id,"folderId":null,"order":0}]});
        repo.save_view_preferences("sidebar.space-folders".into(), folders.to_string()).unwrap();
        let records = serialize_records(&root.database()).unwrap();
        assert_eq!(
            records["settings/preferences.json"]["values"]["activityTracking"],
            preferences
        );
        assert_eq!(
            records["settings/preferences.json"]["values"]["lastWorkspaceBySpace"][&space.id],
            workspace.id
        );
        assert_eq!(records["settings/preferences.json"]["values"]["shortcutOverrides"], shortcuts);
        assert_eq!(records["settings/preferences.json"]["values"]["spaceFolders"], folders);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn dashboard_scope_rejects_missing_and_cross_space_references() {
        use crate::space_export::{WidgetReference, WidgetReferenceDeclaration};
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-dashboard-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let first = repo.create_space("First".into()).unwrap();
        let second = repo.create_space("Second".into()).unwrap();
        let note_a = repo.create_note(first.id.clone(), "A".into()).unwrap();
        let note_b = repo.create_note(second.id.clone(), "B".into()).unwrap();
        let goal = uuid::Uuid::new_v4().to_string();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        db.execute("INSERT INTO study_goals(id,name,space_id,period,target_duration,enabled,created_at,updated_at) VALUES(?1,'Goal',?2,'daily',60,1,1,1)", rusqlite::params![goal, second.id]).unwrap();
        let declaration = WidgetReferenceDeclaration {
            widget_type: "studyGoalProgress".into(),
            widget_version: 1,
            reference_contract_version: 1,
            references: vec![
                WidgetReference {
                    pointer: "/noteId".into(),
                    target: "note".into(),
                    required: true,
                    on_missing: "unresolved".into(),
                },
                WidgetReference {
                    pointer: "/goalId".into(),
                    target: "goal".into(),
                    required: true,
                    on_missing: "unresolved".into(),
                },
            ],
        };
        let widget = |note: &str, goal_id: &str| json!({"widgets":[{"id":"widget","type":"studyGoalProgress","configuration":{"noteId":note,"goalId":goal_id}}]});
        let global = widget(&note_a.id, &goal);
        db.execute(
            "INSERT INTO app_preferences(key,value,updated_at) VALUES('dashboard.global',?1,1)",
            [global.to_string()],
        )
        .unwrap();
        let out =
            serialize_records_with_declarations(&root.database(), &[declaration.clone()]).unwrap();
        assert_eq!(out["records/dashboards.json"]["items"][0]["layout"], global);
        let key = format!("dashboard.space.{}", second.id);
        let scoped = widget(&note_b.id, &goal);
        db.execute(
            "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,1)",
            rusqlite::params![key, scoped.to_string()],
        )
        .unwrap();
        let out =
            serialize_records_with_declarations(&root.database(), &[declaration.clone()]).unwrap();
        assert!(
            out["records/dashboards.json"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["layout"] == scoped)
        );
        db.execute(
            "UPDATE app_preferences SET value=?1 WHERE key=?2",
            rusqlite::params![widget(&note_a.id, &goal).to_string(), key],
        )
        .unwrap();
        let out =
            serialize_records_with_declarations(&root.database(), &[declaration.clone()]).unwrap();
        let scoped_widget = out["records/dashboards.json"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["spaceId"] == second.id)
            .unwrap();
        assert_eq!(
            scoped_widget["layout"]["widgets"][0]["configuration"]["noteId"],
            Value::Null
        );
        assert_eq!(
            scoped_widget["layout"]["widgets"][0]["unresolvedReferences"][0]["sourceId"],
            note_a.id
        );
        let missing_goal = uuid::Uuid::new_v4().to_string();
        db.execute(
            "UPDATE app_preferences SET value=?1 WHERE key=?2",
            rusqlite::params![widget(&note_b.id, &missing_goal).to_string(), key],
        )
        .unwrap();
        let out = serialize_records_with_declarations(&root.database(), &[declaration]).unwrap();
        let scoped_widget = out["records/dashboards.json"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["spaceId"] == second.id)
            .unwrap();
        assert_eq!(
            scoped_widget["layout"]["widgets"][0]["configuration"]["goalId"],
            Value::Null
        );
        assert_eq!(
            scoped_widget["layout"]["widgets"][0]["unresolvedReferences"][0]["sourceId"],
            missing_goal
        );
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn current_persisted_dashboard_widgets_are_not_misclassified_as_undeclared() {
        use crate::{
            backup_foundation::WriterGate, library_root::LibraryRoot, persistence::Repository,
        };
        let parent =
            std::env::temp_dir().join(format!("vellum-real-dashboard-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Dashboard scope".into()).unwrap();
        let global = json!({"schemaVersion":1,"widgets":[
            {"instanceId":"quickActions-7","type":"quickActions","position":{"x":0,"y":0,"width":12,"height":1},"configuration":{"showCreateTask":true,"showCreateEvent":true}},
            {"instanceId":"upcoming-1","type":"upcomingTasks","position":{"x":0,"y":1,"width":4,"height":3},"configuration":{"limit":5,"includeDeadlines":true}},
            {"instanceId":"recent-1","type":"recentDocuments","position":{"x":4,"y":1,"width":4,"height":3},"configuration":{"limit":5}},
            {"instanceId":"spaces-1","type":"spaces","position":{"x":0,"y":4,"width":4,"height":3},"configuration":{"limit":8,"includeArchived":false}},
            {"instanceId":"continue-1","type":"continueWorking","position":{"x":8,"y":1,"width":4,"height":3},"configuration":{"showWorkspaceName":true}},
            {"instanceId":"notes-1","type":"recentNotes","position":{"x":4,"y":4,"width":8,"height":3},"configuration":{"limit":5}}
        ]});
        let space_layout = json!({"schemaVersion":1,"widgets":[
            {"instanceId":"goal-progress-older","type":"studyGoalProgress","position":{"x":0,"y":0,"width":4,"height":2},"configuration":{"limit":3,"goalId":"00000000-0000-4000-8000-000000000001"}}
        ]});
        repo.save_view_preferences("dashboard.global".into(), global.to_string())
            .unwrap();
        repo.save_view_preferences(
            format!("dashboard.space.{}", space.id),
            space_layout.to_string(),
        )
        .unwrap();
        let records = serialize_records_with_inventory(&root.database(), &[], None).unwrap();
        let dashboards = records["records/dashboards.json"]["items"]
            .as_array()
            .unwrap();
        let global_record = dashboards
            .iter()
            .find(|item| item["spaceId"].is_null())
            .unwrap();
        assert_eq!(global_record["layout"], global);
        let space_record = dashboards
            .iter()
            .find(|item| item["spaceId"] == space.id)
            .unwrap();
        let widget = &space_record["layout"]["widgets"][0];
        assert_eq!(widget["instanceId"], "goal-progress-older");
        assert_eq!(widget["type"], "studyGoalProgress");
        assert!(widget["configuration"]["goalId"].is_null());
        assert_eq!(
            widget["unresolvedReferences"][0]["sourceId"],
            "00000000-0000-4000-8000-000000000001"
        );
        assert_eq!(
            widget["unresolvedReferences"][0]["reason"],
            "missing-or-out-of-scope"
        );
        drop(repo);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn preserves_workspace_trees_and_dashboard_references() {
        use crate::space_export::{WidgetReference, WidgetReferenceDeclaration};
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-layout-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let note = repo.create_note(space.id.clone(), "Draft".into()).unwrap();
        let first = repo
            .create_workspace(space.id.clone(), "First".into())
            .unwrap();
        let second = repo
            .create_workspace(space.id.clone(), "Second".into())
            .unwrap();
        let pdf = uuid::Uuid::new_v4().to_string();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        db.execute("INSERT INTO documents(id,kind,title,relative_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','PDF','file.pdf','{}','managed',1,1)", [&pdf]).unwrap();
        db.execute(
            "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)",
            rusqlite::params![space.id, pdf],
        )
        .unwrap();
        let layout = json!({"version":1,"root":{"id":"split","direction":"horizontal","ratio":0.4,"children":[{"id":"pane-1","tabs":[{"id":"tab-1","resourceKind":"note","resourceId":note.id}],"activeTabId":"tab-1"},{"id":"pane-2","tabs":[{"id":"tab-2","resourceKind":"pdf","resourceId":pdf,"viewState":{"page":7}}],"activeTabId":"tab-2"}]}});
        db.execute(
            "UPDATE workspaces SET state_json=?1 WHERE id=?2",
            rusqlite::params![layout.to_string(), first.id],
        )
        .unwrap();
        let dashboard = json!({"widgets":[{"id":"widget-1","type":"test","x":1,"y":2,"configuration":{"noteId":note.id}}]});
        db.execute(
            "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,1)",
            rusqlite::params![
                format!("dashboard.space.{}", space.id),
                dashboard.to_string()
            ],
        )
        .unwrap();
        let declaration = WidgetReferenceDeclaration {
            widget_type: "test".into(),
            widget_version: 1,
            reference_contract_version: 1,
            references: vec![WidgetReference {
                pointer: "/noteId".into(),
                target: "note".into(),
                required: true,
                on_missing: "unresolved".into(),
            }],
        };
        let records =
            serialize_records_with_declarations(&root.database(), &[declaration]).unwrap();
        let workspaces = records["records/workspaces.json"]["items"]
            .as_array()
            .unwrap();
        assert_eq!(workspaces.len(), 2);
        assert!(
            workspaces
                .iter()
                .any(|w| w["id"] == first.id && w["layout"] == layout)
        );
        assert!(workspaces.iter().any(|w| w["id"] == second.id));
        assert_eq!(
            records["records/dashboards.json"]["items"][0]["layout"],
            dashboard
        );
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn serializes_space_note_and_association_without_machine_paths() {
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-records-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let note = repo.create_note(space.id.clone(), "Draft".into()).unwrap();
        let records = serialize_records(&root.database()).unwrap();
        assert_eq!(records["records/spaces.json"]["items"][0]["id"], space.id);
        assert_eq!(records["records/notes.json"]["items"][0]["id"], note.id);
        assert_eq!(
            records["records/space-documents.json"]["items"][0]["spaceId"],
            space.id
        );
        assert!(
            !serde_json::to_string(&records)
                .unwrap()
                .contains(&parent.to_string_lossy().to_string())
        );
        std::fs::remove_dir_all(parent).unwrap();
    }
}
