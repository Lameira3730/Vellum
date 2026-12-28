use crate::{
    backup_foundation::{WritePermit, WriterGate},
    library_root::LibraryRoot,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(crate) const CURRENT_SCHEMA_VERSION: i64 = 13;
const DEFAULT_WORKSPACE_NAME: &str = "Default";
const EMPTY_WORKSPACE_STATE: &str = r#"{"version":1,"root":null,"recentlyClosed":[]}"#;

#[derive(Clone)]
pub struct Repository {
    database_path: PathBuf,
    library_root: LibraryRoot,
    writer_gate: WriterGate,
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
pub struct Workspace {
    pub id: String,
    pub space_id: String,
    pub name: String,
    pub version: i64,
    pub state_json: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_opened_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StudySessionSource {
    Automatic,
    Manual,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StudyGoalPeriod {
    Daily,
    Weekly,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudyGoal {
    pub id: String,
    pub name: String,
    pub space_id: Option<String>,
    pub space_name: Option<String>,
    pub period: StudyGoalPeriod,
    pub target_duration: i64,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveStudyGoalInput {
    pub name: String,
    pub space_id: Option<String>,
    pub period: StudyGoalPeriod,
    pub target_duration: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudySession {
    pub id: String,
    pub space_id: Option<String>,
    pub space_name: Option<String>,
    pub workspace_id: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub active_duration: i64,
    pub paused_duration: i64,
    pub source: StudySessionSource,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudySessionSegment {
    pub id: String,
    pub session_id: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub last_checkpoint_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateStudySessionInput {
    pub space_id: Option<String>,
    pub workspace_id: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub active_duration: i64,
    pub paused_duration: i64,
    pub source: StudySessionSource,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStudySessionInput {
    pub space_id: Option<String>,
    pub workspace_id: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub active_duration: i64,
    pub paused_duration: i64,
    pub source: StudySessionSource,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ActivityTrackingPreferences {
    pub version: u8,
    pub tracking_enabled: bool,
    #[serde(default = "default_idle_detection_enabled")]
    pub idle_detection_enabled: bool,
    #[serde(default = "default_idle_threshold_minutes")]
    pub idle_threshold_minutes: u8,
}

fn default_idle_detection_enabled() -> bool {
    true
}
fn default_idle_threshold_minutes() -> u8 {
    5
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkspaceInput {
    pub version: i64,
    pub state_json: String,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub space_id: String,
    pub title: String,
    pub content: String,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ManagedDocument {
    pub id: String,
    pub space_id: String,
    pub title: String,
    pub original_filename: String,
    pub available: bool,
    pub reference_root: Option<String>,
    pub replacement: bool,
    pub file_type: String,
    pub size: u64,
    pub content_hash: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotation {
    pub id: String,
    pub document_id: String,
    pub page_number: i64,
    pub kind: String,
    pub color: String,
    pub selected_text: String,
    pub comment: String,
    pub rects: Vec<[f64; 4]>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePdfAnnotationInput {
    pub document_id: String,
    pub page_number: i64,
    pub kind: String,
    pub color: String,
    pub selected_text: String,
    pub comment: String,
    pub rects: Vec<[f64; 4]>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DocumentMetadata {
    original_filename: String,
    file_type: String,
    size: u64,
}

#[derive(Clone)]
struct StoredDocument {
    id: String,
    title: String,
    metadata: DocumentMetadata,
    content_hash: String,
    created_at: i64,
    updated_at: i64,
}

struct StagedDocument {
    stored: StoredDocument,
    hash: String,
    temporary_path: PathBuf,
    final_path: PathBuf,
}

const SUPPORTED_DOCUMENT_EXTENSIONS: &[&str] = &[
    "pdf", "epub", "doc", "docx", "odt", "rtf", "ppt", "pptx", "xls", "xlsx", "csv", "png", "jpg",
    "jpeg", "webp", "gif",
];

impl Repository {
    pub(crate) fn initialize(root: &LibraryRoot, writer_gate: WriterGate) -> Result<Self, String> {
        for directory in [root.notes(), root.documents(), root.cache()] {
            fs::create_dir_all(directory)
                .map_err(|error| format!("Unable to create Vellum data directory: {error}"))?;
        }
        let repository = Self {
            database_path: root.database(),
            library_root: root.clone(),
            writer_gate,
        };
        repository.migrate()?;
        Ok(repository)
    }

    #[cfg(test)]
    pub(crate) fn initialize_at(root: &Path) -> Result<Self, String> {
        Self::initialize(
            &LibraryRoot::from_path(root.to_path_buf())?,
            WriterGate::default(),
        )
    }

    #[cfg(test)]
    pub(crate) fn for_path(database_path: PathBuf) -> Result<Self, String> {
        let parent = database_path
            .parent()
            .ok_or("Database path has no parent.")?;
        let library_root = LibraryRoot::from_path(parent.to_path_buf())?;
        let repository = Self {
            database_path,
            library_root,
            writer_gate: WriterGate::default(),
        };
        repository.migrate()?;
        Ok(repository)
    }

    pub(crate) fn write_permit(&self) -> Result<WritePermit, String> {
        self.writer_gate.writer().map_err(str::to_owned)
    }

    pub(crate) fn connection(&self) -> Result<Connection, String> {
        let connection = Connection::open(&self.database_path)
            .map_err(|error| format!("Unable to open Vellum's local database: {error}"))?;
        connection
            .execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
            .map_err(|error| format!("Unable to configure Vellum's local database: {error}"))?;
        Ok(connection)
    }

    pub(crate) fn data_root(&self) -> PathBuf {
        self.library_root.path().to_path_buf()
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
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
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
        if version < 3 {
            apply_v3(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![3, now()],
                )
                .map_err(database_error)?;
        }
        if version < 4 {
            apply_v4(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![4, now()],
                )
                .map_err(database_error)?;
        }
        if version < 5 {
            apply_v5(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![5, now()],
                )
                .map_err(database_error)?;
        }
        if version < 6 {
            apply_v6(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![6, now()],
                )
                .map_err(database_error)?;
        }
        if version < 7 {
            apply_v7(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![7, now()],
                )
                .map_err(database_error)?;
        }
        if version < 8 {
            transaction
                .execute_batch(
                    "CREATE TABLE import_commits (
                    import_id TEXT PRIMARY KEY NOT NULL,
                    archive_sha256 TEXT NOT NULL,
                    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
                    committed_at INTEGER NOT NULL
                );",
                )
                .map_err(database_error)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![8, now()],
                )
                .map_err(database_error)?;
        }
        if version < 9 {
            cleanup_orphaned_space_preferences(&transaction)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    params![9, now()],
                )
                .map_err(database_error)?;
        }
        if version < 10 {
            transaction.execute_batch("CREATE TABLE IF NOT EXISTS pdf_annotations (
                id TEXT PRIMARY KEY NOT NULL,
                document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL CHECK(page_number > 0),
                kind TEXT NOT NULL CHECK(kind IN ('highlight','underline')),
                color TEXT NOT NULL,
                selected_text TEXT NOT NULL,
                comment TEXT NOT NULL,
                rects_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_pdf_annotations_document_page ON pdf_annotations(document_id,page_number);")
                .map_err(database_error)?;
            transaction.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)", params![10, now()]).map_err(database_error)?;
        }
        if version < 11 {
            if !table_has_column(&transaction, "calendar_events", "recurrence_json")? {
                transaction.execute_batch("ALTER TABLE calendar_events ADD COLUMN recurrence_json TEXT;").map_err(database_error)?;
            }
            transaction.execute_batch("CREATE TABLE IF NOT EXISTS reminders (
                    id TEXT PRIMARY KEY NOT NULL,
                    item_kind TEXT NOT NULL CHECK(item_kind IN ('task','event')),
                    item_id TEXT NOT NULL,
                    trigger_at INTEGER NOT NULL,
                    offset_seconds INTEGER,
                    delivery_state TEXT NOT NULL DEFAULT 'pending' CHECK(delivery_state IN ('pending','claimed','delivered','missed')),
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(item_kind,item_id,trigger_at)
                );
                CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(delivery_state,trigger_at);
                CREATE INDEX IF NOT EXISTS idx_reminders_item ON reminders(item_kind,item_id);
                CREATE TRIGGER IF NOT EXISTS delete_task_reminders AFTER DELETE ON tasks BEGIN DELETE FROM reminders WHERE item_kind='task' AND item_id=OLD.id; END;
                CREATE TRIGGER IF NOT EXISTS delete_event_reminders AFTER DELETE ON calendar_events BEGIN DELETE FROM reminders WHERE item_kind='event' AND item_id=OLD.id; END;").map_err(database_error)?;
            transaction.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)", params![11, now()]).map_err(database_error)?;
        }
        if version < 12 {
            transaction.execute_batch("CREATE TABLE IF NOT EXISTS tags (
                    id TEXT PRIMARY KEY NOT NULL,
                    name TEXT NOT NULL,
                    normalized_name TEXT NOT NULL UNIQUE,
                    color TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS resource_tags (
                    resource_kind TEXT NOT NULL CHECK(resource_kind IN ('note','document')),
                    resource_id TEXT NOT NULL,
                    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                    created_at INTEGER NOT NULL,
                    PRIMARY KEY(resource_kind,resource_id,tag_id)
                );
                CREATE INDEX IF NOT EXISTS idx_resource_tags_tag ON resource_tags(tag_id,resource_kind,resource_id);
                CREATE TABLE IF NOT EXISTS favorites (
                    resource_kind TEXT NOT NULL CHECK(resource_kind IN ('note','document','workspace')),
                    resource_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    PRIMARY KEY(resource_kind,resource_id)
                );").map_err(database_error)?;
            if table_has_column(&transaction, "documents", "id")? {
                transaction.execute_batch("CREATE TRIGGER IF NOT EXISTS delete_document_tags AFTER DELETE ON documents BEGIN DELETE FROM resource_tags WHERE resource_id=OLD.id; DELETE FROM favorites WHERE resource_id=OLD.id AND resource_kind IN ('note','document'); END;").map_err(database_error)?;
            }
            if table_has_column(&transaction, "workspaces", "id")? {
                transaction.execute_batch("CREATE TRIGGER IF NOT EXISTS delete_workspace_favorite AFTER DELETE ON workspaces BEGIN DELETE FROM favorites WHERE resource_kind='workspace' AND resource_id=OLD.id; END;").map_err(database_error)?;
            }
            transaction.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)", params![12, now()]).map_err(database_error)?;
        }
        if version < 13 {
            transaction.execute_batch("CREATE TABLE IF NOT EXISTS note_templates (
                    id TEXT PRIMARY KEY NOT NULL,
                    space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
                    use_count INTEGER NOT NULL DEFAULT 0 CHECK(use_count >= 0),
                    last_used_at INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_note_templates_scope ON note_templates(space_id,title COLLATE NOCASE);
                CREATE INDEX IF NOT EXISTS idx_note_templates_recent ON note_templates(last_used_at DESC,use_count DESC);
                CREATE UNIQUE INDEX IF NOT EXISTS idx_note_templates_unique_name ON note_templates(COALESCE(space_id,''),lower(title));").map_err(database_error)?;
            transaction.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)", params![13, now()]).map_err(database_error)?;
        }

        if CURRENT_SCHEMA_VERSION < version {
            return Err("This Vellum database was created by a newer application version.".into());
        }
        transaction.commit().map_err(database_error)
    }

    pub fn create_study_session(
        &self,
        input: CreateStudySessionInput,
    ) -> Result<StudySession, String> {
        let _permit = self.write_permit()?;
        let timestamp = now();
        let mut session = StudySession {
            id: Uuid::new_v4().to_string(),
            space_name: None,
            space_id: input.space_id,
            workspace_id: input.workspace_id,
            started_at: input.started_at,
            ended_at: input.ended_at,
            active_duration: input.active_duration,
            paused_duration: input.paused_duration,
            source: input.source,
            created_at: timestamp,
            updated_at: timestamp,
        };
        validate_session_values(&session)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        validate_session_associations(
            &transaction,
            session.space_id.as_deref(),
            session.workspace_id.as_deref(),
            None,
        )?;
        session.space_name = space_name_for_id(&transaction, session.space_id.as_deref())?;
        validate_session_overlap(&transaction, &session, None)?;
        transaction.execute("INSERT INTO study_sessions (id, space_id, space_name_snapshot, workspace_id, started_at, ended_at, active_duration, paused_duration, source, created_at, updated_at, metadata_json, legacy_source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, '{}', NULL)", params![session.id, session.space_id, session.space_name, session.workspace_id, session.started_at, session.ended_at, session.active_duration, session.paused_duration, session_source_text(session.source), session.created_at, session.updated_at]).map_err(database_error)?;
        transaction.commit().map_err(database_error)?;
        Ok(session)
    }

    pub fn update_study_session(
        &self,
        id: String,
        input: UpdateStudySessionInput,
    ) -> Result<StudySession, String> {
        let _permit = self.write_permit()?;
        let existing = self
            .get_study_session(id.clone())?
            .ok_or_else(|| "Study session not found.".to_string())?;
        let mut session = StudySession {
            id,
            space_name: existing.space_name.clone(),
            space_id: input.space_id,
            workspace_id: input.workspace_id,
            started_at: input.started_at,
            ended_at: input.ended_at,
            active_duration: input.active_duration,
            paused_duration: input.paused_duration,
            source: input.source,
            created_at: existing.created_at,
            updated_at: now(),
        };
        validate_session_values(&session)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        validate_session_associations(
            &transaction,
            session.space_id.as_deref(),
            session.workspace_id.as_deref(),
            existing.space_id.as_deref(),
        )?;
        if let Some(name) = space_name_for_id(&transaction, session.space_id.as_deref())? {
            session.space_name = Some(name);
        } else if session.space_id != existing.space_id {
            session.space_name = None;
        }
        validate_session_overlap(&transaction, &session, Some(&session.id))?;
        let changed = transaction.execute("UPDATE study_sessions SET space_id = ?1, space_name_snapshot = ?2, workspace_id = ?3, started_at = ?4, ended_at = ?5, active_duration = ?6, paused_duration = ?7, source = ?8, updated_at = ?9 WHERE id = ?10", params![session.space_id, session.space_name, session.workspace_id, session.started_at, session.ended_at, session.active_duration, session.paused_duration, session_source_text(session.source), session.updated_at, session.id]).map_err(database_error)?;
        if changed == 0 {
            return Err("Study session not found.".into());
        }
        transaction.commit().map_err(database_error)?;
        Ok(session)
    }

    pub fn complete_study_session(
        &self,
        id: String,
        ended_at: Option<i64>,
    ) -> Result<StudySession, String> {
        let _permit = self.write_permit()?;
        let existing = self
            .get_study_session(id.clone())?
            .ok_or_else(|| "Study session not found.".to_string())?;
        if existing.ended_at.is_some() {
            return Err("Study session is already complete.".into());
        }
        let session = StudySession {
            ended_at: Some(ended_at.unwrap_or_else(now)),
            updated_at: now(),
            ..existing
        };
        validate_session_values(&session)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        transaction.execute("UPDATE study_session_segments SET ended_at = ?1, last_checkpoint_at = MAX(last_checkpoint_at, ?1) WHERE session_id = ?2 AND ended_at IS NULL", params![session.ended_at, session.id]).map_err(database_error)?;
        validate_session_overlap(&transaction, &session, Some(&session.id))?;
        let changed = transaction.execute("UPDATE study_sessions SET ended_at = ?1, updated_at = ?2 WHERE id = ?3 AND ended_at IS NULL", params![session.ended_at, session.updated_at, session.id]).map_err(database_error)?;
        if changed == 0 {
            return Err("Study session was completed by another update.".into());
        }
        transaction.commit().map_err(database_error)?;
        Ok(session)
    }

    pub fn get_study_session(&self, id: String) -> Result<Option<StudySession>, String> {
        let connection = self.connection()?;
        connection.query_row("SELECT id, space_id, space_name_snapshot, workspace_id, started_at, ended_at, active_duration, paused_duration, source, created_at, updated_at FROM study_sessions WHERE id = ?1", params![id], study_session_from_row).optional().map_err(database_error)
    }

    pub fn list_study_sessions(
        &self,
        range_start: Option<i64>,
        range_end: Option<i64>,
        space_id: Option<String>,
    ) -> Result<Vec<StudySession>, String> {
        if let (Some(start), Some(end)) = (range_start, range_end)
            && start >= end {
                return Err("Study session range end must be after its start.".into());
            }
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id, space_id, space_name_snapshot, workspace_id, started_at, ended_at, active_duration, paused_duration, source, created_at, updated_at FROM study_sessions WHERE (?1 IS NULL OR started_at < ?1) AND (?2 IS NULL OR COALESCE(ended_at, ?3) > ?2) AND (?4 IS NULL OR space_id = ?4) ORDER BY started_at DESC, id").map_err(database_error)?;
        statement
            .query_map(
                params![range_end, range_start, now(), space_id],
                study_session_from_row,
            )
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn list_recent_study_sessions(
        &self,
        limit: u32,
        space_id: Option<String>,
    ) -> Result<Vec<StudySession>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id, space_id, space_name_snapshot, workspace_id, started_at, ended_at, active_duration, paused_duration, source, created_at, updated_at FROM study_sessions WHERE (?1 IS NULL OR space_id = ?1) ORDER BY started_at DESC, id LIMIT ?2").map_err(database_error)?;
        statement
            .query_map(
                params![space_id, limit.clamp(1, 100)],
                study_session_from_row,
            )
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn create_study_goal(&self, mut input: SaveStudyGoalInput) -> Result<StudyGoal, String> {
        let _permit = self.write_permit()?;
        validate_study_goal_input(&input)?;
        input.name = input.name.trim().to_string();
        let timestamp = now();
        let goal = StudyGoal {
            id: Uuid::new_v4().to_string(),
            name: input.name,
            space_id: input.space_id,
            space_name: None,
            period: input.period,
            target_duration: input.target_duration,
            enabled: true,
            created_at: timestamp,
            updated_at: timestamp,
        };
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        validate_goal_space(&transaction, goal.space_id.as_deref())?;
        transaction.execute("INSERT INTO study_goals (id, name, space_id, period, target_duration, enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)", params![goal.id, goal.name, goal.space_id, goal_period_text(goal.period), goal.target_duration, timestamp]).map_err(database_error)?;
        let mut goal = goal;
        goal.space_name = goal_space_name(&transaction, goal.space_id.as_deref())?;
        transaction.commit().map_err(database_error)?;
        Ok(goal)
    }

    pub fn update_study_goal(
        &self,
        id: String,
        mut input: SaveStudyGoalInput,
    ) -> Result<StudyGoal, String> {
        let _permit = self.write_permit()?;
        validate_study_goal_input(&input)?;
        input.name = input.name.trim().to_string();
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        validate_goal_space(&transaction, input.space_id.as_deref())?;
        let changed = transaction.execute("UPDATE study_goals SET name = ?1, space_id = ?2, period = ?3, target_duration = ?4, updated_at = ?5 WHERE id = ?6", params![input.name, input.space_id, goal_period_text(input.period), input.target_duration, now(), id]).map_err(database_error)?;
        if changed == 0 {
            return Err("Study goal not found.".into());
        }
        let goal = transaction.query_row("SELECT g.id, g.name, g.space_id, s.name, g.period, g.target_duration, g.enabled, g.created_at, g.updated_at FROM study_goals g LEFT JOIN spaces s ON s.id = g.space_id WHERE g.id = ?1", params![id], study_goal_from_row).map_err(database_error)?;
        transaction.commit().map_err(database_error)?;
        Ok(goal)
    }

    pub fn set_study_goal_enabled(&self, id: String, enabled: bool) -> Result<StudyGoal, String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        let changed = connection
            .execute(
                "UPDATE study_goals SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
                params![enabled, now(), id],
            )
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Study goal not found.".into());
        }
        connection.query_row("SELECT g.id, g.name, g.space_id, s.name, g.period, g.target_duration, g.enabled, g.created_at, g.updated_at FROM study_goals g LEFT JOIN spaces s ON s.id = g.space_id WHERE g.id = ?1", params![id], study_goal_from_row).map_err(database_error)
    }

    pub fn list_study_goals(&self) -> Result<Vec<StudyGoal>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT g.id, g.name, g.space_id, s.name, g.period, g.target_duration, g.enabled, g.created_at, g.updated_at FROM study_goals g LEFT JOIN spaces s ON s.id = g.space_id ORDER BY g.enabled DESC, g.period, g.space_id, g.created_at, g.id").map_err(database_error)?;
        statement
            .query_map([], study_goal_from_row)
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn delete_study_goal(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        if connection
            .execute("DELETE FROM study_goals WHERE id = ?1", params![id])
            .map_err(database_error)?
            == 0
        {
            return Err("Study goal not found.".into());
        }
        Ok(())
    }

    pub fn delete_study_session(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        if connection
            .execute("DELETE FROM study_sessions WHERE id = ?1", params![id])
            .map_err(database_error)?
            == 0
        {
            return Err("Study session not found.".into());
        }
        Ok(())
    }

    pub fn delete_all_study_sessions(&self) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        connection
            .execute("DELETE FROM study_sessions", [])
            .map_err(database_error)?;
        Ok(())
    }

    pub fn recover_interrupted_study_sessions(&self) -> Result<usize, String> {
        let _permit = self.write_permit()?;
        let timestamp_now = now();
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        transaction.execute(
            "UPDATE study_session_segments SET ended_at = MIN(last_checkpoint_at, MAX(started_at, (SELECT MIN(?1, MAX(s.started_at, s.updated_at)) FROM study_sessions s WHERE s.id = study_session_segments.session_id)))
             WHERE ended_at IS NULL AND session_id IN (SELECT id FROM study_sessions WHERE ended_at IS NULL AND source = 'automatic' AND started_at <= ?1)",
            params![timestamp_now],
        ).map_err(database_error)?;
        let recovered = transaction.execute(
            "UPDATE study_sessions SET ended_at = MIN(?1, MAX(started_at, updated_at)), updated_at = ?1
             WHERE ended_at IS NULL AND source = 'automatic' AND started_at <= ?1",
            params![timestamp_now],
        ).map_err(database_error)?;
        transaction.commit().map_err(database_error)?;
        Ok(recovered)
    }

    pub fn start_study_session_segment(
        &self,
        session_id: String,
        started_at: i64,
    ) -> Result<StudySessionSegment, String> {
        let _permit = self.write_permit()?;
        let timestamp_now = now();
        if started_at <= 0 || started_at > timestamp_now {
            return Err("Active segment start must be a valid timestamp no later than now.".into());
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(database_error)?;
        let session: Option<(i64, Option<i64>)> = transaction
            .query_row(
                "SELECT started_at, ended_at FROM study_sessions WHERE id = ?1",
                params![session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(database_error)?;
        let Some((session_start, session_end)) = session else {
            return Err("Study session not found.".into());
        };
        if session_end.is_some() || started_at < session_start {
            return Err("Cannot start an active segment outside an open study session.".into());
        }
        let segment = StudySessionSegment {
            id: Uuid::new_v4().to_string(),
            session_id,
            started_at,
            ended_at: None,
            last_checkpoint_at: started_at,
        };
        transaction.execute("INSERT INTO study_session_segments (id, session_id, started_at, ended_at, last_checkpoint_at) VALUES (?1, ?2, ?3, NULL, ?3)", params![segment.id, segment.session_id, segment.started_at]).map_err(database_error)?;
        transaction.commit().map_err(database_error)?;
        Ok(segment)
    }

    pub fn checkpoint_study_session_segment(
        &self,
        session_id: String,
        checkpoint_at: i64,
    ) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let timestamp_now = now();
        if checkpoint_at <= 0 || checkpoint_at > timestamp_now {
            return Err(
                "Active segment checkpoint must be a valid timestamp no later than now.".into(),
            );
        }
        let connection = self.connection()?;
        let changed = connection.execute("UPDATE study_session_segments SET last_checkpoint_at = MAX(last_checkpoint_at, ?1) WHERE session_id = ?2 AND ended_at IS NULL AND ?1 >= started_at", params![checkpoint_at, session_id]).map_err(database_error)?;
        if changed == 0 {
            return Err("No active segment exists for this study session.".into());
        }
        Ok(())
    }

    pub fn close_study_session_segment(
        &self,
        session_id: String,
        ended_at: i64,
    ) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let timestamp_now = now();
        if ended_at <= 0 || ended_at > timestamp_now {
            return Err("Active segment end must be a valid timestamp no later than now.".into());
        }
        let connection = self.connection()?;
        let changed = connection.execute("UPDATE study_session_segments SET ended_at = ?1, last_checkpoint_at = MAX(last_checkpoint_at, ?1) WHERE session_id = ?2 AND ended_at IS NULL AND ?1 >= started_at", params![ended_at, session_id]).map_err(database_error)?;
        if changed == 0 {
            return Err("No active segment exists for this study session.".into());
        }
        Ok(())
    }

    pub fn activity_tracking_preferences(&self) -> Result<ActivityTrackingPreferences, String> {
        match self.view_preferences("activity-tracking.global".into())? {
            Some(raw) => serde_json::from_str(&raw)
                .map_err(|_| "Activity tracking preferences are invalid.".into()),
            None => Ok(ActivityTrackingPreferences {
                version: 1,
                tracking_enabled: false,
                idle_detection_enabled: true,
                idle_threshold_minutes: 5,
            }),
        }
    }

    pub fn save_activity_tracking_preferences(
        &self,
        preferences: ActivityTrackingPreferences,
    ) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let serialized = serde_json::to_string(&preferences).map_err(|error| error.to_string())?;
        self.save_view_preferences_inner("activity-tracking.global".into(), serialized)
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
        let _permit = self.write_permit()?;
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
                params![
                    space.id,
                    space.name,
                    space.archived,
                    space.metadata_json,
                    space.created_at,
                    space.updated_at
                ],
            )
            .map_err(space_write_error)?;
        set_preference(&transaction, "active_space_id", &space.id)?;
        transaction.commit().map_err(database_error)?;
        Ok(space)
    }

    pub fn update_space(&self, id: String, input: UpdateSpaceInput) -> Result<Space, String> {
        let _permit = self.write_permit()?;
        let existing = self
            .find_space(&id)?
            .ok_or_else(|| "Space not found.".to_string())?;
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
        self.find_space(&id)?
            .ok_or_else(|| "Space not found.".to_string())
    }

    pub fn set_archived(&self, id: String, archived: bool) -> Result<Space, String> {
        let _permit = self.write_permit()?;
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
        self.find_space(&id)?
            .ok_or_else(|| "Space not found.".to_string())
    }

    pub fn delete_space(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database_error)?;
        let changed = transaction
            .execute("DELETE FROM spaces WHERE id = ?1", params![id])
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Space not found.".into());
        }
        for key in [
            format!("view.tasks.space.{id}"),
            format!("view.calendar.space.{id}"),
            format!("dashboard.space.{id}"),
        ] {
            transaction
                .execute("DELETE FROM app_preferences WHERE key = ?1", params![key])
                .map_err(database_error)?;
        }
        transaction
            .execute(
                "DELETE FROM app_preferences WHERE key = 'active_space_id' AND value = ?1",
                params![id],
            )
            .map_err(database_error)?;
        transaction.commit().map_err(database_error)?;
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
        let _permit = self.write_permit()?;
        let space = self
            .find_space(&id)?
            .ok_or_else(|| "Space not found.".to_string())?;
        if space.archived {
            return Err("Archived Spaces cannot be active.".into());
        }
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database_error)?;
        set_preference(&transaction, "active_space_id", &id)?;
        transaction.commit().map_err(database_error)
    }

    pub fn view_preferences(&self, key: String) -> Result<Option<String>, String> {
        validate_view_preference_key(&key)?;
        let connection = self.connection()?;
        let value: Option<String> = connection
            .query_row(
                "SELECT value FROM app_preferences WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(database_error)?;
        if key == "appearance.css-snippets"
            && let Some(serialized) = &value {
                let parsed: serde_json::Value = serde_json::from_str(serialized)
                    .map_err(|_| "CSS snippet preferences must be valid JSON.".to_string())?;
                validate_css_snippet_preferences(&parsed)?;
            }
        if key == "activity-tracking.global"
            && let Some(serialized) = &value {
                let parsed: serde_json::Value = serde_json::from_str(serialized)
                    .map_err(|_| "Activity tracking preferences must be valid JSON.".to_string())?;
                validate_activity_tracking_preferences(&parsed)?;
            }
        if key == "shortcuts.global"
            && let Some(serialized) = &value {
                let parsed: serde_json::Value = serde_json::from_str(serialized)
                    .map_err(|_| "Shortcut preferences must be valid JSON.".to_string())?;
                validate_shortcut_preferences(&parsed)?;
            }
        if key == "sidebar.space-folders"
            && let Some(serialized) = &value {
                let parsed: serde_json::Value = serde_json::from_str(serialized)
                    .map_err(|_| "Space folder preferences must be valid JSON.".to_string())?;
                validate_space_folder_preferences(&parsed)?;
            }
        Ok(value)
    }

    pub fn save_view_preferences(&self, key: String, value: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        self.save_view_preferences_inner(key, value)
    }

    fn save_view_preferences_inner(&self, key: String, value: String) -> Result<(), String> {
        validate_view_preference_key(&key)?;
        let parsed: serde_json::Value = serde_json::from_str(&value)
            .map_err(|_| "View preferences must be valid JSON.".to_string())?;
        if !parsed.is_object() {
            return Err("View preferences must be a JSON object.".into());
        }
        if key == "appearance.css-snippets" {
            validate_css_snippet_preferences(&parsed)?;
        }
        if key == "activity-tracking.global" {
            validate_activity_tracking_preferences(&parsed)?;
        }
        if key == "shortcuts.global" {
            validate_shortcut_preferences(&parsed)?;
        }
        if key == "notifications.global" {
            validate_notification_preferences(&parsed)?;
        }
        if key == "view.library.global" {
            validate_library_view_preferences(&parsed)?;
        }
        if key == "sidebar.space-folders" {
            validate_space_folder_preferences(&parsed)?;
        }
        let connection = self.connection()?;
        connection.execute("INSERT INTO app_preferences (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", params![key, value, now()]).map_err(database_error)?;
        Ok(())
    }

    pub fn workspace_layout(&self, space_id: String) -> Result<Option<WorkspaceLayout>, String> {
        Ok(self
            .default_workspace(&space_id)?
            .map(|workspace| WorkspaceLayout {
                version: workspace.version,
                state_json: workspace.state_json,
                updated_at: workspace.updated_at,
            }))
    }

    pub fn save_workspace_layout(
        &self,
        space_id: String,
        input: SaveWorkspaceLayoutInput,
    ) -> Result<WorkspaceLayout, String> {
        let _permit = self.write_permit()?;
        if input.version < 1 {
            return Err("Workspace layout version must be positive.".into());
        }
        serde_json::from_str::<serde_json::Value>(&input.state_json)
            .map_err(|_| "Workspace layout state must be valid JSON.".to_string())?;
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }
        let workspace = match self.default_workspace(&space_id)? {
            Some(workspace) => self.save_workspace_state_inner(
                workspace.id,
                SaveWorkspaceInput {
                    version: input.version,
                    state_json: input.state_json,
                },
            )?,
            None => self.create_workspace_with_state(
                space_id,
                DEFAULT_WORKSPACE_NAME.into(),
                input.version,
                input.state_json,
            )?,
        };
        Ok(WorkspaceLayout {
            version: workspace.version,
            state_json: workspace.state_json,
            updated_at: workspace.updated_at,
        })
    }

    pub fn list_workspaces(&self, space_id: String) -> Result<Vec<Workspace>, String> {
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id, space_id, name, version, state_json, created_at, updated_at, last_opened_at FROM workspaces WHERE space_id = ?1 ORDER BY last_opened_at DESC, updated_at DESC, name COLLATE NOCASE").map_err(database_error)?;
        statement
            .query_map(params![space_id], workspace_from_row)
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn create_workspace(&self, space_id: String, name: String) -> Result<Workspace, String> {
        let _permit = self.write_permit()?;
        self.create_workspace_with_state(space_id, name, 1, EMPTY_WORKSPACE_STATE.into())
    }

    pub fn workspace(&self, id: String) -> Result<Option<Workspace>, String> {
        let connection = self.connection()?;
        connection.query_row("SELECT id, space_id, name, version, state_json, created_at, updated_at, last_opened_at FROM workspaces WHERE id = ?1", params![id], workspace_from_row).optional().map_err(database_error)
    }

    pub fn rename_workspace(&self, id: String, name: String) -> Result<Workspace, String> {
        let _permit = self.write_permit()?;
        let name = validated_workspace_name(name)?;
        let connection = self.connection()?;
        let changed = connection
            .execute(
                "UPDATE workspaces SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now(), id],
            )
            .map_err(workspace_write_error)?;
        if changed == 0 {
            return Err("Workspace not found.".into());
        }
        self.workspace(id)?
            .ok_or_else(|| "Workspace not found.".into())
    }

    pub fn save_workspace_state(
        &self,
        id: String,
        input: SaveWorkspaceInput,
    ) -> Result<Workspace, String> {
        let _permit = self.write_permit()?;
        self.save_workspace_state_inner(id, input)
    }

    fn save_workspace_state_inner(
        &self,
        id: String,
        input: SaveWorkspaceInput,
    ) -> Result<Workspace, String> {
        validate_workspace_state(&input)?;
        let connection = self.connection()?;
        let changed = connection.execute("UPDATE workspaces SET version = ?1, state_json = ?2, updated_at = ?3 WHERE id = ?4", params![input.version, input.state_json, now(), id]).map_err(database_error)?;
        if changed == 0 {
            return Err("Workspace not found.".into());
        }
        self.workspace(id)?
            .ok_or_else(|| "Workspace not found.".into())
    }

    pub fn delete_workspace(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database_error)?;
        let changed = transaction
            .execute("DELETE FROM workspaces WHERE id = ?1", params![id])
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Workspace not found.".into());
        }
        transaction
            .execute(
                "DELETE FROM space_workspace_preferences WHERE last_opened_workspace_id = ?1",
                params![id],
            )
            .map_err(database_error)?;
        transaction.commit().map_err(database_error)
    }

    pub fn last_opened_workspace(&self, space_id: String) -> Result<Option<Workspace>, String> {
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }
        let connection = self.connection()?;
        connection.query_row("SELECT w.id, w.space_id, w.name, w.version, w.state_json, w.created_at, w.updated_at, w.last_opened_at FROM space_workspace_preferences p JOIN workspaces w ON w.id = p.last_opened_workspace_id WHERE p.space_id = ?1", params![space_id], workspace_from_row).optional().map_err(database_error)
    }

    pub fn set_last_opened_workspace(
        &self,
        space_id: String,
        workspace_id: String,
    ) -> Result<Workspace, String> {
        let _permit = self.write_permit()?;
        let workspace = self
            .workspace(workspace_id.clone())?
            .ok_or_else(|| "Workspace not found.".to_string())?;
        if workspace.space_id != space_id {
            return Err("Workspace does not belong to this Space.".into());
        }
        let opened_at = now();
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database_error)?;
        transaction
            .execute(
                "UPDATE workspaces SET last_opened_at = ?1 WHERE id = ?2",
                params![opened_at, workspace_id],
            )
            .map_err(database_error)?;
        transaction.execute("INSERT INTO space_workspace_preferences (space_id, last_opened_workspace_id) VALUES (?1, ?2) ON CONFLICT(space_id) DO UPDATE SET last_opened_workspace_id = excluded.last_opened_workspace_id", params![space_id, workspace.id]).map_err(database_error)?;
        transaction.commit().map_err(database_error)?;
        self.workspace(workspace.id)?
            .ok_or_else(|| "Workspace not found.".into())
    }

    fn create_workspace_with_state(
        &self,
        space_id: String,
        name: String,
        version: i64,
        state_json: String,
    ) -> Result<Workspace, String> {
        let name = validated_workspace_name(name)?;
        validate_workspace_state(&SaveWorkspaceInput {
            version,
            state_json: state_json.clone(),
        })?;
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }
        let created_at = now();
        let workspace = Workspace {
            id: Uuid::new_v4().to_string(),
            space_id,
            name,
            version,
            state_json,
            created_at,
            updated_at: created_at,
            last_opened_at: created_at,
        };
        let connection = self.connection()?;
        connection.execute("INSERT INTO workspaces (id, space_id, name, version, state_json, created_at, updated_at, last_opened_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)", params![workspace.id, workspace.space_id, workspace.name, workspace.version, workspace.state_json, workspace.created_at, workspace.updated_at, workspace.last_opened_at]).map_err(workspace_write_error)?;
        Ok(workspace)
    }

    fn default_workspace(&self, space_id: &str) -> Result<Option<Workspace>, String> {
        let connection = self.connection()?;
        connection.query_row("SELECT id, space_id, name, version, state_json, created_at, updated_at, last_opened_at FROM workspaces WHERE space_id = ?1 AND name = ?2", params![space_id, DEFAULT_WORKSPACE_NAME], workspace_from_row).optional().map_err(database_error)
    }

    pub fn list_notes(&self, space_id: String) -> Result<Vec<Note>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT d.id, sd.space_id, d.title, d.relative_path, d.updated_at FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE sd.space_id=?1 AND d.kind='note' ORDER BY d.updated_at DESC"
        ).map_err(database_error)?;
        statement
            .query_map(params![space_id], |row| {
                let relative: Option<String> = row.get(3)?;
                let path = relative.as_deref().map(note_relative_path);
                let content =
                    path.and_then(|path| fs::read_to_string(self.notes_path().join(path)).ok());
                let id = row.get(0)?;
                let space_id = row.get(1)?;
                let title = row.get(2)?;
                let updated_at = row.get(4)?;
                Ok(content.map(|content| Note {
                    id,
                    space_id,
                    title,
                    content,
                    updated_at,
                }))
            })
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map(|notes| notes.into_iter().flatten().collect())
            .map_err(database_error)
    }
    pub fn create_note(&self, space_id: String, title: String) -> Result<Note, String> {
        let _permit = self.write_permit()?;
        let title = validated_note_title(title)?;
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }
        let title = if title == "Untitled" {
            self.next_untitled_title(&space_id)?
        } else {
            title
        };
        let id = Uuid::new_v4().to_string();
        let relative = format!("{id}.md");
        let timestamp = now();
        fs::write(self.notes_path().join(&relative), "")
            .map_err(|e| format!("Unable to create note file: {e}"))?;
        let result = (|| {
            let mut connection = self.connection()?;
            let tx = connection.transaction().map_err(database_error)?;
            tx.execute("INSERT INTO documents (id, kind, title, storage_mode, relative_path, metadata_json, created_at, updated_at) VALUES (?1,'note',?2,'managed',?3,'{}',?4,?4)", params![id,title,relative,timestamp]).map_err(database_error)?;
            tx.execute(
                "INSERT INTO space_documents (space_id,document_id,created_at) VALUES (?1,?2,?3)",
                params![space_id, id, timestamp],
            )
            .map_err(database_error)?;
            tx.commit().map_err(database_error)?;
            Ok(Note {
                id,
                space_id,
                title,
                content: String::new(),
                updated_at: timestamp,
            })
        })();
        if result.is_err() {
            let _ = fs::remove_file(self.notes_path().join(relative));
        }
        result
    }
    pub fn import_notes(
        &self,
        space_id: String,
        source_paths: Vec<String>,
    ) -> Result<Vec<Note>, String> {
        let _permit = self.write_permit()?;
        if source_paths.is_empty() {
            return Ok(Vec::new());
        }
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }

        let mut titles = self.note_titles(&space_id)?;
        let mut imports = Vec::with_capacity(source_paths.len());
        for source_path in source_paths {
            let source = PathBuf::from(&source_path);
            let metadata = fs::metadata(&source)
                .map_err(|error| format!("Unable to read '{}': {error}", source.display()))?;
            if !metadata.is_file() {
                return Err(format!("'{}' is not a file.", source.display()));
            }
            let extension = source
                .extension()
                .and_then(|value| value.to_str())
                .map(str::to_ascii_lowercase)
                .ok_or_else(|| format!("'{}' is not a supported note file.", source.display()))?;
            if !matches!(extension.as_str(), "md" | "markdown" | "txt") {
                return Err(format!(
                    "'{}' is not a supported note file.",
                    source.display()
                ));
            }
            let bytes = fs::read(&source)
                .map_err(|error| format!("Unable to read '{}': {error}", source.display()))?;
            let content = String::from_utf8(bytes).map_err(|_| {
                format!(
                    "'{}' is not UTF-8 text and cannot be imported.",
                    source.display()
                )
            })?;
            let title = source
                .file_stem()
                .and_then(|value| value.to_str())
                .ok_or_else(|| format!("'{}' has an unsupported filename.", source.display()))?;
            let title = validated_note_title(title.to_owned())?;
            let title = next_available_note_title(&title, &titles);
            titles.push(title.clone());
            imports.push((title, content));
        }

        let timestamp = now();
        let notes: Vec<(Note, String)> = imports
            .into_iter()
            .map(|(title, content)| {
                let id = Uuid::new_v4().to_string();
                let relative = format!("{id}.md");
                (
                    Note {
                        id,
                        space_id: space_id.clone(),
                        title,
                        content,
                        updated_at: timestamp,
                    },
                    relative,
                )
            })
            .collect();

        let mut written = Vec::with_capacity(notes.len());
        for (note, relative) in &notes {
            let destination = self.notes_path().join(relative);
            if let Err(error) = fs::write(&destination, &note.content) {
                for path in written {
                    let _ = fs::remove_file(path);
                }
                return Err(format!(
                    "Unable to store imported note '{}': {error}",
                    note.title
                ));
            }
            written.push(destination);
        }

        let result = (|| {
            let mut connection = self.connection()?;
            let tx = connection.transaction().map_err(database_error)?;
            for (note, relative) in &notes {
                tx.execute("INSERT INTO documents (id, kind, title, storage_mode, relative_path, metadata_json, created_at, updated_at) VALUES (?1,'note',?2,'managed',?3,'{}',?4,?4)", params![note.id,note.title,relative,timestamp]).map_err(database_error)?;
                tx.execute(
                    "INSERT INTO space_documents (space_id,document_id,created_at) VALUES (?1,?2,?3)",
                    params![space_id, note.id, timestamp],
                )
                .map_err(database_error)?;
            }
            tx.commit().map_err(database_error)?;
            Ok(notes.iter().map(|(note, _)| note.clone()).collect())
        })();
        if result.is_err() {
            for path in written {
                let _ = fs::remove_file(path);
            }
        }
        result
    }
    pub fn list_documents(&self, space_id: String) -> Result<Vec<ManagedDocument>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT d.id, sd.space_id, d.title, d.metadata_json, d.content_hash, d.created_at, d.updated_at FROM documents d JOIN space_documents sd ON sd.document_id = d.id WHERE sd.space_id = ?1 AND d.kind = 'document' ORDER BY d.updated_at DESC",
        ).map_err(database_error)?;
        statement
            .query_map(params![space_id], |row| {
                let metadata_json: String = row.get(3)?;
                let metadata =
                    serde_json::from_str::<DocumentMetadata>(&metadata_json).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            3,
                            rusqlite::types::Type::Text,
                            Box::new(error),
                        )
                    })?;
                Ok(ManagedDocument {
                    id: row.get(0)?,
                    space_id: row.get(1)?,
                    title: row.get(2)?,
                    original_filename: metadata.original_filename,
                    available: self.managed_document_path(row.get(0)?).is_ok(),
                    reference_root: serde_json::from_str::<serde_json::Value>(&metadata_json)
                        .ok()
                        .and_then(|v| {
                            v.pointer("/reference/rootId")
                                .and_then(|v| v.as_str())
                                .map(str::to_owned)
                        }),
                    replacement: serde_json::from_str::<serde_json::Value>(&metadata_json)
                        .ok()
                        .and_then(|v| {
                            v.get("importResolution")
                                .and_then(|v| v.as_str())
                                .map(|v| v == "replacement")
                        })
                        .unwrap_or(false),
                    file_type: metadata.file_type,
                    size: metadata.size,
                    content_hash: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn import_documents(
        &self,
        space_id: String,
        source_paths: Vec<String>,
    ) -> Result<Vec<ManagedDocument>, String> {
        let _permit = self.write_permit()?;
        if source_paths.is_empty() {
            return Ok(Vec::new());
        }
        if self.find_space(&space_id)?.is_none() {
            return Err("Space not found.".into());
        }

        let mut documents_by_hash = HashMap::<String, StoredDocument>::new();
        let mut staged_documents = Vec::<StagedDocument>::new();
        let mut imported = Vec::<StoredDocument>::new();
        for source_path in source_paths {
            let source = PathBuf::from(source_path);
            let (filename, file_type) = validated_document_source(&source)?;
            let id = Uuid::new_v4().to_string();
            let temporary_path = self.documents_path().join(format!(".{id}.importing"));
            let (hash, size) = match copy_to_staging_and_hash(&source, &temporary_path) {
                Ok(result) => result,
                Err(error) => {
                    cleanup_staged_documents(&staged_documents);
                    return Err(error);
                }
            };

            if let Some(existing) = documents_by_hash.get(&hash) {
                let _ = fs::remove_file(&temporary_path);
                imported.push(existing.clone());
                continue;
            }
            match self.find_managed_document_by_hash(&hash) {
                Ok(Some(existing)) => {
                    let _ = fs::remove_file(&temporary_path);
                    documents_by_hash.insert(hash, existing.clone());
                    imported.push(existing);
                    continue;
                }
                Ok(None) => {}
                Err(error) => {
                    let _ = fs::remove_file(&temporary_path);
                    cleanup_staged_documents(&staged_documents);
                    return Err(error);
                }
            }

            let metadata = DocumentMetadata {
                original_filename: filename.clone(),
                file_type: file_type.clone(),
                size,
            };
            let stored = StoredDocument {
                id: id.clone(),
                title: filename,
                metadata,
                content_hash: hash.clone(),
                created_at: now(),
                updated_at: now(),
            };
            let final_path = self.documents_path().join(format!("{id}.{file_type}"));
            documents_by_hash.insert(hash.clone(), stored.clone());
            imported.push(stored.clone());
            staged_documents.push(StagedDocument {
                stored,
                hash,
                temporary_path,
                final_path,
            });
        }

        let mut finalized_paths = Vec::with_capacity(staged_documents.len());
        for staged in &staged_documents {
            if let Err(error) = fs::rename(&staged.temporary_path, &staged.final_path) {
                cleanup_staged_documents(&staged_documents);
                for path in finalized_paths {
                    let _ = fs::remove_file(path);
                }
                return Err(format!(
                    "Unable to finalize imported document '{}': {error}",
                    staged.stored.title
                ));
            }
            finalized_paths.push(staged.final_path.clone());
        }

        let result = (|| {
            let mut connection = self.connection()?;
            let transaction = connection.transaction().map_err(database_error)?;
            for staged in &staged_documents {
                let metadata_json = serde_json::to_string(&staged.stored.metadata)
                    .map_err(|error| format!("Unable to store document metadata: {error}"))?;
                let source_metadata_json = serde_json::to_string(&serde_json::json!({
                    "originalFilename": &staged.stored.metadata.original_filename,
                }))
                .map_err(|error| format!("Unable to store document source metadata: {error}"))?;
                let relative_path = staged
                    .final_path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .ok_or_else(|| "Unable to determine managed document path.".to_string())?;
                transaction.execute(
                    "INSERT INTO documents (id, kind, title, storage_mode, relative_path, metadata_json, content_hash, source_metadata_json, created_at, updated_at) VALUES (?1, 'document', ?2, 'managed', ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![staged.stored.id, staged.stored.title, relative_path, metadata_json, staged.hash, source_metadata_json, staged.stored.created_at],
                ).map_err(database_error)?;
            }
            let mut associated = HashSet::new();
            for document in &imported {
                if associated.insert(document.id.clone()) {
                    transaction.execute(
                        "INSERT OR IGNORE INTO space_documents (space_id, document_id, created_at) VALUES (?1, ?2, ?3)",
                        params![space_id, document.id, now()],
                    ).map_err(database_error)?;
                }
            }
            transaction.commit().map_err(database_error)?;
            Ok(imported)
        })();
        if result.is_err() {
            for path in finalized_paths {
                let _ = fs::remove_file(path);
            }
        }
        result.map(|documents| {
            documents
                .into_iter()
                .map(|document| managed_document_for_space(document, &space_id))
                .collect()
        })
    }
    pub fn insert_note_image(&self, note_id: String, bytes: Vec<u8>) -> Result<String, String> {
        if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 { return Err("Image must be between 1 byte and 25 MB.".into()); }
        let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { "png" }
            else if bytes.starts_with(&[0xff, 0xd8, 0xff]) { "jpg" }
            else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") { "gif" }
            else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" { "webp" }
            else { return Err("Unsupported image format. Use PNG, JPEG, GIF, or WebP.".into()); };
        let space_id: String = self.connection()?.query_row("SELECT sd.space_id FROM space_documents sd JOIN documents d ON d.id=sd.document_id WHERE d.id=?1 AND d.kind='note' LIMIT 1", params![note_id], |r| r.get(0)).map_err(|_| "Note not found.".to_string())?;
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let path = std::env::temp_dir().join(format!("vellum-image-{}.{}", Uuid::new_v4(), ext));
        fs::write(&path, bytes).map_err(|e| format!("Unable to stage image: {e}"))?;
        let result = self.import_documents(space_id, vec![path.to_string_lossy().into_owned()]);
        let _ = fs::remove_file(path);
        result?;
        Ok(format!("vellum-image/{hash}.{ext}"))
    }

    pub fn insert_note_image_path(&self, note_id: String, path: String) -> Result<String, String> {
        let source = PathBuf::from(path);
        let metadata = fs::metadata(&source).map_err(|e| format!("Unable to read image: {e}"))?;
        if !metadata.is_file() || metadata.len() > 25 * 1024 * 1024 { return Err("Image must be a file of 25 MB or less.".into()); }
        let bytes = fs::read(source).map_err(|e| format!("Unable to read image: {e}"))?;
        self.insert_note_image(note_id, bytes)
    }

    pub fn read_note_image(&self, note_id: String, hash: String) -> Result<Vec<u8>, String> {
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("Invalid image reference.".into()); }
        let id: String = self.connection()?.query_row("SELECT image.id FROM documents note JOIN space_documents ns ON ns.document_id=note.id JOIN space_documents ds ON ds.space_id=ns.space_id JOIN documents image ON image.id=ds.document_id WHERE note.id=?1 AND note.kind='note' AND image.kind='document' AND image.storage_mode='managed' AND image.content_hash=?2 LIMIT 1", params![note_id, hash], |r| r.get(0)).map_err(|_| "Image is unavailable.".to_string())?;
        self.read_managed_document(id)
    }

    pub fn save_note(&self, id: String, content: String) -> Result<Note, String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        let row: Option<(String,String,String)> = connection.query_row("SELECT d.title,d.relative_path,sd.space_id FROM documents d JOIN space_documents sd ON sd.document_id=d.id WHERE d.id=?1 AND d.kind='note'", params![id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(database_error)?;
        let (title, path, space_id) = row.ok_or_else(|| "Note not found.".to_string())?;
        let note_path = self.notes_path().join(note_relative_path(&path));
        if !note_path.is_file() {
            return Err("Note file is missing; it cannot be saved.".into());
        }
        fs::write(note_path, &content).map_err(|e| format!("Unable to save note: {e}"))?;
        let updated_at = now();
        connection
            .execute(
                "UPDATE documents SET updated_at=?1 WHERE id=?2",
                params![updated_at, id],
            )
            .map_err(database_error)?;
        Ok(Note {
            id,
            space_id,
            title,
            content,
            updated_at,
        })
    }

    /// Remove one Space association, or delete a resource from the whole library.
    /// Files are first moved to a same-directory staging name, so database failures can
    /// restore them without risking partial content loss.
    pub fn remove_resource_from_space(&self, kind: String, id: String, space_id: String) -> Result<(), String> {
        self.delete_resource(kind, id, Some(space_id))
    }

    pub fn delete_resource_from_library(&self, kind: String, id: String) -> Result<(), String> {
        self.delete_resource(kind, id, None)
    }

    fn delete_resource(&self, kind: String, id: String, space_id: Option<String>) -> Result<(), String> {
        let _permit = self.write_permit()?;
        if kind != "note" && kind != "document" { return Err("Unsupported resource kind.".into()); }
        let mut connection = self.connection()?;
        let row: Option<(String, Option<String>, String)> = connection.query_row(
            "SELECT storage_mode, relative_path, kind FROM documents WHERE id=?1", params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional().map_err(database_error)?;
        let (storage_mode, relative, actual_kind) = row.ok_or("Resource not found.")?;
        if actual_kind != kind { return Err("Resource kind does not match.".into()); }
        let path = if storage_mode == "managed" { relative.map(|value| {
            let portable = if kind == "note" { value.strip_prefix("notes/").unwrap_or(value.as_str()) } else { value.as_str() };
            if portable.is_empty() || Path::new(portable).components().count() != 1 || !Path::new(portable).components().all(|part| matches!(part, std::path::Component::Normal(_))) { return Err("Managed resource path is invalid; deletion was cancelled.".to_string()); }
            let root = if kind == "note" { self.notes_path() } else { self.documents_path() };
            Ok(root.join(portable))
        }).transpose()? } else { None };
        let tx = connection.transaction().map_err(database_error)?;
        if let Some(space) = &space_id {
            if tx.execute("DELETE FROM space_documents WHERE document_id=?1 AND space_id=?2", params![id, space]).map_err(database_error)? == 0 { return Err("Resource is not in this Space.".into()); }
        } else {
            tx.execute("DELETE FROM space_documents WHERE document_id=?1", params![id]).map_err(database_error)?;
        }
        let remaining: i64 = tx.query_row("SELECT COUNT(*) FROM space_documents WHERE document_id=?1", params![id], |r| r.get(0)).map_err(database_error)?;
        let delete_record = space_id.is_none() || remaining == 0;
        let mut staged = None;
        if delete_record {
            if let Some(path) = path.filter(|path| storage_mode == "managed" && path.exists()) {
                let stage = path.with_file_name(format!(".vellum-delete-{}", Uuid::new_v4()));
                fs::rename(&path, &stage).map_err(|e| format!("Unable to stage resource file for deletion: {e}"))?;
                staged = Some((path, stage));
            }
            if let Err(error) = tx.execute("DELETE FROM documents WHERE id=?1", params![id]).map_err(database_error) {
                if let Some((original, stage)) = staged { let _ = fs::rename(stage, original); }
                return Err(error);
            }
        }
        if let Err(error) = tx.commit().map_err(database_error) {
            if let Some((original, stage)) = staged { let _ = fs::rename(stage, original); }
            return Err(error);
        }
        if let Some((_, stage)) = staged { let _ = fs::remove_file(stage); }
        Ok(())
    }

    pub fn rename_note(&self, id: String, title: String) -> Result<Note, String> {
        let _permit = self.write_permit()?;
        let title = validated_note_title(title)?;
        let connection = self.connection()?;
        let row: Option<(String, String, String)> = connection.query_row("SELECT d.relative_path, sd.space_id, d.title FROM documents d JOIN space_documents sd ON sd.document_id = d.id WHERE d.id = ?1 AND d.kind = 'note' LIMIT 1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(database_error)?;
        let (path, space_id, _) = row.ok_or_else(|| "Note not found.".to_string())?;
        let updated_at = now();
        connection
            .execute(
                "UPDATE documents SET title = ?1, updated_at = ?2 WHERE id = ?3 AND kind = 'note'",
                params![title, updated_at, id],
            )
            .map_err(database_error)?;
        let content = fs::read_to_string(self.notes_path().join(note_relative_path(&path)))
            .map_err(|e| format!("Unable to read note: {e}"))?;
        Ok(Note {
            id,
            space_id,
            title,
            content,
            updated_at,
        })
    }
    pub fn list_pdf_annotations(&self, document_id: String) -> Result<Vec<PdfAnnotation>, String> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id,document_id,page_number,kind,color,selected_text,comment,rects_json,created_at,updated_at FROM pdf_annotations WHERE document_id=?1 ORDER BY page_number,created_at,id").map_err(database_error)?;
        let rows = statement.query_map(params![document_id], |row| {
            let rects_json: String = row.get(7)?;
            let rects = serde_json::from_str(&rects_json).map_err(|error| rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(error)))?;
            Ok(PdfAnnotation { id: row.get(0)?, document_id: row.get(1)?, page_number: row.get(2)?, kind: row.get(3)?, color: row.get(4)?, selected_text: row.get(5)?, comment: row.get(6)?, rects, created_at: row.get(8)?, updated_at: row.get(9)? })
        }).map_err(database_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(database_error)
    }

    pub fn create_pdf_annotation(&self, input: CreatePdfAnnotationInput) -> Result<PdfAnnotation, String> {
        let _permit = self.write_permit()?;
        let timestamp = now();
        let annotation = PdfAnnotation { id: Uuid::new_v4().to_string(), document_id: input.document_id, page_number: input.page_number, kind: input.kind, color: input.color, selected_text: input.selected_text, comment: input.comment, rects: input.rects, created_at: timestamp, updated_at: timestamp };
        validate_pdf_annotation(&annotation)?;
        let connection = self.connection()?;
        let metadata: String = connection.query_row("SELECT metadata_json FROM documents WHERE id=?1 AND kind='document'", params![annotation.document_id], |row| row.get(0)).optional().map_err(database_error)?.ok_or("Document not found.")?;
        let is_pdf = serde_json::from_str::<serde_json::Value>(&metadata).map_err(|e| e.to_string())?.get("fileType").and_then(|v| v.as_str()).is_some_and(|kind| kind.eq_ignore_ascii_case("pdf"));
        if !is_pdf { return Err("Annotations require a PDF document.".into()); }
        connection.execute("INSERT INTO pdf_annotations(id,document_id,page_number,kind,color,selected_text,comment,rects_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", params![annotation.id,annotation.document_id,annotation.page_number,annotation.kind,annotation.color,annotation.selected_text,annotation.comment,serde_json::to_string(&annotation.rects).map_err(|e| e.to_string())?,annotation.created_at,annotation.updated_at]).map_err(database_error)?;
        Ok(annotation)
    }

    pub fn update_pdf_annotation(&self, id: String, color: String, comment: String) -> Result<PdfAnnotation, String> {
        let _permit = self.write_permit()?;
        if !pdf_annotation_color(&color) || comment.len() > 20_000 { return Err("Invalid annotation edit.".into()); }
        let connection = self.connection()?;
        let document_id: String = connection.query_row("SELECT document_id FROM pdf_annotations WHERE id=?1", params![id], |row| row.get(0)).optional().map_err(database_error)?.ok_or("Annotation not found.")?;
        connection.execute("UPDATE pdf_annotations SET color=?1,comment=?2,updated_at=?3 WHERE id=?4", params![color,comment,now(),id]).map_err(database_error)?;
        self.list_pdf_annotations(document_id)?.into_iter().find(|item| item.id == id).ok_or("Annotation not found.".into())
    }

    pub fn delete_pdf_annotation(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        if connection.execute("DELETE FROM pdf_annotations WHERE id=?1", params![id]).map_err(database_error)? == 0 { return Err("Annotation not found.".into()); }
        Ok(())
    }

    pub fn rename_document(&self, id: String, title: String) -> Result<ManagedDocument, String> {
        let _permit = self.write_permit()?;
        let title = validated_document_title(title)?;
        let connection = self.connection()?;
        let row: Option<(String, String, String, i64, i64, Option<String>)> = connection.query_row(
            "SELECT sd.space_id, d.metadata_json, d.title, d.created_at, d.updated_at, d.content_hash FROM documents d JOIN space_documents sd ON sd.document_id = d.id WHERE d.id = ?1 AND d.kind = 'document' LIMIT 1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        ).optional().map_err(database_error)?;
        let (space_id, metadata_json, _, created_at, _, content_hash) =
            row.ok_or_else(|| "Document not found.".to_string())?;
        let metadata: DocumentMetadata = serde_json::from_str(&metadata_json)
            .map_err(|error| format!("Invalid document metadata: {error}"))?;
        let updated_at = now();
        connection
            .execute(
                "UPDATE documents SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![title.clone(), updated_at, id],
            )
            .map_err(database_error)?;
        Ok(ManagedDocument {
            id: id.clone(),
            space_id,
            title,
            original_filename: metadata.original_filename,
            available: self.managed_document_path(id.clone()).is_ok(),
            reference_root: serde_json::from_str::<serde_json::Value>(&metadata_json)
                .ok()
                .and_then(|v| {
                    v.pointer("/reference/rootId")
                        .and_then(|v| v.as_str())
                        .map(str::to_owned)
                }),
            replacement: serde_json::from_str::<serde_json::Value>(&metadata_json)
                .ok()
                .and_then(|v| {
                    v.get("importResolution")
                        .and_then(|v| v.as_str())
                        .map(|v| v == "replacement")
                })
                .unwrap_or(false),
            file_type: metadata.file_type,
            size: metadata.size,
            content_hash,
            created_at,
            updated_at,
        })
    }
    fn notes_path(&self) -> PathBuf {
        self.library_root.notes()
    }

    fn documents_path(&self) -> PathBuf {
        self.library_root.documents()
    }

    fn find_managed_document_by_hash(&self, hash: &str) -> Result<Option<StoredDocument>, String> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT id, title, metadata_json, content_hash, created_at, updated_at FROM documents WHERE kind = 'document' AND storage_mode = 'managed' AND content_hash = ?1 LIMIT 1",
                params![hash],
                |row| {
                    let metadata_json: String = row.get(2)?;
                    let metadata = serde_json::from_str::<DocumentMetadata>(&metadata_json).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, Box::new(error))
                    })?;
                    Ok(StoredDocument {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        metadata,
                        content_hash: row.get(3)?,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(database_error)
    }

    pub fn managed_document_path(&self, id: String) -> Result<PathBuf, String> {
        let connection = self.connection()?;
        let row: Option<(String, Option<String>, Option<String>)> = connection.query_row(
            "SELECT storage_mode, relative_path, external_path FROM documents WHERE id = ?1 AND kind = 'document'",
            params![id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        ).optional().map_err(database_error)?;
        let (mode, relative_path, external_path) = row.ok_or("Document not found.")?;
        if mode == "referenced" {
            let path = PathBuf::from(external_path.ok_or("Document is unavailable.")?);
            if !path.is_absolute() || !path.is_file() {
                return Err("Document is unavailable.".into());
            }
            return path
                .canonicalize()
                .map_err(|error| format!("Unable to access document: {error}"));
        }
        let relative_path = relative_path.ok_or("Document is unavailable.")?;
        let relative = Path::new(&relative_path);
        if relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
            || relative.file_name().is_none()
        {
            return Err("Managed document path is invalid.".into());
        }
        let path = self.documents_path().join(relative);
        if !path.is_file() {
            return Err("Managed document file is missing.".into());
        }
        let base = self
            .documents_path()
            .canonicalize()
            .map_err(|error| format!("Unable to access document library: {error}"))?;
        let resolved = path
            .canonicalize()
            .map_err(|error| format!("Unable to access document: {error}"))?;
        if !resolved.starts_with(base) {
            return Err("Managed document path escapes the library.".into());
        }
        Ok(resolved)
    }

    pub fn read_managed_document(&self, id: String) -> Result<Vec<u8>, String> {
        let path = self.managed_document_path(id)?;
        fs::read(path).map_err(|error| format!("Unable to read managed document: {error}"))
    }

    fn next_untitled_title(&self, space_id: &str) -> Result<String, String> {
        Ok(next_available_note_title(
            "Untitled",
            &self.note_titles(space_id)?,
        ))
    }

    fn note_titles(&self, space_id: &str) -> Result<Vec<String>, String> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare(
                "SELECT d.title FROM documents d JOIN space_documents sd ON sd.document_id = d.id WHERE sd.space_id = ?1 AND d.kind = 'note'",
            )
            .map_err(database_error)?;
        statement
            .query_map(params![space_id], |row| row.get::<_, String>(0))
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub(crate) fn find_space(&self, id: &str) -> Result<Option<Space>, String> {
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

fn table_has_column(transaction: &Transaction<'_>, table: &str, column: &str) -> Result<bool, String> {
    let mut statement = transaction.prepare(&format!("PRAGMA table_info({table})")).map_err(database_error)?;
    let rows = statement.query_map([], |row| row.get::<_, String>(1)).map_err(database_error)?;
    for row in rows {
        if row.map_err(database_error)? == column { return Ok(true); }
    }
    Ok(false)
}

pub(crate) fn validate_shortcut_preferences(value: &serde_json::Value) -> Result<(), String> {
    let object = value.as_object().ok_or("Shortcut preferences must be an object.")?;
    if object.len() != 2 || object.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("Unsupported shortcut preference version or fields.".into());
    }
    let overrides = object.get("overrides").and_then(serde_json::Value::as_object)
        .ok_or("Shortcut overrides must be an object.")?;
    const IDS: &[&str] = &["search.open", "search.quick", "palette.open", "navigation.home", "navigation.calendar", "navigation.tasks", "navigation.library", "navigation.settings", "task.create", "calendar.create", "note-template.new", "note-template.insert", "editor.insert-equation", "editor.insert-inline-equation", "editor.insert-code-block", "resource.rename", "workspace.replace", "workspace.new-tab", "workspace.close-tab", "workspace.next-tab", "workspace.previous-tab", "workspace.split-right", "workspace.split-below", "workspace.focus-next-pane", "workspace.maximize-pane", "workspace.reopen-tab", "workspace.reopen-pane"];
    for (id, binding) in overrides {
        if !IDS.contains(&id.as_str()) { return Err("Shortcut preferences contain an unknown command ID.".into()); }
        if binding.is_null() { continue; }
        let binding = binding.as_object().ok_or("Shortcut binding must be an object or null.")?;
        if binding.keys().any(|key| !["key", "primary", "meta", "ctrl", "shift", "alt"].contains(&key.as_str()))
            || binding.get("key").and_then(serde_json::Value::as_str).is_none_or(|key| key.is_empty() || key.chars().count() > 24)
            || ["primary", "meta", "ctrl", "shift", "alt"].iter().any(|key| binding.get(*key).is_some_and(|value| !value.is_boolean())) {
            return Err("Shortcut binding is invalid.".into());
        }
    }
    Ok(())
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

fn apply_v5(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction.execute_batch(
        "CREATE TABLE study_sessions_v5 (
            id TEXT PRIMARY KEY NOT NULL,
            space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER,
            active_duration INTEGER NOT NULL DEFAULT 0 CHECK (active_duration >= 0),
            paused_duration INTEGER NOT NULL DEFAULT 0 CHECK (paused_duration >= 0),
            source TEXT NOT NULL CHECK (source IN ('automatic', 'manual')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            legacy_source TEXT
        );
        INSERT INTO study_sessions_v5 (id, space_id, workspace_id, started_at, ended_at, active_duration, paused_duration, source, created_at, updated_at, metadata_json, legacy_source)
        SELECT id, space_id, NULL, started_at, ended_at,
               CASE WHEN ended_at IS NOT NULL AND ended_at > started_at THEN ended_at - started_at ELSE 0 END,
               0, CASE WHEN lower(source) = 'manual' THEN 'manual' ELSE 'automatic' END,
               created_at, updated_at, metadata_json, source
        FROM study_sessions;
        DROP TABLE study_sessions;
        ALTER TABLE study_sessions_v5 RENAME TO study_sessions;
        CREATE INDEX idx_study_sessions_space_start ON study_sessions(space_id, started_at DESC);
        CREATE INDEX idx_study_sessions_start_end ON study_sessions(started_at, ended_at);
        CREATE INDEX idx_study_sessions_workspace_start ON study_sessions(workspace_id, started_at DESC) WHERE workspace_id IS NOT NULL;
        CREATE INDEX idx_study_sessions_open ON study_sessions(started_at) WHERE ended_at IS NULL;"
    ).map_err(database_error)
}

fn apply_v6(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction.execute_batch(
        "CREATE TABLE study_sessions_v6 (
            id TEXT PRIMARY KEY NOT NULL,
            space_id TEXT,
            space_name_snapshot TEXT,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER,
            active_duration INTEGER NOT NULL DEFAULT 0 CHECK (active_duration >= 0),
            paused_duration INTEGER NOT NULL DEFAULT 0 CHECK (paused_duration >= 0),
            source TEXT NOT NULL CHECK (source IN ('automatic', 'manual')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            legacy_source TEXT
        );
        INSERT INTO study_sessions_v6 (id, space_id, space_name_snapshot, workspace_id, started_at, ended_at, active_duration, paused_duration, source, created_at, updated_at, metadata_json, legacy_source)
        SELECT old.id, old.space_id, spaces.name, old.workspace_id, old.started_at, old.ended_at, old.active_duration, old.paused_duration, old.source, old.created_at, old.updated_at, old.metadata_json, old.legacy_source
        FROM study_sessions old LEFT JOIN spaces ON spaces.id = old.space_id;
        DROP TABLE study_sessions;
        ALTER TABLE study_sessions_v6 RENAME TO study_sessions;
        CREATE INDEX idx_study_sessions_space_start ON study_sessions(space_id, started_at DESC);
        CREATE INDEX idx_study_sessions_start_end ON study_sessions(started_at, ended_at);
        CREATE INDEX idx_study_sessions_workspace_start ON study_sessions(workspace_id, started_at DESC) WHERE workspace_id IS NOT NULL;
        CREATE INDEX idx_study_sessions_open ON study_sessions(started_at) WHERE ended_at IS NULL;
        CREATE TABLE study_session_segments (
            id TEXT PRIMARY KEY NOT NULL,
            session_id TEXT NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
            started_at INTEGER NOT NULL,
            ended_at INTEGER,
            last_checkpoint_at INTEGER NOT NULL,
            CHECK (last_checkpoint_at >= started_at),
            CHECK (ended_at IS NULL OR ended_at >= started_at)
        );
        CREATE INDEX idx_session_segments_range ON study_session_segments(started_at, ended_at);
        CREATE INDEX idx_session_segments_session_start ON study_session_segments(session_id, started_at);
        CREATE UNIQUE INDEX idx_session_segments_one_open ON study_session_segments(session_id) WHERE ended_at IS NULL;"
    ).map_err(database_error)
}

fn apply_v7(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction.execute_batch(
        "CREATE TABLE study_goals (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
            space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
            period TEXT NOT NULL CHECK (period IN ('daily', 'weekly')),
            target_duration INTEGER NOT NULL CHECK (target_duration > 0),
            enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_study_goals_scope_period ON study_goals(enabled, space_id, period, created_at);"
    ).map_err(database_error)
}

fn validate_study_goal_input(input: &SaveStudyGoalInput) -> Result<(), String> {
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err("Study goal name must contain 1 to 120 characters.".into());
    }
    let max = match input.period {
        StudyGoalPeriod::Daily => 86_400,
        StudyGoalPeriod::Weekly => 604_800,
    };
    if input.target_duration <= 0 || input.target_duration > max {
        return Err("Study goal target must fit within its daily or weekly period.".into());
    }
    Ok(())
}

fn validate_goal_space(
    transaction: &Transaction<'_>,
    space_id: Option<&str>,
) -> Result<(), String> {
    if let Some(id) = space_id {
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM spaces WHERE id = ?1)",
                params![id],
                |row| row.get(0),
            )
            .map_err(database_error)?;
        if !exists {
            return Err("The selected Space no longer exists.".into());
        }
    }
    Ok(())
}

fn goal_space_name(
    transaction: &Transaction<'_>,
    space_id: Option<&str>,
) -> Result<Option<String>, String> {
    match space_id {
        Some(id) => transaction
            .query_row(
                "SELECT name FROM spaces WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(database_error),
        None => Ok(None),
    }
}

fn goal_period_text(period: StudyGoalPeriod) -> &'static str {
    match period {
        StudyGoalPeriod::Daily => "daily",
        StudyGoalPeriod::Weekly => "weekly",
    }
}

fn study_goal_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudyGoal> {
    let period: String = row.get(4)?;
    Ok(StudyGoal {
        id: row.get(0)?,
        name: row.get(1)?,
        space_id: row.get(2)?,
        space_name: row.get(3)?,
        period: if period == "daily" {
            StudyGoalPeriod::Daily
        } else {
            StudyGoalPeriod::Weekly
        },
        target_duration: row.get(5)?,
        enabled: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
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

fn apply_v3(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction
        .execute_batch(
            "CREATE TABLE workspaces (
            id TEXT PRIMARY KEY NOT NULL,
            space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
            name TEXT NOT NULL COLLATE NOCASE,
            version INTEGER NOT NULL,
            state_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            last_opened_at INTEGER NOT NULL,
            UNIQUE (space_id, name)
        );
        CREATE TABLE space_workspace_preferences (
            space_id TEXT PRIMARY KEY NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
            last_opened_workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_workspaces_space_opened ON workspaces(space_id, last_opened_at DESC);",
        )
        .map_err(database_error)?;

    let legacy_layouts = {
        let mut statement = transaction
            .prepare("SELECT space_id, version, state_json, updated_at FROM workspace_layouts")
            .map_err(database_error)?;
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)?
    };
    for (space_id, version, state_json, updated_at) in legacy_layouts {
        let id = Uuid::new_v4().to_string();
        transaction.execute("INSERT INTO workspaces (id, space_id, name, version, state_json, created_at, updated_at, last_opened_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)", params![id, space_id, DEFAULT_WORKSPACE_NAME, version, state_json, updated_at, updated_at, updated_at]).map_err(database_error)?;
        transaction.execute("INSERT INTO space_workspace_preferences (space_id, last_opened_workspace_id) VALUES (?1, ?2)", params![space_id, id]).map_err(database_error)?;
    }
    Ok(())
}

fn apply_v4(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction
        .execute_batch(
            "CREATE TABLE tasks_v4 (
                id TEXT PRIMARY KEY NOT NULL,
                space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'in_progress', 'completed')),
                priority TEXT NOT NULL DEFAULT 'none'
                    CHECK (priority IN ('none', 'low', 'medium', 'high')),
                due_date TEXT,
                scheduled_start INTEGER,
                scheduled_end INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                completed_at INTEGER,
                CHECK (
                    (scheduled_start IS NULL AND scheduled_end IS NULL)
                    OR (scheduled_start IS NOT NULL AND scheduled_end IS NOT NULL AND scheduled_end > scheduled_start)
                )
            );
            INSERT INTO tasks_v4 (
                id, space_id, title, description, status, priority, due_date,
                scheduled_start, scheduled_end, created_at, updated_at, completed_at
            )
            SELECT
                id,
                space_id,
                title,
                '',
                CASE WHEN completed = 1 THEN 'completed' ELSE 'pending' END,
                'none',
                CASE WHEN due_at IS NOT NULL THEN strftime('%Y-%m-%d', due_at, 'unixepoch') ELSE NULL END,
                NULL,
                NULL,
                created_at,
                updated_at,
                CASE WHEN completed = 1 THEN updated_at ELSE NULL END
            FROM tasks;
            DROP TABLE tasks;
            ALTER TABLE tasks_v4 RENAME TO tasks;
            CREATE INDEX idx_tasks_space_status ON tasks(space_id, status);
            CREATE INDEX idx_tasks_due_date ON tasks(due_date) WHERE due_date IS NOT NULL;
            CREATE INDEX idx_tasks_scheduled_range ON tasks(scheduled_start, scheduled_end)
                WHERE scheduled_start IS NOT NULL;

            CREATE TABLE calendar_events_v4 (
                id TEXT PRIMARY KEY NOT NULL,
                space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                start_at INTEGER NOT NULL,
                end_at INTEGER NOT NULL,
                all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                CHECK (
                    (all_day = 1 AND end_at >= start_at)
                    OR (all_day = 0 AND end_at > start_at)
                )
            );
            INSERT INTO calendar_events_v4 (
                id, space_id, title, description, start_at, end_at, all_day, created_at, updated_at
            )
            SELECT
                id,
                space_id,
                title,
                '',
                starts_at,
                CASE WHEN ends_at IS NOT NULL AND ends_at > starts_at THEN ends_at ELSE starts_at + 3600 END,
                0,
                created_at,
                updated_at
            FROM calendar_events;
            DROP TABLE calendar_events;
            ALTER TABLE calendar_events_v4 RENAME TO calendar_events;
            CREATE INDEX idx_calendar_events_space_start ON calendar_events(space_id, start_at);
            CREATE INDEX idx_calendar_events_range ON calendar_events(start_at, end_at);",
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

fn session_source_text(source: StudySessionSource) -> &'static str {
    match source {
        StudySessionSource::Automatic => "automatic",
        StudySessionSource::Manual => "manual",
    }
}

fn study_session_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudySession> {
    let source: String = row.get(8)?;
    Ok(StudySession {
        id: row.get(0)?,
        space_id: row.get(1)?,
        space_name: row.get(2)?,
        workspace_id: row.get(3)?,
        started_at: row.get(4)?,
        ended_at: row.get(5)?,
        active_duration: row.get(6)?,
        paused_duration: row.get(7)?,
        source: if source == "manual" {
            StudySessionSource::Manual
        } else {
            StudySessionSource::Automatic
        },
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn validate_session_values(session: &StudySession) -> Result<(), String> {
    let timestamp_now = now();
    if session.started_at <= 0 || session.started_at > timestamp_now {
        return Err("Study session start must be a valid timestamp no later than now.".into());
    }
    if session.active_duration < 0 || session.paused_duration < 0 {
        return Err("Study session durations cannot be negative.".into());
    }
    let elapsed = match session.ended_at {
        Some(end) if end >= session.started_at && end <= timestamp_now => end - session.started_at,
        Some(_) => {
            return Err("Study session end must be after its start and no later than now.".into());
        }
        None => timestamp_now - session.started_at,
    };
    let duration = session
        .active_duration
        .checked_add(session.paused_duration)
        .ok_or("Study session duration is too large.")?;
    if duration > elapsed {
        return Err("Active and paused duration cannot exceed the session's elapsed time.".into());
    }
    Ok(())
}

fn validate_session_associations(
    transaction: &Transaction<'_>,
    space_id: Option<&str>,
    workspace_id: Option<&str>,
    previous_space_id: Option<&str>,
) -> Result<(), String> {
    if let Some(id) = space_id {
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM spaces WHERE id = ?1)",
                params![id],
                |row| row.get(0),
            )
            .map_err(database_error)?;
        if !exists && previous_space_id != Some(id) {
            return Err("Space not found.".into());
        }
    }
    if let Some(id) = workspace_id {
        if space_id.is_none() {
            return Err("A Workspace session must also reference its Space.".into());
        }
        let owner: Option<String> = transaction
            .query_row(
                "SELECT space_id FROM workspaces WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(database_error)?;
        let owner = owner.ok_or_else(|| "Workspace not found.".to_string())?;
        if space_id.is_some_and(|space| space != owner) {
            return Err("Workspace does not belong to the selected Space.".into());
        }
    }
    Ok(())
}

fn space_name_for_id(
    transaction: &Transaction<'_>,
    space_id: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(id) = space_id else {
        return Ok(None);
    };
    transaction
        .query_row(
            "SELECT name FROM spaces WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(database_error)
}

fn validate_session_overlap(
    transaction: &Transaction<'_>,
    candidate: &StudySession,
    exclude_id: Option<&str>,
) -> Result<(), String> {
    let end = candidate.ended_at.unwrap_or_else(now);
    let overlaps: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM study_sessions WHERE (?1 IS NULL OR id <> ?1) AND (ended_at IS NULL OR ended_at > started_at) AND started_at < ?2 AND COALESCE(ended_at, ?3) > ?4)",
        params![exclude_id, end, now(), candidate.started_at], |row| row.get(0)
    ).map_err(database_error)?;
    if overlaps {
        return Err(
            "Study sessions cannot overlap; complete or adjust the existing session first.".into(),
        );
    }
    Ok(())
}

fn validate_view_preference_key(key: &str) -> Result<(), String> {
    if matches!(
        key,
        "view.tasks.global"
            | "view.calendar.global"
            | "dashboard.global"
            | "appearance.global"
            | "appearance.css-snippets"
            | "activity-tracking.global"
            | "shortcuts.global"
            | "notifications.global"
            | "view.library.global"
            | "editor.global"
            | "sidebar.global"
            | "sidebar.space-folders"
    ) {
        return Ok(());
    }
    let Some(space_id) = key
        .strip_prefix("view.tasks.space.")
        .or_else(|| key.strip_prefix("view.calendar.space."))
        .or_else(|| key.strip_prefix("dashboard.space."))
    else {
        return Err("Unsupported view preference key.".into());
    };
    if space_id.is_empty() || space_id.contains('/') || space_id.contains('\\') {
        return Err("Invalid Space preference key.".into());
    }
    Ok(())
}

pub(crate) fn validate_library_view_preferences(value: &serde_json::Value) -> Result<(), String> {
    let object = value.as_object().ok_or("Library view preferences must be an object.")?;
    if object.len() != 3 || object.get("version").and_then(serde_json::Value::as_u64) != Some(1)
        || !object.get("showTags").is_some_and(serde_json::Value::is_boolean)
        || !object.get("showFavorites").is_some_and(serde_json::Value::is_boolean) {
        return Err("Library view preferences are invalid.".into());
    }
    Ok(())
}

pub(crate) fn validate_space_folder_preferences(value: &serde_json::Value) -> Result<(), String> {
    let object = value.as_object().ok_or("Space folder preferences must be an object.")?;
    if object.len() != 3 || object.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("Space folder preferences have an unsupported format.".into());
    }
    let folders = object.get("folders").and_then(serde_json::Value::as_array).ok_or("Space folders must be an array.")?;
    let spaces = object.get("spaces").and_then(serde_json::Value::as_array).ok_or("Space placements must be an array.")?;
    let mut folder_ids = std::collections::HashSet::new();
    for folder in folders {
        let item = folder.as_object().ok_or("Space folder is invalid.")?;
        let id = item.get("id").and_then(serde_json::Value::as_str).ok_or("Space folder ID is invalid.")?;
        uuid::Uuid::parse_str(id).map_err(|_| "Space folder ID must be a UUID.".to_string())?;
        let name_valid = item.get("name").and_then(serde_json::Value::as_str).is_some_and(|name| !name.trim().is_empty() && name.len() <= 120);
        if !folder_ids.insert(id) || item.len() != 4 || !name_valid
            || item.get("order").and_then(serde_json::Value::as_u64).is_none()
            || !item.get("expanded").is_some_and(serde_json::Value::is_boolean) {
            return Err("Space folder record is invalid or duplicated.".into());
        }
    }
    let mut space_ids = std::collections::HashSet::new();
    for placement in spaces {
        let item = placement.as_object().ok_or("Space placement is invalid.")?;
        let id = item.get("id").and_then(serde_json::Value::as_str).ok_or("Space placement ID is invalid.")?;
        uuid::Uuid::parse_str(id).map_err(|_| "Space placement ID must be a UUID.".to_string())?;
        if !space_ids.insert(id) || item.len() != 3 || item.get("order").and_then(serde_json::Value::as_u64).is_none() {
            return Err("Space placement is invalid or duplicated.".into());
        }
        if let Some(folder_id) = item.get("folderId").filter(|value| !value.is_null()).and_then(serde_json::Value::as_str) {
            if !folder_ids.contains(folder_id) { return Err("Space placement references a missing folder.".into()); }
        } else if item.get("folderId").is_some_and(|value| !value.is_null()) {
            return Err("Space folder reference is invalid.".into());
        }
    }
    Ok(())
}

pub(crate) fn validate_notification_preferences(value: &serde_json::Value) -> Result<(), String> {
    let object = value.as_object().ok_or("Notification preferences must be an object.")?;
    if object.get("version").and_then(serde_json::Value::as_u64) != Some(1)
        || !object.get("enabled").is_some_and(serde_json::Value::is_boolean)
        || !object.get("sound").is_some_and(serde_json::Value::is_boolean) {
        return Err("Notification preferences are invalid.".into());
    }
    for key in ["taskDefaultSeconds", "eventDefaultSeconds"] {
        let valid = object.get(key).is_some_and(|value| value.is_null() || value.as_i64().is_some_and(|seconds| (-31_536_000..=31_536_000).contains(&seconds)));
        if !valid { return Err("Default reminder time is invalid.".into()); }
    }
    Ok(())
}

/// Remove only recognized, UUID-scoped preferences whose owning Space was
/// deleted before transactional preference cleanup was added. Invalid key
/// suffixes and all unrelated preference namespaces are retained for review.
fn cleanup_orphaned_space_preferences(transaction: &Transaction<'_>) -> Result<usize, String> {
    let mut statement = transaction
        .prepare(
            "SELECT key FROM app_preferences
             WHERE key LIKE 'view.tasks.space.%'
                OR key LIKE 'view.calendar.space.%'
                OR key LIKE 'dashboard.space.%'",
        )
        .map_err(database_error)?;
    let keys = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(database_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database_error)?;
    drop(statement);

    let mut removed = 0;
    for key in keys {
        let suffix = key
            .strip_prefix("view.tasks.space.")
            .or_else(|| key.strip_prefix("view.calendar.space."))
            .or_else(|| key.strip_prefix("dashboard.space."));
        let Some(space_id) = suffix.filter(|id| Uuid::parse_str(id).is_ok()) else {
            continue;
        };
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM spaces WHERE id = ?1)",
                params![space_id],
                |row| row.get(0),
            )
            .map_err(database_error)?;
        if !exists {
            removed += transaction
                .execute("DELETE FROM app_preferences WHERE key = ?1", params![key])
                .map_err(database_error)?;
        }
    }
    Ok(removed)
}

