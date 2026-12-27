//! Database-only comparison of reconstructed rows with validated portable records.
//! No resource bytes are read or implied to be verified here.
use crate::backup_inspection::ValidatedBackup;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Debug, Clone, Serialize)]
pub(crate) struct RecordCount {
    pub category: String,
    pub expected: usize,
    pub actual: usize,
}
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Difference {
    pub category: String,
    pub record: String,
    pub field: String,
    pub kind: String,
}
#[derive(Debug, Clone, Serialize)]
pub(crate) struct EquivalenceReport {
    pub counts: Vec<RecordCount>,
    pub transformations: Vec<String>,
    pub omissions: Vec<Value>,
    pub differences: Vec<Difference>,
    pub truncated: bool,
}
impl EquivalenceReport {
    fn add(&mut self, category: &str, record: &str, field: &str, kind: &str) {
        if self.differences.len() < 256 {
            self.differences.push(Difference {
                category: category.into(),
                record: record.into(),
                field: field.into(),
                kind: kind.into(),
            });
        } else {
            self.truncated = true;
        }
    }
    pub(crate) fn equivalent(&self) -> bool {
        self.differences.is_empty() && !self.truncated
    }
}
fn cancel(flag: &AtomicBool) -> Result<(), String> {
    if flag.load(Ordering::Acquire) {
        Err("Equivalence verification cancelled.".into())
    } else {
        Ok(())
    }
}
fn items<'a>(backup: &'a ValidatedBackup, path: &str) -> Result<&'a [Value], String> {
    backup
        .records()
        .get(path)
        .and_then(|v| v["items"].as_array())
        .map(Vec::as_slice)
        .ok_or_else(|| format!("Missing records: {path}"))
}
fn key(item: &Value, fields: &[&str]) -> Result<String, String> {
    fields
        .iter()
        .map(|f| {
            item.get(*f)
                .and_then(Value::as_str)
                .ok_or_else(|| format!("Missing record key {f}"))
        })
        .collect::<Result<Vec<_>, _>>()
        .map(|v| v.join("/"))
}
fn read_rows(db: &Connection, sql: &str, flag: &AtomicBool) -> Result<Vec<Value>, String> {
    let mut statement = db.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = statement.query([]).map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        cancel(flag)?;
        let raw: String = row.get(0).map_err(|e| e.to_string())?;
        result.push(serde_json::from_str(&raw).map_err(|e| format!("Invalid staged JSON: {e}"))?);
    }
    Ok(result)
}
fn compare_value(
    report: &mut EquivalenceReport,
    cat: &str,
    id: &str,
    path: &str,
    expected: &Value,
    actual: &Value,
) {
    if expected == actual {
        return;
    }
    match (expected, actual) {
        (Value::Object(a), Value::Object(b)) => {
            let keys: BTreeSet<_> = a.keys().chain(b.keys()).collect();
            for k in keys {
                let p = format!("{path}/{}", k.replace('~', "~0").replace('/', "~1"));
                match (a.get(k), b.get(k)) {
                    (Some(x), Some(y)) => compare_value(report, cat, id, &p, x, y),
                    (Some(_), None) => report.add(cat, id, &p, "missing field"),
                    (None, Some(_)) => report.add(cat, id, &p, "unexpected field"),
                    _ => {}
                }
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                report.add(cat, id, path, "array length differs");
            }
            for (i, (x, y)) in a.iter().zip(b).enumerate() {
                compare_value(report, cat, id, &format!("{path}/{i}"), x, y);
            }
        }
        _ => report.add(cat, id, path, "value differs"),
    }
}
fn compare_records(
    report: &mut EquivalenceReport,
    cat: &str,
    expected: Vec<Value>,
    actual: Vec<Value>,
    keys: &[&str],
) -> Result<(), String> {
    report.counts.push(RecordCount {
        category: cat.into(),
        expected: expected.len(),
        actual: actual.len(),
    });
    let mut exp = BTreeMap::new();
    let mut act = BTreeMap::new();
    for value in expected {
        let k = key(&value, keys)?;
        if exp.insert(k.clone(), value).is_some() {
            report.add(cat, &k, "/", "duplicate expected record");
        }
    }
    for value in actual {
        let k = key(&value, keys)?;
        if act.insert(k.clone(), value).is_some() {
            report.add(cat, &k, "/", "duplicate reconstructed record");
        }
    }
    for (id, value) in &exp {
        if let Some(row) = act.get(id) {
            compare_value(report, cat, id, "", value, row);
        } else {
            report.add(cat, id, "/", "missing record");
        }
    }
    for id in act.keys() {
        if !exp.contains_key(id) {
            report.add(cat, id, "/", "unexpected record");
        }
    }
    Ok(())
}
fn normalized(
    record: &Value,
    fields: &[&str],
    report: &mut EquivalenceReport,
    cat: &str,
) -> Result<Value, String> {
    let object = record.as_object().ok_or("Invalid portable record")?;
    let id = record
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("association");
    for k in object.keys() {
        if !fields.contains(&k.as_str()) {
            report.add(cat, id, &format!("/{k}"), "unsupported portable field");
        }
    }
    let mut out = serde_json::Map::new();
    for field in fields {
        out.insert(
            (*field).into(),
            record.get(*field).cloned().unwrap_or(Value::Null),
        );
    }
    Ok(Value::Object(out))
}

