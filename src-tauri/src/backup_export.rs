//! Write a validated manifest plan as a portable backup archive.
use crate::{backup_foundation::publish_no_replace, backup_manifest::BuiltManifest};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        Err("Backup export cancelled.".into())
    } else {
        Ok(())
    }
}
pub(crate) fn manifest_files(
    manifest: &serde_json::Value,
) -> Result<BTreeMap<String, (u64, String)>, String> {
    if manifest["format"] != "org.vellum.application-backup"
        || manifest["formatVersion"] != 1
        || manifest["archiveType"] != "application-backup"
        || manifest["minimumReaderVersion"] != 1
        || manifest["integrity"]["algorithm"] != "sha256"
        || manifest["integrity"]["scope"] != "all-listed-files"
        || manifest["externalDocuments"] != "selected-only"
        || !["complete", "incomplete"].contains(&manifest["completeness"].as_str().unwrap_or(""))
        || manifest["archiveId"]
            .as_str()
            .and_then(|id| uuid::Uuid::parse_str(id).ok())
            .is_none()
    {
        return Err("Unsupported backup manifest.".into());
    }
    let mut result = BTreeMap::new();
    let mut folded = HashSet::new();
    let mut total = 0u64;
    if manifest["files"]
        .as_array()
        .is_none_or(|files| files.len() > 99_999)
    {
        return Err("Manifest entry limit exceeded.".into());
    }
    for item in manifest["files"]
        .as_array()
        .ok_or("Manifest file list missing.")?
    {
        let path = item["path"].as_str().ok_or("Manifest path missing.")?;
        let size = item["size"].as_u64().ok_or("Manifest size invalid.")?;
        let hash = item["sha256"].as_str().ok_or("Manifest digest missing.")?;
        total = total.checked_add(size).ok_or("Manifest size overflow.")?;
        if size > 16 * 1024 * 1024 * 1024
            || total > 100 * 1024 * 1024 * 1024
            || !folded.insert(path.nfd().case_fold().nfd().collect::<String>())
            || !crate::space_import::valid_path(path)
            || path == "manifest.json"
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || result
                .insert(path.to_owned(), (size, hash.to_owned()))
                .is_some()
        {
            return Err("Invalid or duplicate manifest file.".into());
        }
    }
    Ok(result)
}
fn copy_checked<R: Read, W: Write>(
    mut input: R,
    mut output: W,
    expected: &(u64, String),
    cancel: &AtomicBool,
    progress: &mut impl FnMut(u64),
) -> Result<(), String> {
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buffer = [0u8; 65536];
    loop {
        check_cancel(cancel)?;
        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        size = size
            .checked_add(count as u64)
            .ok_or("File size overflow.")?;
        if size > expected.0 {
            return Err("Payload exceeds manifest size.".into());
        }
        hash.update(&buffer[..count]);
        output
            .write_all(&buffer[..count])
            .map_err(|e| e.to_string())?;
        progress(count as u64);
    }
    if size != expected.0 || format!("{:x}", hash.finalize()) != expected.1 {
        return Err("Payload digest or size mismatch.".into());
    }
    Ok(())
}