pub(crate) fn validate_css_snippet_preferences(value: &serde_json::Value) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or("CSS snippet preferences must be an object.")?;
    if object.len() != 2 || !object.contains_key("version") || !object.contains_key("items") {
        return Err("CSS snippet preferences contain unsupported fields.".into());
    }
    if object.len() != 2 || !object.contains_key("version") || !object.contains_key("items") {
        return Err("CSS snippet preferences contain unsupported fields.".into());
    }
    if object.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("Unsupported CSS snippet preference version.".into());
    }
    let items = object
        .get("items")
        .and_then(serde_json::Value::as_array)
        .ok_or("CSS snippet preferences must contain an items array.")?;
    if items.len() > 512 {
        return Err("Too many CSS snippet preferences.".into());
    }
    let mut ids = HashSet::new();
    let mut orders = HashSet::new();
    for item in items {
        let item = item
            .as_object()
            .ok_or("CSS snippet preference entries must be objects.")?;
        let allowed_fields = item.len() == 3 || (item.len() == 4 && item.contains_key("values"));
        if !allowed_fields
            || !item.contains_key("id")
            || !item.contains_key("enabled")
            || !item.contains_key("order")
        {
            return Err("CSS snippet preference entry contains unsupported fields.".into());
        }
        let id = item
            .get("id")
            .and_then(serde_json::Value::as_str)
            .ok_or("CSS snippet preference ID is missing.")?;
        crate::themes::validate_snippet_id(id)?;
        if let Some(values) = item.get("values") {
            let values_obj = values
                .as_object()
                .ok_or("CSS snippet values must be an object.")?;
            if values_obj.len() > 128 {
                return Err("CSS snippet contains too many parameter values.".into());
            }
            for (key, val) in values_obj {
                if !crate::snippet_config::is_valid_identifier(key) {
                    return Err("CSS snippet parameter key is invalid.".into());
                }
                match val {
                    serde_json::Value::Bool(_) => {}
                    serde_json::Value::Number(num) => {
                        if num.as_f64().is_none_or(|n| !n.is_finite()) {
                            return Err("CSS snippet numeric parameter value must be finite.".into());
                        }
                    }
                    serde_json::Value::String(text) => {
                        if text.chars().count() > 200 {
                            return Err("CSS snippet text parameter value is too long.".into());
                        }
                        crate::snippet_config::validate_safe_css_scalar(text)?;
                    }
                    _ => return Err("CSS snippet parameter value has an unsupported type.".into()),
                }
            }
        }
        if item
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .is_none()
        {
            return Err("CSS snippet preference enabled state is invalid.".into());
        }
        let order = item
            .get("order")
            .and_then(serde_json::Value::as_u64)
            .ok_or("CSS snippet preference order is invalid.")?;
        if !ids.insert(id) || !orders.insert(order) {
            return Err("CSS snippet preferences contain duplicate IDs or order values.".into());
        }
    }
    Ok(())
}

