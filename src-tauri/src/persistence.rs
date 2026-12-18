use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const CURRENT_SCHEMA_VERSION: i64 = 2;

#[derive(Clone)]
pub struct Repository {
    database_path: PathBuf,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub id: String,
    pub name: String,
    pub archived: bool,
    pub metadata_json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSpaceInput {
    pub name: Option<String>,
    pub metadata_json: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLayout {
    pub version: i64,
    pub state_json: String,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkspaceLayoutInput {
    pub version: i64,
    pub state_json: String,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Note { pub id: String, pub space_id: String, pub title: String, pub content: String, pub updated_at: i64 }

impl Repository {
    pub fn initialize(app: &AppHandle) -> Result<Self, String> {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("Unable to resolve Vellum's application data directory: {error}"))?;
        for directory in ["notes", "documents", "cache"] {
            fs::create_dir_all(root.join(directory))
                .map_err(|error| format!("Unable to create Vellum data directory: {error}"))?;
        }

        let repository = Self {
            database_path: root.join("vellum.sqlite3"),
        };
        repository.migrate()?;
        Ok(repository)
    }

    #[cfg(test)]
    fn for_path(database_path: PathBuf) -> Result<Self, String> {
        let repository = Self { database_path };
        repository.migrate()?;
        Ok(repository)
    }

    fn connection(&self) -> Result<Connection, String> {
        let connection = Connection::open(&self.database_path)
            .map_err(|error| format!("Unable to open Vellum's local database: {error}"))?;
        connection
            .execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
            .map_err(|error| format!("Unable to configure Vellum's local database: {error}"))?;
        Ok(connection)
    }

    fn migrate(&self) -> Result<(), String> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction()
            .map_err(|error| format!("Unable to begin database migration: {error}"))?;
        transaction
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at INTEGER NOT NULL
                );",
            )
            .map_err(database_error)?;

        let version: i64 = transaction
            .query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |row| row.get(0))
            .map_err(database_error)?;

        if version < 1 {
            apply_v1(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![1, now()],
                )
                .map_err(database_error)?;
        }
        if version < 2 {
            apply_v2(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![2, now()],
                )
                .map_err(database_error)?;
        }