pub(crate) fn validate_records(plan: &BuiltManifest) -> Result<(), String> {
    use serde_json::Value;
    fn items<'a>(plan: &'a BuiltManifest, path: &str) -> Result<&'a [Value], String> {
        let envelope = plan
            .records
            .get(path)
            .ok_or_else(|| format!("Missing record category: {path}"))?;
        if envelope["schemaVersion"] != 1 {
            return Err(format!("Unsupported record schema: {path}"));
        }
        envelope["items"]
            .as_array()
            .map(Vec::as_slice)
            .ok_or_else(|| format!("Invalid record category: {path}"))
    }
    let notes = items(plan, "records/notes.json")?;
    let mut docs = items(plan, "records/documents.json")?.to_vec();
    for doc in &mut docs {
        doc["sourceMode"] = doc["storageMode"].clone();
        let annotations = crate::persistence::parse_portable_pdf_annotations(doc.get("annotations"), doc["id"].as_str().ok_or("Document ID missing.")?)?;
        if !annotations.is_empty() && doc["fileType"].as_str().is_none_or(|kind| !kind.eq_ignore_ascii_case("pdf")) { return Err("PDF annotations require a PDF document.".into()); }
    }
    let workspaces = items(plan, "records/workspaces.json")?;
    let tasks = items(plan, "records/tasks.json")?;
    let events = items(plan, "records/calendar-events.json")?;
    let goals = items(plan, "records/study-goals.json")?;
    let sessions = items(plan, "records/activity/sessions.json")?;
    let segments = items(plan, "records/activity/segments.json")?;
    let tags = plan.records.get("records/tags.json").and_then(|value| value["items"].as_array()).map(Vec::as_slice).unwrap_or(&[]);
    let resource_tags = plan.records.get("records/resource-tags.json").and_then(|value| value["items"].as_array()).map(Vec::as_slice).unwrap_or(&[]);
    let favorites = plan.records.get("records/favorites.json").and_then(|value| value["items"].as_array()).map(Vec::as_slice).unwrap_or(&[]);
    let note_templates = plan.records.get("records/note-templates.json").and_then(|value| value["items"].as_array()).map(Vec::as_slice).unwrap_or(&[]);
    for path in ["records/tags.json", "records/resource-tags.json", "records/favorites.json", "records/note-templates.json"] {
        if let Some(record) = plan.records.get(path) {
            if record.as_object().is_none_or(|object| object.len() != 2) || record["schemaVersion"] != 1 || !record["items"].is_array() { return Err(format!("Invalid record category: {path}")); }
        }
    }
    crate::space_import::validate_record_shapes(
        notes, &docs, workspaces, tasks, events, goals, sessions, segments,
    )?;
    let spaces = items(plan, "records/spaces.json")?;
    let collections = items(plan, "records/collections.json")?;
    let associations = items(plan, "records/space-documents.json")?;
    let _dashboards = items(plan, "records/dashboards.json")?;
    let mut namespaces = Vec::new();
    for group in [
        spaces,
        collections,
        notes,
        docs.as_slice(),
        workspaces,
        tasks,
        events,
        goals,
        sessions,
        segments,
        note_templates,
    ] {
        let mut ids = HashSet::new();
        for item in group {
            let id = item["id"].as_str().ok_or("Record ID missing.")?;
            uuid::Uuid::parse_str(id).map_err(|_| "Invalid record UUID.")?;
            if !ids.insert(id.to_owned()) {
                return Err("Duplicate record ID.".into());
            }
        }
        namespaces.push(ids);
    }
    for template in note_templates {
        if template["title"].as_str().is_none_or(|value| value.trim().is_empty() || value.chars().count() > 80) || template["content"].as_str().is_none_or(|value| value.len() > 1_048_576) || template["spaceId"].as_str().is_some_and(|id| !namespaces[0].contains(id)) { return Err("Invalid note template record.".into()); }
    }
    for association in associations {
        let space = association["spaceId"]
            .as_str()
            .ok_or("Association Space missing.")?;
        let resource = association["documentId"]
            .as_str()
            .ok_or("Association resource missing.")?;
        if !namespaces[0].contains(space)
            || (!namespaces[2].contains(resource) && !namespaces[3].contains(resource))
        {
            return Err("Association target missing.".into());
        }
        if let Some(id) = association["collectionId"].as_str() {
            if !namespaces[1].contains(id) {
                return Err("Association collection missing.".into());
            }
        }
    }
    let mut tag_ids = HashSet::new();
    let mut tag_names = HashSet::new();
    for tag in tags {
        let id = tag["id"].as_str().ok_or("Tag ID missing.")?;
        let name = tag["name"].as_str().ok_or("Tag name missing.")?;
        uuid::Uuid::parse_str(id).map_err(|_| "Invalid tag UUID.")?;
        if !tag_ids.insert(id) || name.trim().is_empty() || name.chars().count() > 48 || !tag_names.insert(crate::tags::normalized_name(name)) || tag["color"].as_str().is_none_or(|color| color.len() != 7 || !color.starts_with('#') || !color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())) { return Err("Invalid or duplicate tag record.".into()); }
    }
    let mut resource_tag_keys = HashSet::new();
    for association in resource_tags {
        let kind = association["resourceKind"].as_str().ok_or("Tag association kind missing.")?;
        let resource = association["resourceId"].as_str().ok_or("Tag association resource missing.")?;
        let tag = association["tagId"].as_str().ok_or("Tag association tag missing.")?;
        let valid_resource = (kind == "note" && namespaces[2].contains(resource)) || (kind == "document" && namespaces[3].contains(resource));
        if !valid_resource || !tag_ids.contains(tag) || !resource_tag_keys.insert((kind, resource, tag)) { return Err("Tag association references a missing or duplicate record.".into()); }
    }
    let mut favorite_keys = HashSet::new();
    for favorite in favorites {
        let kind = favorite["resourceKind"].as_str().ok_or("Favorite kind missing.")?;
        let resource = favorite["resourceId"].as_str().ok_or("Favorite resource missing.")?;
        let valid_resource = match kind { "note" => namespaces[2].contains(resource), "document" => namespaces[3].contains(resource), "workspace" => namespaces[4].contains(resource), _ => false };
        if !valid_resource || !favorite_keys.insert((kind, resource)) { return Err("Favorite references a missing or duplicate record.".into()); }
    }
    for item in notes.iter().chain(docs.iter()) {
        if let Some(path) = item.get("resourcePath").and_then(Value::as_str) {
            if !plan.resources.contains_key(path) {
                return Err("Record resource missing from archive.".into());
            }
        }
    }
    for workspace in workspaces {
        let space = workspace["spaceId"]
            .as_str()
            .ok_or("Workspace Space missing.")?;
        if !namespaces[0].contains(space) {
            return Err("Workspace Space missing.".into());
        }
        let mut note_ids = HashSet::new();
        let mut document_ids = HashSet::new();
        for association in associations
            .iter()
            .filter(|a| a["spaceId"].as_str() == Some(space))
        {
            if let Some(id) = association["documentId"].as_str() {
                if namespaces[2].contains(id) {
                    note_ids.insert(id.to_owned());
                }
                if namespaces[3].contains(id) {
                    document_ids.insert(id.to_owned());
                }
            }
        }
        crate::space_import::validate_workspace_references(
            &workspace["layout"],
            &note_ids,
            &document_ids,
        )?;
    }
    for segment in segments {
        if !segment["sessionId"]
            .as_str()
            .is_some_and(|id| namespaces[8].contains(id))
        {
            return Err("Activity segment session missing.".into());
        }
    }
    Ok(())
}