pub(crate) fn validate_activity_tracking_preferences(
    value: &serde_json::Value,
) -> Result<(), String> {
    let object = value
        .as_object()
        .ok_or("Activity tracking preferences must be an object.")?;
    let legacy = object.len() == 2;
    let current = object.len() == 4
        && object
            .get("idleDetectionEnabled")
            .is_some_and(serde_json::Value::is_boolean)
        && object
            .get("idleThresholdMinutes")
            .and_then(serde_json::Value::as_u64)
            .is_some_and(|value| [1, 3, 5, 10, 15, 30].contains(&value));
    if (!legacy && !current)
        || object.get("version").and_then(serde_json::Value::as_u64) != Some(1)
        || !object
            .get("trackingEnabled")
            .is_some_and(serde_json::Value::is_boolean)
    {
        return Err("Activity tracking preferences are invalid.".into());
    }
    Ok(())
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

fn workspace_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: row.get(0)?,
        space_id: row.get(1)?,
        name: row.get(2)?,
        version: row.get(3)?,
        state_json: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        last_opened_at: row.get(7)?,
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

fn validated_workspace_name(value: String) -> Result<String, String> {
    let name = value.trim();
    if name.is_empty() {
        return Err("A workspace needs a name.".into());
    }
    if name.chars().count() > 120 {
        return Err("Workspace names must be 120 characters or fewer.".into());
    }
    Ok(name.to_owned())
}

fn validate_workspace_state(input: &SaveWorkspaceInput) -> Result<(), String> {
    if input.version < 1 {
        return Err("Workspace layout version must be positive.".into());
    }
    serde_json::from_str::<serde_json::Value>(&input.state_json)
        .map_err(|_| "Workspace layout state must be valid JSON.".to_string())?;
    Ok(())
}

fn validated_note_title(value: String) -> Result<String, String> {
    let title = value.trim();
    if title.is_empty() {
        return Err("A note title is required.".into());
    }
    if title.chars().count() > 120 {
        return Err("Note titles must be 120 characters or fewer.".into());
    }
    Ok(title.to_owned())
}
fn note_relative_path(path: &str) -> &str {
    path.strip_prefix("notes/").unwrap_or(path)
}

pub(crate) fn pdf_annotation_color(value: &str) -> bool { matches!(value, "yellow" | "green" | "blue" | "pink") }

pub(crate) fn portable_pdf_annotations(db: &Connection, document_id: &str) -> Result<Vec<serde_json::Value>, String> {
    let mut statement = db.prepare("SELECT json_object('id',id,'documentId',document_id,'pageNumber',page_number,'kind',kind,'color',color,'selectedText',selected_text,'comment',comment,'rects',json(rects_json),'createdAt',created_at,'updatedAt',updated_at) FROM pdf_annotations WHERE document_id=?1 ORDER BY page_number,created_at,id").map_err(database_error)?;
    statement.query_map(params![document_id], |row| row.get::<_, String>(0)).map_err(database_error)?
        .map(|row| serde_json::from_str(&row.map_err(database_error)?).map_err(|e| e.to_string())).collect()
}

pub(crate) fn validate_pdf_annotation(item: &PdfAnnotation) -> Result<(), String> {
    if Uuid::parse_str(&item.id).is_err() || Uuid::parse_str(&item.document_id).is_err()
        || item.page_number < 1 || item.page_number > 100_000
        || !matches!(item.kind.as_str(), "highlight" | "underline")
        || !pdf_annotation_color(&item.color)
        || item.selected_text.trim().is_empty() || item.selected_text.len() > 20_000
        || item.comment.len() > 20_000 || item.rects.is_empty() || item.rects.len() > 200
        || item.rects.iter().any(|r| r.iter().any(|v| !v.is_finite()) || r[0] < 0.0 || r[1] < 0.0 || r[2] <= 0.0 || r[3] <= 0.0 || r[0] + r[2] > 1.001 || r[1] + r[3] > 1.001)
    { return Err("Invalid PDF annotation.".into()); }
    Ok(())
}

pub(crate) fn parse_portable_pdf_annotations(value: Option<&serde_json::Value>, document_id: &str) -> Result<Vec<PdfAnnotation>, String> {
    let Some(value) = value else { return Ok(Vec::new()); };
    let items = value.as_array().ok_or("Invalid PDF annotations.")?;
    if items.len() > 100_000 { return Err("Too many PDF annotations.".into()); }
    let mut ids = HashSet::new();
    items.iter().map(|value| {
        let annotation: PdfAnnotation = serde_json::from_value(value.clone()).map_err(|_| "Invalid PDF annotation record.")?;
        validate_pdf_annotation(&annotation)?;
        if annotation.document_id != document_id || !ids.insert(annotation.id.clone()) { return Err("PDF annotation document or ID mismatch.".into()); }
        Ok(annotation)
    }).collect()
}

pub(crate) fn insert_portable_pdf_annotations(tx: &Transaction<'_>, items: &[PdfAnnotation], document_id: &str, remap_ids: bool) -> Result<(), String> {
    for item in items {
        let id = if remap_ids { Uuid::new_v4().to_string() } else { item.id.clone() };
        tx.execute("INSERT INTO pdf_annotations(id,document_id,page_number,kind,color,selected_text,comment,rects_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", params![id,document_id,item.page_number,item.kind,item.color,item.selected_text,item.comment,serde_json::to_string(&item.rects).map_err(|e| e.to_string())?,item.created_at,item.updated_at]).map_err(database_error)?;
    }
    Ok(())
}

fn validated_document_title(value: String) -> Result<String, String> {
    let title = value.trim();
    if title.is_empty() {
        return Err("A document name is required.".into());
    }
    if title.chars().count() > 120 {
        return Err("Document names must be 120 characters or fewer.".into());
    }
    Ok(title.to_owned())
}

fn managed_document_for_space(document: StoredDocument, space_id: &str) -> ManagedDocument {
    ManagedDocument {
        id: document.id,
        space_id: space_id.to_owned(),
        title: document.title,
        original_filename: document.metadata.original_filename,
        available: true,
        reference_root: None,
        replacement: false,
        file_type: document.metadata.file_type,
        size: document.metadata.size,
        content_hash: Some(document.content_hash),
        created_at: document.created_at,
        updated_at: document.updated_at,
    }
}

fn validated_document_source(source: &Path) -> Result<(String, String), String> {
    let metadata = fs::metadata(source)
        .map_err(|error| format!("Unable to read '{}': {error}", source.display()))?;
    if !metadata.is_file() {
        return Err(format!("'{}' is not a file.", source.display()));
    }
    let filename = source
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| format!("'{}' has an unsupported filename.", source.display()))?
        .to_owned();
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| format!("'{}' is not a supported document file.", source.display()))?;
    if !SUPPORTED_DOCUMENT_EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!(
            "'{}' is not a supported document file.",
            source.display()
        ));
    }
    Ok((filename, extension))
}

