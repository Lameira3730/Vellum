use crate::persistence::{Repository, database_error, now};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

const MAX_TEMPLATE_BYTES: usize = 1_048_576;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteTemplate {
    pub id: String,
    pub space_id: Option<String>,
    pub title: String,
    pub content: String,
    pub favorite: bool,
    pub use_count: i64,
    pub last_used_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Repository {
    pub fn list_note_templates(&self, space_id: Option<String>) -> Result<Vec<NoteTemplate>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at FROM note_templates WHERE space_id IS NULL OR space_id=?1 ORDER BY favorite DESC,COALESCE(last_used_at,0) DESC,title COLLATE NOCASE,id").map_err(database_error)?;
        statement.query_map(params![space_id], template_from_row).map_err(database_error)?.collect::<Result<Vec<_>, _>>().map_err(database_error)
    }

    pub fn create_note_template(&self, space_id: Option<String>, title: String, content: String) -> Result<NoteTemplate, String> {
        let _permit = self.write_permit()?;
        let title = validate_title(title)?;
        validate_content(&content)?;
        let connection = self.connection()?;
        if let Some(space) = &space_id { let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1)", [space], |row| row.get(0)).map_err(database_error)?; if !exists { return Err("Space not found.".into()); } }
        let id = Uuid::new_v4().to_string(); let timestamp = now();
        connection.execute("INSERT INTO note_templates(id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at) VALUES(?1,?2,?3,?4,0,0,NULL,?5,?5)", params![id,space_id,title,content,timestamp]).map_err(database_error)?;
        self.get_note_template(id)?.ok_or_else(|| "Template could not be created.".into())
    }

    pub fn update_note_template(&self, id: String, space_id: Option<String>, title: String, content: String) -> Result<NoteTemplate, String> {
        let _permit = self.write_permit()?;
        let title = validate_title(title)?; validate_content(&content)?;
        let connection = self.connection()?;
        if let Some(space) = &space_id { let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1)", [space], |row| row.get(0)).map_err(database_error)?; if !exists { return Err("Space not found.".into()); } }
        let changed = connection.execute("UPDATE note_templates SET space_id=?1,title=?2,content=?3,updated_at=?4 WHERE id=?5", params![space_id,title,content,now(),id]).map_err(database_error)?;
        if changed == 0 { return Err("Template not found.".into()); }
        self.get_note_template(id)?.ok_or_else(|| "Template not found.".into())
    }

    pub fn duplicate_note_template(&self, id: String, title: String) -> Result<NoteTemplate, String> {
        let source = self.get_note_template(id)?.ok_or("Template not found.")?;
        self.create_note_template(source.space_id, title, source.content)
    }

    pub fn delete_note_template(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let changed = self.connection()?.execute("DELETE FROM note_templates WHERE id=?1", [id]).map_err(database_error)?;
        if changed == 0 { return Err("Template not found.".into()); }
        Ok(())
    }

    pub fn set_note_template_favorite(&self, id: String, favorite: bool) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let changed = self.connection()?.execute("UPDATE note_templates SET favorite=?1,updated_at=?2 WHERE id=?3", params![favorite,now(),id]).map_err(database_error)?;
        if changed == 0 { return Err("Template not found.".into()); }
        Ok(())
    }

    pub fn mark_note_template_used(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let changed = self.connection()?.execute("UPDATE note_templates SET use_count=use_count+1,last_used_at=?1 WHERE id=?2", params![now(),id]).map_err(database_error)?;
        if changed == 0 { return Err("Template not found.".into()); }
        Ok(())
    }

    pub fn import_note_templates(&self, space_id: Option<String>, paths: Vec<String>) -> Result<Vec<NoteTemplate>, String> {
        if paths.len() > 100 { return Err("Choose at most 100 Markdown templates at a time.".into()); }
        paths.into_iter().map(|path| {
            let source = Path::new(&path);
            if !source.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")) { return Err("Templates must be Markdown files.".into()); }
            let metadata = std::fs::symlink_metadata(source).map_err(|error| format!("Unable to inspect template: {error}"))?;
            if !metadata.file_type().is_file() || metadata.len() > MAX_TEMPLATE_BYTES as u64 { return Err("Template file must be a regular Markdown file under 1 MiB.".into()); }
            let content = std::fs::read_to_string(source).map_err(|error| format!("Unable to read template as UTF-8: {error}"))?;
            let title = source.file_stem().and_then(|value| value.to_str()).unwrap_or("Imported template").to_owned();
            self.create_note_template(space_id.clone(), title, content)
        }).collect()
    }

    pub fn export_note_template(&self, id: String, path: String) -> Result<(), String> {
        let template = self.get_note_template(id)?.ok_or("Template not found.")?;
        let destination = Path::new(&path);
        if !destination.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")) { return Err("Choose a Markdown file name ending in .md or .markdown.".into()); }
        std::fs::write(destination, template.content).map_err(|error| format!("Unable to export Markdown template: {error}"))
    }

    fn get_note_template(&self, id: String) -> Result<Option<NoteTemplate>, String> {
        self.connection()?.query_row("SELECT id,space_id,title,content,favorite,use_count,last_used_at,created_at,updated_at FROM note_templates WHERE id=?1", [id], template_from_row).optional().map_err(database_error)
    }
}