/// The supplied plan must be produced from an immutable staged library snapshot.
pub fn export_backup(
    plan: &BuiltManifest,
    managed_root: &Path,
    destination: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    export_backup_with_progress(
        plan,
        managed_root,
        destination,
        cancel,
        |_| {},
        |_, bytes| progress(bytes),
    )
}

/// Export with stage notifications and byte progress for both archive writing
/// and the completed-archive verification pass.
pub fn export_backup_with_progress(
    plan: &BuiltManifest,
    managed_root: &Path,
    destination: &Path,
    cancel: &AtomicBool,
    mut stage: impl FnMut(&str),
    mut progress: impl FnMut(&str, u64),
) -> Result<(), String> {
    #[cfg(windows)]
    return Err("Private backup staging is unavailable on Windows.".into());
    check_cancel(cancel)?;
    if destination
        .extension()
        .and_then(|v| v.to_str())
        .is_none_or(|v| !v.eq_ignore_ascii_case("velbackup"))
    {
        return Err("Backup destination must end in .velbackup.".into());
    }
    let parent = destination
        .parent()
        .filter(|v| !v.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = parent.canonicalize().map_err(|e| e.to_string())?;
    let root = managed_root.canonicalize().map_err(|e| e.to_string())?;
    if parent.starts_with(&root) {
        return Err("Backup destination must be outside the snapshot.".into());
    }
    let destination = parent.join(destination.file_name().ok_or("Invalid destination")?);
    let expected = manifest_files(&plan.manifest)?;
    stage("verification");
    validate_records(plan)?;
    for path in [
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
    ] {
        if !expected.contains_key(path) {
            return Err(format!("Required backup record missing: {path}"));
        }
    }
    let roots = plan.manifest["referenceRoots"]
        .as_array()
        .ok_or("Reference roots missing.")?
        .iter()
        .map(|v| {
            v["id"]
                .as_str()
                .map(str::to_owned)
                .ok_or("Invalid reference root.")
        })
        .collect::<Result<Vec<_>, _>>()?;
    crate::backup_manifest::validate_reference_roots(&plan.records, &roots)?;

    let names: HashSet<&str> = plan
        .records
        .keys()
        .chain(plan.resources.keys())
        .map(String::as_str)
        .collect();
    if names.len() != plan.records.len() + plan.resources.len()
        || names.len() != expected.len()
        || expected.keys().any(|key| !names.contains(key.as_str()))
    {
        return Err("Manifest payload list does not match the plan.".into());
    }
    let path = parent.join(format!(".vellum-backup-{}.tmp", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).read(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&path).map_err(|e| e.to_string())?;
    let staging = Staging(path);
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let manifest = serde_json::to_vec(&plan.manifest).map_err(|e| e.to_string())?;
    if manifest.len() > 4 * 1024 * 1024 {
        return Err("Manifest exceeds size limit.".into());
    }
    zip.start_file("manifest.json", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(&manifest).map_err(|e| e.to_string())?;
    stage("archive-writing");
    for (name, value) in &plan.records {
        check_cancel(cancel)?;
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        copy_checked(
            bytes.as_slice(),
            &mut zip,
            &expected[name],
            cancel,
            &mut |bytes| progress("archive-writing", bytes),
        )?;
    }
    for (name, relative) in &plan.resources {
        check_cancel(cancel)?;
        if !crate::space_import::valid_path(relative) {
            return Err("Invalid staged resource path.".into());
        }
        let path = root.join(relative);
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !meta.file_type().is_file()
            || !path
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(&root)
        {
            return Err("Invalid staged resource.".into());
        }
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        copy_checked(
            File::open(path).map_err(|e| e.to_string())?,
            &mut zip,
            &expected[name],
            cancel,
            &mut |bytes| progress("archive-writing", bytes),
        )?;
    }
    let file = zip.finish().map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    let mut archive = ZipArchive::new(File::open(&staging.0).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if archive.len() != expected.len() + 1 {
        return Err("Archive entry count mismatch.".into());
    }
    let mut seen = HashSet::new();
    stage("verification");
    for i in 0..archive.len() {
        check_cancel(cancel)?;
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_owned();
        if !seen.insert(name.clone()) {
            return Err("Duplicate archive entry.".into());
        }
        if name == "manifest.json" {
            let mut raw = Vec::new();
            entry.read_to_end(&mut raw).map_err(|e| e.to_string())?;
            if raw != manifest {
                return Err("Archive manifest mismatch.".into());
            }
        } else {
            let digest = expected.get(&name).ok_or("Unlisted archive entry.")?;
            copy_checked(&mut entry, std::io::sink(), digest, cancel, &mut |bytes| {
                progress("verification", bytes)
            })?;
        }
    }
    drop(archive);
    check_cancel(cancel)?;
    stage("publication");
    publish_no_replace(&staging.0, &destination)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        backup_foundation::WriterGate, backup_manifest::build_manifest, library_root::LibraryRoot,
        managed_snapshot::ManagedFile, persistence::Repository,
    };
    #[test]
    fn rejects_unicode_normalized_and_casefolded_path_collisions() {
        let make = |a: &str, b: &str| serde_json::json!({"format":"org.vellum.application-backup","formatVersion":1,"minimumReaderVersion":1,"archiveType":"application-backup","archiveId":uuid::Uuid::new_v4().to_string(),"externalDocuments":"selected-only","completeness":"complete","integrity":{"algorithm":"sha256","scope":"all-listed-files"},"files":[{"path":a,"size":0,"sha256":"0".repeat(64)},{"path":b,"size":0,"sha256":"0".repeat(64)}]});
        assert!(
            manifest_files(&make(
                "appearance/snippets/café.css",
                "appearance/snippets/cafe\u{301}.css"
            ))
            .is_err()
        );
        assert!(
            manifest_files(&make(
                "appearance/snippets/straße.css",
                "appearance/snippets/STRASSE.css"
            ))
            .is_err()
        );
    }

    #[test]
    fn complete_backup_archive_generation() {
        let parent =
            std::env::temp_dir().join(format!("vellum-backup-export-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.join("library")).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let note = repo.create_note(space.id, "Draft".into()).unwrap();
        repo.save_note(note.id.clone(), "# Exact\r\n".into())
            .unwrap();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        let relative: String = db
            .query_row(
                "SELECT relative_path FROM documents WHERE id=?1",
                [&note.id],
                |r| r.get(0),
            )
            .unwrap();
        let managed = parent.join("snapshot");
        std::fs::create_dir_all(managed.join("notes")).unwrap();
        let bytes = std::fs::read(root.notes().join(&relative)).unwrap();
        std::fs::write(managed.join("notes").join(&relative), &bytes).unwrap();
        let inventory = vec![ManagedFile {
            path: format!("notes/{relative}"),
            size: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(&bytes)),
        }];
        let mut plan = build_manifest(
            &root.database(),
            &managed,
            &inventory,
            &[],
            &Default::default(),
            &[],
            "2026-01-01T12:00:00Z",
            false,
        )
        .unwrap();
        let destination = parent.join("backup.velbackup");
        let cancelled = AtomicBool::new(false);
        let mut transferred = 0;
        export_backup(&plan, &managed, &destination, &cancelled, |n| {
            transferred += n
        })
        .unwrap();
        assert!(transferred >= bytes.len() as u64);
        let mut archive = ZipArchive::new(File::open(&destination).unwrap()).unwrap();
        let mut manifest = String::new();
        archive
            .by_name("manifest.json")
            .unwrap()
            .read_to_string(&mut manifest)
            .unwrap();
        let manifest: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        assert_eq!(manifest, plan.manifest);
        let mut notes = String::new();
        archive
            .by_name("records/notes.json")
            .unwrap()
            .read_to_string(&mut notes)
            .unwrap();
        let records: serde_json::Value = serde_json::from_str(&notes).unwrap();
        assert_eq!(records, plan.records["records/notes.json"]);
        let path = format!("resources/notes/{}.md", note.id);
        let mut payload = Vec::new();
        archive
            .by_name(&path)
            .unwrap()
            .read_to_end(&mut payload)
            .unwrap();
        assert_eq!(payload, bytes);
        let entry = manifest["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == path)
            .unwrap();
        assert_eq!(entry["sha256"], format!("{:x}", Sha256::digest(&payload)));
        drop(archive);
        let saved_title = plan.records["records/notes.json"]["items"][0]["title"].clone();
        plan.records.get_mut("records/notes.json").unwrap()["items"][0]["title"] =
            serde_json::Value::Null;
        assert!(validate_records(&plan).is_err());
        plan.records.get_mut("records/notes.json").unwrap()["items"][0]["title"] = saved_title;
        plan.records
            .get_mut("records/space-documents.json")
            .unwrap()["items"][0]["documentId"] =
            serde_json::json!(uuid::Uuid::new_v4().to_string());
        assert!(validate_records(&plan).is_err());
        plan.records
            .get_mut("records/space-documents.json")
            .unwrap()["items"][0]["documentId"] = serde_json::json!(note.id);
        assert!(export_backup(&plan, &managed, &destination, &cancelled, |_| {}).is_err());
        let cancelled = AtomicBool::new(true);
        let other = parent.join("cancelled.velbackup");
        assert!(export_backup(&plan, &managed, &other, &cancelled, |_| {}).is_err());
        assert!(!other.exists());
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }
}
