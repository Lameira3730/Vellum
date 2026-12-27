use crate::{persistence::Repository, space_import::valid_path};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryResult {
    pub status: String,
    pub actual_hash: String,
    pub expected_hash: Option<String>,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RootRecoveryResult {
    pub recovered: usize,
    pub missing: usize,
    pub mismatched: usize,
}

fn file_hash(path: &Path) -> Result<String, String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("Unable to read selected file: {e}"))?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("Select a regular file.".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn recover(
    repo: &Repository,
    space_id: &str,
    id: &str,
    path: &Path,
    accepted_hash: Option<&str>,
) -> Result<RecoveryResult, String> {
    let _permit = repo.write_permit()?;
    recover_inner(repo, space_id, id, path, accepted_hash)
}

fn recover_inner(
    repo: &Repository,
    space_id: &str,
    id: &str,
    path: &Path,
    accepted_hash: Option<&str>,
) -> Result<RecoveryResult, String> {
    let connection = repo.connection()?;
    let row: Option<(String, Option<String>)> = connection.query_row("SELECT d.metadata_json,d.content_hash FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE d.id=?1 AND sd.space_id=?2 AND d.kind='document'", params![id,space_id], |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e| e.to_string())?;
    let (metadata_json, expected) = row.ok_or("Document not found in this Space.")?;
    if repo.managed_document_path(id.to_owned()).is_ok() {
        return Err("This document is already available.".into());
    }
    if !path.is_absolute() {
        return Err("Select an absolute file path.".into());
    }
    let path = path
        .canonicalize()
        .map_err(|e| format!("Unable to access selected file: {e}"))?;
    let actual = file_hash(&path)?;
    if expected
        .as_deref()
        .is_some_and(|hash| !hash.eq_ignore_ascii_case(&actual))
        && accepted_hash != Some(actual.as_str())
    {
        return Ok(RecoveryResult {
            status: "mismatch".into(),
            actual_hash: actual,
            expected_hash: expected,
        });
    }
    let mut metadata: serde_json::Value =
        serde_json::from_str(&metadata_json).map_err(|e| e.to_string())?;
    metadata["importResolution"] = serde_json::json!(if expected
        .as_deref()
        .is_some_and(|h| !h.eq_ignore_ascii_case(&actual))
    {
        "replacement"
    } else {
        "recovered"
    });
    metadata["recoveredSha256"] = serde_json::json!(actual);
    connection.execute("UPDATE documents SET storage_mode='referenced', relative_path=NULL, external_path=?1, metadata_json=?2 WHERE id=?3",params![path.to_string_lossy(),metadata.to_string(),id]).map_err(|e| e.to_string())?;
    Ok(RecoveryResult {
        status: "recovered".into(),
        actual_hash: actual,
        expected_hash: expected,
    })
}

pub fn recover_root(
    repo: &Repository,
    space_id: &str,
    root_id: &str,
    root: &Path,
) -> Result<RootRecoveryResult, String> {
    let _permit = repo.write_permit()?;
    if !root.is_absolute() {
        return Err("Select an absolute folder path.".into());
    }
    let root = root
        .canonicalize()
        .map_err(|e| format!("Unable to access selected folder: {e}"))?;
    if !root.is_dir() {
        return Err("Select a folder.".into());
    }
    let conn = repo.connection()?;
    let mut stmt = conn.prepare("SELECT d.id,d.metadata_json FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='document'").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![space_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut result = RootRecoveryResult::default();
    for (id, metadata) in rows {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&metadata) else {
            continue;
        };
        if value.pointer("/reference/rootId").and_then(|v| v.as_str()) != Some(root_id)
            || repo.managed_document_path(id.clone()).is_ok()
        {
            continue;
        }
        let Some(relative) = value
            .pointer("/reference/relativePath")
            .and_then(|v| v.as_str())
        else {
            result.missing += 1;
            continue;
        };
        if !valid_path(relative) {
            result.missing += 1;
            continue;
        }
        let Ok(candidate) = root.join(relative).canonicalize() else {
            result.missing += 1;
            continue;
        };
        if !candidate.starts_with(&root) || !candidate.is_file() {
            result.missing += 1;
            continue;
        }
        match recover_inner(repo, space_id, &id, &candidate, None) {
            Ok(outcome) if outcome.status == "recovered" => result.recovered += 1,
            Ok(_) => result.mismatched += 1,
            Err(_) => result.missing += 1,
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;
    fn setup() -> (std::path::PathBuf, Repository, String) {
        let root = std::env::temp_dir().join(format!("vellum-recovery-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("documents")).unwrap();
        fs::create_dir_all(root.join("notes")).unwrap();
        let repo = Repository::for_path(root.join("db.sqlite")).unwrap();
        let space = repo.create_space("Recovery".into()).unwrap();
        (root, repo, space.id)
    }
    fn add(repo: &Repository, space: &str, id: &str, expected: &str, path: &str) {
        let metadata = serde_json::json!({"originalFilename":"paper.pdf","fileType":"pdf","size":3,"reference":{"rootId":"root-1","relativePath":path},"importResolution":"unresolved"});
        let conn = repo.connection().unwrap();
        conn.execute("INSERT INTO documents(id,kind,title,storage_mode,metadata_json,content_hash,created_at,updated_at) VALUES(?1,'document','Paper','referenced',?2,?3,1,1)", params![id,metadata.to_string(),expected]).unwrap();
        conn.execute(
            "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)",
            params![space, id],
        )
        .unwrap();
    }
    #[test]
    fn mismatch_requires_explicit_same_digest_and_preserves_identity() {
        let (root, repo, space) = setup();
        let id = Uuid::new_v4().to_string();
        let expected = format!("{:x}", Sha256::digest(b"original"));
        add(&repo, &space, &id, &expected, "paper.pdf");
        let workspace = repo
            .create_workspace(space.clone(), "Reading".into())
            .unwrap();
        let layout = serde_json::json!({"version":1,"root":{"kind":"pane","id":"pane","activeTabId":"tab","tabs":[{"id":"tab","resourceKind":"pdf","resourceId":id,"title":"Paper","viewState":{"pdfPage":7,"scrollTop":120}}]},"recentlyClosed":[]}).to_string();
        repo.save_workspace_state(
            workspace.id.clone(),
            crate::persistence::SaveWorkspaceInput {
                version: 1,
                state_json: layout.clone(),
            },
        )
        .unwrap();
        let selected = root.join("paper.pdf");
        fs::write(&selected, b"replacement").unwrap();
        let mismatch = recover(&repo, &space, &id, &selected, None).unwrap();
        assert_eq!(mismatch.status, "mismatch");
        assert!(!repo.list_documents(space.clone()).unwrap()[0].available);
        fs::write(&selected, b"changed again").unwrap();
        assert_eq!(
            recover(&repo, &space, &id, &selected, Some(&mismatch.actual_hash))
                .unwrap()
                .status,
            "mismatch"
        );
        fs::write(&selected, b"replacement").unwrap();
        assert_eq!(
            recover(&repo, &space, &id, &selected, Some(&mismatch.actual_hash))
                .unwrap()
                .status,
            "recovered"
        );
        let doc = repo.list_documents(space.clone()).unwrap().remove(0);
        assert_eq!(doc.id, id);
        assert!(doc.available && doc.replacement);
        assert_eq!(
            repo.workspace(workspace.id).unwrap().unwrap().state_json,
            layout
        );
        assert_eq!(
            repo.read_managed_document(id.clone()).unwrap(),
            b"replacement"
        );
        let reopened = Repository::for_path(root.join("db.sqlite")).unwrap();
        assert_eq!(reopened.read_managed_document(id).unwrap(), b"replacement");
        assert_eq!(fs::read(&selected).unwrap(), b"replacement");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn root_recovery_resolves_matching_files_and_reports_missing_and_mismatch() {
        let (root, repo, space) = setup();
        let digest = format!("{:x}", Sha256::digest(b"abc"));
        for (id, path) in [
            ("one", "a.pdf"),
            ("two", "b.pdf"),
            ("three", "missing.pdf"),
            ("unsafe", "../escape.pdf"),
        ] {
            add(&repo, &space, id, &digest, path);
        }
        fs::write(root.join("a.pdf"), b"abc").unwrap();
        fs::write(root.join("b.pdf"), b"different").unwrap();
        let result = recover_root(&repo, &space, "root-1", &root).unwrap();
        assert_eq!(
            (result.recovered, result.mismatched, result.missing),
            (1, 1, 2)
        );
        assert_eq!(repo.read_managed_document("one".into()).unwrap(), b"abc");
        assert!(repo.read_managed_document("two".into()).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
