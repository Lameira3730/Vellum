//! Validation of staged resource inventory for a future backup manifest.
use crate::managed_snapshot::ManagedFile;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::Read,
    path::Path,
};

/// Validated inventory grouped by content digest. Paths remain relative to the
/// staged managed root and are never archive destination paths.
pub fn index_inventory(
    root: &Path,
    inventory: &[ManagedFile],
) -> Result<BTreeMap<String, Vec<String>>, String> {
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let mut paths = HashSet::new();
    let mut index: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for item in inventory {
        if !crate::space_import::valid_path(&item.path)
            || !paths.insert(item.path.clone())
            || item.sha256.len() != 64
            || !item
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("Invalid or duplicate inventory entry.".into());
        }
        let path = canonical_root.join(&item.path);
        let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !metadata.file_type().is_file()
            || metadata.len() != item.size
            || !path
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(&canonical_root)
        {
            return Err("Invalid inventory file.".into());
        }
        let mut file = File::open(path).map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut size = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            size = size
                .checked_add(n as u64)
                .ok_or("Inventory size overflow")?;
            hash.update(&buffer[..n]);
        }
        if size != item.size || format!("{:x}", hash.finalize()) != item.sha256 {
            return Err("Inventory file digest mismatch.".into());
        }
        index
            .entry(item.sha256.clone())
            .or_default()
            .push(item.path.clone());
    }
    Ok(index)
}

/// Validate portable reference aliases against the explicitly declared roots.
pub fn validate_reference_roots(
    records: &crate::backup_records::BackupRecords,
    roots: &[String],
) -> Result<(), String> {
    let mut declared = HashSet::new();
    for id in roots {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || !declared.insert(id.as_str())
        {
            return Err("Invalid or duplicate reference root.".into());
        }
    }
    let items = records
        .get("records/documents.json")
        .and_then(|v| v.get("items"))
        .and_then(serde_json::Value::as_array)
        .ok_or("Document records missing.")?;
    for document in items {
        if let Some(reference) = document.get("reference") {
            let root = reference
                .get("rootId")
                .and_then(serde_json::Value::as_str)
                .ok_or("Reference root missing.")?;
            let path = reference
                .get("relativePath")
                .and_then(serde_json::Value::as_str)
                .ok_or("Reference locator missing.")?;
            if !declared.contains(root)
                || !crate::space_import::valid_path(path)
                || document
                    .get("storageMode")
                    .and_then(serde_json::Value::as_str)
                    != Some("referenced")
            {
                return Err("Invalid portable reference.".into());
            }
        }
    }
    Ok(())
}

/// A manifest and the exact records and staged resource sources it describes.
pub struct BuiltManifest {
    pub manifest: serde_json::Value,
    pub records: crate::backup_records::BackupRecords,
    /// Archive path to relative path within the staged managed root.
    pub resources: BTreeMap<String, String>,
}

