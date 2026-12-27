use crate::persistence::{Repository, database_error, now};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use unicode_casefold::UnicodeCaseFold;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceTag {
    pub resource_kind: String,
    pub resource_id: String,
    pub tag_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Favorite {
    pub resource_kind: String,
    pub resource_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetResourceTagsInput {
    pub resource_kind: String,
    pub resource_id: String,
    pub tag_ids: Vec<String>,
}

impl Repository {
    pub fn list_tags(&self) -> Result<Vec<Tag>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id,name,color,created_at,updated_at FROM tags ORDER BY name COLLATE NOCASE,id").map_err(database_error)?;
        statement.query_map([], tag_from_row).map_err(database_error)?.collect::<Result<Vec<_>,_>>().map_err(database_error)
    }

    pub fn list_resource_tags(&self) -> Result<Vec<ResourceTag>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT resource_kind,resource_id,tag_id FROM resource_tags ORDER BY resource_kind,resource_id,tag_id").map_err(database_error)?;
        statement.query_map([], |row| Ok(ResourceTag { resource_kind: row.get(0)?, resource_id: row.get(1)?, tag_id: row.get(2)? })).map_err(database_error)?.collect::<Result<Vec<_>,_>>().map_err(database_error)
    }

    pub fn list_favorites(&self) -> Result<Vec<Favorite>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT resource_kind,resource_id FROM favorites ORDER BY created_at DESC,resource_kind,resource_id").map_err(database_error)?;
        statement.query_map([], |row| Ok(Favorite { resource_kind: row.get(0)?, resource_id: row.get(1)? })).map_err(database_error)?.collect::<Result<Vec<_>,_>>().map_err(database_error)
    }

    pub fn create_tag(&self, name: String, color: String) -> Result<Tag, String> {
        let _permit = self.write_permit()?;
        let name = validate_name(name)?;
        let color = validate_color(color)?;
        let key = normalized_name(&name);
        let connection = self.connection()?;
        if let Some(tag) = connection.query_row("SELECT id,name,color,created_at,updated_at FROM tags WHERE normalized_name=?1", [&key], tag_from_row).optional().map_err(database_error)? { return Ok(tag); }
        let timestamp = now();
        let id = Uuid::new_v4().to_string();
        connection.execute("INSERT INTO tags(id,name,normalized_name,color,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?5)", params![id,name,key,color,timestamp]).map_err(database_error)?;
        self.get_tag(id)?.ok_or_else(|| "Tag could not be created.".into())
    }

    pub fn rename_tag(&self, id: String, name: String, color: String) -> Result<Tag, String> {
        let _permit = self.write_permit()?;
        let name = validate_name(name)?;
        let color = validate_color(color)?;
        let key = normalized_name(&name);
        let connection = self.connection()?;
        let changed = connection.execute("UPDATE tags SET name=?1,normalized_name=?2,color=?3,updated_at=?4 WHERE id=?5", params![name,key,color,now(),id]).map_err(|error| {
            if error.to_string().contains("UNIQUE constraint failed") { "A tag with that name already exists. Merge the tags to keep their assignments.".to_string() } else { database_error(error) }
        })?;
        if changed == 0 { return Err("Tag not found.".into()); }
        self.get_tag(id)?.ok_or_else(|| "Tag not found.".into())
    }

    pub fn merge_tags(&self, source_id: String, target_id: String) -> Result<(), String> {
        if source_id == target_id { return Err("Choose two different tags to merge.".into()); }
        let _permit = self.write_permit()?;
        let mut connection = self.connection()?;
        let tx = connection.transaction().map_err(database_error)?;
        let both_exist: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM tags WHERE id=?1) AND EXISTS(SELECT 1 FROM tags WHERE id=?2)", params![source_id,target_id], |row| row.get(0)).map_err(database_error)?;
        if !both_exist { return Err("Tag not found.".into()); }
        tx.execute("INSERT OR IGNORE INTO resource_tags(resource_kind,resource_id,tag_id,created_at) SELECT resource_kind,resource_id,?1,created_at FROM resource_tags WHERE tag_id=?2", params![target_id,source_id]).map_err(database_error)?;
        tx.execute("DELETE FROM tags WHERE id=?1", [&source_id]).map_err(database_error)?;
        tx.commit().map_err(database_error)
    }

    pub fn delete_tag(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        if connection.execute("DELETE FROM tags WHERE id=?1", [&id]).map_err(database_error)? == 0 { return Err("Tag not found.".into()); }
        Ok(())
    }

    pub fn set_resource_tags(&self, input: SetResourceTagsInput) -> Result<Vec<ResourceTag>, String> {
        let _permit = self.write_permit()?;
        if !matches!(input.resource_kind.as_str(), "note" | "document") { return Err("Tags can be assigned to notes and documents.".into()); }
        validate_resource(&input.resource_kind, &input.resource_id)?;
        if input.tag_ids.len() > 50 { return Err("A resource can have at most 50 tags.".into()); }
        let connection = self.connection()?;
        validate_resource_exists(&connection, &input.resource_kind, &input.resource_id)?;
        let unique = input.tag_ids.iter().collect::<std::collections::HashSet<_>>();
        if unique.len() != input.tag_ids.len() { return Err("Duplicate tag selection.".into()); }
        for id in &input.tag_ids {
            let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM tags WHERE id=?1)", [id], |row| row.get(0)).map_err(database_error)?;
            if !exists { return Err("A selected tag no longer exists.".into()); }
        }
        let tx = connection.unchecked_transaction().map_err(database_error)?;
        tx.execute("DELETE FROM resource_tags WHERE resource_kind=?1 AND resource_id=?2", params![input.resource_kind,input.resource_id]).map_err(database_error)?;
        for tag_id in &input.tag_ids { tx.execute("INSERT INTO resource_tags(resource_kind,resource_id,tag_id,created_at) VALUES(?1,?2,?3,?4)", params![input.resource_kind,input.resource_id,tag_id,now()]).map_err(database_error)?; }
        tx.commit().map_err(database_error)?;
        self.list_resource_tags().map(|all| all.into_iter().filter(|item| item.resource_kind == input.resource_kind && item.resource_id == input.resource_id).collect())
    }

    pub fn set_favorite(&self, kind: String, id: String, favorite: bool) -> Result<(), String> {
        let _permit = self.write_permit()?;
        validate_resource(&kind, &id)?;
        if kind == "workspace" && !workspace_exists(&self.connection()?, &id)? { return Err("Workspace not found.".into()); }
        if kind != "workspace" { validate_resource_exists(&self.connection()?, &kind, &id)?; }
        let connection = self.connection()?;
        if favorite { connection.execute("INSERT OR IGNORE INTO favorites(resource_kind,resource_id,created_at) VALUES(?1,?2,?3)", params![kind,id,now()]).map_err(database_error)?; }
        else { connection.execute("DELETE FROM favorites WHERE resource_kind=?1 AND resource_id=?2", params![kind,id]).map_err(database_error)?; }
        Ok(())
    }

    fn get_tag(&self, id: String) -> Result<Option<Tag>, String> {
        self.connection()?.query_row("SELECT id,name,color,created_at,updated_at FROM tags WHERE id=?1", [id], tag_from_row).optional().map_err(database_error)
    }
}

