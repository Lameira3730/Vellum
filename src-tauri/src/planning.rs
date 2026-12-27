use crate::persistence::{Repository, database_error, now};
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;
use std::collections::BTreeMap;

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pending,
    InProgress,
    Completed,
}

impl TaskStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
        }
    }

    fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "pending" => Ok(Self::Pending),
            "in_progress" => Ok(Self::InProgress),
            "completed" => Ok(Self::Completed),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                format!("Invalid task status: {other}").into(),
            )),
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskPriority {
    None,
    Low,
    Medium,
    High,
}

impl TaskPriority {
    fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }

    fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "none" => Ok(Self::None),
            "low" => Ok(Self::Low),
            "medium" => Ok(Self::Medium),
            "high" => Ok(Self::High),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                format!("Invalid task priority: {other}").into(),
            )),
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub space_id: Option<String>,
    pub title: String,
    pub description: String,
    pub status: TaskStatus,
    pub priority: TaskPriority,
    pub due_date: Option<String>,
    pub scheduled_start: Option<i64>,
    pub scheduled_end: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub space_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub status: Option<TaskStatus>,
    pub priority: Option<TaskPriority>,
    pub due_date: Option<String>,
    pub scheduled_start: Option<i64>,
    pub scheduled_end: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskInput {
    #[serde(default, deserialize_with = "deserialize_nullable")]
    pub space_id: Option<Option<String>>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<TaskStatus>,
    pub priority: Option<TaskPriority>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    pub due_date: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    pub scheduled_start: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    pub scheduled_end: Option<Option<i64>>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub id: String,
    pub space_id: Option<String>,
    pub title: String,
    pub description: String,
    pub start_at: i64,
    pub end_at: i64,
    pub all_day: bool,
    #[serde(default)]
    pub recurrence: Option<RecurrenceRule>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceRule {
    pub frequency: String,
    #[serde(default = "default_recurrence_interval")]
    pub interval: u32,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    pub end_date: Option<String>,
    #[serde(default)]
    pub excluded_dates: Vec<String>,
    #[serde(default)]
    pub overrides: BTreeMap<String, OccurrenceOverride>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceOverride {
    pub title: Option<String>,
    pub description: Option<String>,
    pub start_at: Option<i64>,
    pub end_at: Option<i64>,
    pub all_day: Option<bool>,
}

fn default_recurrence_interval() -> u32 { 1 }

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCalendarEventInput {
    pub space_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub start_at: i64,
    pub end_at: i64,
    pub all_day: Option<bool>,
    pub recurrence: Option<RecurrenceRule>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCalendarEventInput {
    #[serde(default, deserialize_with = "deserialize_nullable")]
    pub space_id: Option<Option<String>>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub start_at: Option<i64>,
    pub end_at: Option<i64>,
    pub all_day: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    pub recurrence: Option<Option<RecurrenceRule>>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CalendarFeed {
    pub events: Vec<CalendarEvent>,
    pub scheduled_tasks: Vec<Task>,
    pub due_tasks: Vec<Task>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub id: String,
    pub item_kind: String,
    pub item_id: String,
    pub trigger_at: i64,
    pub offset_seconds: Option<i64>,
    pub delivery_state: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderInput {
    pub trigger_at: i64,
    pub offset_seconds: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DueReminder {
    pub reminder: Reminder,
    pub title: String,
}

fn deserialize_nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl Repository {
    pub fn list_tasks(
        &self,
        space_id: Option<String>,
        include_completed: bool,
    ) -> Result<Vec<Task>, String> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id, space_id, title, description, status, priority, due_date,
                        scheduled_start, scheduled_end, created_at, updated_at, completed_at
                 FROM tasks
                 WHERE (?1 IS NULL OR space_id = ?1)
                   AND (?2 = 1 OR status != 'completed')
                 ORDER BY
                   CASE status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                   CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
                   due_date ASC,
                   CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
                   updated_at DESC",
            )
            .map_err(database_error)?;
        statement
            .query_map(params![space_id, include_completed], task_from_row)
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn get_task(&self, id: String) -> Result<Option<Task>, String> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT id, space_id, title, description, status, priority, due_date,
                        scheduled_start, scheduled_end, created_at, updated_at, completed_at
                 FROM tasks WHERE id = ?1",
                params![id],
                task_from_row,
            )
            .optional()
            .map_err(database_error)
    }

    pub fn create_task(&self, input: CreateTaskInput) -> Result<Task, String> {
        let _permit = self.write_permit()?;
        let space_id = self.validated_optional_space_id(input.space_id)?;
        let title = validated_item_title(input.title, "Task")?;
        let description = validated_description(input.description.unwrap_or_default())?;
        let status = input.status.unwrap_or(TaskStatus::Pending);
        let priority = input.priority.unwrap_or(TaskPriority::None);
        let due_date = validated_optional_iso_date(input.due_date)?;
        let (scheduled_start, scheduled_end) =
            validated_optional_time_range(input.scheduled_start, input.scheduled_end)?;
        let timestamp = now();
        let completed_at = (status == TaskStatus::Completed).then_some(timestamp);
        let task = Task {
            id: Uuid::new_v4().to_string(),
            space_id,
            title,
            description,
            status,
            priority,
            due_date,
            scheduled_start,
            scheduled_end,
            created_at: timestamp,
            updated_at: timestamp,
            completed_at,
        };
        let connection = self.connection()?;
        connection
            .execute(
                "INSERT INTO tasks (
                    id, space_id, title, description, status, priority, due_date,
                    scheduled_start, scheduled_end, created_at, updated_at, completed_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    task.id,
                    task.space_id,
                    task.title,
                    task.description,
                    task.status.as_str(),
                    task.priority.as_str(),
                    task.due_date,
                    task.scheduled_start,
                    task.scheduled_end,
                    task.created_at,
                    task.updated_at,
                    task.completed_at,
                ],
            )
            .map_err(database_error)?;
        Ok(task)
    }

    pub fn update_task(&self, id: String, input: UpdateTaskInput) -> Result<Task, String> {
        let _permit = self.write_permit()?;
        let existing = self
            .get_task(id.clone())?
            .ok_or_else(|| "Task not found.".to_string())?;
        let space_id = match input.space_id {
            Some(value) => self.validated_optional_space_id(value)?,
            None => existing.space_id,
        };
        let title = match input.title {
            Some(value) => validated_item_title(value, "Task")?,
            None => existing.title,
        };
        let description = match input.description {
            Some(value) => validated_description(value)?,
            None => existing.description,
        };
        let status = input.status.unwrap_or(existing.status);
        let priority = input.priority.unwrap_or(existing.priority);
        let due_date = match input.due_date {
            Some(value) => validated_optional_iso_date(value)?,
            None => existing.due_date.clone(),
        };
        let scheduled_start = input.scheduled_start.unwrap_or(existing.scheduled_start);
        let scheduled_end = input.scheduled_end.unwrap_or(existing.scheduled_end);
        let (scheduled_start, scheduled_end) =
            validated_optional_time_range(scheduled_start, scheduled_end)?;
        let updated_at = now();
        let completed_at = match (existing.status, status) {
            (_, TaskStatus::Completed) => existing.completed_at.or(Some(updated_at)),
            _ => None,
        };
        let connection = self.connection()?;
        connection
            .execute(
                "UPDATE tasks SET
                    space_id = ?1,
                    title = ?2,
                    description = ?3,
                    status = ?4,
                    priority = ?5,
                    due_date = ?6,
                    scheduled_start = ?7,
                    scheduled_end = ?8,
                    updated_at = ?9,
                    completed_at = ?10
                 WHERE id = ?11",
                params![
                    space_id,
                    title,
                    description,
                    status.as_str(),
                    priority.as_str(),
                    due_date,
                    scheduled_start,
                    scheduled_end,
                    updated_at,
                    completed_at,
                    id,
                ],
            )
            .map_err(database_error)?;
        if status == TaskStatus::Completed {
            connection.execute("DELETE FROM reminders WHERE item_kind='task' AND item_id=?1", params![id]).map_err(database_error)?;
        } else if due_date != existing.due_date || scheduled_start != existing.scheduled_start {
            if let Some(new) = scheduled_start {
                connection.execute("UPDATE reminders SET trigger_at = ?1 + offset_seconds, delivery_state='pending', updated_at=?2 WHERE item_kind='task' AND item_id=?3 AND offset_seconds IS NOT NULL", params![new, updated_at, id]).map_err(database_error)?;
            } else if due_date.is_none() {
                connection.execute("DELETE FROM reminders WHERE item_kind='task' AND item_id=?1 AND offset_seconds IS NOT NULL", params![id]).map_err(database_error)?;
            }
        }
        self.get_task(id)?
            .ok_or_else(|| "Task not found.".to_string())
    }

    pub fn delete_task(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        let changed = connection
            .execute("DELETE FROM tasks WHERE id = ?1", params![id])
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Task not found.".into());
        }
        connection.execute("DELETE FROM reminders WHERE item_kind='task' AND item_id=?1", params![id]).map_err(database_error)?;
        Ok(())
    }

    pub fn list_calendar_events(
        &self,
        space_id: Option<String>,
        range_start: Option<i64>,
        range_end: Option<i64>,
    ) -> Result<Vec<CalendarEvent>, String> {
        if let (Some(start), Some(end)) = (range_start, range_end) {
            if end < start {
                return Err("Calendar range end must not be before range start.".into());
            }
        }
        let connection = self.connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id, space_id, title, description, start_at, end_at, all_day, created_at, updated_at, recurrence_json
                 FROM calendar_events
                 WHERE (?1 IS NULL OR space_id = ?1)
                   AND ((recurrence_json IS NOT NULL AND recurrence_json != 'null') OR (?2 IS NULL OR end_at >= ?2))
                   AND ((recurrence_json IS NOT NULL AND recurrence_json != 'null') OR (?3 IS NULL OR start_at <= ?3))
                 ORDER BY start_at ASC, all_day DESC, title COLLATE NOCASE",
            )
            .map_err(database_error)?;
        statement
            .query_map(
                params![space_id, range_start, range_end],
                calendar_event_from_row,
            )
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)
    }

    pub fn get_calendar_event(&self, id: String) -> Result<Option<CalendarEvent>, String> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT id, space_id, title, description, start_at, end_at, all_day, created_at, updated_at, recurrence_json
                 FROM calendar_events WHERE id = ?1",
                params![id],
                calendar_event_from_row,
            )
            .optional()
            .map_err(database_error)
    }

    pub fn create_calendar_event(
        &self,
        input: CreateCalendarEventInput,
    ) -> Result<CalendarEvent, String> {
        let _permit = self.write_permit()?;
        let space_id = self.validated_optional_space_id(input.space_id)?;
        let title = validated_item_title(input.title, "Event")?;
        let description = validated_description(input.description.unwrap_or_default())?;
        let all_day = input.all_day.unwrap_or(false);
        validated_event_range(input.start_at, input.end_at, all_day)?;
        validate_recurrence(input.recurrence.as_ref())?;
        let timestamp = now();
        let event = CalendarEvent {
            id: Uuid::new_v4().to_string(),
            space_id,
            title,
            description,
            start_at: input.start_at,
            end_at: input.end_at,
            all_day,
            recurrence: input.recurrence,
            created_at: timestamp,
            updated_at: timestamp,
        };
        let connection = self.connection()?;
        connection
            .execute(
                "INSERT INTO calendar_events (
                    id, space_id, title, description, start_at, end_at, all_day, created_at, updated_at, recurrence_json
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    event.id,
                    event.space_id,
                    event.title,
                    event.description,
                    event.start_at,
                    event.end_at,
                    event.all_day,
                    event.created_at,
                    event.updated_at,
                    event.recurrence.as_ref().map(serde_json::to_string).transpose().map_err(|error| error.to_string())?,
                ],
            )
            .map_err(database_error)?;
        Ok(event)
    }

    pub fn update_calendar_event(
        &self,
        id: String,
        input: UpdateCalendarEventInput,
    ) -> Result<CalendarEvent, String> {
        let _permit = self.write_permit()?;
        let existing = self
            .get_calendar_event(id.clone())?
            .ok_or_else(|| "Calendar event not found.".to_string())?;
        let space_id = match input.space_id {
            Some(value) => self.validated_optional_space_id(value)?,
            None => existing.space_id,
        };
        let title = match input.title {
            Some(value) => validated_item_title(value, "Event")?,
            None => existing.title,
        };
        let description = match input.description {
            Some(value) => validated_description(value)?,
            None => existing.description,
        };
        let start_at = input.start_at.unwrap_or(existing.start_at);
        let end_at = input.end_at.unwrap_or(existing.end_at);
        let all_day = input.all_day.unwrap_or(existing.all_day);
        let recurrence = input.recurrence.unwrap_or(existing.recurrence);
        validate_recurrence(recurrence.as_ref())?;
        validated_event_range(start_at, end_at, all_day)?;
        let updated_at = now();
        let connection = self.connection()?;
        connection
            .execute(
                "UPDATE calendar_events SET
                    space_id = ?1,
                    title = ?2,
                    description = ?3,
                    start_at = ?4,
                    end_at = ?5,
                    all_day = ?6,
                    updated_at = ?7,
                    recurrence_json = ?8
                 WHERE id = ?9",
                params![
                    space_id,
                    title,
                    description,
                    start_at,
                    end_at,
                    all_day,
                    updated_at,
                    recurrence.as_ref().map(serde_json::to_string).transpose().map_err(|error| error.to_string())?,
                    id
                ],
            )
            .map_err(database_error)?;
        if start_at != existing.start_at {
            connection.execute("UPDATE reminders SET trigger_at=?1+offset_seconds,delivery_state='pending',updated_at=?2 WHERE item_kind='event' AND item_id=?3 AND offset_seconds IS NOT NULL", params![start_at,updated_at,id]).map_err(database_error)?;
        }
        self.get_calendar_event(id)?
            .ok_or_else(|| "Calendar event not found.".to_string())
    }

    pub fn split_calendar_event_series(&self, id: String, end_date: String, input: CreateCalendarEventInput) -> Result<CalendarEvent, String> {
        let _permit = self.write_permit()?;
        let existing = self.get_calendar_event(id.clone())?.ok_or_else(|| "Calendar event not found.".to_string())?;
        let mut previous_rule = existing.recurrence.clone().ok_or("Event is not recurring.")?;
        validated_optional_iso_date(Some(end_date.clone()))?;
        let space_id = self.validated_optional_space_id(input.space_id)?;
        let title = validated_item_title(input.title, "Event")?;
        let description = validated_description(input.description.unwrap_or_default())?;
        let all_day = input.all_day.unwrap_or(false);
        validated_event_range(input.start_at, input.end_at, all_day)?;
        validate_recurrence(input.recurrence.as_ref())?;
        previous_rule.end_date = Some(end_date);
        let timestamp = now();
        let mut connection = self.connection()?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(database_error)?;
        tx.execute("UPDATE calendar_events SET recurrence_json=?1,updated_at=?2 WHERE id=?3", params![serde_json::to_string(&previous_rule).map_err(|error| error.to_string())?,timestamp,id]).map_err(database_error)?;
        let created = CalendarEvent { id: Uuid::new_v4().to_string(), space_id, title, description, start_at: input.start_at, end_at: input.end_at, all_day, recurrence: input.recurrence, created_at: timestamp, updated_at: timestamp };
        tx.execute("INSERT INTO calendar_events(id,space_id,title,description,start_at,end_at,all_day,created_at,updated_at,recurrence_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", params![created.id,created.space_id,created.title,created.description,created.start_at,created.end_at,created.all_day,created.created_at,created.updated_at,created.recurrence.as_ref().map(serde_json::to_string).transpose().map_err(|error| error.to_string())?]).map_err(database_error)?;
        tx.commit().map_err(database_error)?;
        Ok(created)
    }

    pub fn delete_calendar_event(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        let changed = connection
            .execute("DELETE FROM calendar_events WHERE id = ?1", params![id])
            .map_err(database_error)?;
        if changed == 0 {
            return Err("Calendar event not found.".into());
        }
        connection.execute("DELETE FROM reminders WHERE item_kind='event' AND item_id=?1", params![id]).map_err(database_error)?;
        Ok(())
    }

    pub fn list_reminders(&self, item_kind: String, item_id: String) -> Result<Vec<Reminder>, String> {
        validate_reminder_target(&item_kind, &item_id)?;
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT id,item_kind,item_id,trigger_at,offset_seconds,delivery_state,created_at,updated_at FROM reminders WHERE item_kind=?1 AND item_id=?2 ORDER BY trigger_at").map_err(database_error)?;
        statement.query_map(params![item_kind,item_id], reminder_from_row).map_err(database_error)?.collect::<Result<Vec<_>,_>>().map_err(database_error)
    }

    pub fn replace_reminders(&self, item_kind: String, item_id: String, reminders: Vec<ReminderInput>) -> Result<Vec<Reminder>, String> {
        let _permit = self.write_permit()?;
        validate_reminder_target(&item_kind, &item_id)?;
        if reminders.len() > 20 { return Err("An item can have at most 20 reminders.".into()); }
        let connection = self.connection()?;
        let exists: bool = if item_kind == "task" {
            connection.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1 AND status!='completed')", params![item_id], |row| row.get(0)).map_err(database_error)?
        } else { connection.query_row("SELECT EXISTS(SELECT 1 FROM calendar_events WHERE id=?1)", params![item_id], |row| row.get(0)).map_err(database_error)? };
        if !exists { return Err("The task or event no longer exists or is completed.".into()); }
        let timestamp = now();
        let tx = connection.unchecked_transaction().map_err(database_error)?;
        tx.execute("DELETE FROM reminders WHERE item_kind=?1 AND item_id=?2", params![item_kind,item_id]).map_err(database_error)?;
        for reminder in reminders {
            if reminder.trigger_at <= 0 || reminder.offset_seconds.is_some_and(|offset| !(-31_536_000..=31_536_000).contains(&offset)) { return Err("Reminder time is invalid.".into()); }
            tx.execute("INSERT OR IGNORE INTO reminders(id,item_kind,item_id,trigger_at,offset_seconds,delivery_state,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,'pending',?6,?6)", params![Uuid::new_v4().to_string(),item_kind,item_id,reminder.trigger_at,reminder.offset_seconds,timestamp]).map_err(database_error)?;
        }
        tx.commit().map_err(database_error)?;
        self.list_reminders(item_kind,item_id)
    }

    pub fn due_reminders(&self, at: i64, grace_seconds: i64) -> Result<Vec<DueReminder>, String> {
        let mut connection = self.connection()?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(database_error)?;
        tx.execute("UPDATE reminders SET delivery_state='missed',updated_at=?1 WHERE delivery_state='pending' AND trigger_at < ?2", params![at, at.saturating_sub(grace_seconds)]).map_err(database_error)?;
        tx.execute("UPDATE reminders SET delivery_state='missed',updated_at=?1 WHERE delivery_state='claimed' AND trigger_at < ?2", params![at, at.saturating_sub(grace_seconds)]).map_err(database_error)?;
        let mut statement = tx.prepare("SELECT r.id,r.item_kind,r.item_id,r.trigger_at,r.offset_seconds,r.delivery_state,r.created_at,r.updated_at,COALESCE(t.title,e.title) FROM reminders r LEFT JOIN tasks t ON r.item_kind='task' AND t.id=r.item_id LEFT JOIN calendar_events e ON r.item_kind='event' AND e.id=r.item_id WHERE r.delivery_state='pending' AND r.trigger_at<=?1 AND (t.status IS NULL OR t.status!='completed') ORDER BY r.trigger_at").map_err(database_error)?;
        let rows = statement.query_map(params![at], |row| Ok(DueReminder { reminder: reminder_from_row(row)?, title: row.get(8)? })).map_err(database_error)?.collect::<Result<Vec<_>,_>>().map_err(database_error)?;
        drop(statement);
        for row in &rows { tx.execute("UPDATE reminders SET delivery_state='claimed',updated_at=?1 WHERE id=?2 AND delivery_state='pending'", params![at,row.reminder.id]).map_err(database_error)?; }
        tx.commit().map_err(database_error)?;
        Ok(rows)
    }

    pub fn mark_reminder_delivered(&self, id: String) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        connection.execute("UPDATE reminders SET delivery_state='delivered',updated_at=?1 WHERE id=?2 AND delivery_state='claimed'", params![now(),id]).map_err(database_error)?;
        Ok(())
    }

    pub fn reschedule_task_relative_reminders(&self, id: String, anchor_at: Option<i64>) -> Result<(), String> {
        let _permit = self.write_permit()?;
        let connection = self.connection()?;
        if let Some(anchor) = anchor_at {
            connection.execute("UPDATE reminders SET trigger_at=?1+offset_seconds,delivery_state='pending',updated_at=?2 WHERE item_kind='task' AND item_id=?3 AND offset_seconds IS NOT NULL AND delivery_state='pending'", params![anchor,now(),id]).map_err(database_error)?;
        }
        Ok(())
    }

    pub fn list_calendar_feed(
        &self,
        space_id: Option<String>,
        range_start: i64,
        range_end: i64,
        due_date_start: Option<String>,
        due_date_end: Option<String>,
    ) -> Result<CalendarFeed, String> {
        if range_end < range_start {
            return Err("Calendar range end must not be before range start.".into());
        }
        let due_date_start = validated_optional_iso_date(due_date_start)?;
        let due_date_end = validated_optional_iso_date(due_date_end)?;
        if let (Some(start), Some(end)) = (due_date_start.as_deref(), due_date_end.as_deref()) {
            if end < start {
                return Err("Due date range end must not be before range start.".into());
            }
        }
        let events =
            self.list_calendar_events(space_id.clone(), Some(range_start), Some(range_end))?;
        let connection = self.connection()?;
        let scheduled_tasks = {
            let mut statement = connection
                .prepare(
                    "SELECT id, space_id, title, description, status, priority, due_date,
                            scheduled_start, scheduled_end, created_at, updated_at, completed_at
                     FROM tasks
                     WHERE (?1 IS NULL OR space_id = ?1)
                       AND scheduled_start IS NOT NULL
                       AND scheduled_end IS NOT NULL
                       AND scheduled_end >= ?2
                       AND scheduled_start <= ?3
                     ORDER BY scheduled_start ASC, title COLLATE NOCASE",
                )
                .map_err(database_error)?;
            statement
                .query_map(params![space_id, range_start, range_end], task_from_row)
                .map_err(database_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database_error)?
        };
        let due_tasks = {
            let mut statement = connection
                .prepare(
                    "SELECT id, space_id, title, description, status, priority, due_date,
                            scheduled_start, scheduled_end, created_at, updated_at, completed_at
                     FROM tasks
                     WHERE (?1 IS NULL OR space_id = ?1)
                       AND due_date IS NOT NULL
                       AND (?2 IS NULL OR due_date >= ?2)
                       AND (?3 IS NULL OR due_date <= ?3)
                     ORDER BY due_date ASC, title COLLATE NOCASE",
                )
                .map_err(database_error)?;
            statement
                .query_map(
                    params![space_id, due_date_start, due_date_end],
                    task_from_row,
                )
                .map_err(database_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database_error)?
        };
        Ok(CalendarFeed {
            events,
            scheduled_tasks,
            due_tasks,
        })
    }

    fn validated_optional_space_id(&self, value: Option<String>) -> Result<Option<String>, String> {
        let Some(raw) = value else {
            return Ok(None);
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        if self.find_space(trimmed)?.is_none() {
            return Err("Space not found.".into());
        }
        Ok(Some(trimmed.to_owned()))
    }
}

