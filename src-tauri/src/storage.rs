use crate::persistence::{Repository, database_error};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, HashSet}, fs, path::{Component, Path, PathBuf}, time::UNIX_EPOCH};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCategory { pub bytes: u64, pub files: u64 }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSpace { pub id: String, pub name: String, pub notes_bytes: u64, pub documents_bytes: u64, pub image_bytes: u64, pub shared_bytes: u64, pub total_bytes: u64 }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageExternalReference { pub id: String, pub title: String, pub space_ids: Vec<String>, pub available: bool }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageResource { pub id: String, pub title: String, pub path: String, pub bytes: u64, pub space_ids: Vec<String> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDuplicateGroup { pub sha256: String, pub bytes: u64, pub resources: Vec<StorageResource>, pub shared_physical_file: bool }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageOrphan { pub path: String, pub bytes: u64, pub sha256: String, pub deletable: bool, pub reason: Option<String> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousLibrary { pub id: String, pub path: String, pub bytes: u64, pub modified_at: Option<i64>, pub verified: bool }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageReport {
    pub library_path: String, pub total_bytes: u64, pub notes: StorageCategory, pub documents: StorageCategory,
    pub image_attachments: StorageCategory, pub themes: StorageCategory, pub snippets: StorageCategory,
    pub database: StorageCategory, pub temporary_files: StorageCategory, pub other: StorageCategory,
    pub spaces: Vec<StorageSpace>, pub external_references: Vec<StorageExternalReference>,
    pub duplicate_groups: Vec<StorageDuplicateGroup>, pub orphans: Vec<StorageOrphan>,
    pub previous_libraries: Vec<PreviousLibrary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageScanProgress { pub phase: String, pub files_scanned: u64, pub bytes_scanned: u64 }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviousMarker { kind: String, id: String, created_at: i64 }

#[derive(Debug, Clone)]
struct DiskFile { full: PathBuf, relative: String, bytes: u64 }

fn walk(root: &Path, dir: &Path, progress: &mut impl FnMut(&str, u64, u64)) -> Result<Vec<DiskFile>, String> {
    if !dir.exists() { return Ok(Vec::new()); }
    let meta = fs::symlink_metadata(dir).map_err(|e| format!("Unable to inspect {}: {e}", dir.display()))?;
    if !meta.file_type().is_dir() { return Err(format!("Managed storage directory is not a regular directory: {}", dir.display())); }
    let mut result = Vec::new();
    let mut entries = fs::read_dir(dir).map_err(|e| format!("Unable to scan {}: {e}", dir.display()))?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|e| format!("Unable to inspect {}: {e}", path.display()))?;
        if metadata.file_type().is_symlink() { return Err(format!("Storage scan stopped at symbolic link: {}", path.display())); }
        if metadata.file_type().is_dir() { result.extend(walk(root, &path, progress)?); }
        else if metadata.file_type().is_file() {
            let relative = path.strip_prefix(root).map_err(|e| e.to_string())?.components().map(|component| component.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            progress(&relative, metadata.len(), metadata.len());
            result.push(DiskFile { full: path, relative, bytes: metadata.len() });
        } else { return Err(format!("Unsupported item in managed storage: {}", path.display())); }
    }
    Ok(result)
}

fn category(files: &[&DiskFile]) -> StorageCategory { StorageCategory { bytes: files.iter().map(|file| file.bytes).sum(), files: files.len() as u64 } }
fn text_sources(repo: &Repository, files: &[DiskFile]) -> Result<Vec<String>, String> {
    let connection = repo.connection()?;
    let mut texts = Vec::new();
    let mut stmt = connection.prepare("SELECT relative_path FROM documents WHERE kind='note'").map_err(database_error)?;
    let paths = stmt.query_map([], |row| row.get::<_, Option<String>>(0)).map_err(database_error)?.collect::<Result<Vec<_>, _>>().map_err(database_error)?;
    for relative in paths.into_iter().flatten() {
        let path = repo.data_root().join("notes").join(relative);
        if path.is_file() { if let Ok(value) = fs::read_to_string(path) { texts.push(value); } }
    }
    let mut stmt = connection.prepare("SELECT content FROM note_templates").map_err(database_error)?;
    texts.extend(stmt.query_map([], |row| row.get::<_, String>(0)).map_err(database_error)?.collect::<Result<Vec<_>, _>>().map_err(database_error)?);
    for file in files.iter().filter(|file| file.relative.starts_with("themes/") || file.relative.starts_with("snippets/")) {
        if file.bytes <= 4 * 1024 * 1024 { if let Ok(value) = fs::read_to_string(&file.full) { texts.push(value); } }
    }
    Ok(texts)
}

impl Repository {
    pub fn storage_report(&self, mut progress: impl FnMut(StorageScanProgress)) -> Result<StorageReport, String> {
        let root = self.data_root();
        let mut scanned = 0u64; let mut bytes_scanned = 0u64;
        let mut walk_progress = |path: &str, bytes: u64, _: u64| { scanned += 1; bytes_scanned += bytes; let phase = path.split('/').next().unwrap_or("library").to_owned(); progress(StorageScanProgress { phase, files_scanned: scanned, bytes_scanned }); };
        let all = walk(&root, &root, &mut walk_progress)?;
        let connection = self.connection()?;
        let mut spaces = HashMap::<String, StorageSpace>::new();
        {
            let mut statement = connection.prepare("SELECT id,name FROM spaces ORDER BY name COLLATE NOCASE").map_err(database_error)?;
            for row in statement.query_map([], |row| Ok(StorageSpace { id: row.get(0)?, name: row.get(1)?, notes_bytes:0,documents_bytes:0,image_bytes:0,shared_bytes:0,total_bytes:0 })) .map_err(database_error)? { let item = row.map_err(database_error)?; spaces.insert(item.id.clone(), item); }
        }
        let mut association_spaces = HashMap::<String, Vec<String>>::new();
        { let mut statement = connection.prepare("SELECT document_id,space_id FROM space_documents ORDER BY document_id,space_id").map_err(database_error)?; for row in statement.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))).map_err(database_error)? { let (document,space) = row.map_err(database_error)?; association_spaces.entry(document).or_default().push(space); } }
        let mut known_paths = HashSet::<String>::new();
        let mut docs = Vec::<StorageResource>::new();
        let mut external_references = Vec::new();
        let mut file_types = HashMap::<String,String>::new();
        let mut hashes = HashMap::<String,Option<String>>::new();
        { let mut statement = connection.prepare("SELECT id,kind,title,storage_mode,relative_path,external_path,content_hash,metadata_json FROM documents ORDER BY id").map_err(database_error)?;
          let rows = statement.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,Option<String>>(4)?,row.get::<_,Option<String>>(5)?,row.get::<_,Option<String>>(6)?,row.get::<_,String>(7)?))).map_err(database_error)?;
          for row in rows { let (id,kind,title,mode,relative,external,hash,metadata) = row.map_err(database_error)?; let assoc = association_spaces.get(&id).cloned().unwrap_or_default();
            if kind == "document" && mode == "referenced" { external_references.push(StorageExternalReference { id, title, space_ids: assoc, available: external.as_ref().is_some_and(|path| Path::new(path).is_file()) }); continue; }
            if kind == "document" && mode == "managed" { if let Some(path) = relative { let path = path.replace('\\', "/"); known_paths.insert(format!("documents/{path}")); let bytes = all.iter().find(|file| file.relative == format!("documents/{path}")).map_or(0, |file| file.bytes); let file_type = serde_json::from_str::<serde_json::Value>(&metadata).ok().and_then(|value| value["fileType"].as_str().map(str::to_owned)).unwrap_or_default(); file_types.insert(id.clone(), file_type); hashes.insert(id.clone(), hash); docs.push(StorageResource { id, title, path, bytes, space_ids: assoc }); } }
            else if kind == "note" { if let Some(path) = relative { let path = path.replace('\\', "/"); known_paths.insert(format!("notes/{path}")); } }
          }
        }
        let texts = text_sources(self, &all)?;
        let referenced_hashes = docs.iter().filter_map(|doc| hashes.get(&doc.id).and_then(|hash| hash.as_ref()).filter(|hash| texts.iter().any(|text| text.contains(*hash))).map(|hash| hash.clone())).collect::<HashSet<_>>();
        for doc in &docs { for space_id in &doc.space_ids { if let Some(space) = spaces.get_mut(space_id) { let shared = doc.space_ids.len() > 1; if file_types.get(&doc.id).is_some_and(|value| matches!(value.to_ascii_lowercase().as_str(),"png"|"jpg"|"jpeg"|"gif"|"webp"|"image/png"|"image/jpeg"|"image/gif"|"image/webp")) { space.image_bytes += doc.bytes; } else { space.documents_bytes += doc.bytes; } if shared { space.shared_bytes += doc.bytes; } } } }
        for space in spaces.values_mut() { space.total_bytes = space.notes_bytes + space.documents_bytes + space.image_bytes; }
        { let mut statement = connection.prepare("SELECT d.relative_path,sd.space_id FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE d.kind='note'").map_err(database_error)?; for row in statement.query_map([], |row| Ok((row.get::<_,Option<String>>(0)?,row.get::<_,String>(1)?))).map_err(database_error)? { let (path,space_id) = row.map_err(database_error)?; if let Some(path) = path { let full = root.join("notes").join(&path); let bytes = fs::metadata(full).map_or(0, |metadata| metadata.len()); if let Some(space) = spaces.get_mut(&space_id) { space.notes_bytes += bytes; space.total_bytes += bytes; } } } }
        let all_by_path = all.iter().map(|file| (file.relative.clone(), file)).collect::<HashMap<_,_>>();
        let note_files = all.iter().filter(|file| file.relative.starts_with("notes/")).collect::<Vec<_>>();
        let doc_files = all.iter().filter(|file| file.relative.starts_with("documents/")).collect::<Vec<_>>();
        let image_files = docs.iter().filter(|doc| file_types.get(&doc.id).is_some_and(|value| matches!(value.to_ascii_lowercase().as_str(),"png"|"jpg"|"jpeg"|"gif"|"webp"|"image/png"|"image/jpeg"|"image/gif"|"image/webp"))).filter_map(|doc| { let key = format!("documents/{}",doc.path); all_by_path.get(&key).map(|file| file.relative.clone()) }).collect::<HashSet<_>>();
        let document_category_files = doc_files.iter().filter(|file| !image_files.contains(&file.relative)).copied().collect::<Vec<_>>();
        let image_category_files = doc_files.iter().filter(|file| image_files.contains(&file.relative)).copied().collect::<Vec<_>>();
        let theme_files = all.iter().filter(|file| file.relative.starts_with("themes/")).collect::<Vec<_>>();
        let snippet_files = all.iter().filter(|file| file.relative.starts_with("snippets/")).collect::<Vec<_>>();
        // Only files under the dedicated cache folder are automatically clearable.
        // Import staging files may still be owned by an in-flight write.
        let temp_files = all.iter().filter(|file| file.relative.starts_with("cache/")).collect::<Vec<_>>();
        let database_file_paths = ["vellum.sqlite3", "vellum.sqlite3-wal", "vellum.sqlite3-shm", "vellum.sqlite3-journal"];
        let database_files = all.iter().filter(|file| database_file_paths.contains(&file.relative.as_str())).collect::<Vec<_>>();
        let known_category = |file: &&DiskFile| file.relative.starts_with("notes/") || file.relative.starts_with("documents/") || file.relative.starts_with("themes/") || file.relative.starts_with("snippets/") || file.relative.starts_with("cache/") || database_file_paths.contains(&file.relative.as_str());
        let other_files = all.iter().filter(|file| !known_category(file)).collect::<Vec<_>>();
        let mut duplicate_groups = HashMap::<String,Vec<StorageResource>>::new();
        for doc in &docs { if let Some(hash) = hashes.get(&doc.id).and_then(|value| value.as_ref()) { if !hash.is_empty() { duplicate_groups.entry(hash.clone()).or_default().push(doc.clone()); } } }
        let duplicate_groups = duplicate_groups.into_iter().filter(|(_,resources)| resources.len()>1).map(|(sha256,resources)| { let distinct_paths = resources.iter().map(|resource| resource.path.clone()).collect::<HashSet<_>>(); let bytes = resources.first().map_or(0, |resource| resource.bytes); StorageDuplicateGroup { sha256,bytes,shared_physical_file:distinct_paths.len()==1,resources } }).collect::<Vec<_>>();
        let mut orphans = Vec::new();
        for file in all.iter().filter(|file| (file.relative.starts_with("notes/") || file.relative.starts_with("documents/")) && !known_paths.contains(&file.relative)) {
            let digest = fs::read(&file.full).map(|bytes| format!("{:x}",Sha256::digest(bytes))).unwrap_or_default();
            let referenced = texts.iter().any(|text| text.contains(&digest) || text.contains(&file.relative) || text.contains(file.full.file_name().unwrap_or_default().to_string_lossy().as_ref()));
            let transient = file.relative.ends_with(".importing") || file.relative.ends_with(".tmp");
            orphans.push(StorageOrphan { path: file.relative.clone(), bytes: file.bytes, sha256: digest, deletable: !referenced && !transient, reason: if referenced { Some("A note, template, theme, or snippet refers to this file.".into()) } else if transient { Some("This looks like an in-progress temporary file.".into()) } else { None } });
        }
        let (previous_libraries, _) = self.previous_libraries()?;
        let categories = [category(&note_files),category(&document_category_files),category(&image_category_files),category(&theme_files),category(&snippet_files),category(&database_files),category(&temp_files),category(&other_files)];
        let total_bytes = all.iter().map(|file| file.bytes).sum();
        let _ = referenced_hashes;
        Ok(StorageReport { library_path: root.to_string_lossy().into_owned(), total_bytes, notes:categories[0].clone(),documents:categories[1].clone(),image_attachments:categories[2].clone(),themes:categories[3].clone(),snippets:categories[4].clone(),database:categories[5].clone(),temporary_files:categories[6].clone(),other:categories[7].clone(),spaces:spaces.into_values().collect(),external_references,duplicate_groups,orphans,previous_libraries })
    }

    pub fn clear_storage_temporary_files(&self) -> Result<u64, String> {
        let _permit = self.write_permit()?;
        let root = self.data_root().join("cache");
        let mut progress = |_: &str, _: u64, _: u64| {};
        let files = walk(&self.data_root(), &root, &mut progress)?;
        let bytes = files.iter().map(|file| file.bytes).sum();
        for file in files { fs::remove_file(file.full).map_err(|e| format!("Could not clear cache file: {e}"))?; }
        remove_empty_directories(&root)?;
        fs::create_dir_all(&root).map_err(|e| format!("Could not recreate cache directory: {e}"))?;
        Ok(bytes)
    }

    pub fn delete_storage_orphan(&self, relative: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let relative_path = Path::new(&relative);
        if relative_path.components().any(|part| !matches!(part, Component::Normal(_))) || !(relative.starts_with("notes/") || relative.starts_with("documents/")) { return Err("Only verified unowned note or document files can be deleted here.".into()); }
        let root = self.data_root(); let full = root.join(relative_path);
        let parent = full.parent().ok_or("Resource path is invalid.")?.canonicalize().map_err(|e| e.to_string())?;
        if !parent.starts_with(&root.canonicalize().map_err(|e| e.to_string())?) { return Err("Resource is outside the managed library.".into()); }
        let metadata = fs::symlink_metadata(&full).map_err(|e| e.to_string())?;
        if !metadata.file_type().is_file() { return Err("Only regular unowned files can be deleted.".into()); }
        let report = self.storage_report(|_| {})?;
        let candidate = report.orphans.iter().find(|item| item.path == relative).ok_or("File is no longer an orphan. Refresh storage review and try again.")?;
        if !candidate.deletable { return Err(candidate.reason.clone().unwrap_or_else(|| "File is referenced and cannot be deleted.".into())); }
        let digest = format!("{:x}",Sha256::digest(fs::read(&full).map_err(|e|e.to_string())?));
        if digest != candidate.sha256 { return Err("File changed during review. Refresh storage review before deleting it.".into()); }
        fs::remove_file(full).map_err(|e| format!("Could not delete orphan file: {e}"))
    }

    pub fn previous_libraries(&self) -> Result<(Vec<PreviousLibrary>, PathBuf), String> {
        let active = self.data_root().canonicalize().map_err(|e| e.to_string())?;
        let parent = active.parent().ok_or("Library root has no parent directory.")?;
        let mut result = Vec::new();
        let entries = fs::read_dir(parent).map_err(|e| format!("Unable to list retained libraries: {e}"))?;
        for entry in entries { let entry = entry.map_err(|e| e.to_string())?; let name = entry.file_name().to_string_lossy().into_owned(); let id = name.strip_prefix(".vellum-previous-").unwrap_or(""); if Uuid::parse_str(id).is_err() { continue; }
            let path = entry.path(); let metadata = match fs::symlink_metadata(&path) { Ok(value) if value.file_type().is_dir() => value, _ => continue }; if path.canonicalize().ok().as_deref() == Some(active.as_path()) { continue; }
            let size = directory_size_verified(&path).unwrap_or(0); let marker_path = path.join(".vellum-previous-library.json"); let marker = fs::read(&marker_path).ok().and_then(|bytes|serde_json::from_slice::<PreviousMarker>(&bytes).ok()); let verified = marker.as_ref().is_some_and(|marker| marker.kind=="vellum-previous-library" && marker.id==id) && verify_library_directory(&path).is_ok(); let modified_at = marker.map(|marker| marker.created_at).or_else(|| metadata.modified().ok().and_then(|time|time.duration_since(UNIX_EPOCH).ok()).map(|duration|duration.as_secs() as i64));
            result.push(PreviousLibrary { id:id.to_owned(),path:path.to_string_lossy().into_owned(),bytes:size,modified_at,verified });
        }
        result.sort_by_key(|item| std::cmp::Reverse(item.modified_at.unwrap_or(0)));
        Ok((result,parent.to_path_buf()))
    }

    pub fn delete_previous_library(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let parsed = Uuid::parse_str(&id).map_err(|_| "Previous library ID is invalid.")?;
        let (listed, parent) = self.previous_libraries()?; let item = listed.iter().find(|item| item.id == parsed.to_string() && item.verified).ok_or("This previous library is not verified for deletion.")?;
        let active = self.data_root().canonicalize().map_err(|e|e.to_string())?; let path=PathBuf::from(&item.path); let canonical=path.canonicalize().map_err(|e|e.to_string())?; if canonical==active || canonical.parent()!=Some(parent.canonicalize().map_err(|e|e.to_string())?.as_path()) { return Err("Refusing to delete the active or ambiguous library directory.".into()); }
        if !verify_library_directory(&canonical).is_ok() { return Err("Previous library verification changed. It was not deleted.".into()); }
        fs::remove_dir_all(canonical).map_err(|e|format!("Could not delete previous library: {e}"))
    }
}

