use crate::{backup_foundation::WriterGate, library_root::LibraryRoot, persistence::Repository};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const MAX_PACKAGE: u64 = 10 * 1024 * 1024;
const MAX_SCHEME: usize = 2 * 1024 * 1024;
const FORMAT: &str = "org.vellum.configuration-scheme";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemeManifest {
    pub format: String,
    pub format_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub preview: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemeDocument {
    pub manifest: SchemeManifest,
    pub categories: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_data: Option<Vec<u8>>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemePreview {
    pub manifest: SchemeManifest,
    pub categories: Vec<String>,
    pub space_layouts: usize,
    pub note_templates: usize,
    pub document: SchemeDocument,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledScheme {
    pub id: String,
    pub name: String,
    pub author: String,
    pub description: String,
    pub categories: Vec<String>,
}

fn validate_document(value: &Value) -> Result<SchemeDocument, String> {
    let document: SchemeDocument = serde_json::from_value(value.clone())
        .map_err(|e| format!("Invalid scheme document: {e}"))?;
    let m = &document.manifest;
    if m.format != FORMAT
        || m.format_version != 1
        || !valid_id(&m.id)
        || m.name.trim().is_empty()
        || m.name.len() > 120
        || m.author.len() > 120
        || m.description.len() > 2000
        || [m.name.as_str(), m.author.as_str(), m.description.as_str()]
            .iter()
            .any(|text| {
                text.starts_with('/')
                    || text.starts_with('\\')
                    || text.as_bytes().get(1) == Some(&b':')
                    || text.to_ascii_lowercase().contains("file://")
            })
        || m.preview
            .as_deref()
            .is_some_and(|path| path != "preview.png")
        || document.preview_data.as_ref().is_some_and(|bytes| {
            bytes.len() > 512 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        })
        || m.preview.is_some() != document.preview_data.is_some()
    {
        return Err("Unsupported or invalid configuration scheme manifest.".into());
    }
    const CATEGORIES: &[&str] = &[
        "globalDashboard",
        "spaceDashboard",
        "shortcuts",
        "editorAppearance",
        "taskView",
        "calendarView",
        "sidebar",
        "noteTemplates",
    ];
    if document
        .categories
        .keys()
        .any(|key| !CATEGORIES.contains(&key.as_str()))
    {
        return Err("Scheme contains an unsupported configuration category.".into());
    }
    if serde_json::to_vec(&document)
        .map_err(|e| e.to_string())?
        .len()
        > MAX_SCHEME
    {
        return Err("Configuration scheme exceeds 2 MB.".into());
    }
    sanitize_value(&Value::Object(document.categories.clone()))?;
    if let Some(value) = document.categories.get("shortcuts") {
        crate::persistence::validate_shortcut_preferences(value)?;
    }
    for key in ["globalDashboard", "spaceDashboard"] {
        if let Some(raw) = document.categories.get(key) {
            if key == "spaceDashboard" {
                for item in raw
                    .as_array()
                    .ok_or("Reusable Space layouts must be an array.")?
                {
                    validate_layout(
                        item.get("layout")
                            .ok_or("A reusable Space layout is missing its layout record.")?,
                    )?;
                }
            } else {
                validate_layout(raw)?;
            }
        }
    }
    if let Some(value) = document.categories.get("sidebar") {
        let object = value.as_object().ok_or("Sidebar settings are invalid.")?;
        if object
            .keys()
            .any(|key| !["open", "width"].contains(&key.as_str()))
            || !object.get("open").is_some_and(Value::is_boolean)
            || object
                .get("width")
                .is_none_or(|v| !v.as_u64().is_some_and(|n| (176..=320).contains(&n)))
        {
            return Err("Sidebar settings are invalid.".into());
        }
    }
    for (category, keys) in [
        (
            "editorAppearance",
            &[
                "version",
                "fontFamily",
                "fontSize",
                "lineHeight",
                "paragraphSpacing",
                "contentWidth",
                "defaultMode",
                "showBacklinks",
                "codeFontFamily",
                "codeFontSize",
                "showCodeLineNumbers",
                "wrapCodeLines",
            ][..],
        ),
        (
            "taskView",
            &[
                "version",
                "groupBy",
                "sortBy",
                "sortDirection",
                "density",
                "visible",
                "showCompleted",
            ][..],
        ),
        (
            "calendarView",
            &[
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
            ][..],
        ),
    ] {
        if let Some(value) = document.categories.get(category) {
            let object = value
                .as_object()
                .ok_or("View preferences must be an object.")?;
            if object.keys().any(|key| !keys.contains(&key.as_str())) {
                return Err(
                    "Configuration category contains unsupported preference fields.".into(),
                );
            }
        }
    }
    if let Some(value) = document.categories.get("calendarView") {
        if value.get("spaceFilter").is_some_and(|filter| {
            filter
                .as_str()
                .is_none_or(|value| value != "all" && value != "none")
        }) {
            return Err("Portable Calendar preferences cannot target a specific Space.".into());
        }
    }
    if let Some(value) = document.categories.get("noteTemplates") {
        let items = value.as_array().ok_or("Note templates must be an array.")?;
        if items.len() > 100 {
            return Err("A scheme may include up to 100 note templates.".into());
        }
        for item in items {
            if item.as_object().is_none_or(|object| {
                object
                    .keys()
                    .any(|key| !["title", "content"].contains(&key.as_str()))
            }) {
                return Err("Scheme template contains unsupported fields.".into());
            }
            let title = item["title"]
                .as_str()
                .ok_or("A scheme template is missing its title.")?;
            let content = item["content"]
                .as_str()
                .ok_or("A scheme template is missing its content.")?;
            if title.trim().is_empty()
                || title.len() > 120
                || content.len() > 256 * 1024
                || unsafe_template(content)
            {
                return Err(
                    "A scheme template is invalid or contains a nonportable attachment reference."
                        .into(),
                );
            }
        }
    }
    Ok(document)
}
pub(crate) fn validate_document_for_backup(document: SchemeDocument) -> Result<(), String> {
    validate_document(&serde_json::to_value(document).map_err(|e| e.to_string())?).map(|_| ())
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
fn unsafe_template(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if lower.contains("vellum-image/")
        || lower.contains("file://")
        || lower.contains("![")
        || lower.contains("../")
        || lower.contains(".\\\\")
    {
        return true;
    }
    let mut rest = lower.as_str();
    while let Some(index) = rest.find("](") {
        rest = &rest[index + 2..];
        let Some(end) = rest.find(')') else {
            return true;
        };
        let target = rest[..end].trim();
        if !(target.starts_with("https://")
            || target.starts_with("http://")
            || target.starts_with("mailto:")
            || target.starts_with('#'))
        {
            return true;
        }
        rest = &rest[end + 1..];
    }
    false
}
fn sanitize_value(value: &Value) -> Result<(), String> {
    match value {
        Value::Object(object) => {
            for (key, child) in object {
                let k = key.to_ascii_lowercase();
                if (k != "instanceid" && (k == "id" || k.ends_with("id") || k.ends_with("ids")))
                    || [
                        "path",
                        "filepath",
                        "resourceid",
                        "spaceid",
                        "noteid",
                        "documentid",
                        "taskid",
                        "eventid",
                        "workspaceid",
                        "goalid",
                    ]
                    .contains(&k.as_str())
                {
                    return Err(
                        "Configuration schemes cannot contain personal resource IDs or paths."
                            .into(),
                    );
                }
                if k == "spacefilter"
                    && child
                        .as_str()
                        .is_none_or(|value| value != "all" && value != "none")
                {
                    return Err("Configuration schemes cannot target a specific Space.".into());
                }
                sanitize_value(child)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                sanitize_value(item)?;
            }
        }
        Value::String(text) => {
            let l = text.to_ascii_lowercase();
            if text.starts_with('/')
                || text.starts_with('\\')
                || text.as_bytes().get(1) == Some(&b':')
                || l.contains("file://")
            {
                return Err("Configuration schemes cannot contain machine-specific paths.".into());
            }
        }
        _ => {}
    }
    Ok(())
}
fn validate_layout(value: &Value) -> Result<(), String> {
    let o = value
        .as_object()
        .ok_or("Dashboard layout must be an object.")?;
    if o.get("schemaVersion").and_then(Value::as_u64) != Some(1)
        || !o.get("widgets").is_some_and(Value::is_array)
    {
        return Err("Dashboard layout version is unsupported.".into());
    }
    for widget in o["widgets"].as_array().unwrap() {
        if !widget.is_object()
            || !widget["type"].is_string()
            || !widget["position"].is_object()
            || !widget["configuration"].is_object()
        {
            return Err("Dashboard layout contains an invalid widget.".into());
        }
    }
    Ok(())
}
fn preview(document: &SchemeDocument) -> SchemePreview {
    SchemePreview {
        manifest: document.manifest.clone(),
        categories: document.categories.keys().cloned().collect(),
        space_layouts: document
            .categories
            .get("spaceDashboard")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        note_templates: document
            .categories
            .get("noteTemplates")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        document: document.clone(),
    }
}
fn unpack(path: &Path) -> Result<SchemeDocument, String> {
    if path
        .extension()
        .and_then(|v| v.to_str())
        .is_none_or(|v| !v.eq_ignore_ascii_case("velscheme"))
    {
        return Err("Choose a .velscheme package.".into());
    }
    let metadata = fs::metadata(path).map_err(|e| format!("Cannot read scheme package: {e}"))?;
    if metadata.len() > MAX_PACKAGE {
        return Err("Scheme package exceeds 10 MB.".into());
    }
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut zip =
        ZipArchive::new(file).map_err(|_| "Scheme package is not a valid ZIP archive.")?;
    if zip.len() > 3 {
        return Err("Scheme package contains unexpected files.".into());
    }
    let mut entries = HashSet::new();
    let mut manifest = None;
    let mut scheme = None;
    let mut preview_data = None;
    for i in 0..zip.len() {
        let mut item = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = item.name().to_owned();
        if !crate::space_import::valid_path(&name)
            || !entries.insert(name.clone())
            || item.is_dir()
            || item
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("Scheme package contains an unsafe or duplicate path.".into());
        }
        if item.size() > MAX_SCHEME as u64 {
            return Err("Scheme package entry is too large.".into());
        }
        let mut bytes = Vec::new();
        item.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        match name.as_str() {
            "manifest.json" => {
                manifest = Some(
                    serde_json::from_slice::<SchemeManifest>(&bytes)
                        .map_err(|e| format!("Invalid scheme manifest: {e}"))?,
                )
            }
            "scheme.json" => {
                scheme = Some(
                    serde_json::from_slice::<Value>(&bytes)
                        .map_err(|e| format!("Invalid scheme data: {e}"))?,
                )
            }
            "preview.png" => preview_data = Some(bytes),
            _ => return Err("Scheme package contains an unsupported file.".into()),
        }
    }
    let manifest = manifest.ok_or("Scheme package is missing manifest.json.")?;
    let mut data = scheme.ok_or("Scheme package is missing scheme.json.")?;
    if !data.is_object() {
        return Err("Scheme data must be an object.".into());
    }
    let categories = data
        .as_object_mut()
        .unwrap()
        .remove("categories")
        .and_then(|v| v.as_object().cloned())
        .ok_or("Scheme data is missing categories.")?;
    let document = SchemeDocument {
        manifest,
        categories,
        preview_data,
    };
    validate_document(&serde_json::to_value(document).map_err(|e| e.to_string())?)
}
fn pack(document: &SchemeDocument) -> Result<Vec<u8>, String> {
    let mut bytes = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut bytes);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("manifest.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&serde_json::to_vec_pretty(&document.manifest).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        zip.start_file("scheme.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(
            &serde_json::to_vec_pretty(&json!({"categories":document.categories}))
                .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        if let Some(preview) = &document.preview_data {
            zip.start_file("preview.png", options)
                .map_err(|e| e.to_string())?;
            zip.write_all(preview).map_err(|e| e.to_string())?;
        }
        zip.finish().map_err(|e| e.to_string())?;
    }
    Ok(bytes.into_inner())
}

fn schemes_dir(root: &LibraryRoot) -> PathBuf {
    root.path().join("configuration-schemes")
}
fn stored_path(root: &LibraryRoot, id: &str) -> PathBuf {
    schemes_dir(root).join(format!("{id}.json"))
}
pub fn inspect(path: String) -> Result<SchemePreview, String> {
    Ok(preview(&unpack(Path::new(&path))?))
}
pub fn validate_theme_scheme(bytes: &[u8]) -> Result<SchemeDocument, String> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|e| format!("Theme configuration scheme is invalid: {e}"))?;
    let document = serde_json::from_value::<SchemeDocument>(value)
        .map_err(|e| format!("Theme configuration scheme is incompatible: {e}"))?;
    validate_document(&serde_json::to_value(document).map_err(|e| e.to_string())?)
}
pub fn store_theme_scheme(root: &LibraryRoot, document: SchemeDocument) -> Result<(), String> {
    fs::create_dir_all(schemes_dir(root)).map_err(|e| e.to_string())?;
    let mut id = document.manifest.id.clone();
    let mut path = stored_path(root, &id);
    if path.exists() {
        id = format!("theme-{}", uuid::Uuid::new_v4());
        path = stored_path(root, &id);
    }
    fs::write(
        path,
        serde_json::to_vec(&document).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}
pub fn export(
    path: String,
    mut document: Value,
    preview_path: Option<String>,
) -> Result<(), String> {
    if let Some(source) = preview_path {
        let size = fs::metadata(&source)
            .map_err(|e| format!("Cannot inspect scheme preview: {e}"))?
            .len();
        if size > 512 * 1024 {
            return Err("Scheme preview exceeds 512 KB.".into());
        }
        let bytes = fs::read(source).map_err(|e| format!("Cannot read scheme preview: {e}"))?;
        document["manifest"]["preview"] = json!("preview.png");
        document["previewData"] = json!(bytes);
    }
    let document = validate_document(&document)?;
    if Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .is_none_or(|e| !e.eq_ignore_ascii_case("velscheme"))
    {
        return Err("Choose a .velscheme destination.".into());
    }
    if Path::new(&path).exists() {
        return Err("That destination already exists. Choose another filename.".into());
    }
    let bytes = pack(&document)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("Could not create scheme package: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Could not write scheme package: {e}"))?;
    file.sync_all()
        .map_err(|e| format!("Could not finish scheme package: {e}"))
}
pub fn import(
    root: &LibraryRoot,
    gate: &WriterGate,
    path: String,
) -> Result<InstalledScheme, String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    let document = unpack(Path::new(&path))?;
    fs::create_dir_all(schemes_dir(root)).map_err(|e| e.to_string())?;
    let mut id = document.manifest.id.clone();
    let mut target = stored_path(root, &id);
    if target.exists() {
        id = format!("imported-{}", uuid::Uuid::new_v4());
        target = stored_path(root, &id);
    }
    fs::write(
        target,
        serde_json::to_vec(&document).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(InstalledScheme {
        id,
        name: document.manifest.name,
        author: document.manifest.author,
        description: document.manifest.description,
        categories: document.categories.keys().cloned().collect(),
    })
}
pub fn list(root: &LibraryRoot) -> Result<Vec<InstalledScheme>, String> {
    let dir = schemes_dir(root);
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut result = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_file()
            || entry.path().extension().and_then(|e| e.to_str()) != Some("json")
        {
            continue;
        }
        let document =
            serde_json::from_slice::<Value>(&fs::read(entry.path()).map_err(|e| e.to_string())?)
                .and_then(|v| serde_json::from_value::<SchemeDocument>(v))
                .map_err(|e| format!("Installed scheme is invalid: {e}"))?;
        validate_document(&serde_json::to_value(&document).map_err(|e| e.to_string())?)?;
        let id = entry
            .path()
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or(&document.manifest.id)
            .to_owned();
        result.push(InstalledScheme {
            id,
            name: document.manifest.name,
            author: document.manifest.author,
            description: document.manifest.description,
            categories: document.categories.keys().cloned().collect(),
        });
    }
    result.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(result)
}
pub fn get(root: &LibraryRoot, id: String) -> Result<SchemeDocument, String> {
    if !valid_id(&id) {
        return Err("Scheme ID is invalid.".into());
    }
    let document: SchemeDocument =
        serde_json::from_slice(&fs::read(stored_path(root, &id)).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    validate_document(&serde_json::to_value(&document).map_err(|e| e.to_string())?)
}
pub fn rename(
    root: &LibraryRoot,
    gate: &WriterGate,
    id: String,
    name: String,
) -> Result<(), String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    if name.trim().is_empty() || name.len() > 120 {
        return Err("Scheme name must be between 1 and 120 characters.".into());
    }
    let path = stored_path(root, &id);
    let mut document: SchemeDocument =
        serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    document.manifest.name = name.trim().to_owned();
    fs::write(
        path,
        serde_json::to_vec(&document).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}
pub fn remove(root: &LibraryRoot, gate: &WriterGate, id: String) -> Result<(), String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    if !valid_id(&id) {
        return Err("Scheme ID is invalid.".into());
    }
    let dir = schemes_dir(root)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let path = stored_path(root, &id);
    let canonical = path.canonicalize().map_err(|e| e.to_string())?;
    if canonical.parent() != Some(dir.as_path()) {
        return Err("Scheme file is outside the scheme library.".into());
    }
    fs::remove_file(canonical).map_err(|e| e.to_string())
}