pub(crate) fn compare(
    db: &Connection,
    backup: &ValidatedBackup,
    flag: &AtomicBool,
) -> Result<EquivalenceReport, String> {
    let mut report = EquivalenceReport {
        counts: Vec::new(),
        transformations: vec![
            "Preference timestamps are absent from format v1 and reconstructed as zero.".into(),
            "Included resources use generated relative paths; external references remain unresolved.".into(),
            "Interrupted sessions and segments close at persisted checkpoints without recalculating durations.".into(),
            "Missing optional document display fields use the reconstruction defaults; absent nullable fields compare as null.".into(),
        ],
        omissions: backup.omissions().to_vec(),
        differences: Vec::new(),
        truncated: false,
    };
    let specs: &[(&str, &str, &[&str], &[&str])] = &[
        (
            "records/spaces.json",
            "SELECT json_object('id',id,'name',name,'archived',json(CASE archived WHEN 1 THEN 'true' ELSE 'false' END),'metadata',json(metadata_json),'createdAt',created_at,'updatedAt',updated_at) FROM spaces",
            &[
                "id",
                "name",
                "archived",
                "metadata",
                "createdAt",
                "updatedAt",
            ],
            &["id"],
        ),
        (
            "records/collections.json",
            "SELECT json_object('id',id,'spaceId',space_id,'name',name,'parentId',parent_id,'createdAt',created_at,'updatedAt',updated_at) FROM space_collections",
            &[
                "id",
                "spaceId",
                "name",
                "parentId",
                "createdAt",
                "updatedAt",
            ],
            &["id"],
        ),
        (
            "records/space-documents.json",
            "SELECT json_object('spaceId',space_id,'documentId',document_id,'collectionId',collection_id,'createdAt',created_at) FROM space_documents",
            &["spaceId", "documentId", "collectionId", "createdAt"],
            &["spaceId", "documentId"],
        ),
        (
            "records/workspaces.json",
            "SELECT json_object('id',id,'spaceId',space_id,'name',name,'layoutVersion',version,'layout',json(state_json),'createdAt',created_at,'updatedAt',updated_at,'lastOpenedAt',last_opened_at) FROM workspaces",
            &[
                "id",
                "spaceId",
                "name",
                "layoutVersion",
                "layout",
                "createdAt",
                "updatedAt",
                "lastOpenedAt",
            ],
            &["id"],
        ),
        (
            "records/tasks.json",
            "SELECT json_object('id',id,'spaceId',space_id,'title',title,'description',description,'status',status,'priority',priority,'dueDate',due_date,'scheduledStart',scheduled_start,'scheduledEnd',scheduled_end,'createdAt',created_at,'updatedAt',updated_at,'completedAt',completed_at) FROM tasks",
            &[
                "id",
                "spaceId",
                "title",
                "description",
                "status",
                "priority",
                "dueDate",
                "scheduledStart",
                "scheduledEnd",
                "createdAt",
                "updatedAt",
                "completedAt",
            ],
            &["id"],
        ),
        (
            "records/calendar-events.json",
            "SELECT json_object('id',id,'spaceId',space_id,'title',title,'description',description,'startAt',start_at,'endAt',end_at,'allDay',json(CASE all_day WHEN 1 THEN 'true' ELSE 'false' END),'recurrence',json(COALESCE(recurrence_json,'null')),'createdAt',created_at,'updatedAt',updated_at) FROM calendar_events",
            &[
                "id",
                "spaceId",
                "title",
                "description",
                "startAt",
                "endAt",
                "allDay",
                "recurrence",
                "createdAt",
                "updatedAt",
            ],
            &["id"],
        ),
        (
            "records/reminders.json",
            "SELECT json_object('id',id,'itemKind',item_kind,'itemId',item_id,'triggerAt',trigger_at,'offsetSeconds',offset_seconds,'deliveryState',delivery_state,'createdAt',created_at,'updatedAt',updated_at) FROM reminders",
            &["id", "itemKind", "itemId", "triggerAt", "offsetSeconds", "deliveryState", "createdAt", "updatedAt"],
            &["id"],
        ),
        ("records/tags.json", "SELECT json_object('id',id,'name',name,'color',color,'createdAt',created_at,'updatedAt',updated_at) FROM tags", &["id","name","color","createdAt","updatedAt"], &["id"]),
        ("records/resource-tags.json", "SELECT json_object('resourceKind',resource_kind,'resourceId',resource_id,'tagId',tag_id,'createdAt',created_at) FROM resource_tags", &["resourceKind","resourceId","tagId","createdAt"], &["resourceKind","resourceId","tagId"]),
        ("records/favorites.json", "SELECT json_object('resourceKind',resource_kind,'resourceId',resource_id,'createdAt',created_at) FROM favorites", &["resourceKind","resourceId","createdAt"], &["resourceKind","resourceId"]),
        ("records/note-templates.json", "SELECT json_object('id',id,'spaceId',space_id,'title',title,'content',content,'favorite',json(CASE favorite WHEN 1 THEN 'true' ELSE 'false' END),'useCount',use_count,'lastUsedAt',last_used_at,'createdAt',created_at,'updatedAt',updated_at) FROM note_templates", &["id","spaceId","title","content","favorite","useCount","lastUsedAt","createdAt","updatedAt"], &["id"]),
        (
            "records/study-goals.json",
            "SELECT json_object('id',id,'spaceId',space_id,'name',name,'period',period,'targetDuration',target_duration,'enabled',json(CASE enabled WHEN 1 THEN 'true' ELSE 'false' END),'createdAt',created_at,'updatedAt',updated_at) FROM study_goals",
            &[
                "id",
                "spaceId",
                "name",
                "period",
                "targetDuration",
                "enabled",
                "createdAt",
                "updatedAt",
            ],
            &["id"],
        ),
        (
            "records/activity/sessions.json",
            "SELECT json_object('id',id,'spaceId',space_id,'spaceNameSnapshot',space_name_snapshot,'workspaceId',workspace_id,'startedAt',started_at,'endedAt',ended_at,'activeDuration',active_duration,'pausedDuration',paused_duration,'source',source,'metadata',json(metadata_json),'legacySource',legacy_source,'createdAt',created_at,'updatedAt',updated_at) FROM study_sessions",
            &[
                "id",
                "spaceId",
                "spaceNameSnapshot",
                "workspaceId",
                "startedAt",
                "endedAt",
                "activeDuration",
                "pausedDuration",
                "source",
                "metadata",
                "legacySource",
                "createdAt",
                "updatedAt",
            ],
            &["id"],
        ),
        (
            "records/activity/segments.json",
            "SELECT json_object('id',id,'sessionId',session_id,'startedAt',started_at,'endedAt',ended_at,'lastCheckpointAt',last_checkpoint_at) FROM study_session_segments",
            &[
                "id",
                "sessionId",
                "startedAt",
                "endedAt",
                "lastCheckpointAt",
            ],
            &["id"],
        ),
    ];
    let segments = items(backup, "records/activity/segments.json")?;
    for (path, sql, fields, keys) in specs {
        if matches!(*path, "records/tags.json" | "records/resource-tags.json" | "records/favorites.json" | "records/note-templates.json") && !backup.records().contains_key(*path) { continue; }
        cancel(flag)?;
        let mut expected = Vec::new();
        for record in items(backup, path)? {
            cancel(flag)?;
            let mut value = normalized(record, fields, &mut report, path)?;
            if *path == "records/activity/segments.json" && value["endedAt"].is_null() {
                value["endedAt"] = value["lastCheckpointAt"].clone();
            }
            if *path == "records/activity/sessions.json" && value["endedAt"].is_null() {
                let start = value["startedAt"].as_i64().ok_or("Session start missing")?;
                let updated = value["updatedAt"]
                    .as_i64()
                    .ok_or("Session update missing")?;
                let id = record["id"].as_str().ok_or("Session ID missing")?;
                let checkpoint = segments
                    .iter()
                    .filter(|s| s["sessionId"] == id && s["endedAt"].is_null())
                    .filter_map(|s| s["lastCheckpointAt"].as_i64())
                    .max()
                    .unwrap_or(start);
                value["endedAt"] = json!(start.max(updated).max(checkpoint));
            }
            expected.push(value);
        }
        compare_records(&mut report, path, expected, read_rows(db, sql, flag)?, keys)?;
    }
    compare_resources(&mut report, db, backup, flag)?;
    compare_preferences(&mut report, db, backup, flag)?;
    for table in ["workspace_layouts", "import_commits"] {
        cancel(flag)?;
        let count: i64 = db
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        report.counts.push(RecordCount {
            category: table.into(),
            expected: 0,
            actual: count as usize,
        });
        if count != 0 {
            report.add(table, "*", "/", "unexpected records");
        }
    }
    Ok(report)
}
fn compare_resources(
    report: &mut EquivalenceReport,
    db: &Connection,
    backup: &ValidatedBackup,
    flag: &AtomicBool,
) -> Result<(), String> {
    let sql = "SELECT json_object('id',id,'kind',kind,'title',title,'relativePath',relative_path,'externalPath',external_path,'metadata',json(metadata_json),'createdAt',created_at,'updatedAt',updated_at,'storageMode',storage_mode,'contentHash',content_hash,'sourceMetadata',json(source_metadata_json)) FROM documents";
    let actual = read_rows(db, sql, flag)?;
    for (path, kind) in [
        ("records/notes.json", "note"),
        ("records/documents.json", "document"),
    ] {
        let mut expected = Vec::new();
        let allowed: &[&str] = if kind == "note" {
            &[
                "id",
                "title",
                "createdAt",
                "updatedAt",
                "resourcePath",
                "availability",
                "sha256",
            ]
        } else {
            &[
                "id",
                "title",
                "createdAt",
                "updatedAt",
                "resourcePath",
                "availability",
                "sha256",
                "storageMode",
                "originalFilename",
                "fileType",
                "mediaType",
                "size",
                "reference",
                "importResolution",
                "annotations",
            ]
        };
        for record in items(backup, path)? {
            cancel(flag)?;
            let id = record["id"].as_str().ok_or("Resource ID missing")?;
            for k in record.as_object().ok_or("Resource record invalid")?.keys() {
                if !allowed.contains(&k.as_str()) {
                    report.add(path, id, &format!("/{k}"), "unsupported portable field");
                }
            }
            if kind == "document" {
                let expected_annotations = record.get("annotations").cloned().unwrap_or(json!([]));
                let actual_annotations = json!(crate::persistence::portable_pdf_annotations(db, id)?);
                compare_value(report, path, id, "/annotations", &expected_annotations, &actual_annotations);
            }
            let payload = record["resourcePath"].as_str();
            let descriptor = payload
                .map(|p| backup.payloads().get(p).ok_or("Missing payload descriptor"))
                .transpose()?;
            let hash = record["sha256"]
                .as_str()
                .or_else(|| descriptor.map(|(_, h)| h.as_str()));
            let mode = if payload.is_some() || kind == "note" {
                "managed"
            } else {
                record["storageMode"]
                    .as_str()
                    .ok_or("Missing storage mode")?
            };
            let relative = if payload.is_none() {
                None
            } else if kind == "note" {
                Some(format!("{id}.md"))
            } else {
                Some(format!(
                    "sha256/{}.bin",
                    hash.ok_or("Missing payload hash")?
                ))
            };
            let availability = record["availability"]
                .as_str()
                .unwrap_or(if payload.is_some() {
                    "included"
                } else {
                    "source-missing"
                });
            let metadata = if kind == "note" {
                json!({"availability":availability})
            } else {
                let mut m = serde_json::Map::new();
                for field in [
                    "originalFilename",
                    "fileType",
                    "mediaType",
                    "size",
                    "reference",
                    "importResolution",
                ] {
                    if let Some(v) = record.get(field) {
                        m.insert(field.into(), v.clone());
                    }
                }
                m.entry("originalFilename").or_insert(json!("document.bin"));
                m.entry("fileType").or_insert(json!("bin"));
                m.entry("size")
                    .or_insert(json!(descriptor.map(|(s, _)| *s).unwrap_or(0)));
                m.insert("availability".into(), json!(availability));
                if mode == "referenced" {
                    m.entry("importResolution").or_insert(json!("unresolved"));
                    m.insert("restoreResolution".into(), json!("unresolved"));
                }
                Value::Object(m)
            };
            expected.push(json!({"id":id,"kind":kind,"title":record["title"],"relativePath":relative,"externalPath":null,"metadata":metadata,"createdAt":record["createdAt"],"updatedAt":record["updatedAt"],"storageMode":mode,"contentHash":hash,"sourceMetadata":{}}));
        }
        let actual_kind = actual
            .iter()
            .filter(|row| row["kind"] == kind)
            .cloned()
            .collect();
        compare_records(report, path, expected, actual_kind, &["id"])?;
    }
    for row in &actual {
        if !matches!(row["kind"].as_str(), Some("note" | "document")) {
            report.add(
                "resources",
                row["id"].as_str().unwrap_or("unknown"),
                "/kind",
                "unexpected resource kind",
            );
        }
    }
    Ok(())
}