fn task_from_row(row: &Row<'_>) -> rusqlite::Result<Task> {
    let status: String = row.get(4)?;
    let priority: String = row.get(5)?;
    Ok(Task {
        id: row.get(0)?,
        space_id: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        status: TaskStatus::from_db(&status)?,
        priority: TaskPriority::from_db(&priority)?,
        due_date: row.get(6)?,
        scheduled_start: row.get(7)?,
        scheduled_end: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        completed_at: row.get(11)?,
    })
}

fn calendar_event_from_row(row: &Row<'_>) -> rusqlite::Result<CalendarEvent> {
    let recurrence_json: Option<String> = row.get(9)?;
    let recurrence = recurrence_json
        .filter(|value| !value.is_empty() && value != "null")
        .map(|value| serde_json::from_str(&value).map_err(|error| rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, error.into())))
        .transpose()?;
    Ok(CalendarEvent {
        id: row.get(0)?,
        space_id: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        start_at: row.get(4)?,
        end_at: row.get(5)?,
        all_day: row.get(6)?,
        recurrence,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn reminder_from_row(row: &Row<'_>) -> rusqlite::Result<Reminder> {
    Ok(Reminder { id: row.get(0)?, item_kind: row.get(1)?, item_id: row.get(2)?, trigger_at: row.get(3)?, offset_seconds: row.get(4)?, delivery_state: row.get(5)?, created_at: row.get(6)?, updated_at: row.get(7)? })
}

fn validate_reminder_target(kind: &str, id: &str) -> Result<(), String> {
    if !matches!(kind, "task" | "event") || id.trim().is_empty() { return Err("Reminder target is invalid.".into()); }
    Ok(())
}

pub(crate) fn validate_recurrence(rule: Option<&RecurrenceRule>) -> Result<(), String> {
    let Some(rule) = rule else { return Ok(()); };
    if !matches!(rule.frequency.as_str(), "daily" | "weekly" | "monthly" | "yearly") || !(1..=366).contains(&rule.interval) {
        return Err("Recurrence frequency or interval is invalid.".into());
    }
    if rule.weekdays.iter().any(|day| *day > 6) || (rule.frequency == "weekly" && rule.weekdays.is_empty()) {
        return Err("Choose one or more valid weekdays for weekly recurrence.".into());
    }
    if let Some(date) = &rule.end_date { validated_optional_iso_date(Some(date.clone()))?; }
    for date in &rule.excluded_dates { validated_optional_iso_date(Some(date.clone()))?; }
    for (date, occurrence) in &rule.overrides {
        validated_optional_iso_date(Some(date.clone()))?;
        if occurrence.title.as_ref().is_some_and(|title| title.trim().is_empty() || title.chars().count() > 240)
            || occurrence.description.as_ref().is_some_and(|description| description.chars().count() > 20_000)
            || occurrence.start_at.is_some_and(|start| start <= 0)
            || occurrence.end_at.is_some_and(|end| end <= 0)
            || matches!((occurrence.start_at, occurrence.end_at), (Some(start), Some(end)) if end <= start) {
            return Err("A recurring occurrence override is invalid.".into());
        }
    }
    Ok(())
}

fn validated_item_title(value: String, label: &str) -> Result<String, String> {
    let title = value.trim();
    if title.is_empty() {
        return Err(format!("{label} title cannot be empty."));
    }
    if title.chars().count() > 240 {
        return Err(format!("{label} titles must be 240 characters or fewer."));
    }
    Ok(title.to_owned())
}

fn validated_description(value: String) -> Result<String, String> {
    if value.chars().count() > 20_000 {
        return Err("Descriptions must be 20,000 characters or fewer.".into());
    }
    Ok(value)
}

fn validated_optional_time_range(
    start: Option<i64>,
    end: Option<i64>,
) -> Result<(Option<i64>, Option<i64>), String> {
    match (start, end) {
        (None, None) => Ok((None, None)),
        (Some(start), Some(end)) => {
            if end <= start {
                return Err("Scheduled end time must be after start time.".into());
            }
            Ok((Some(start), Some(end)))
        }
        _ => Err("Scheduled start and end times must both be provided.".into()),
    }
}

fn validated_event_range(start_at: i64, end_at: i64, all_day: bool) -> Result<(), String> {
    if all_day {
        if end_at < start_at {
            return Err("All-day event end time must not be before start time.".into());
        }
    } else if end_at <= start_at {
        return Err("Event end time must be after start time.".into());
    }
    Ok(())
}

fn validated_optional_iso_date(value: Option<String>) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err("Due dates must use YYYY-MM-DD format.".into());
    }
    let year: i32 = trimmed[0..4]
        .parse()
        .map_err(|_| "Due dates must use YYYY-MM-DD format.".to_string())?;
    let month: u32 = trimmed[5..7]
        .parse()
        .map_err(|_| "Due dates must use YYYY-MM-DD format.".to_string())?;
    let day: u32 = trimmed[8..10]
        .parse()
        .map_err(|_| "Due dates must use YYYY-MM-DD format.".to_string())?;
    if !(1..=12).contains(&month) {
        return Err("Due date month must be between 01 and 12.".into());
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap => 29,
        2 => 28,
        _ => unreachable!(),
    };
    if day < 1 || day > max_day {
        return Err("Due date day is out of range for the selected month.".into());
    }
    Ok(Some(trimmed.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(label: &str) -> (PathBuf, Repository) {
        let dir = std::env::temp_dir().join(format!("vellum-planning-{label}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("vellum.sqlite3");
        let repository = Repository::for_path(db_path.clone()).unwrap();
        (dir, repository)
    }

    #[test]
    fn task_crud_global_and_space_queries_and_completion_timestamps() {
        let (dir, repo) = temp_db("tasks");
        let space = repo.create_space("Physics".into()).unwrap();

        let global_task = repo
            .create_task(CreateTaskInput {
                space_id: None,
                title: "  Buy notebooks  ".into(),
                description: Some("A4 dotted".into()),
                status: None,
                priority: Some(TaskPriority::Low),
                due_date: Some("2026-12-24".into()),
                scheduled_start: None,
                scheduled_end: None,
            })
            .unwrap();
        assert_eq!(global_task.title, "Buy notebooks");
        assert_eq!(global_task.status, TaskStatus::Pending);
        assert!(global_task.completed_at.is_none());

        let space_task = repo
            .create_task(CreateTaskInput {
                space_id: Some(space.id.clone()),
                title: "Read Chapter 3".into(),
                description: None,
                status: Some(TaskStatus::InProgress),
                priority: Some(TaskPriority::High),
                due_date: Some("2026-12-21".into()),
                scheduled_start: Some(1_700_000_000),
                scheduled_end: Some(1_700_003_600),
            })
            .unwrap();

        assert_eq!(repo.list_tasks(None, true).unwrap().len(), 2);
        assert_eq!(
            repo.list_tasks(Some(space.id.clone()), true).unwrap().len(),
            1
        );

        let completed = repo
            .update_task(
                space_task.id.clone(),
                UpdateTaskInput {
                    status: Some(TaskStatus::Completed),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(completed.status, TaskStatus::Completed);
        assert!(completed.completed_at.is_some());

        assert_eq!(repo.list_tasks(None, false).unwrap().len(), 1);

        let reopened = repo
            .update_task(
                space_task.id.clone(),
                UpdateTaskInput {
                    status: Some(TaskStatus::Pending),
                    due_date: Some(None),
                    scheduled_start: Some(None),
                    scheduled_end: Some(None),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(reopened.completed_at.is_none());
        assert!(reopened.due_date.is_none());
        assert!(reopened.scheduled_start.is_none());

        repo.delete_task(global_task.id.clone()).unwrap();
        assert!(repo.get_task(global_task.id).unwrap().is_none());

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reminders_persist_deduplicate_deliver_once_and_cancel_with_task() {
        let (dir, repo) = temp_db("reminders");
        let task = repo.create_task(CreateTaskInput { space_id: None, title: "Read".into(), description: None, status: None, priority: None, due_date: None, scheduled_start: None, scheduled_end: None }).unwrap();
        let saved = repo.replace_reminders("task".into(), task.id.clone(), vec![ReminderInput { trigger_at: 1_000, offset_seconds: Some(-60) }, ReminderInput { trigger_at: 2_000, offset_seconds: None }, ReminderInput { trigger_at: 2_000, offset_seconds: None }]).unwrap();
        assert_eq!(saved.len(), 2);
        let reopened = Repository::for_path(dir.join("vellum.sqlite3")).unwrap();
        assert_eq!(reopened.list_reminders("task".into(), task.id.clone()).unwrap().len(), 2);
        let due = reopened.due_reminders(1_100, 900).unwrap();
        assert_eq!(due.len(), 1);
        reopened.mark_reminder_delivered(due[0].reminder.id.clone()).unwrap();
        assert!(reopened.due_reminders(1_101, 900).unwrap().is_empty());
        reopened.update_task(task.id.clone(), UpdateTaskInput { status: Some(TaskStatus::Completed), ..Default::default() }).unwrap();
        assert!(reopened.list_reminders("task".into(), task.id).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn recurrence_rules_validate_frequency_interval_weekdays_and_end_date() {
        assert!(validate_recurrence(Some(&RecurrenceRule { frequency: "weekly".into(), interval: 2, weekdays: vec![1,3], end_date: Some("2026-12-31".into()), excluded_dates: vec![], overrides: BTreeMap::new() })).is_ok());
        assert!(validate_recurrence(Some(&RecurrenceRule { frequency: "weekly".into(), interval: 0, weekdays: vec![], end_date: None, excluded_dates: vec![], overrides: BTreeMap::new() })).is_err());
    }

    #[test]
    fn calendar_events_and_derived_feed_do_not_duplicate_records() {
        let (dir, repo) = temp_db("calendar");
        let space = repo.create_space("History".into()).unwrap();

        let event = repo
            .create_calendar_event(CreateCalendarEventInput {
                space_id: Some(space.id.clone()),
                title: "Seminar".into(),
                description: Some("Room 204".into()),
                start_at: 1_700_001_000,
                end_at: 1_700_004_600,
                all_day: Some(false),
                recurrence: None,
            })
            .unwrap();

        let all_day = repo
            .create_calendar_event(CreateCalendarEventInput {
                space_id: None,
                title: "Exam Day".into(),
                description: None,
                start_at: 1_700_000_000,
                end_at: 1_700_000_000,
                all_day: Some(true),
                recurrence: None,
            })
            .unwrap();

        let _scheduled = repo
            .create_task(CreateTaskInput {
                space_id: Some(space.id.clone()),
                title: "Draft outline".into(),
                description: None,
                status: None,
                priority: Some(TaskPriority::Medium),
                due_date: Some("2026-12-22".into()),
                scheduled_start: Some(1_700_002_000),
                scheduled_end: Some(1_700_005_600),
            })
            .unwrap();

        let global_feed = repo
            .list_calendar_feed(
                None,
                1_700_000_000,
                1_700_010_000,
                Some("2026-12-20".into()),
                Some("2026-12-25".into()),
            )
            .unwrap();
        assert_eq!(global_feed.events.len(), 2);
        assert_eq!(global_feed.scheduled_tasks.len(), 1);
        assert_eq!(global_feed.due_tasks.len(), 1);

        let space_feed = repo
            .list_calendar_feed(
                Some(space.id.clone()),
                1_700_000_000,
                1_700_010_000,
                Some("2026-12-20".into()),
                Some("2026-12-25".into()),
            )
            .unwrap();
        assert_eq!(space_feed.events.len(), 1);
        assert_eq!(space_feed.events[0].id, event.id);

        repo.delete_calendar_event(all_day.id).unwrap();
        assert_eq!(
            repo.list_calendar_events(None, None, None).unwrap().len(),
            1
        );

        // Deleting a Space cascades Space-scoped tasks and events while keeping global items.
        let global_event = repo
            .create_calendar_event(CreateCalendarEventInput {
                space_id: None,
                title: "Global Reminder".into(),
                description: None,
                start_at: 1_700_005_000,
                end_at: 1_700_006_000,
                all_day: Some(false),
                recurrence: None,
            })
            .unwrap();
        repo.delete_space(space.id).unwrap();
        let remaining_events = repo.list_calendar_events(None, None, None).unwrap();
        assert_eq!(remaining_events.len(), 1);
        assert_eq!(remaining_events[0].id, global_event.id);
        assert!(remaining_events[0].space_id.is_none());
        let remaining_tasks = repo.list_tasks(None, true).unwrap();
        assert_eq!(remaining_tasks.len(), 0);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn validation_rejects_invalid_dates_ranges_titles_and_spaces() {
        let (dir, repo) = temp_db("validation");

        assert!(
            repo.create_task(CreateTaskInput {
                space_id: None,
                title: "   ".into(),
                description: None,
                status: None,
                priority: None,
                due_date: None,
                scheduled_start: None,
                scheduled_end: None,
            })
            .is_err()
        );
        assert!(
            repo.create_task(CreateTaskInput {
                space_id: None,
                title: "Bad date".into(),
                description: None,
                status: None,
                priority: None,
                due_date: Some("2026-02-29".into()),
                scheduled_start: None,
                scheduled_end: None,
            })
            .is_err()
        );
        assert!(
            repo.create_task(CreateTaskInput {
                space_id: None,
                title: "Half range".into(),
                description: None,
                status: None,
                priority: None,
                due_date: None,
                scheduled_start: Some(100),
                scheduled_end: None,
            })
            .is_err()
        );
        assert!(
            repo.create_task(CreateTaskInput {
                space_id: Some("missing-space".into()),
                title: "Bad space".into(),
                description: None,
                status: None,
                priority: None,
                due_date: None,
                scheduled_start: None,
                scheduled_end: None,
            })
            .is_err()
        );
        assert!(
            repo.create_calendar_event(CreateCalendarEventInput {
                space_id: None,
                title: "Zero duration".into(),
                description: None,
                start_at: 500,
                end_at: 500,
                all_day: Some(false),
                recurrence: None,
            })
            .is_err()
        );

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn v4_migration_is_idempotent_and_preserves_existing_spaces() {
        let (dir, repo) = temp_db("migration");
        let space = repo.create_space("Calculus".into()).unwrap();
        let reopened = Repository::for_path(dir.join("vellum.sqlite3")).unwrap();
        let spaces = reopened.list_spaces(true).unwrap();
        assert_eq!(spaces.len(), 1);
        assert_eq!(spaces[0].id, space.id);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn v3_tasks_and_events_migrate_to_v4_without_losing_data() {
        let dir = std::env::temp_dir().join(format!("vellum-planning-v3-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("vellum.sqlite3");
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
                 INSERT INTO schema_migrations VALUES (1, 100), (2, 100), (3, 100);
                 CREATE TABLE spaces (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE app_preferences (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE workspaces (id TEXT PRIMARY KEY NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, name TEXT NOT NULL, version INTEGER NOT NULL, state_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_opened_at INTEGER NOT NULL);
                 CREATE TABLE study_sessions (id TEXT PRIMARY KEY NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, started_at INTEGER NOT NULL, ended_at INTEGER, source TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, due_at INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE calendar_events (id TEXT PRIMARY KEY NOT NULL, space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE, title TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 INSERT INTO spaces VALUES ('sp-1', 'Math', 0, '{}', 100, 100);
                 INSERT INTO tasks VALUES ('t-1', 'sp-1', 'Old Task', 1, 1700006400, '{}', 100, 200);
                 INSERT INTO calendar_events VALUES ('e-1', 'sp-1', 'Old Event', 1700000000, NULL, '{}', 100, 200);",
            )
            .unwrap();
        }
        let repo = Repository::for_path(db_path).unwrap();
        let task = repo.get_task("t-1".into()).unwrap().unwrap();
        assert_eq!(task.title, "Old Task");
        assert_eq!(task.status, TaskStatus::Completed);
        assert_eq!(task.priority, TaskPriority::None);
        assert_eq!(task.due_date.as_deref(), Some("2023-11-15"));
        assert_eq!(task.completed_at, Some(200));

        let event = repo.get_calendar_event("e-1".into()).unwrap().unwrap();
        assert_eq!(event.title, "Old Event");
        assert_eq!(event.start_at, 1_700_000_000);
        assert_eq!(event.end_at, 1_700_003_600);
        assert!(!event.all_day);

        std::fs::remove_dir_all(dir).ok();
    }
}