        if CURRENT_SCHEMA_VERSION < version {
            return Err("This Vellum database was created by a newer application version.".into());
        }
        transaction.commit().map_err(database_error)
    }

    pub fn list_spaces(&self, include_archived: bool) -> Result<Vec<Space>, String> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id, name, archived, metadata_json, created_at, updated_at
                 FROM spaces WHERE archived = 0 OR ?1 = 1
                 ORDER BY archived, updated_at DESC, name COLLATE NOCASE",
            )
            .map_err(database_error)?;
        statement
            .query_map(params![include_archived], space_from_row)
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn create_space(&self, name: String) -> Result<Space, String> {
        let name = validated_name(name)?;
        let space = Space {
            id: Uuid::new_v4().to_string(),
            name,
            archived: false,
            metadata_json: "{}".into(),
            created_at: now(),
            updated_at: now(),
        };
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database_error)?;
        transaction
            .execute(
                "INSERT INTO spaces (id, name, archived, metadata_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![space.id, space.name, space.archived, space.metadata_json, space.created_at, space.updated_at],
            )
            .map_err(space_write_error)?;
        set_preference(&transaction, "active_space_id", &space.id)?;
        transaction.commit().map_err(database_error)?;
        Ok(space)
    }

    pub fn update_space(&self, id: String, input: UpdateSpaceInput) -> Result<Space, String> {
        let existing = self.find_space(&id)?.ok_or_else(|| "Space not found.".to_string())?;
        let name = match input.name {
            Some(value) => validated_name(value)?,
            None => existing.name,
        };
        let metadata_json = match input.metadata_json {
            Some(value) => {
                serde_json::from_str::<serde_json::Value>(&value)
                    .map_err(|_| "Space metadata must be valid JSON.".to_string())?;
                value
            }
            None => existing.metadata_json,
        };
        let updated_at = now();
        let connection = self.connection()?;
        connection
            .execute(
                "UPDATE spaces SET name = ?1, metadata_json = ?2, updated_at = ?3 WHERE id = ?4",
                params![name, metadata_json, updated_at, id],
            )
            .map_err(space_write_error)?;
        self.find_space(&id)?.ok_or_else(|| "Space not found.".to_string())
    }

    pub fn set_archived(&self, id: String, archived: bool) -> Result<Space, String> {
        let connection = self.connection()?;
        let changed = connection
            .execute(
                "UPDATE spaces SET archived = ?1, updated_at = ?2 WHERE id = ?3",
                params![archived, now(), id],
            )
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Space not found.".into());
        }
        if archived {
            connection
                .execute(
                    "DELETE FROM app_preferences WHERE key = 'active_space_id' AND value = ?1",
                    params![id],
                )
                .map_err(database_error)?;
        }
        self.find_space(&id)?.ok_or_else(|| "Space not found.".to_string())
    }

    pub fn delete_space(&self, id: String) -> Result<(), String> {
        let connection = self.connection()?;
        let changed = connection
            .execute("DELETE FROM spaces WHERE id = ?1", params![id])
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Space not found.".into());
        }
        Ok(())
    }

    pub fn active_space_id(&self) -> Result<Option<String>, String> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT value FROM app_preferences WHERE key = 'active_space_id'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(database_error)
    }

    pub fn set_active_space(&self, id: String) -> Result<(), String> {
        let space = self.find_space(&id)?.ok_or_else(|| "Space not found.".to_string())?;
        if space.archived {
            return Err("Archived Spaces cannot be active.".into());
        }
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database_error)?;
        set_preference(&transaction, "active_space_id", &id)?;
        transaction.commit().map_err(database_error)
    }

    pub fn workspace_layout(&self, space_id: String) -> Result<Option<WorkspaceLayout>, String> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT version, state_json, updated_at FROM workspace_layouts WHERE space_id = ?1",
                params![space_id],
                |row| {
                    Ok(WorkspaceLayout {
                        version: row.get(0)?,
                        state_json: row.get(1)?,
                        updated_at: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(database_error)
    }

    pub fn save_workspace_layout(&self, space_id: String, input: SaveWorkspaceLayoutInput) -> Result<WorkspaceLayout, String> {
        if input.version < 1 {
            return Err("Workspace layout version must be positive.".into());
        }
        serde_json::from_str::<serde_json::Value>(&input.state_json)
            .map_err(|_| "Workspace layout state must be valid JSON.".to_string())?;
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }
        let layout = WorkspaceLayout {
            version: input.version,
            state_json: input.state_json,
            updated_at: now(),
        };
        let connection = self.connection()?;
        connection
            .execute(
                "INSERT INTO workspace_layouts (space_id, version, state_json, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(space_id) DO UPDATE SET version = excluded.version, state_json = excluded.state_json, updated_at = excluded.updated_at",
                params![space_id, layout.version, layout.state_json, layout.updated_at],
            )
            .map_err(database_error)?;
        Ok(layout)
    }

    pub fn list_notes(&self, space_id: String) -> Result<Vec<Note>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT d.id, sd.space_id, d.title, d.relative_path, d.updated_at FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='note' ORDER BY d.updated_at DESC"
        ).map_err(database_error)?;
        statement.query_map(params![space_id], |row| {
            let relative: String = row.get(3)?;
            let content = fs::read_to_string(self.notes_path().join(relative)).unwrap_or_default();
            Ok(Note { id: row.get(0)?, space_id: row.get(1)?, title: row.get(2)?, content, updated_at: row.get(4)? })
        }).map_err(database_error)?.collect::<Result<Vec<_>,_>>().map_err(database_error)
    }
    pub fn create_note(&self, space_id: String, title: String) -> Result<Note, String> {
        let title = validated_name(title)?;
        if self.find_space(&space_id)?.is_none() { return Err("Space not found.".into()); }
        let id = Uuid::new_v4().to_string(); let relative = format!("{id}.md"); let timestamp = now();
        fs::write(self.notes_path().join(&relative), "").map_err(|e| format!("Unable to create note file: {e}"))?;
        let result = (|| {
            let mut connection = self.connection()?; let tx = connection.transaction().map_err(database_error)?;
            tx.execute("INSERT INTO documents (id, kind, title, storage_mode, relative_path, metadata_json, created_at, updated_at) VALUES (?1,'note',?2,'managed',?3,'{}',?4,?4)", params![id,title,relative,timestamp]).map_err(database_error)?;
            tx.execute("INSERT INTO space_documents (space_id,document_id,created_at) VALUES (?1,?2,?3)", params![space_id,id,timestamp]).map_err(database_error)?;
            tx.commit().map_err(database_error)?; Ok(Note { id, space_id, title, content: String::new(), updated_at: timestamp })
        })();
        if result.is_err() { let _ = fs::remove_file(self.notes_path().join(relative)); } result
    }
    pub fn save_note(&self, id: String, content: String) -> Result<Note, String> {
        let connection = self.connection()?;
        let row: Option<(String,String,String)> = connection.query_row("SELECT d.title,d.relative_path,sd.space_id FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE d.id=?1 AND d.kind='note'", params![id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(database_error)?;
        let (title,path,space_id)=row.ok_or_else(||"Note not found.".to_string())?; fs::write(self.notes_path().join(path), &content).map_err(|e|format!("Unable to save note: {e}"))?;
        let updated_at=now(); connection.execute("UPDATE documents SET updated_at=?1 WHERE id=?2",params![updated_at,id]).map_err(database_error)?;
        Ok(Note{id,space_id,title,content,updated_at})
    }
    fn notes_path(&self) -> PathBuf { self.database_path.parent().unwrap_or_else(|| Path::new(".")).join("notes") }

    fn find_space(&self, id: &str) -> Result<Option<Space>, String> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT id, name, archived, metadata_json, created_at, updated_at FROM spaces WHERE id = ?1",
                params![id],
                space_from_row,
            )
            .optional()
            .map_err(database_error)
    }
}