fn compare_preferences(
    report: &mut EquivalenceReport,
    db: &Connection,
    backup: &ValidatedBackup,
    flag: &AtomicBool,
) -> Result<(), String> {
    let values = backup.records()["settings/preferences.json"]["values"]
        .as_object()
        .ok_or("Preferences missing")?;
    let mut expected = BTreeMap::<String, Value>::new();
    if let Some(id) = values.get("activeSpaceId").and_then(Value::as_str) {
        expected.insert("active_space_id".into(), json!(id));
    }
    for (field, key) in [
        ("appearance", "appearance.global"),
        ("activityTracking", "activity-tracking.global"),
        ("tasksGlobal", "view.tasks.global"),
        ("calendarGlobal", "view.calendar.global"),
        ("sidebar", "sidebar.global"),
        ("shortcutOverrides", "shortcuts.global"),
    ] {
        if let Some(value) = values.get(field) {
            expected.insert(key.into(), value.clone());
        }
    }
    for (field, prefix) in [
        ("tasksBySpace", "view.tasks.space."),
        ("calendarBySpace", "view.calendar.space."),
    ] {
        if let Some(map) = values.get(field).and_then(Value::as_object) {
            for (space, value) in map {
                expected.insert(format!("{prefix}{space}"), value.clone());
            }
        }
    }
    expected.insert(
        "appearance.css-snippets".into(),
        json!({"version":1,"items":backup.records()["settings/snippets.json"]["items"]}),
    );
    for dashboard in items(backup, "records/dashboards.json")? {
        let name = dashboard["spaceId"]
            .as_str()
            .map(|s| format!("dashboard.space.{s}"))
            .unwrap_or("dashboard.global".into());
        for field in dashboard
            .as_object()
            .ok_or("Invalid dashboard record")?
            .keys()
        {
            if field != "spaceId" && field != "layout" {
                report.add(
                    "records/dashboards.json",
                    &name,
                    &format!("/{field}"),
                    "unsupported portable field",
                );
            }
        }
        if expected
            .insert(name.clone(), dashboard["layout"].clone())
            .is_some()
        {
            report.add("preferences", &name, "/", "duplicate portable key");
        }
    }
    let mut actual = BTreeMap::new();
    let mut stmt = db
        .prepare("SELECT key,value,updated_at FROM app_preferences")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        cancel(flag)?;
        let key: String = row.get(0).map_err(|e| e.to_string())?;
        let raw: String = row.get(1).map_err(|e| e.to_string())?;
        let updated: i64 = row.get(2).map_err(|e| e.to_string())?;
        if updated != 0 {
            report.add("preferences", &key, "/updatedAt", "unexpected timestamp");
        }
        let value = if key == "active_space_id" {
            json!(raw)
        } else {
            match serde_json::from_str(&raw) {
                Ok(value) => value,
                Err(_) => {
                    report.add("preferences", &key, "/", "invalid JSON");
                    Value::String(raw)
                }
            }
        };
        actual.insert(key, value);
    }
    report.counts.push(RecordCount {
        category: "preferences".into(),
        expected: expected.len(),
        actual: actual.len(),
    });
    report.counts.push(RecordCount {
        category: "records/dashboards.json".into(),
        expected: items(backup, "records/dashboards.json")?.len(),
        actual: actual
            .keys()
            .filter(|key| *key == "dashboard.global" || key.starts_with("dashboard.space."))
            .count(),
    });
    report.counts.push(RecordCount {
        category: "settings/snippets.json".into(),
        expected: backup.records()["settings/snippets.json"]["items"]
            .as_array()
            .map_or(0, Vec::len),
        actual: actual
            .get("appearance.css-snippets")
            .and_then(|v| v["items"].as_array())
            .map_or(0, Vec::len),
    });
    for (key, value) in &expected {
        match actual.get(key) {
            Some(found) => compare_value(report, "preferences", key, "", value, found),
            None => report.add("preferences", key, "/", "missing record"),
        }
    }
    for key in actual.keys() {
        if !expected.contains_key(key) {
            report.add("preferences", key, "/", "unexpected record");
        }
    }
    let mut exp = Vec::new();
    if let Some(map) = values
        .get("lastWorkspaceBySpace")
        .and_then(Value::as_object)
    {
        for (space, id) in map {
            exp.push(json!({"spaceId":space,"workspaceId":id}));
        }
    }
    let act = read_rows(
        db,
        "SELECT json_object('spaceId',space_id,'workspaceId',last_opened_workspace_id) FROM space_workspace_preferences",
        flag,
    )?;
    compare_records(report, "lastWorkspaceBySpace", exp, act, &["spaceId"])
}