fn tag_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Tag> { Ok(Tag { id: row.get(0)?, name: row.get(1)?, color: row.get(2)?, created_at: row.get(3)?, updated_at: row.get(4)? }) }
fn validate_name(value: String) -> Result<String, String> { let value = value.trim(); if value.is_empty() || value.chars().count() > 48 || value.chars().any(char::is_control) { return Err("Tag names must contain 1–48 readable characters.".into()); } Ok(value.to_owned()) }
fn validate_color(value: String) -> Result<String, String> { let value = value.trim(); if value.len() != 7 || !value.starts_with('#') || !value[1..].bytes().all(|byte| byte.is_ascii_hexdigit()) { return Err("Tag color must be a six-digit hex color.".into()); } Ok(value.to_ascii_lowercase()) }
pub(crate) fn normalized_name(value: &str) -> String { value.nfkc().case_fold().nfkc().collect::<String>().trim().to_owned() }
fn validate_resource(kind: &str, id: &str) -> Result<(), String> { if !matches!(kind, "note" | "document" | "workspace") || id.trim().is_empty() { return Err("Resource kind or ID is invalid.".into()); } if kind == "workspace" { Ok(()) } else { Ok(()) } }
fn validate_resource_exists(connection: &rusqlite::Connection, kind: &str, id: &str) -> Result<(), String> {
    if kind == "workspace" { return if workspace_exists(connection,id)? { Ok(()) } else { Err("Workspace not found.".into()) }; }
    let expected = if kind == "note" { "note" } else { "document" };
    let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1 AND kind=?2)", params![id,expected], |row| row.get(0)).map_err(database_error)?;
    if exists { Ok(()) } else { Err("Note or document not found.".into()) }
}
fn workspace_exists(connection: &rusqlite::Connection, id: &str) -> Result<bool, String> { connection.query_row("SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)", [id], |row| row.get(0)).map_err(database_error) }

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    fn repo() -> (PathBuf, Repository, String) { let root = std::env::temp_dir().join(format!("vellum-tags-{}", Uuid::new_v4())); std::fs::create_dir_all(root.join("notes")).unwrap(); let repository = Repository::for_path(root.join("vellum.sqlite3")).unwrap(); let space=repository.create_space("Tags".into()).unwrap(); (root,repository,space.id) }
    #[test]
    fn tags_assign_rename_merge_delete_and_favorites_survive_reopen() {
        let (root,repo,space) = repo();
        let note = repo.create_note(space.clone(), "Tagged note".into()).unwrap();
        let first = repo.create_tag("Reading".into(), "#aabbcc".into()).unwrap();
        let duplicate = repo.create_tag(" reading ".into(), "#000000".into()).unwrap();
        assert_eq!(first.id, duplicate.id);
        let second = repo.create_tag("Exam".into(), "#445566".into()).unwrap();
        repo.set_resource_tags(SetResourceTagsInput { resource_kind:"note".into(), resource_id:note.id.clone(), tag_ids:vec![first.id.clone(),second.id.clone()] }).unwrap();
        repo.rename_tag(first.id.clone(), "Books".into(), "#ffffff".into()).unwrap();
        repo.merge_tags(second.id.clone(), first.id.clone()).unwrap();
        assert_eq!(repo.list_resource_tags().unwrap().iter().filter(|item| item.resource_id == note.id).count(),1);
        repo.set_favorite("note".into(),note.id.clone(),true).unwrap();
        let reopened=Repository::for_path(root.join("vellum.sqlite3")).unwrap();
        assert_eq!(reopened.list_tags().unwrap().len(),1);
        assert_eq!(reopened.list_favorites().unwrap().len(),1);
        reopened.delete_tag(first.id).unwrap();
        assert!(reopened.list_resource_tags().unwrap().is_empty());
        assert_eq!(reopened.list_notes(space).unwrap().len(),1);
        std::fs::remove_dir_all(root).ok();
    }
}