fn apply_v1(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction
        .execute_batch(
            "CREATE TABLE spaces (
                id TEXT PRIMARY KEY NOT NULL,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE space_collections (
                id TEXT PRIMARY KEY NOT NULL,
                space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                parent_id TEXT REFERENCES space_collections(id) ON DELETE CASCADE,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE documents (
                id TEXT PRIMARY KEY NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                relative_path TEXT,
                external_path TEXT,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                CHECK (relative_path IS NULL OR external_path IS NULL)
            );
            CREATE TABLE space_documents (
                space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
                document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                collection_id TEXT REFERENCES space_collections(id) ON DELETE SET NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (space_id, document_id)
            );
            CREATE TABLE tasks (
                id TEXT PRIMARY KEY NOT NULL,
                space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
                due_at INTEGER,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE calendar_events (
                id TEXT PRIMARY KEY NOT NULL,
                space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                starts_at INTEGER NOT NULL,
                ends_at INTEGER,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE study_sessions (
                id TEXT PRIMARY KEY NOT NULL,
                space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
                started_at INTEGER NOT NULL,
                ended_at INTEGER,
                source TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE workspace_layouts (
                space_id TEXT PRIMARY KEY NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
                version INTEGER NOT NULL,
                state_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE app_preferences (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_spaces_archived_updated ON spaces(archived, updated_at DESC);
            CREATE INDEX idx_space_documents_document ON space_documents(document_id);
            CREATE INDEX idx_tasks_space_due ON tasks(space_id, due_at);
            CREATE INDEX idx_calendar_events_space_start ON calendar_events(space_id, starts_at);
            CREATE INDEX idx_study_sessions_space_start ON study_sessions(space_id, started_at DESC);",
        )
        .map_err(database_error)
}

fn apply_v2(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction
        .execute_batch(
            "ALTER TABLE documents ADD COLUMN storage_mode TEXT NOT NULL DEFAULT 'managed'
                CHECK (storage_mode IN ('managed', 'referenced'));
             ALTER TABLE documents ADD COLUMN content_hash TEXT;
             ALTER TABLE documents ADD COLUMN source_metadata_json TEXT NOT NULL DEFAULT '{}';
             CREATE INDEX IF NOT EXISTS idx_documents_content_hash ON documents(content_hash);",
        )
        .map_err(database_error)
}

fn set_preference(transaction: &Transaction<'_>, key: &str, value: &str) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO app_preferences (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now()],
        )
        .map(|_| ())
        .map_err(database_error)
}

fn space_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Space> {
    Ok(Space {
        id: row.get(0)?,
        name: row.get(1)?,
        archived: row.get(2)?,
        metadata_json: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

fn validated_name(value: String) -> Result<String, String> {
    let name = value.trim();
    if name.is_empty() {
        return Err("A Space needs a name.".into());
    }
    if name.chars().count() > 120 {
        return Err("Space names must be 120 characters or fewer.".into());
    }
    Ok(name.to_owned())
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn database_error(error: rusqlite::Error) -> String {
    format!("Local database error: {error}")
}

fn space_write_error(error: rusqlite::Error) -> String {
    if matches!(error, rusqlite::Error::SqliteFailure(_, Some(ref message)) if message.contains("UNIQUE constraint failed")) {
        "A Space with that name already exists.".into()
    } else {
        database_error(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repository() -> Repository {
        let path = std::env::temp_dir().join(format!("vellum-test-{}.sqlite3", Uuid::new_v4()));
        Repository::for_path(path).expect("repository")
    }

    #[test]
    fn migrations_and_space_lifecycle_preserve_data() {
        let repository = repository();
        let created = repository.create_space("Research".into()).expect("create");
        assert_eq!(repository.list_spaces(false).expect("list").len(), 1);
        assert_eq!(repository.active_space_id().expect("active"), Some(created.id.clone()));
        let renamed = repository
            .update_space(created.id.clone(), UpdateSpaceInput { name: Some("Research 2027".into()), metadata_json: None })
            .expect("rename");
        assert_eq!(renamed.name, "Research 2027");
        repository.set_archived(created.id.clone(), true).expect("archive");
        assert!(repository.list_spaces(false).expect("active list").is_empty());
        assert_eq!(repository.list_spaces(true).expect("all list").len(), 1);
        repository.set_archived(created.id.clone(), false).expect("restore");
        repository.set_active_space(created.id).expect("activate");
    }

    #[test]
    fn invalid_names_and_duplicate_names_are_rejected() {
        let repository = repository();
        assert!(repository.create_space("   ".into()).is_err());
        repository.create_space("Reading".into()).expect("create");
        assert!(repository.create_space("reading".into()).is_err());
    }

    #[test]
    fn foreign_keys_prevent_orphaned_records_and_delete_cascades() {
        let repository = repository();
        let space = repository.create_space("Archive test".into()).expect("create");
        let connection = repository.connection().expect("connection");
        assert!(connection
            .execute(
                "INSERT INTO tasks (id, space_id, title, created_at, updated_at) VALUES ('orphan', 'missing', 'Nope', 0, 0)",
                [],
            )
            .is_err());
        connection
            .execute(
                "INSERT INTO tasks (id, space_id, title, created_at, updated_at) VALUES ('task', ?1, 'Keep local', 0, 0)",
                params![space.id],
            )
            .expect("related task");
        repository.delete_space(space.id).expect("delete");
        let remaining: i64 = connection
            .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
            .expect("task count");
        assert_eq!(remaining, 0);
    }

    #[test]
    fn workspace_layout_is_versioned_and_persists_per_space() {
        let repository = repository();
        let space = repository.create_space("Workspace".into()).expect("create");
        repository
            .save_workspace_layout(
                space.id.clone(),
                SaveWorkspaceLayoutInput { version: 1, state_json: r#"{"kind":"pane","tabs":[]}"#.into() },
            )
            .expect("save");
        let layout = repository.workspace_layout(space.id).expect("load").expect("layout");
        assert_eq!(layout.version, 1);
        assert_eq!(layout.state_json, r#"{"kind":"pane","tabs":[]}"#);
    }
}