fn copy_to_staging_and_hash(source: &Path, destination: &Path) -> Result<(String, u64), String> {
    let result = (|| {
        let mut input = fs::File::open(source)
            .map_err(|error| format!("Unable to read '{}': {error}", source.display()))?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .map_err(|error| format!("Unable to stage '{}': {error}", source.display()))?;
        let mut hash = Sha256::new();
        let mut size = 0_u64;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let count = input
                .read(&mut buffer)
                .map_err(|error| format!("Unable to read '{}': {error}", source.display()))?;
            if count == 0 {
                break;
            }
            output
                .write_all(&buffer[..count])
                .map_err(|error| format!("Unable to stage '{}': {error}", source.display()))?;
            hash.update(&buffer[..count]);
            size += count as u64;
        }
        output
            .sync_all()
            .map_err(|error| format!("Unable to stage '{}': {error}", source.display()))?;
        Ok((format!("{:x}", hash.finalize()), size))
    })();
    if result.is_err() {
        let _ = fs::remove_file(destination);
    }
    result
}

fn cleanup_staged_documents(staged_documents: &[StagedDocument]) {
    for staged in staged_documents {
        let _ = fs::remove_file(&staged.temporary_path);
    }
}

fn next_available_note_title(title: &str, existing_titles: &[String]) -> String {
    if !existing_titles
        .iter()
        .any(|existing| existing.eq_ignore_ascii_case(title))
    {
        return title.to_owned();
    }
    let mut suffix = 2;
    loop {
        let suffix_text = format!(" {suffix}");
        let available_title = if title.chars().count() + suffix_text.chars().count() <= 120 {
            format!("{title}{suffix_text}")
        } else {
            let prefix_length = 120 - suffix_text.chars().count();
            format!(
                "{}{}",
                title.chars().take(prefix_length).collect::<String>(),
                suffix_text
            )
        };
        if !existing_titles
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&available_title))
        {
            return available_title;
        }
        suffix += 1;
    }
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub(crate) fn database_error(error: rusqlite::Error) -> String {
    format!("Local database error: {error}")
}