/// Construct a version 1 manifest from a staged database and verified inventory.
/// Missing managed content is only permitted when `allow_incomplete` is true.
pub fn build_manifest(
    database: &Path,
    managed_root: &Path,
    inventory: &[ManagedFile],
    declarations: &[crate::space_export::WidgetReferenceDeclaration],
    selections: &std::collections::HashMap<
        String,
        crate::backup_records::PortableReferenceSelection,
    >,
    reference_roots: &[(String, String)],
    snapshot_at: &str,
    allow_incomplete: bool,
) -> Result<BuiltManifest, String> {
    use rusqlite::{Connection, OpenFlags};
    use serde_json::{Value, json};
    let index = index_inventory(managed_root, inventory)?;
    let (mut records, preference_diagnostics) =
        crate::backup_records::serialize_records_with_selected_references_and_diagnostics(
            database,
            declarations,
            Some((managed_root, inventory)),
            selections,
        )?;
    let root_ids: Vec<String> = reference_roots.iter().map(|(id, _)| id.clone()).collect();
    validate_reference_roots(&records, &root_ids)?;
    for (_, label) in reference_roots {
        if label.is_empty()
            || label.len() > 200
            || label.contains('/')
            || label.contains('\\')
            || label.contains(':')
        {
            return Err("Invalid reference root label.".into());
        }
    }
    let db = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let normalized: Option<String> = db
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1)",
            [snapshot_at],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if normalized.as_deref() != Some(snapshot_at) {
        return Err("Invalid snapshot UTC timestamp.".into());
    }
    let created: String = db
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now')", [], |r| {
            r.get(0)
        })
        .map_err(|e| e.to_string())?;
    let by_path: BTreeMap<&str, &ManagedFile> =
        inventory.iter().map(|v| (v.path.as_str(), v)).collect();
    let mut sources = BTreeMap::<String, String>::new();
    let mut omissions = Vec::new();
    omissions.extend(preference_diagnostics);
    let mut incomplete = false;
    for (record_path, kind) in [
        ("records/notes.json", "note"),
        ("records/documents.json", "document"),
    ] {
        let items = records
            .get_mut(record_path)
            .and_then(|v| v["items"].as_array_mut())
            .ok_or("Resource records missing.")?;
        let mut ids = HashSet::new();
        for item in items {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .ok_or("Resource ID missing.")?
                .to_owned();
            uuid::Uuid::parse_str(&id).map_err(|_| "Invalid resource ID.")?;
            if !ids.insert(id.clone()) {
                return Err("Duplicate resource ID.".into());
            }
            let mode = if kind == "note" {
                "managed"
            } else {
                item.get("storageMode")
                    .and_then(Value::as_str)
                    .ok_or("Storage mode missing.")?
            };
            if mode == "referenced" {
                omissions.push(
                    json!({"kind":"document","resourceId":id,"reason":"external-not-embedded"}),
                );
                continue;
            }
            if mode != "managed" {
                return Err("Unsupported resource storage mode.".into());
            }
            let relative: Option<String> = db
                .query_row(
                    "SELECT relative_path FROM documents WHERE id=?1 AND kind=?2",
                    [&id, kind],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let source = relative
                .filter(|p| crate::space_import::valid_path(p))
                .map(|p| {
                    format!(
                        "{}/{}",
                        if kind == "note" { "notes" } else { "documents" },
                        p
                    )
                });
            let entry = source.as_deref().and_then(|p| by_path.get(p).copied());
            let Some(entry) = entry else {
                if !allow_incomplete {
                    return Err(format!("Managed {kind} {id} is missing from inventory."));
                }
                incomplete = true;
                item.as_object_mut()
                    .ok_or("Invalid resource record")?
                    .remove("resourcePath");
                item["availability"] = json!("source-missing");
                omissions.push(json!({"kind":kind,"resourceId":id,"reason":"source-missing"}));
                continue;
            };
            if kind == "document" {
                if let Some(expected) = item.get("sha256").and_then(Value::as_str) {
                    if expected != entry.sha256 {
                        return Err("Document digest does not match staged content.".into());
                    }
                }
            }
            let archive = if kind == "note" {
                format!("resources/notes/{id}.md")
            } else {
                format!(
                    "resources/documents/sha256/{}/{}",
                    &entry.sha256[..2],
                    entry.sha256
                )
            };
            item["resourcePath"] = json!(archive);
            item["sha256"] = json!(entry.sha256);
            item["availability"] = json!("included");
            sources.entry(archive).or_insert_with(|| entry.path.clone());
        }
    }
    // Validate every installed theme, not only the active one.
    let mut themes = HashSet::new();
    for item in inventory {
        if let Some(rest) = item.path.strip_prefix("themes/") {
            let (id, _) = rest
                .split_once('/')
                .ok_or("Invalid theme inventory path.")?;
            if id == "backgrounds" {
                continue;
            }
            if id.starts_with('.') {
                return Err("Temporary theme files cannot be included in a snapshot.".into());
            }
            themes.insert(id.to_owned());
        }
    }
    let mut allowed_theme_paths = HashSet::new();
    for id in themes {
        crate::backup_records::validate_theme(&id, Some((managed_root, inventory)))?;
        let manifest_path = format!("themes/{id}/manifest.json");
        let manifest: crate::themes::ThemeManifest = serde_json::from_slice(
            &std::fs::read(managed_root.join(&manifest_path)).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        allowed_theme_paths.insert(manifest_path);
        allowed_theme_paths.insert(format!("themes/{id}/{}", manifest.stylesheet));
        if let Some(preview) = manifest.preview {
            allowed_theme_paths.insert(format!("themes/{id}/{preview}"));
        }
        for asset in manifest.assets {
            allowed_theme_paths.insert(format!("themes/{id}/{asset}"));
        }
    }
    for item in inventory {
        let archive = if let Some(rest) = item.path.strip_prefix("themes/") {
            if rest.starts_with("backgrounds/") || rest.ends_with("/scheme.json") {
                continue;
            }
            if !allowed_theme_paths.contains(&item.path) {
                return Err("Theme inventory contains an undeclared file.".into());
            }
            format!("appearance/themes/{rest}")
        } else if let Some(rest) = item.path.strip_prefix("snippets/") {
            crate::themes::validate_snippet_id(rest)?;
            if item.size > 2 * 1024 * 1024 {
                return Err("CSS snippet exceeds the size limit.".into());
            }
            let bytes = std::fs::read(managed_root.join(&item.path)).map_err(|e| e.to_string())?;
            crate::themes::validate_snippet_bytes(&bytes)?;
            format!("appearance/snippets/{rest}")
        } else if let Some(rest) = item.path.strip_prefix("configuration-schemes/") {
            if !crate::space_import::valid_path(rest) || rest.contains('/') || Path::new(rest).extension().and_then(|e|e.to_str())!=Some("json") { return Err("Configuration scheme filename is invalid.".into()); }
            if item.size > 2 * 1024 * 1024 { return Err("Configuration scheme exceeds the backup size limit.".into()); }
            let bytes=std::fs::read(managed_root.join(&item.path)).map_err(|e|e.to_string())?;
            let value:serde_json::Value=serde_json::from_slice(&bytes).map_err(|e|format!("Invalid installed configuration scheme: {e}"))?;
            let document:crate::configuration_schemes::SchemeDocument=serde_json::from_value(value).map_err(|e|format!("Invalid installed configuration scheme: {e}"))?;
            crate::configuration_schemes::validate_document_for_backup(document)?;
            format!("appearance/configuration-schemes/{rest}")
        } else {
            continue;
        };
        if !crate::space_import::valid_path(&archive)
            || sources.insert(archive, item.path.clone()).is_some()
        {
            return Err("Invalid appearance payload path.".into());
        }
    }
    for required in allowed_theme_paths {
        if !by_path.contains_key(required.as_str()) {
            return Err("A declared theme file is missing.".into());
        }
    }
    records
        .entry("settings/snippets.json".into())
        .or_insert_with(|| json!({"schemaVersion":1,"items":[]}));
    let mut files = Vec::new();
    for (path, record) in &records {
        if !crate::space_import::valid_path(path) {
            return Err("Invalid record path.".into());
        }
        let data = serde_json::to_vec(record).map_err(|e| e.to_string())?;
        files.push(
            json!({"path":path,"size":data.len(),"sha256":format!("{:x}",Sha256::digest(&data))}),
        );
    }
    for (path, source) in &sources {
        let entry = by_path
            .get(source.as_str())
            .ok_or("Resource is absent from inventory.")?;
        if !index.contains_key(&entry.sha256) {
            return Err("Resource digest missing from index.".into());
        }
        files.push(json!({"path":path,"size":entry.size,"sha256":entry.sha256}));
    }
    let roots: Vec<Value> = reference_roots
        .iter()
        .map(|(id, label)| json!({"id":id,"label":label}))
        .collect();
    let manifest = json!({"format":"org.vellum.application-backup","formatVersion":1,"minimumReaderVersion":1,"archiveType":"application-backup","applicationVersion":env!("CARGO_PKG_VERSION"),"archiveId":uuid::Uuid::new_v4().to_string(),"createdAt":created,"snapshotAt":snapshot_at,"features":["spaces","markdown","documents","workspaces","planning","dashboards","study-history","appearance","css-snippets"],"externalDocuments":"selected-only","completeness":if incomplete {"incomplete"} else {"complete"},"omissions":omissions,"referenceRoots":roots,"files":files,"integrity":{"algorithm":"sha256","scope":"all-listed-files"}});
    Ok(BuiltManifest {
        manifest,
        records,
        resources: sources,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn complete_backup_manifest_generation() {
        use crate::{
            backup_foundation::WriterGate, library_root::LibraryRoot, persistence::Repository,
        };
        let parent = std::env::temp_dir().join(format!("vellum-manifest-{}", uuid::Uuid::new_v4()));
        let root = LibraryRoot::from_path(parent.clone()).unwrap();
        let repo = Repository::initialize(&root, WriterGate::default()).unwrap();
        let space = repo.create_space("Research".into()).unwrap();
        let note = repo.create_note(space.id.clone(), "Note".into()).unwrap();
        let db = rusqlite::Connection::open(root.database()).unwrap();
        let note_relative: String = db
            .query_row(
                "SELECT relative_path FROM documents WHERE id=?1",
                [&note.id],
                |r| r.get(0),
            )
            .unwrap();
        let doc1 = uuid::Uuid::new_v4().to_string();
        let doc2 = uuid::Uuid::new_v4().to_string();
        let external = uuid::Uuid::new_v4().to_string();
        for (id, path) in [(&doc1, "one.pdf"), (&doc2, "two.pdf")] {
            db.execute("INSERT INTO documents(id,kind,title,relative_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','PDF',?2,'{}','managed',1,1)",rusqlite::params![id,path]).unwrap();
        }
        db.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','External','/private/original.pdf','{}','referenced',1,1)",[&external]).unwrap();
        let staged = parent.join("staged");
        let mut inventory = Vec::new();
        let note_bytes = std::fs::read(root.notes().join(&note_relative)).unwrap();
        for (path, bytes) in [
            (format!("notes/{note_relative}"), note_bytes.as_slice()),
            ("documents/one.pdf".into(), b"same".as_slice()),
            ("documents/two.pdf".into(), b"same".as_slice()),
        ] {
            let dest = staged.join(&path);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::write(dest, bytes).unwrap();
            inventory.push(ManagedFile {
                path,
                size: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(bytes)),
            });
        }
        let selections = std::collections::HashMap::from([(
            external.clone(),
            crate::backup_records::PortableReferenceSelection {
                root_id: "root-1".into(),
                relative_path: "papers/original.pdf".into(),
            },
        )]);
        let roots = vec![("root-1".into(), "External documents".into())];
        let built = build_manifest(
            &root.database(),
            &staged,
            &inventory,
            &[],
            &selections,
            &roots,
            "2026-01-01T12:00:00Z",
            false,
        )
        .unwrap();
        assert_eq!(built.manifest["format"], "org.vellum.application-backup");
        assert_eq!(built.manifest["formatVersion"], 1);
        assert_eq!(built.manifest["archiveType"], "application-backup");
        assert_eq!(built.manifest["completeness"], "complete");
        let docs = built.records["records/documents.json"]["items"]
            .as_array()
            .unwrap();
        let one = docs.iter().find(|d| d["id"] == doc1).unwrap();
        let two = docs.iter().find(|d| d["id"] == doc2).unwrap();
        assert_eq!(one["resourcePath"], two["resourcePath"]);
        assert!(
            built
                .resources
                .contains_key(one["resourcePath"].as_str().unwrap())
        );
        assert_eq!(
            built
                .resources
                .keys()
                .filter(|p| p.starts_with("resources/documents/"))
                .count(),
            1
        );
        let ext = docs.iter().find(|d| d["id"] == external).unwrap();
        assert_eq!(ext["reference"]["rootId"], "root-1");
        assert!(
            built.manifest["files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f["path"] == one["resourcePath"] && f["sha256"] == one["sha256"])
        );
        assert!(
            build_manifest(
                &root.database(),
                &staged,
                &inventory,
                &[],
                &selections,
                &[],
                "2026-01-01T12:00:00Z",
                false
            )
            .is_err()
        );
        drop(db);
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn validates_selected_reference_roots() {
        let records = BTreeMap::from([(
            "records/documents.json".to_owned(),
            serde_json::json!({"schemaVersion":1,"items":[{"storageMode":"referenced","reference":{"rootId":"root-1","relativePath":"papers/book.pdf"}}]}),
        )]);
        assert!(validate_reference_roots(&records, &["root-1".into()]).is_ok());
        assert!(validate_reference_roots(&records, &[]).is_err());
        assert!(validate_reference_roots(&records, &["root-1".into(), "root-1".into()]).is_err());
    }

    #[test]
    fn deduplicates_inventory_and_rejects_modified_content() {
        let root = std::env::temp_dir().join(format!("vellum-inventory-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a"), b"same").unwrap();
        std::fs::write(root.join("b"), b"same").unwrap();
        let digest = format!("{:x}", Sha256::digest(b"same"));
        let inventory = vec![
            ManagedFile {
                path: "a".into(),
                size: 4,
                sha256: digest.clone(),
            },
            ManagedFile {
                path: "b".into(),
                size: 4,
                sha256: digest.clone(),
            },
        ];
        let index = index_inventory(&root, &inventory).unwrap();
        assert_eq!(index[&digest], vec!["a", "b"]);
        std::fs::write(root.join("b"), b"else").unwrap();
        assert!(index_inventory(&root, &inventory).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