fn template_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteTemplate> { Ok(NoteTemplate { id: row.get(0)?, space_id: row.get(1)?, title: row.get(2)?, content: row.get(3)?, favorite: row.get(4)?, use_count: row.get(5)?, last_used_at: row.get(6)?, created_at: row.get(7)?, updated_at: row.get(8)? }) }
fn validate_title(value: String) -> Result<String, String> { let value = value.trim(); if value.is_empty() || value.chars().count() > 80 || value.chars().any(char::is_control) { return Err("Template names must contain 1–80 readable characters.".into()); } Ok(value.to_owned()) }
fn validate_content(value: &str) -> Result<(), String> { if value.len() > MAX_TEMPLATE_BYTES { return Err("Template Markdown must be 1 MiB or smaller.".into()); } if value.contains('\0') { return Err("Template Markdown cannot contain a null character.".into()); } Ok(()) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{backup_foundation::WriterGate, library_root::LibraryRoot};
    use std::path::PathBuf;
    fn repo() -> (PathBuf, Repository, String) { let root = std::env::temp_dir().join(format!("vellum-note-templates-{}", Uuid::new_v4())); let library = LibraryRoot::from_path(root.clone()).unwrap(); let repository = Repository::initialize(&library, WriterGate::default()).unwrap(); let space = repository.create_space("Templates".into()).unwrap(); (root,repository,space.id) }
    #[test]
    fn templates_crud_favorite_usage_and_scope_persist() {
        let (root,repo,space) = repo(); let global = repo.create_note_template(None,"Global outline".into(),"# {{title}}".into()).unwrap(); let local = repo.create_note_template(Some(space.clone()),"Lecture".into(),"## Notes".into()).unwrap();
        repo.set_note_template_favorite(local.id.clone(),true).unwrap(); repo.mark_note_template_used(local.id.clone()).unwrap(); repo.update_note_template(local.id.clone(),Some(space.clone()),"Lecture notes".into(),"# {{title}}\n{{cursor}}".into()).unwrap();
        assert_eq!(repo.list_note_templates(Some(space.clone())).unwrap().len(),2); assert_eq!(repo.list_note_templates(None).unwrap().len(),1); assert!(repo.list_note_templates(Some(space.clone())).unwrap().iter().any(|item| item.id == local.id && item.favorite && item.use_count == 1));
        let copy = repo.duplicate_note_template(global.id,"Global outline copy".into()).unwrap(); assert_eq!(copy.content,"# {{title}}"); repo.delete_note_template(local.id).unwrap();
        let reopened = Repository::initialize(&LibraryRoot::from_path(root.clone()).unwrap(), WriterGate::default()).unwrap(); assert!(reopened.list_note_templates(Some(space)).unwrap().iter().any(|item| item.id == copy.id)); std::fs::remove_dir_all(root).ok();
    }
}