fn space_write_error(error: rusqlite::Error) -> String {
    if matches!(error, rusqlite::Error::SqliteFailure(_, Some(ref message)) if message.contains("UNIQUE constraint failed"))
    {
        "A Space with that name already exists.".into()
    } else {
        database_error(error)
    }
}

fn workspace_write_error(error: rusqlite::Error) -> String {
    if matches!(error, rusqlite::Error::SqliteFailure(_, Some(ref message)) if message.contains("UNIQUE constraint failed"))
    {
        "A workspace with that name already exists in this Space.".into()
    } else {
        database_error(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_space_folder_membership_and_stable_ids() {
        let folder = Uuid::new_v4().to_string();
        let space = Uuid::new_v4().to_string();
        let valid = serde_json::json!({"version":1,"folders":[{"id":folder,"name":"Research","order":0,"expanded":false}],"spaces":[{"id":space,"folderId":folder,"order":0}]});
        assert!(validate_space_folder_preferences(&valid).is_ok());
        let missing_folder = serde_json::json!({"version":1,"folders":[],"spaces":[{"id":space,"folderId":folder,"order":0}]});
        assert!(validate_space_folder_preferences(&missing_folder).is_err());
        let duplicate = serde_json::json!({"version":1,"folders":[{"id":folder,"name":"One","order":0,"expanded":true},{"id":folder,"name":"Two","order":1,"expanded":true}],"spaces":[]});
        assert!(validate_space_folder_preferences(&duplicate).is_err());
    }

    #[test]
    fn pdf_annotations_persist_edit_delete_and_survive_document_rename() {
        let repository = repository();
        let space = repository.create_space("Annotated PDF".into()).unwrap();
        let document_id = Uuid::new_v4().to_string();
        let connection = repository.connection().unwrap();
        connection.execute("INSERT INTO documents(id,kind,title,metadata_json,storage_mode,created_at,updated_at) VALUES(?1,'document','Paper',?2,'managed',1,1)", params![document_id, serde_json::json!({"originalFilename":"paper.pdf","fileType":"pdf","size":3}).to_string()]).unwrap();
        connection.execute("INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1)", params![space.id,document_id]).unwrap();
        drop(connection);
        let created = repository.create_pdf_annotation(CreatePdfAnnotationInput { document_id: document_id.clone(), page_number: 7, kind: "highlight".into(), color: "yellow".into(), selected_text: "A selected passage".into(), comment: "First comment".into(), rects: vec![[0.1, 0.2, 0.4, 0.03]] }).unwrap();
        assert_eq!(repository.list_pdf_annotations(document_id.clone()).unwrap()[0].page_number, 7);
        let updated = repository.update_pdf_annotation(created.id.clone(), "blue".into(), "Revised".into()).unwrap();
        assert_eq!(updated.color, "blue");
        repository.rename_document(document_id.clone(), "Renamed paper".into()).unwrap();
        assert_eq!(repository.list_pdf_annotations(document_id.clone()).unwrap()[0].comment, "Revised");
        let reopened = Repository::for_path(repository.database_path.clone()).unwrap();
        assert_eq!(reopened.list_pdf_annotations(document_id.clone()).unwrap()[0].rects, vec![[0.1, 0.2, 0.4, 0.03]]);
        assert!(reopened.create_pdf_annotation(CreatePdfAnnotationInput { document_id: document_id.clone(), page_number: 1, kind: "highlight".into(), color: "yellow".into(), selected_text: "bad".into(), comment: "".into(), rects: vec![[0.9, 0.9, 0.2, 0.2]] }).is_err());
        reopened.delete_pdf_annotation(created.id).unwrap();
        assert!(reopened.list_pdf_annotations(document_id).unwrap().is_empty());
    }

    #[test]
    fn study_sessions_persist_filter_complete_and_delete_locally() {
        let repository = repository();
        let space = repository
            .create_space("Study sessions".into())
            .expect("space");
        let workspace = repository
            .create_workspace(space.id.clone(), "Reading".into())
            .expect("workspace");
        let start = now() - 90;
        let session = repository
            .create_study_session(CreateStudySessionInput {
                space_id: Some(space.id.clone()),
                workspace_id: Some(workspace.id.clone()),
                started_at: start,
                ended_at: None,
                active_duration: 45,
                paused_duration: 10,
                source: StudySessionSource::Manual,
            })
            .expect("create session");
        assert_eq!(
            repository
                .get_study_session(session.id.clone())
                .expect("get")
                .expect("present")
                .source,
            StudySessionSource::Manual
        );
        assert_eq!(
            repository
                .get_study_session(session.id.clone())
                .expect("get")
                .expect("present")
                .workspace_id
                .as_deref(),
            Some(workspace.id.as_str())
        );
        assert_eq!(
            repository
                .list_study_sessions(Some(start + 5), Some(now() + 1), Some(space.id.clone()))
                .expect("range")
                .len(),
            1
        );
        assert_eq!(
            repository
                .list_recent_study_sessions(20, Some(space.id.clone()))
                .expect("recent sessions")[0]
                .id,
            session.id
        );
        let completed = repository
            .complete_study_session(session.id.clone(), Some(now()))
            .expect("complete");
        assert!(completed.ended_at.is_some());
        repository
            .delete_study_session(session.id.clone())
            .expect("delete");
        assert!(
            repository
                .get_study_session(session.id)
                .expect("get deleted")
                .is_none()
        );
        let prefs = ActivityTrackingPreferences {
            version: 1,
            tracking_enabled: true,
            idle_detection_enabled: true,
            idle_threshold_minutes: 5,
        };
        repository
            .save_activity_tracking_preferences(prefs.clone())
            .expect("save preference");
        assert_eq!(
            repository
                .activity_tracking_preferences()
                .expect("load preference")
                .tracking_enabled,
            prefs.tracking_enabled
        );
        repository
            .delete_all_study_sessions()
            .expect("clear activity history");
        assert!(
            repository
                .list_study_sessions(None, None, None)
                .expect("empty history")
                .is_empty()
        );
    }

    #[test]
    fn study_goals_crud_and_space_deletion_are_safe() {
        let repository = repository();
        let space = repository.create_space("Goal Space".into()).expect("space");
        let mut daily = repository
            .create_study_goal(SaveStudyGoalInput {
                name: "Daily reading".into(),
                space_id: None,
                period: StudyGoalPeriod::Daily,
                target_duration: 3_600,
            })
            .expect("global goal");
        let weekly = repository
            .create_study_goal(SaveStudyGoalInput {
                name: "Weekly practice".into(),
                space_id: Some(space.id.clone()),
                period: StudyGoalPeriod::Weekly,
                target_duration: 7_200,
            })
            .expect("Space goal");
        assert_eq!(repository.list_study_goals().expect("goals").len(), 2);
        daily = repository
            .set_study_goal_enabled(daily.id, false)
            .expect("disable");
        assert!(!daily.enabled);
        daily = repository
            .update_study_goal(
                daily.id,
                SaveStudyGoalInput {
                    name: "Focused reading".into(),
                    space_id: None,
                    period: StudyGoalPeriod::Daily,
                    target_duration: 5_400,
                },
            )
            .expect("edit");
        assert_eq!(daily.name, "Focused reading");
        assert_eq!(daily.target_duration, 5_400);
        assert!(
            repository
                .set_study_goal_enabled("missing".into(), true)
                .is_err()
        );

        let session = repository
            .create_study_session(CreateStudySessionInput {
                space_id: Some(space.id.clone()),
                workspace_id: None,
                started_at: now() - 50,
                ended_at: Some(now() - 10),
                active_duration: 30,
                paused_duration: 10,
                source: StudySessionSource::Manual,
            })
            .expect("session");
        repository
            .delete_space(space.id.clone())
            .expect("delete Space");
        let goals = repository.list_study_goals().expect("remaining goals");
        assert_eq!(goals.len(), 1);
        assert_eq!(goals[0].id, daily.id);
        assert!(
            repository
                .get_study_session(session.id)
                .expect("historical session")
                .is_some()
        );
        repository.delete_study_goal(daily.id).expect("delete goal");
        assert!(
            repository
                .list_study_goals()
                .expect("empty goals")
                .is_empty()
        );
        assert_eq!(weekly.space_id.as_deref(), Some(space.id.as_str()));
    }

    #[test]
    fn study_goal_validation_checks_name_and_period_target() {
        assert!(
            validate_study_goal_input(&SaveStudyGoalInput {
                name: "  ".into(),
                space_id: None,
                period: StudyGoalPeriod::Daily,
                target_duration: 1
            })
            .is_err()
        );
        assert!(
            validate_study_goal_input(&SaveStudyGoalInput {
                name: "Daily".into(),
                space_id: None,
                period: StudyGoalPeriod::Daily,
                target_duration: 86_401
            })
            .is_err()
        );
        assert!(
            validate_study_goal_input(&SaveStudyGoalInput {
                name: "Weekly".into(),
                space_id: None,
                period: StudyGoalPeriod::Weekly,
                target_duration: 604_800
            })
            .is_ok()
        );
    }

    #[test]
    fn study_session_validation_rejects_bad_durations_ranges_and_overlaps() {
        let repository = repository();
        let start = now() - 100;
        let open = repository
            .create_study_session(CreateStudySessionInput {
                space_id: None,
                workspace_id: None,
                started_at: start,
                ended_at: None,
                active_duration: 20,
                paused_duration: 5,
                source: StudySessionSource::Automatic,
            })
            .expect("open session");
        assert!(
            repository
                .create_study_session(CreateStudySessionInput {
                    space_id: None,
                    workspace_id: None,
                    started_at: now() - 20,
                    ended_at: None,
                    active_duration: 0,
                    paused_duration: 0,
                    source: StudySessionSource::Manual,
                })
                .is_err()
        );
        assert!(
            repository
                .update_study_session(
                    open.id.clone(),
                    UpdateStudySessionInput {
                        space_id: None,
                        workspace_id: None,
                        started_at: start,
                        ended_at: Some(start + 10),
                        active_duration: -1,
                        paused_duration: 0,
                        source: StudySessionSource::Manual,
                    }
                )
                .is_err()
        );
        assert!(
            repository
                .list_study_sessions(Some(now()), Some(start), None)
                .is_err()
        );
        assert!(
            repository
                .complete_study_session(open.id, Some(start))
                .is_err()
        );
    }

    #[test]
    fn interrupted_automatic_sessions_recover_at_last_persisted_activity() {
        let repository = repository();
        let timestamp = now();
        let connection = repository.connection().expect("connection");
        connection.execute("INSERT INTO study_sessions (id, started_at, active_duration, paused_duration, source, created_at, updated_at) VALUES ('interrupted-auto', ?1, 25, 4, 'automatic', ?2, ?3), ('open-manual', ?1, 0, 0, 'manual', ?2, ?2)", params![timestamp - 100, timestamp - 100, timestamp - 3]).expect("sessions");
        assert_eq!(
            repository
                .recover_interrupted_study_sessions()
                .expect("recover"),
            1
        );
        let automatic = repository
            .get_study_session("interrupted-auto".into())
            .expect("automatic")
            .expect("present");
        assert_eq!(automatic.ended_at, Some(timestamp - 3));
        assert_eq!(automatic.active_duration, 25);
        assert!(
            repository
                .get_study_session("open-manual".into())
                .expect("manual")
                .expect("present")
                .ended_at
                .is_none()
        );
    }

    #[test]
    fn activity_idle_preferences_validate_supported_thresholds() {
        assert!(validate_activity_tracking_preferences(&serde_json::json!({"version":1,"trackingEnabled":true,"idleDetectionEnabled":true,"idleThresholdMinutes":30})).is_ok());
        assert!(validate_activity_tracking_preferences(&serde_json::json!({"version":1,"trackingEnabled":true,"idleDetectionEnabled":true,"idleThresholdMinutes":2})).is_err());
        assert!(
            validate_activity_tracking_preferences(
                &serde_json::json!({"version":1,"trackingEnabled":false})
            )
            .is_ok()
        );
    }

    #[test]
    fn v4_migration_preserves_existing_session_and_preferences() {
        let path =
            std::env::temp_dir().join(format!("vellum-v4-session-test-{}.sqlite3", Uuid::new_v4()));
        let connection = Connection::open(&path).expect("legacy connection");
        connection
            .execute_batch("PRAGMA foreign_keys = ON;")
            .expect("foreign keys");
        let transaction = connection
            .unchecked_transaction()
            .expect("legacy transaction");
        apply_v1(&transaction).expect("v1");
        apply_v2(&transaction).expect("v2");
        apply_v3(&transaction).expect("v3");
        apply_v4(&transaction).expect("v4");
        transaction.execute_batch("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL); INSERT INTO schema_migrations VALUES (1, 1), (2, 2), (3, 3), (4, 4);").expect("migration records");
        transaction.execute("INSERT INTO spaces (id, name, archived, metadata_json, created_at, updated_at) VALUES ('legacy-space', 'Legacy', 0, '{}', 100, 100)", []).expect("space");
        transaction.execute("INSERT INTO study_sessions (id, space_id, started_at, ended_at, source, metadata_json, created_at, updated_at) VALUES ('legacy-session', 'legacy-space', 1000, 1100, 'manual', '{\"kept\":true}', 900, 1100)", []).expect("legacy session");
        transaction.execute("INSERT INTO app_preferences (key, value, updated_at) VALUES ('activity-tracking.global', '{\"version\":1,\"trackingEnabled\":false}', 100)", []).expect("preference");
        transaction.commit().expect("commit legacy db");
        let repository = Repository::for_path(path.clone()).expect("migrate v5");
        let migrated = repository
            .get_study_session("legacy-session".into())
            .expect("load")
            .expect("preserved");
        assert_eq!(migrated.space_id.as_deref(), Some("legacy-space"));
        assert_eq!(migrated.active_duration, 100);
        assert_eq!(migrated.source, StudySessionSource::Manual);
        let migrated_preferences = repository
            .activity_tracking_preferences()
            .expect("preference");
        assert!(!migrated_preferences.tracking_enabled);
        assert!(migrated_preferences.idle_detection_enabled);
        assert_eq!(migrated_preferences.idle_threshold_minutes, 5);
        let connection = repository.connection().expect("connection");
        let (metadata, legacy_source): (String, String) = connection.query_row("SELECT metadata_json, legacy_source FROM study_sessions WHERE id = 'legacy-session'", [], |row| Ok((row.get(0)?, row.get(1)?))).expect("legacy values retained");
        assert_eq!(metadata, "{\"kept\":true}");
        assert_eq!(legacy_source, "manual");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn appearance_preferences_use_the_global_preferences_key() {
        assert!(validate_view_preference_key("appearance.global").is_ok());
        assert!(validate_view_preference_key("appearance.css-snippets").is_ok());
        assert!(validate_view_preference_key("appearance.space.private").is_err());
    }

    #[test]
    fn shortcut_preferences_validate_and_round_trip_portable_overrides() {
        let path = std::env::temp_dir().join(format!("vellum-shortcut-prefs-{}.sqlite3", Uuid::new_v4()));
        let value = serde_json::json!({"version":1,"overrides":{"search.open":{"key":"j","primary":true,"shift":true},"navigation.tasks":null}});
        {
            let repository = Repository::for_path(path.clone()).expect("repository");
            repository.save_view_preferences("shortcuts.global".into(), value.to_string()).expect("save");
        }
        let repository = Repository::for_path(path.clone()).expect("reopen repository");
        let loaded = repository.view_preferences("shortcuts.global".into()).expect("load").expect("stored");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&loaded).unwrap(), value);
        assert!(validate_shortcut_preferences(&serde_json::json!({"version":2,"overrides":{}})).is_err());
        assert!(validate_shortcut_preferences(&serde_json::json!({"version":1,"overrides":{"unknown.command":null}})).is_err());
        drop(repository);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn css_snippet_preferences_validate_and_round_trip_enabled_order() {
        let value = serde_json::json!({"version":1,"items":[
            {"id":"first.css","enabled":true,"order":0},
            {"id":"second.css","enabled":false,"order":1}
        ]});
        assert!(validate_css_snippet_preferences(&value).is_ok());
        assert!(
            validate_css_snippet_preferences(&serde_json::json!({"version":2,"items":[]})).is_err()
        );
        assert!(validate_css_snippet_preferences(&serde_json::json!({"version":1,"items":[{"id":"../bad.css","enabled":true,"order":0}]})).is_err());
        assert!(
            validate_css_snippet_preferences(&serde_json::json!({"version":1,"items":[
                {"id":"same.css","enabled":true,"order":0},
                {"id":"same.css","enabled":false,"order":1}
            ]}))
            .is_err()
        );

        let repository = repository();
        let serialized = value.to_string();
        repository
            .save_view_preferences("appearance.css-snippets".into(), serialized.clone())
            .expect("save snippet preferences");
        assert_eq!(
            repository
                .view_preferences("appearance.css-snippets".into())
                .expect("load snippet preferences")
                .as_deref(),
            Some(serialized.as_str())
        );
    }

    #[test]
    fn delete_space_is_transactional_and_preserves_shared_files_and_history() {
        let root = std::env::temp_dir().join(format!("vellum-delete-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("documents")).unwrap();
        fs::create_dir_all(root.join("notes")).unwrap();
        let repository = Repository::for_path(root.join("vellum.sqlite3")).unwrap();
        let space = repository.create_space("Delete me".into()).unwrap();
        let other = repository.create_space("Keep me".into()).unwrap();
        repository.set_active_space(space.id.clone()).unwrap();
        let workspace = repository
            .create_workspace(space.id.clone(), "Workspace".into())
            .unwrap();
        let document = Uuid::new_v4().to_string();
        let external = root.join("external.pdf");
        fs::write(&external, b"external").unwrap();
        fs::write(root.join("documents/shared.pdf"), b"shared").unwrap();
        let conn = repository.connection().unwrap();
        conn.execute("INSERT INTO documents(id,kind,title,relative_path,metadata_json,created_at,updated_at,storage_mode) VALUES(?1,'document','Shared','shared.pdf','{}',1,1,'managed')", params![document]).unwrap();
        conn.execute("INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,?2,1),(?3,?2,1)", params![space.id,document,other.id]).unwrap();
        conn.execute("INSERT INTO documents(id,kind,title,external_path,metadata_json,created_at,updated_at,storage_mode) VALUES('external','document','External',?1,'{}',1,1,'referenced')", params![external.to_string_lossy()]).unwrap();
        conn.execute(
            "INSERT INTO space_documents(space_id,document_id,created_at) VALUES(?1,'external',1)",
            params![space.id],
        )
        .unwrap();
        conn.execute("INSERT INTO tasks(id,space_id,title,created_at,updated_at) VALUES('task',?1,'Task',1,1)", params![space.id]).unwrap();
        conn.execute("INSERT INTO calendar_events(id,space_id,title,start_at,end_at,created_at,updated_at) VALUES('event',?1,'Event',1,2,1,1)", params![space.id]).unwrap();
        conn.execute("INSERT INTO study_goals(id,name,space_id,period,target_duration,enabled,created_at,updated_at) VALUES('goal','Goal',?1,'daily',60,1,1,1)", params![space.id]).unwrap();
        conn.execute("INSERT INTO study_sessions(id,space_id,space_name_snapshot,workspace_id,started_at,ended_at,source,created_at,updated_at) VALUES('session',?1,'Delete me',?2,1,2,'manual',1,1)", params![space.id,workspace.id]).unwrap();
        conn.execute("INSERT INTO study_session_segments(id,session_id,started_at,ended_at,last_checkpoint_at) VALUES('segment','session',1,2,2)", []).unwrap();
        conn.execute(
            "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,'{}',1)",
            params![format!("dashboard.space.{}", space.id)],
        )
        .unwrap();
        for key in [
            "view.tasks.global".to_owned(),
            "view.calendar.global".to_owned(),
            format!("view.tasks.space.{}", space.id),
            format!("view.calendar.space.{}", space.id),
            format!("view.tasks.space.{}", other.id),
            format!("view.calendar.space.{}", other.id),
            format!("dashboard.space.{}", other.id),
            "custom.user.preference".to_owned(),
        ] {
            conn.execute(
                "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,?1,1)",
                params![key],
            )
            .unwrap();
        }
        conn.execute("INSERT INTO import_commits(import_id,archive_sha256,space_id,committed_at) VALUES('import','digest',?1,1)", params![space.id]).unwrap();
        conn.execute_batch("CREATE TRIGGER reject_space_delete BEFORE DELETE ON spaces BEGIN SELECT RAISE(ABORT, 'blocked'); END;").unwrap();
        assert!(repository.delete_space(space.id.clone()).is_err());
        assert_eq!(
            repository.active_space_id().unwrap(),
            Some(space.id.clone())
        );
        for key in [
            format!("view.tasks.space.{}", space.id),
            format!("view.calendar.space.{}", space.id),
            format!("dashboard.space.{}", space.id),
        ] {
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM app_preferences WHERE key=?1",
                    params![key],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                1,
                "failed deletion transaction preserves {key}"
            );
        }
        assert!(repository.find_space(&space.id).unwrap().is_some());
        conn.execute_batch("DROP TRIGGER reject_space_delete")
            .unwrap();
        repository.delete_space(space.id.clone()).unwrap();
        assert!(repository.find_space(&space.id).unwrap().is_none());
        assert_eq!(repository.active_space_id().unwrap(), None);
        for key in [
            format!("view.tasks.space.{}", space.id),
            format!("view.calendar.space.{}", space.id),
            format!("dashboard.space.{}", space.id),
        ] {
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM app_preferences WHERE key=?1",
                    params![key],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0,
                "deleted Space preference {key}"
            );
        }
        for key in [
            "view.tasks.global",
            "view.calendar.global",
            "custom.user.preference",
        ] {
            assert_eq!(
                conn.query_row(
                    "SELECT value FROM app_preferences WHERE key=?1",
                    params![key],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
                key
            );
        }
        for key in [
            format!("view.tasks.space.{}", other.id),
            format!("view.calendar.space.{}", other.id),
            format!("dashboard.space.{}", other.id),
        ] {
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM app_preferences WHERE key=?1",
                    params![key],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                1,
                "other Space preference {key}"
            );
        }
        for table in [
            "tasks",
            "calendar_events",
            "study_goals",
            "workspaces",
            "space_documents",
            "import_commits",
        ] {
            let count: i64 = conn
                .query_row(
                    &format!("SELECT count(*) FROM {table} WHERE space_id=?1"),
                    params![space.id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(count, 0, "{table}");
        }
        let remaining: i64 = conn
            .query_row(
                "SELECT count(*) FROM space_documents WHERE space_id=?1 AND document_id=?2",
                params![other.id, document],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 1);
        let history: (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT space_name_snapshot,workspace_id FROM study_sessions WHERE id='session'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(history, (Some("Delete me".into()), None));
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM study_session_segments WHERE session_id='session'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            fs::read(root.join("documents/shared.pdf")).unwrap(),
            b"shared"
        );
        assert_eq!(fs::read(external).unwrap(), b"external");
        drop(conn);
        drop(repository);
        let reopened = Repository::for_path(root.join("vellum.sqlite3")).unwrap();
        assert_eq!(reopened.list_spaces(false).unwrap().len(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn migration_removes_only_orphaned_recognized_space_preferences_idempotently() {
        let root = std::env::temp_dir().join(format!("vellum-pref-cleanup-{}", Uuid::new_v4()));
        let database = root.join("vellum.sqlite3");
        fs::create_dir_all(&root).unwrap();
        let repository = Repository::for_path(database.clone()).expect("initialize");
        let live = repository.create_space("Keep preferences".into()).unwrap();
        let orphan = Uuid::new_v4().to_string();
        let conn = repository.connection().unwrap();
        for key in [
            format!("view.tasks.space.{orphan}"),
            format!("view.calendar.space.{orphan}"),
            format!("dashboard.space.{orphan}"),
            format!("view.tasks.space.{}", live.id),
            format!("view.calendar.space.{}", live.id),
            format!("dashboard.space.{}", live.id),
            "custom.user.preference".to_owned(),
            "view.tasks.space.not-a-uuid".to_owned(),
        ] {
            conn.execute(
                "INSERT INTO app_preferences(key,value,updated_at) VALUES(?1,'preserve-me',1)",
                params![key],
            )
            .unwrap();
        }
        conn.execute("DELETE FROM schema_migrations WHERE version>=9", [])
            .unwrap();
        drop(conn);
        drop(repository);

        let migrated = Repository::for_path(database.clone()).expect("apply cleanup migration");
        let conn = migrated.connection().unwrap();
        for key in [
            format!("view.tasks.space.{orphan}"),
            format!("view.calendar.space.{orphan}"),
            format!("dashboard.space.{orphan}"),
        ] {
            let count: i64 = conn
                .query_row(
                    "SELECT count(*) FROM app_preferences WHERE key=?1",
                    params![key],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 0, "orphaned key {key}");
        }
        for key in [
            format!("view.tasks.space.{}", live.id),
            format!("view.calendar.space.{}", live.id),
            format!("dashboard.space.{}", live.id),
            "custom.user.preference".to_owned(),
            "view.tasks.space.not-a-uuid".to_owned(),
        ] {
            let value: String = conn
                .query_row(
                    "SELECT value FROM app_preferences WHERE key=?1",
                    params![key],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(value, "preserve-me", "retained key {key}");
        }
        drop(conn);
        drop(migrated);

        let reopened = Repository::for_path(database).expect("repeat migration");
        let connection = reopened.connection().unwrap();
        let count: i64 = connection
            .query_row(
                "SELECT count(*) FROM app_preferences WHERE key LIKE 'view.tasks.space.%' OR key LIKE 'view.calendar.space.%' OR key LIKE 'dashboard.space.%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 4);
        drop(connection);
        drop(reopened);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn snapshot_permit_blocks_repository_mutations_but_not_reads() {
        use std::{
            sync::{atomic::AtomicBool, mpsc},
            time::Duration,
        };
        let root = std::env::temp_dir().join(format!("vellum-gate-{}", Uuid::new_v4()));
        let repository = Repository::initialize_at(&root).unwrap();
        let space = repository.create_space("Before".into()).unwrap();
        let gate = repository.writer_gate.clone();
        let permit = gate.snapshot(&AtomicBool::new(false)).unwrap();
        let worker = repository.clone();
        let (started_tx, started_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let space_id = space.id.clone();
        let thread = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            done_tx
                .send(worker.create_note(space_id, "After".into()))
                .unwrap();
        });
        started_rx.recv().unwrap();
        assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
        assert_eq!(repository.list_spaces(false).unwrap().len(), 1);
        assert!(repository.list_notes(space.id.clone()).unwrap().is_empty());
        drop(permit);
        assert_eq!(
            done_rx
                .recv_timeout(Duration::from_secs(3))
                .unwrap()
                .unwrap()
                .title,
            "After"
        );
        thread.join().unwrap();
        assert!(repository.create_note(space.id, " ".into()).is_err());
        assert!(gate.snapshot(&AtomicBool::new(false)).is_ok());
        drop(repository);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn resolved_library_root_is_shared_by_repository_theme_and_asset_scope() {
        let root_path = std::env::temp_dir().join(format!("vellum-shared-root-{}", Uuid::new_v4()));
        fs::create_dir_all(root_path.join("themes/example")).unwrap();
        fs::create_dir_all(root_path.join("snippets")).unwrap();
        fs::write(
            root_path.join("themes/example/theme.css"),
            b"existing theme",
        )
        .unwrap();
        fs::write(root_path.join("snippets/example.css"), b"existing snippet").unwrap();
        let root = LibraryRoot::from_path(root_path.clone()).unwrap();
        let repository = Repository::initialize(&root, WriterGate::default()).unwrap();
        assert_eq!(repository.data_root(), root_path);
        assert_eq!(repository.database_path, root.database());
        assert_eq!(repository.notes_path(), root.notes());
        assert_eq!(repository.documents_path(), root.documents());
        assert_eq!(root.themes(), root.path().join("themes"));
        assert_eq!(root.snippets(), root.path().join("snippets"));
        let mut allowed = None;
        root.configure_theme_asset_scope(|path, recursive| {
            allowed = Some((path.to_path_buf(), recursive));
            Ok::<(), String>(())
        })
        .unwrap();
        assert_eq!(allowed, Some((root.themes(), true)));
        assert_eq!(
            fs::read(root.themes().join("example/theme.css")).unwrap(),
            b"existing theme"
        );
        assert_eq!(
            fs::read(root.snippets().join("example.css")).unwrap(),
            b"existing snippet"
        );
        drop(repository);
        fs::remove_dir_all(root_path).unwrap();
    }

    #[test]
    fn resolved_root_initialization_reopens_existing_records_and_notes() {
        let root = std::env::temp_dir().join(format!("vellum-root-{}", Uuid::new_v4()));
        let repository = Repository::initialize_at(&root).expect("initial startup");
        let space = repository
            .create_space("Preserved".into())
            .expect("create Space");
        let note = repository
            .create_note(space.id.clone(), "Note".into())
            .expect("create note");
        let markdown = format!("Existing content\n[[Note]]{{#{}}}\n", note.id);
        repository
            .save_note(note.id, markdown.clone())
            .expect("save note");
        drop(repository);
        let reopened = Repository::initialize_at(&root).expect("restart");
        assert_eq!(reopened.list_spaces(false).unwrap()[0].id, space.id);
        assert_eq!(
            reopened.list_notes(space.id).unwrap()[0].content,
            markdown
        );
        drop(reopened);
        fs::remove_dir_all(root).unwrap();
    }

    struct TestRepository {
        repository: Option<Repository>,
        root: PathBuf,
    }

    impl std::ops::Deref for TestRepository {
        type Target = Repository;

        fn deref(&self) -> &Self::Target {
            self.repository.as_ref().expect("test repository is present until drop")
        }
    }

    impl Drop for TestRepository {
        fn drop(&mut self) {
            drop(self.repository.take());
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn repository() -> TestRepository {
        let root = std::env::temp_dir().join(format!("vellum-test-{}", Uuid::new_v4()));
        let repository = Repository::initialize_at(&root).expect("initialize isolated repository");
        TestRepository { repository: Some(repository), root }
    }

    #[test]
    fn deletion_removes_note_and_managed_file_and_survives_reopen() {
        let repository = repository();
        let space = repository.create_space("Delete note".into()).unwrap();
        let note = repository.create_note(space.id.clone(), "Remove me".into()).unwrap();
        let path = repository.notes_path().join(format!("{}.md", note.id));
        repository.save_note(note.id.clone(), "body".into()).unwrap();
        repository.delete_resource_from_library("note".into(), note.id.clone()).unwrap();
        assert!(repository.list_notes(space.id.clone()).unwrap().is_empty());
        assert!(!path.exists());
        assert!(repository.delete_resource_from_library("note".into(), note.id).is_err());
        assert!(Repository::for_path(repository.database_path.clone()).unwrap().list_notes(space.id).unwrap().is_empty());
    }

    #[test]
    fn removing_shared_document_from_one_space_preserves_other_association_and_file() {
        let repository = repository();
        let first = repository.create_space("First".into()).unwrap();
        let second = repository.create_space("Second".into()).unwrap();
        let source = std::env::temp_dir().join(format!("vellum-delete-{}.pdf", Uuid::new_v4()));
        fs::write(&source, b"%PDF-test-content").unwrap();
        let document = repository.import_documents(first.id.clone(), vec![source.to_string_lossy().into_owned()]).unwrap().remove(0);
        repository.import_documents(second.id.clone(), vec![source.to_string_lossy().into_owned()]).unwrap();
        let path = repository.managed_document_path(document.id.clone()).unwrap();
        repository.remove_resource_from_space("document".into(), document.id.clone(), first.id.clone()).unwrap();
        assert!(repository.list_documents(first.id).unwrap().is_empty());
        assert_eq!(repository.list_documents(second.id).unwrap().len(), 1);
        assert!(path.exists());
        let _ = fs::remove_file(source);
    }

    #[test]
    fn deleting_referenced_document_never_removes_external_file() {
        let repository = repository();
        let space = repository.create_space("Reference".into()).unwrap();
        let source = repository.root.join("external-reference.pdf");
        fs::write(&source, b"external original").unwrap();
        let document = repository.import_documents(space.id.clone(), vec![source.to_string_lossy().into_owned()]).unwrap().remove(0);
        let external = source.clone();
        let connection = repository.connection().unwrap();
        connection.execute("UPDATE documents SET storage_mode='referenced', relative_path=?1 WHERE id=?2", params![external.to_string_lossy(), document.id]).unwrap();
        repository.delete_resource_from_library("document".into(), document.id).unwrap();
        assert_eq!(fs::read(&source).unwrap(), b"external original");
        let _ = fs::remove_file(source);
    }

    #[test]
    fn removing_note_does_not_remove_image_used_by_another_note() {
        let repository = repository();
        let space = repository.create_space("Shared image".into()).unwrap();
        let first = repository.create_note(space.id.clone(), "First note".into()).unwrap();
        let second = repository.create_note(space.id.clone(), "Second note".into()).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nshared image".to_vec();
        let reference = repository.insert_note_image(first.id.clone(), bytes.clone()).unwrap();
        repository.save_note(first.id.clone(), format!("![shared]({reference})")).unwrap();
        repository.save_note(second.id.clone(), format!("![shared]({reference})")).unwrap();
        let hash = reference.strip_prefix("vellum-image/").unwrap().strip_suffix(".png").unwrap();
        repository.delete_resource_from_library("note".into(), first.id).unwrap();
        assert_eq!(repository.read_note_image(second.id, hash.into()).unwrap(), bytes);
    }

    #[test]
    fn note_image_survives_save_and_reopen() {
        let repository = repository();
        let space = repository.create_space("Images".into()).unwrap();
        let note = repository.create_note(space.id.clone(), "Illustrated".into()).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nexample image bytes".to_vec();
        let reference = repository.insert_note_image(note.id.clone(), bytes.clone()).unwrap();
        let markdown = format!("Before\n\n![Image]({reference})\n");
        repository.save_note(note.id.clone(), markdown.clone()).unwrap();
        let reopened = repository.list_notes(space.id.clone()).unwrap();
        assert_eq!(reopened[0].content, markdown);
        let hash = reference.strip_prefix("vellum-image/").unwrap().strip_suffix(".png").unwrap();
        assert_eq!(repository.read_note_image(note.id, hash.into()).unwrap(), bytes);
        assert_eq!(repository.list_documents(space.id).unwrap().len(), 1);
        let dropped = std::env::temp_dir().join(format!("vellum-dropped-{}.png", Uuid::new_v4()));
        fs::write(&dropped, &bytes).unwrap();
        assert_eq!(repository.insert_note_image_path(reopened[0].id.clone(), dropped.to_string_lossy().into_owned()).unwrap(), reference);
        fs::remove_file(dropped).unwrap();
    }

    #[test]
    fn migrations_and_space_lifecycle_preserve_data() {
        let repository = repository();
        let created = repository.create_space("Research".into()).expect("create");
        assert_eq!(repository.list_spaces(false).expect("list").len(), 1);
        assert_eq!(
            repository.active_space_id().expect("active"),
            Some(created.id.clone())
        );
        let renamed = repository
            .update_space(
                created.id.clone(),
                UpdateSpaceInput {
                    name: Some("Research 2027".into()),
                    metadata_json: None,
                },
            )
            .expect("rename");
        assert_eq!(renamed.name, "Research 2027");
        repository
            .set_archived(created.id.clone(), true)
            .expect("archive");
        assert!(
            repository
                .list_spaces(false)
                .expect("active list")
                .is_empty()
        );
        assert_eq!(repository.list_spaces(true).expect("all list").len(), 1);
        repository
            .set_archived(created.id.clone(), false)
            .expect("restore");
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
        let space = repository
            .create_space("Archive test".into())
            .expect("create");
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
                SaveWorkspaceLayoutInput {
                    version: 1,
                    state_json: r#"{"kind":"pane","tabs":[]}"#.into(),
                },
            )
            .expect("save");
        let layout = repository
            .workspace_layout(space.id)
            .expect("load")
            .expect("layout");
        assert_eq!(layout.version, 1);
        assert_eq!(layout.state_json, r#"{"kind":"pane","tabs":[]}"#);
    }

    #[test]
    fn v2_workspace_layouts_migrate_to_default_named_workspaces() {
        let path = std::env::temp_dir().join(format!("vellum-v2-test-{}.sqlite3", Uuid::new_v4()));
        let connection = Connection::open(&path).expect("legacy connection");
        connection
            .execute_batch("PRAGMA foreign_keys = ON;")
            .expect("foreign keys");
        let transaction = connection
            .unchecked_transaction()
            .expect("legacy transaction");
        apply_v1(&transaction).expect("v1");
        apply_v2(&transaction).expect("v2");
        transaction.execute_batch("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL); INSERT INTO schema_migrations (version, applied_at) VALUES (1, 1), (2, 2);").expect("migration records");
        transaction.execute("INSERT INTO spaces (id, name, archived, metadata_json, created_at, updated_at) VALUES ('space', 'Legacy', 0, '{}', 1, 1)", []).expect("space");
        transaction.execute("INSERT INTO workspace_layouts (space_id, version, state_json, updated_at) VALUES ('space', 1, '{\"version\":1,\"root\":null,\"recentlyClosed\":[]}', 42)", []).expect("layout");
        transaction.commit().expect("commit legacy database");

        let repository = Repository::for_path(path).expect("migrate");
        let workspaces = repository
            .list_workspaces("space".into())
            .expect("workspaces");
        assert_eq!(workspaces.len(), 1);
        assert_eq!(workspaces[0].name, DEFAULT_WORKSPACE_NAME);
        assert_eq!(workspaces[0].updated_at, 42);
        assert_eq!(
            repository
                .last_opened_workspace("space".into())
                .expect("last")
                .expect("default")
                .id,
            workspaces[0].id
        );
    }

    #[test]
    fn named_workspaces_persist_independently_and_belong_to_one_space() {
        let repository = repository();
        let first_space = repository
            .create_space("First".into())
            .expect("first space");
        let second_space = repository
            .create_space("Second".into())
            .expect("second space");
        let first = repository
            .create_workspace(first_space.id.clone(), "Writing".into())
            .expect("first workspace");
        let second = repository
            .create_workspace(first_space.id.clone(), "Reading".into())
            .expect("second workspace");
        repository
            .save_workspace_state(
                first.id.clone(),
                SaveWorkspaceInput {
                    version: 1,
                    state_json: r#"{"version":1,"root":{"kind":"pane"},"recentlyClosed":[]}"#
                        .into(),
                },
            )
            .expect("save first");
        assert_eq!(
            repository
                .workspace(first.id.clone())
                .expect("load")
                .expect("first")
                .state_json,
            r#"{"version":1,"root":{"kind":"pane"},"recentlyClosed":[]}"#
        );
        assert_eq!(
            repository
                .workspace(second.id.clone())
                .expect("load")
                .expect("second")
                .state_json,
            EMPTY_WORKSPACE_STATE
        );
        assert_eq!(
            repository
                .list_workspaces(first_space.id)
                .expect("first list")
                .len(),
            2
        );
        assert!(
            repository
                .list_workspaces(second_space.id.clone())
                .expect("second list")
                .is_empty()
        );
        assert!(
            repository
                .set_last_opened_workspace(second_space.id, first.id)
                .is_err()
        );
    }

    #[test]
    fn named_workspaces_rename_delete_and_clear_last_opened_without_deleting_content() {
        let repository = repository();
        fs::create_dir_all(repository.notes_path()).expect("notes directory");
        let space = repository
            .create_space("Workspace ownership".into())
            .expect("space");
        let note = repository
            .create_note(space.id.clone(), "Kept note".into())
            .expect("note");
        let workspace = repository
            .create_workspace(space.id.clone(), "Draft".into())
            .expect("workspace");
        let renamed = repository
            .rename_workspace(workspace.id.clone(), "Final".into())
            .expect("rename");
        assert_eq!(renamed.name, "Final");
        repository
            .set_last_opened_workspace(space.id.clone(), workspace.id.clone())
            .expect("last opened");
        repository.delete_workspace(workspace.id).expect("delete");
        assert!(
            repository
                .workspace(renamed.id)
                .expect("workspace lookup")
                .is_none()
        );
        assert!(
            repository
                .last_opened_workspace(space.id.clone())
                .expect("last opened")
                .is_none()
        );
        assert_eq!(
            repository.list_notes(space.id).expect("notes")[0].id,
            note.id
        );
    }

    #[test]
    fn renaming_a_note_preserves_its_id_content_and_file_path() {
        let repository = repository();
        fs::create_dir_all(repository.notes_path()).expect("notes directory");
        let space = repository.create_space("Notes".into()).expect("space");
        let note = repository
            .create_note(space.id, "Draft".into())
            .expect("note");
        let other_note = repository
            .create_note(note.space_id.clone(), "Other draft".into())
            .expect("other note");
        repository
            .save_note(note.id.clone(), "# Kept content".into())
            .expect("save");
        repository
            .save_note(other_note.id.clone(), "# Other content".into())
            .expect("save other");
        let connection = repository.connection().expect("connection");
        let path_before: String = connection
            .query_row(
                "SELECT relative_path FROM documents WHERE id = ?1",
                params![note.id],
                |row| row.get(0),
            )
            .expect("path");

        let renamed = repository
            .rename_note(note.id.clone(), "  Final draft  ".into())
            .expect("rename");
        let path_after: String = connection
            .query_row(
                "SELECT relative_path FROM documents WHERE id = ?1",
                params![note.id],
                |row| row.get(0),
            )
            .expect("path");

        assert_eq!(renamed.id, note.id);
        assert_eq!(renamed.title, "Final draft");
        assert_eq!(renamed.content, "# Kept content");
        assert_eq!(path_before, path_after);
        assert_eq!(
            fs::read_to_string(repository.notes_path().join(path_after)).expect("note file"),
            "# Kept content"
        );
        assert_eq!(
            fs::read_to_string(
                repository
                    .notes_path()
                    .join(format!("{}.md", other_note.id))
            )
            .expect("other note file"),
            "# Other content"
        );
    }

    #[test]
    fn untitled_notes_receive_available_sequential_titles() {
        let repository = repository();
        fs::create_dir_all(repository.notes_path()).expect("notes directory");
        let space = repository.create_space("Notes".into()).expect("space");
        let first = repository
            .create_note(space.id.clone(), "Untitled".into())
            .expect("first");
        let second = repository
            .create_note(space.id.clone(), "Untitled".into())
            .expect("second");
        let third = repository
            .create_note(space.id, "Untitled".into())
            .expect("third");

        assert_eq!(first.title, "Untitled");
        assert_eq!(second.title, "Untitled 2");
        assert_eq!(third.title, "Untitled 3");
    }

    #[test]
    fn importing_notes_preserves_utf8_content_and_uses_available_titles() {
        let repository = repository();
        fs::create_dir_all(repository.notes_path()).expect("notes directory");
        let space = repository.create_space("Notes".into()).expect("space");
        let source_directory =
            std::env::temp_dir().join(format!("vellum-import-{}", Uuid::new_v4()));
        fs::create_dir_all(&source_directory).expect("source directory");
        let markdown_source = source_directory.join("Lecture.md");
        let text_source = source_directory.join("Lecture.txt");
        fs::write(&markdown_source, "# Aula\n\nConteúdo áéíóú").expect("markdown source");
        fs::write(&text_source, "Plain text\nwithout conversion").expect("text source");

        let imported = repository
            .import_notes(
                space.id.clone(),
                vec![
                    markdown_source.to_string_lossy().into_owned(),
                    text_source.to_string_lossy().into_owned(),
                ],
            )
            .expect("import");

        assert_eq!(imported.len(), 2);
        assert_eq!(imported[0].title, "Lecture");
        assert_eq!(imported[1].title, "Lecture 2");
        assert_eq!(imported[0].content, "# Aula\n\nConteúdo áéíóú");
        assert_eq!(imported[1].content, "Plain text\nwithout conversion");
        assert_ne!(imported[0].id, imported[1].id);
        for note in &imported {
            assert_eq!(
                fs::read_to_string(repository.notes_path().join(format!("{}.md", note.id)))
                    .expect("managed note"),
                note.content
            );
        }
        assert_eq!(
            fs::read_to_string(markdown_source).expect("original markdown"),
            "# Aula\n\nConteúdo áéíóú"
        );
        assert_eq!(
            fs::read_to_string(text_source).expect("original text"),
            "Plain text\nwithout conversion"
        );
        fs::remove_dir_all(source_directory).expect("clean source directory");
    }

    #[test]
    fn importing_rejects_unsupported_encodings_without_creating_notes() {
        let repository = repository();
        fs::create_dir_all(repository.notes_path()).expect("notes directory");
        let space = repository.create_space("Notes".into()).expect("space");
        let source =
            std::env::temp_dir().join(format!("vellum-invalid-note-{}.txt", Uuid::new_v4()));
        fs::write(&source, [0xff, 0xfe, 0xfd]).expect("invalid source");

        let error = repository
            .import_notes(
                space.id.clone(),
                vec![source.to_string_lossy().into_owned()],
            )
            .expect_err("invalid UTF-8 should fail");

        assert!(error.contains("not UTF-8"));
        assert!(repository.list_notes(space.id).expect("list").is_empty());
        fs::remove_file(source).expect("clean source");
    }

    #[test]
    fn importing_documents_preserves_bytes_and_reuses_matching_managed_files() {
        let repository = repository();
        fs::create_dir_all(repository.documents_path()).expect("documents directory");
        let first_space = repository
            .create_space("First".into())
            .expect("first space");
        let second_space = repository
            .create_space("Second".into())
            .expect("second space");
        let source_directory =
            std::env::temp_dir().join(format!("vellum-document-import-{}", Uuid::new_v4()));
        fs::create_dir_all(&source_directory).expect("source directory");
        let pdf_source = source_directory.join("Research paper.pdf");
        let presentation_source = source_directory.join("Lecture.pptx");
        let pdf_bytes = b"%PDF-1.7\nmanaged binary\x00content";
        let presentation_bytes = b"PK\x03\x04presentation binary";
        fs::write(&pdf_source, pdf_bytes).expect("pdf source");
        fs::write(&presentation_source, presentation_bytes).expect("presentation source");

        let imported = repository
            .import_documents(
                first_space.id.clone(),
                vec![
                    pdf_source.to_string_lossy().into_owned(),
                    presentation_source.to_string_lossy().into_owned(),
                ],
            )
            .expect("import documents");

        assert_eq!(imported.len(), 2);
        let pdf = imported
            .iter()
            .find(|document| document.file_type == "pdf")
            .expect("pdf");
        assert_eq!(pdf.original_filename, "Research paper.pdf");
        assert_eq!(pdf.size, pdf_bytes.len() as u64);
        let connection = repository.connection().expect("connection");
        let relative_path: String = connection
            .query_row(
                "SELECT relative_path FROM documents WHERE id = ?1",
                params![pdf.id],
                |row| row.get(0),
            )
            .expect("managed path");
        assert_eq!(
            fs::read(repository.documents_path().join(relative_path)).expect("managed bytes"),
            pdf_bytes
        );
        assert_eq!(fs::read(&pdf_source).expect("original bytes"), pdf_bytes);

        let reused = repository
            .import_documents(
                second_space.id.clone(),
                vec![pdf_source.to_string_lossy().into_owned()],
            )
            .expect("reuse document");
        assert_eq!(reused.len(), 1);
        assert_eq!(reused[0].id, pdf.id);
        assert_eq!(
            repository
                .list_documents(second_space.id)
                .expect("second list")[0]
                .id,
            pdf.id
        );
        let document_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE kind = 'document'",
                [],
                |row| row.get(0),
            )
            .expect("document count");
        assert_eq!(document_count, 2);
        fs::remove_dir_all(source_directory).expect("clean source directory");
    }
}