fn remove_empty_directories(root: &Path) -> Result<(), String> { if !root.is_dir() { return Ok(()); } for entry in fs::read_dir(root).map_err(|e|e.to_string())? { let path=entry.map_err(|e|e.to_string())?.path(); if path.is_dir() { remove_empty_directories(&path)?; let _=fs::remove_dir(&path); } } Ok(()) }
fn directory_size_verified(root: &Path) -> Result<u64,String> { let mut progress=|_:&str,_:u64,_:u64|{}; Ok(walk(root,root,&mut progress)?.iter().map(|file|file.bytes).sum()) }
fn verify_library_directory(path: &Path) -> Result<(),String> {
    let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?; if !meta.file_type().is_dir() { return Err("Not a library directory.".into()); }
    for dir in ["notes","documents","themes","snippets"] { let item=fs::symlink_metadata(path.join(dir)).map_err(|e|e.to_string())?; if !item.file_type().is_dir() { return Err("Library component is unsafe.".into()); } }
    let db_path=path.join("vellum.sqlite3"); let db_meta=fs::symlink_metadata(&db_path).map_err(|e|e.to_string())?; if !db_meta.file_type().is_file() { return Err("Library database is unsafe.".into()); }
    let db=rusqlite::Connection::open_with_flags(db_path,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?; let integrity:String=db.query_row("PRAGMA integrity_check",[],|row|row.get(0)).map_err(|e|e.to_string())?; if integrity!="ok" { return Err("Library database failed integrity check.".into()); } if db.prepare("PRAGMA foreign_key_check").map_err(|e|e.to_string())?.query([]).map_err(|e|e.to_string())?.next().map_err(|e|e.to_string())?.is_some(){return Err("Library database has foreign key errors.".into());} Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Repository;
    use uuid::Uuid;

    fn repo() -> Repository {
        Repository::initialize_at(&std::env::temp_dir().join(format!("vellum-storage-test-{}", Uuid::new_v4()))).unwrap()
    }

    #[test]
    fn shared_managed_file_is_counted_once_and_external_bytes_are_excluded() {
        let repository = repo();
        let one = repository.create_space("One".into()).unwrap();
        let two = repository.create_space("Two".into()).unwrap();
        let bytes = b"shared payload";
        let hash = format!("{:x}", Sha256::digest(bytes));
        fs::write(repository.data_root().join("documents/shared.pdf"), bytes).unwrap();
        let connection = repository.connection().unwrap();
        connection.execute("INSERT INTO documents(id,kind,title,relative_path,content_hash,metadata_json,storage_mode,created_at,updated_at) VALUES('shared','document','Shared','shared.pdf',?1,'{\"fileType\":\"pdf\"}','managed',1,1)", [&hash]).unwrap();
        connection.execute("INSERT INTO space_documents(document_id,space_id,created_at) VALUES('shared',?1,1),('shared',?2,1)", [&one.id, &two.id]).unwrap();
        fs::write(repository.data_root().join("documents/copy.pdf"), bytes).unwrap();
        connection.execute("INSERT INTO documents(id,kind,title,relative_path,content_hash,metadata_json,storage_mode,created_at,updated_at) VALUES('copy','document','Copy','copy.pdf',?1,'{\"fileType\":\"pdf\"}','managed',1,1)", [&hash]).unwrap();
        connection.execute("INSERT INTO space_documents(document_id,space_id,created_at) VALUES('copy',?1,1)", [&one.id]).unwrap();
        connection.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,storage_mode,created_at,updated_at) VALUES('external','document','External','/missing/external.pdf','{\"fileType\":\"pdf\",\"size\":99999}','referenced',1,1)", []).unwrap();
        drop(connection);
        let report = repository.storage_report(|_| {}).unwrap();
        assert_eq!(report.documents.bytes, (bytes.len() * 2) as u64);
        assert_eq!(report.total_bytes, report.notes.bytes + report.documents.bytes + report.image_attachments.bytes + report.themes.bytes + report.snippets.bytes + report.database.bytes + report.temporary_files.bytes + report.other.bytes);
        assert_eq!(report.external_references.len(), 1);
        assert!(!report.external_references[0].available);
        assert_eq!(report.spaces.iter().filter(|space| space.shared_bytes == bytes.len() as u64).count(), 2);
        let duplicate = report.duplicate_groups.iter().find(|group| group.sha256 == hash).unwrap();
        assert!(!duplicate.shared_physical_file);
        assert_eq!(duplicate.resources.len(), 2);
        let _ = fs::remove_dir_all(repository.data_root());
    }

    #[test]
    fn referenced_orphan_is_protected_and_unreferenced_orphan_can_be_removed() {
        let repository = repo();
        let space = repository.create_space("Notes".into()).unwrap();
        let note = repository.create_note(space.id, "Link".into()).unwrap();
        fs::write(repository.data_root().join("documents/used.bin"), b"used").unwrap();
        fs::write(repository.data_root().join("documents/free.bin"), b"free").unwrap();
        repository.save_note(note.id, "[file](used.bin)".into()).unwrap();
        let report = repository.storage_report(|_| {}).unwrap();
        let used = report.orphans.iter().find(|item| item.path == "documents/used.bin").unwrap();
        let free = report.orphans.iter().find(|item| item.path == "documents/free.bin").unwrap();
        assert!(!used.deletable);
        assert!(repository.delete_storage_orphan(used.path.clone()).is_err());
        assert!(free.deletable);
        repository.delete_storage_orphan(free.path.clone()).unwrap();
        assert!(repository.data_root().join("documents/used.bin").exists());
        assert!(!repository.data_root().join("documents/free.bin").exists());
        let _ = fs::remove_dir_all(repository.data_root());
    }

    #[test]
    fn cache_cleanup_preserves_documents_and_previous_library_deletion_preserves_active_library() {
        let repository = repo();
        let active = repository.data_root();
        let space = repository.create_space("Keep".into()).unwrap();
        let note = repository.create_note(space.id, "Keep note".into()).unwrap();
        fs::write(active.join("documents/original.bin"), b"original").unwrap();
        fs::write(active.join("cache/unused.bin"), b"cache data").unwrap();
        assert_eq!(repository.clear_storage_temporary_files().unwrap(), 10);
        assert!(active.join("documents/original.bin").exists());
        assert!(active.join("notes").join(format!("{}.md", note.id)).exists());

        let previous = active.parent().unwrap().join(format!(".vellum-previous-{}", Uuid::new_v4()));
        let _old = Repository::initialize_at(&previous).unwrap();
        fs::create_dir_all(previous.join("themes")).unwrap();
        fs::create_dir_all(previous.join("snippets")).unwrap();
        let id = previous.file_name().unwrap().to_string_lossy().trim_start_matches(".vellum-previous-").to_owned();
        fs::write(previous.join(".vellum-previous-library.json"), serde_json::json!({"kind":"vellum-previous-library","id":id,"createdAt":1}).to_string()).unwrap();
        repository.delete_previous_library(id).unwrap();
        assert!(active.join("vellum.sqlite3").is_file());
        assert!(!previous.exists());
        let _ = fs::remove_dir_all(active);
    }
}