fn preference_entries(
    categories: &Map<String, Value>,
    space_ids: &[String],
    existing: &rusqlite::Connection,
) -> Result<BTreeMap<String, Option<String>>, String> {
    let mut result = BTreeMap::new();
    let mut add = |category: &str, key: String| -> Result<(), String> {
        if let Some(value) = categories.get(category) {
            result.insert(key, Some(value.to_string()));
        }
        Ok(())
    };
    add("globalDashboard", "dashboard.global".into())?;
    add("shortcuts", "shortcuts.global".into())?;
    add("editorAppearance", "editor.global".into())?;
    add("taskView", "view.tasks.global".into())?;
    add("calendarView", "view.calendar.global".into())?;
    add("sidebar", "sidebar.global".into())?;
    if let Some(layout) = categories.get("spaceDashboard") {
        if space_ids.is_empty() {
            return Err("Choose at least one Space for reusable dashboard layouts.".into());
        }
        for id in space_ids {
            let exists: bool = existing
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1)",
                    [id],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                return Err("A selected Space no longer exists.".into());
            }
            result.insert(format!("dashboard.space.{id}"), Some(layout.to_string()));
        }
    }
    Ok(result)
}
pub fn apply(repo: &Repository, categories: Value, space_ids: Vec<String>) -> Result<(), String> {
    let categories = categories
        .as_object()
        .ok_or("Selected scheme categories must be an object.")?;
    let mut validated_categories = categories.clone();
    if let Some(layout) = validated_categories.get("spaceDashboard").cloned() {
        validated_categories.insert(
            "spaceDashboard".into(),
            json!([{ "label": "Selected layout", "layout": layout }]),
        );
    }
    let validation_document = json!({"manifest":{"format":FORMAT,"formatVersion":1,"id":"selected-settings","name":"Selected settings","author":"","description":""},"categories":validated_categories});
    validate_document(&validation_document)?;
    sanitize_value(&Value::Object(categories.clone()))?;
    if let Some(value) = categories.get("shortcuts") {
        crate::persistence::validate_shortcut_preferences(value)?;
    }
    for key in ["globalDashboard", "spaceDashboard"] {
        if let Some(value) = categories.get(key) {
            validate_layout(value)?;
        }
    }
    if let Some(value) = categories.get("sidebar") {
        let object = value.as_object().ok_or("Sidebar settings are invalid.")?;
        if object.get("open").is_some_and(|v| !v.is_boolean())
            || object
                .get("width")
                .is_some_and(|v| !v.as_u64().is_some_and(|n| (176..=320).contains(&n)))
        {
            return Err("Sidebar settings are invalid.".into());
        }
    }
    if let Some(value) = categories.get("calendarView") {
        if value.get("spaceFilter").is_some_and(|filter| {
            filter
                .as_str()
                .is_none_or(|value| value != "all" && value != "none")
        }) {
            return Err("Portable Calendar settings cannot target one Space.".into());
        }
    }
    if let Some(items) = categories.get("noteTemplates").and_then(Value::as_array) {
        for item in items {
            let content = item["content"]
                .as_str()
                .ok_or("Template content missing.")?;
            if unsafe_template(content) {
                return Err(
                    "A scheme template contains a nonportable attachment reference.".into(),
                );
            }
        }
    }
    let _permit = repo.write_permit()?;
    let mut connection = repo.connection()?;
    let tx = connection.transaction().map_err(|e| e.to_string())?;
    let entries = preference_entries(categories, &space_ids, &tx)?;
    let mut previous = BTreeMap::new();
    for key in entries.keys() {
        let raw: Option<String> = tx
            .query_row(
                "SELECT value FROM app_preferences WHERE key=?1",
                [key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        previous.insert(key.clone(), raw);
    }
    tx.execute("INSERT INTO app_preferences(key,value,updated_at) VALUES('configuration.previous',?1,unixepoch()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",[Value::Object(previous.iter().map(|(k,v)|(k.clone(),v.as_ref().map_or(Value::Null,|s|serde_json::from_str(s).unwrap_or(Value::String(s.to_string()))))).collect()).to_string()]).map_err(|e|e.to_string())?;
    for (key, value) in entries {
        if let Some(value) = value {
            tx.execute("INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,unixepoch()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",rusqlite::params![key,value]).map_err(|e|e.to_string())?;
        }
    }
    if let Some(items) = categories.get("noteTemplates").and_then(Value::as_array) {
        for item in items {
            let title = item["title"].as_str().ok_or("Template title missing.")?;
            let content = item["content"]
                .as_str()
                .ok_or("Template content missing.")?;
            let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM note_templates WHERE space_id IS NULL AND lower(title)=lower(?1))",[title],|row|row.get(0)).map_err(|e|e.to_string())?;
            if !exists {
                tx.execute("INSERT INTO note_templates(id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at) VALUES(?1,NULL,?2,?3,0,0,NULL,unixepoch(),unixepoch())",rusqlite::params![uuid::Uuid::new_v4().to_string(),title,content]).map_err(|e|e.to_string())?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}
pub fn restore_previous(repo: &Repository) -> Result<bool, String> {
    let _permit = repo.write_permit()?;
    let mut connection = repo.connection()?;
    let tx = connection.transaction().map_err(|e| e.to_string())?;
    let raw: Option<String> = tx
        .query_row(
            "SELECT value FROM app_preferences WHERE key='configuration.previous'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(raw) = raw else { return Ok(false) };
    let values: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let map = values
        .as_object()
        .ok_or("Previous configuration copy is invalid.")?;
    let mut current = Map::new();
    for (key, value) in map {
        if !key.starts_with("dashboard.")
            && !matches!(
                key.as_str(),
                "shortcuts.global"
                    | "editor.global"
                    | "view.tasks.global"
                    | "view.calendar.global"
                    | "sidebar.global"
            )
        {
            return Err("Previous configuration contains an unsupported preference.".into());
        }
        let prior: Option<String> = tx
            .query_row(
                "SELECT value FROM app_preferences WHERE key=?1",
                [key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        current.insert(
            key.clone(),
            prior.map_or(Value::Null, |s| {
                serde_json::from_str(&s).unwrap_or(Value::String(s))
            }),
        );
        if value.is_null() {
            tx.execute("DELETE FROM app_preferences WHERE key=?1", [key])
                .map_err(|e| e.to_string())?;
        } else {
            tx.execute("INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?2,unixepoch()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",rusqlite::params![key,value.to_string()]).map_err(|e|e.to_string())?;
        }
    }
    tx.execute("UPDATE app_preferences SET value=?1,updated_at=unixepoch() WHERE key='configuration.previous'",[Value::Object(current).to_string()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{library_root::LibraryRoot, persistence::Repository};
    #[test]
    fn scheme_rejects_resource_ids_paths_and_private_attachments() {
        let base = json!({"manifest":{"format":FORMAT,"formatVersion":1,"id":"study","name":"Study","author":"","description":""},"categories":{"globalDashboard":{"schemaVersion":1,"widgets":[]}}});
        assert!(validate_document(&base).is_ok());
        let mut bad = base.clone();
        bad["categories"]["globalDashboard"]["spaceId"] = json!("secret");
        assert!(validate_document(&bad).is_err());
        let mut bad = base.clone();
        bad["categories"]["globalDashboard"]["path"] = json!("/Users/private");
        assert!(validate_document(&bad).is_err());
        let mut bad = base;
        bad["categories"]["noteTemplates"] =
            json!([{"title":"X","content":"![private](vellum-image/abc.png)"}]);
        assert!(validate_document(&bad).is_err());
        let bad = json!({"manifest":{"format":FORMAT,"formatVersion":1,"id":"links","name":"Links","author":"","description":""},"categories":{"noteTemplates":[{"title":"X","content":"[private](private.pdf)"}]}});
        assert!(validate_document(&bad).is_err());
    }
    #[test]
    fn package_round_trip_is_versioned_and_selective() {
        let document=validate_document(&json!({"manifest":{"format":FORMAT,"formatVersion":1,"id":"round-trip","name":"Round trip","author":"A","description":"portable"},"categories":{"shortcuts":{"version":1,"overrides":{}}}})).unwrap();
        let bytes = pack(&document).unwrap();
        let path = std::env::temp_dir().join(format!("{}.velscheme", uuid::Uuid::new_v4()));
        fs::write(&path, bytes).unwrap();
        let loaded = unpack(&path).unwrap();
        assert_eq!(
            loaded.categories.keys().cloned().collect::<Vec<_>>(),
            vec!["shortcuts"]
        );
        let _ = fs::remove_file(path);
    }
    #[test]
    fn selective_apply_preserves_unselected_preferences_and_restore_rolls_back() {
        let root = std::env::temp_dir().join(format!("vellum-scheme-{}", uuid::Uuid::new_v4()));
        let repo = Repository::initialize_at(&root).unwrap();
        let old = json!({"version":1,"groupBy":"status","sortBy":"title","sortDirection":"ascending","density":"compact","visible":{"dueDate":true,"priority":true,"space":true,"description":false},"showCompleted":true});
        repo.save_view_preferences("view.tasks.global".into(), old.to_string())
            .unwrap();
        let categories = json!({"sidebar":{"open":false,"width":220}});
        apply(&repo, categories, vec![]).unwrap();
        assert_eq!(
            repo.view_preferences("view.tasks.global".into())
                .unwrap()
                .unwrap(),
            old.to_string()
        );
        assert_eq!(
            repo.view_preferences("sidebar.global".into())
                .unwrap()
                .unwrap(),
            "{\"open\":false,\"width\":220}"
        );
        assert!(restore_previous(&repo).unwrap());
        assert_eq!(
            repo.view_preferences("view.tasks.global".into())
                .unwrap()
                .unwrap(),
            old.to_string()
        );
        assert!(
            repo.view_preferences("sidebar.global".into())
                .unwrap()
                .is_none()
        );
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn theme_configuration_is_stored_as_an_independent_scheme() {
        let root =
            std::env::temp_dir().join(format!("vellum-theme-scheme-{}", uuid::Uuid::new_v4()));
        let library = LibraryRoot::from_path(root.clone()).unwrap();
        let document=validate_document(&json!({"manifest":{"format":FORMAT,"formatVersion":1,"id":"theme-shared","name":"Theme settings","author":"A","description":""},"categories":{"sidebar":{"open":true,"width":240}}})).unwrap();
        store_theme_scheme(&library, document).unwrap();
        let items = list(&library).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "Theme settings");
        let _ = fs::remove_dir_all(root);
    }
}
