mod backup_equivalence;
pub mod backup_export;
pub mod backup_foundation;
pub mod backup_inspection;
pub mod backup_manifest;
pub mod backup_records;
mod backup_restore;
mod document_recovery;
pub mod legacy_snapshot;
mod library_control;
mod library_root;
pub mod managed_snapshot;
mod persistence;
mod planning;
mod snippet_config;
mod snapshot_commands;
pub mod snapshot_coordinator;
mod space_export;
mod space_import;
mod statistics;
mod themes;
mod tags;
mod note_templates;
mod configuration_schemes;
mod storage;

use persistence::{
    ActivityTrackingPreferences, CreatePdfAnnotationInput, CreateStudySessionInput, ManagedDocument, Note, PdfAnnotation, Repository,
    SaveStudyGoalInput, SaveWorkspaceInput, SaveWorkspaceLayoutInput, Space, StudyGoal,
    StudySession, StudySessionSegment, UpdateSpaceInput, UpdateStudySessionInput, Workspace,
    WorkspaceLayout,
};
use planning::{
    CalendarEvent, CalendarFeed, CreateCalendarEventInput, CreateTaskInput, DueReminder, Reminder, ReminderInput, Task,
    UpdateCalendarEventInput, UpdateTaskInput,
};
use space_export::{SpaceExportPreflight, SpaceExportRequest, SpaceExportResult};
use space_import::{
    SpaceImportInspection, SpaceImportPreflight, SpaceImportRequest, SpaceImportResult,
};
use statistics::{StatisticsBounds, StatisticsRequest, StudyStatistics};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, atomic::AtomicBool},
};
use tauri::Emitter;
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use tags::{Favorite, ResourceTag, SetResourceTagsInput, Tag};
use note_templates::NoteTemplate;

#[derive(Default)]
struct ExportControls(Mutex<HashMap<String, Arc<AtomicBool>>>);

#[derive(Default)]
struct QuitControls(AtomicBool);

#[tauri::command]
fn confirm_application_quit(app: tauri::AppHandle) {
    app.state::<QuitControls>().0.store(true, std::sync::atomic::Ordering::Release);
    app.exit(0);
}

#[tauri::command]
fn preflight_space_export(
    repository: State<'_, Repository>,
    request: SpaceExportRequest,
) -> Result<SpaceExportPreflight, String> {
    space_export::preflight(&repository, &request)
}

#[tauri::command]
fn preflight_space_export_destination(
    repository: State<'_, Repository>,
    request: SpaceExportRequest,
    destination: String,
) -> Result<SpaceExportPreflight, String> {
    let path = std::path::Path::new(&destination);
    if path
        .extension()
        .and_then(|value| value.to_str())
        .is_none_or(|value| !value.eq_ignore_ascii_case("vel"))
    {
        return Err("Choose a destination ending in .vel.".into());
    }
    if path.exists() {
        return Err("That destination already exists. Choose a new filename; Vellum never overwrites an export.".into());
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    let metadata = std::fs::metadata(parent)
        .map_err(|error| format!("The destination folder is unavailable: {error}"))?;
    if !metadata.is_dir() {
        return Err("Choose a destination inside an existing folder.".into());
    }
    if !metadata.permissions().readonly() {
        // Confirm that the selected filesystem reports enough free space for the staged archive.
        let estimate = space_export::preflight(&repository, &request)?.estimated_archive_bytes;
        let available = fs2::available_space(parent).map_err(|error| format!("Cannot check free space on this destination: {error}. Choose a local writable folder."))?;
        if available < estimate.saturating_add(1024 * 1024) {
            return Err("There may not be enough free space at this destination. Choose a folder with more available space.".into());
        }
    } else {
        return Err("This destination folder is read-only. Choose a writable local folder.".into());
    }
    space_export::preflight(&repository, &request)
}

#[tauri::command]
fn show_space_export_location(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let file = std::path::Path::new(&path);
    if file
        .extension()
        .and_then(|value| value.to_str())
        .is_none_or(|value| {
            !value.eq_ignore_ascii_case("vel") && !value.eq_ignore_ascii_case("velbackup")
        })
        || !file.is_file()
    {
        return Err("The exported file could not be found.".into());
    }
    let parent = file
        .parent()
        .ok_or("The export folder could not be found.")?;
    app.opener()
        .open_path(parent.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| format!("Could not open the export folder: {error}"))
}

#[tauri::command]
async fn export_space(
    app: tauri::AppHandle,
    repository: State<'_, Repository>,
    controls: State<'_, ExportControls>,
    request: SpaceExportRequest,
    destination: String,
) -> Result<SpaceExportResult, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = controls
            .0
            .lock()
            .map_err(|_| "Export control lock is unavailable.")?;
        if active.contains_key(&request.export_id) {
            return Err("An export with this ID is already running.".into());
        }
        active.insert(request.export_id.clone(), cancel.clone());
    }
    let repository = repository.inner().clone();
    let request_id = request.export_id.clone();
    let path = std::path::PathBuf::from(destination);
    let result = tauri::async_runtime::spawn_blocking(move || {
        space_export::export(&repository, &request, &path, &cancel, |progress| {
            let _ = app.emit("vellum:space-export-progress", progress);
        })
    })
    .await;
    controls
        .0
        .lock()
        .map_err(|_| "Export control lock is unavailable.")?
        .remove(&request_id);
    result.map_err(|error| error.to_string())?
}

#[tauri::command]
fn cancel_space_export(
    controls: State<'_, ExportControls>,
    export_id: String,
) -> Result<bool, String> {
    let active = controls
        .0
        .lock()
        .map_err(|_| "Export control lock is unavailable.")?;
    if let Some(cancel) = active.get(&export_id) {
        cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn inspect_space_import(request: SpaceImportRequest) -> Result<SpaceImportInspection, String> {
    space_import::inspect(&request)
}

#[tauri::command]
fn preflight_space_import(
    repository: State<'_, Repository>,
    request: SpaceImportRequest,
) -> Result<SpaceImportPreflight, String> {
    space_import::preflight(&repository, &request)
}

#[tauri::command]
async fn import_space(
    app: tauri::AppHandle,
    repository: State<'_, Repository>,
    controls: State<'_, ExportControls>,
    request: SpaceImportRequest,
) -> Result<SpaceImportResult, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = controls
            .0
            .lock()
            .map_err(|_| "Import control lock is unavailable.")?;
        if active.contains_key(&request.import_id) {
            return Err("An operation with this ID is already running.".into());
        }
        active.insert(request.import_id.clone(), cancel.clone());
    }
    let repository = repository.inner().clone();
    let request_id = request.import_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        space_import::import(&repository, &request, &cancel, |progress| {
            let _ = app.emit("vellum:space-import-progress", progress);
        })
    })
    .await;
    controls
        .0
        .lock()
        .map_err(|_| "Import control lock is unavailable.")?
        .remove(&request_id);
    result.map_err(|error| error.to_string())?
}

#[tauri::command]
fn cancel_space_import(
    controls: State<'_, ExportControls>,
    import_id: String,
) -> Result<bool, String> {
    let active = controls
        .0
        .lock()
        .map_err(|_| "Import control lock is unavailable.")?;
    if let Some(cancel) = active.get(&import_id) {
        cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn get_study_statistics(
    repository: State<'_, Repository>,
    request: StatisticsRequest,
) -> Result<StudyStatistics, String> {
    repository.study_statistics(request)
}
#[tauri::command]
fn get_study_statistics_bounds(
    repository: State<'_, Repository>,
    space_id: Option<String>,
) -> Result<StatisticsBounds, String> {
    repository.study_statistics_bounds(space_id)
}
#[tauri::command]
fn create_study_goal(
    repository: State<'_, Repository>,
    input: SaveStudyGoalInput,
) -> Result<StudyGoal, String> {
    repository.create_study_goal(input)
}
#[tauri::command]
fn update_study_goal(
    repository: State<'_, Repository>,
    id: String,
    input: SaveStudyGoalInput,
) -> Result<StudyGoal, String> {
    repository.update_study_goal(id, input)
}
#[tauri::command]
fn set_study_goal_enabled(
    repository: State<'_, Repository>,
    id: String,
    enabled: bool,
) -> Result<StudyGoal, String> {
    repository.set_study_goal_enabled(id, enabled)
}
#[tauri::command]
fn list_study_goals(repository: State<'_, Repository>) -> Result<Vec<StudyGoal>, String> {
    repository.list_study_goals()
}
#[tauri::command]
fn delete_study_goal(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_study_goal(id)
}

#[tauri::command]
fn list_spaces(
    repository: State<'_, Repository>,
    include_archived: bool,
) -> Result<Vec<Space>, String> {
    repository.list_spaces(include_archived)
}

#[tauri::command]
fn create_space(repository: State<'_, Repository>, name: String) -> Result<Space, String> {
    repository.create_space(name)
}

#[tauri::command]
fn update_space(
    repository: State<'_, Repository>,
    id: String,
    input: UpdateSpaceInput,
) -> Result<Space, String> {
    repository.update_space(id, input)
}

#[tauri::command]
fn archive_space(repository: State<'_, Repository>, id: String) -> Result<Space, String> {
    repository.set_archived(id, true)
}

#[tauri::command]
fn restore_space(repository: State<'_, Repository>, id: String) -> Result<Space, String> {
    repository.set_archived(id, false)
}

#[tauri::command]
fn delete_space(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_space(id)
}

#[tauri::command]
fn get_active_space_id(repository: State<'_, Repository>) -> Result<Option<String>, String> {
    repository.active_space_id()
}

#[tauri::command]
fn set_active_space(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.set_active_space(id)
}

#[tauri::command]
fn get_view_preferences(
    repository: State<'_, Repository>,
    key: String,
) -> Result<Option<String>, String> {
    repository.view_preferences(key)
}

#[tauri::command]
fn save_view_preferences(
    repository: State<'_, Repository>,
    key: String,
    value: String,
) -> Result<(), String> {
    repository.save_view_preferences(key, value)
}

#[tauri::command]
fn create_study_session(
    repository: State<'_, Repository>,
    input: CreateStudySessionInput,
) -> Result<StudySession, String> {
    repository.create_study_session(input)
}
#[tauri::command]
fn update_study_session(
    repository: State<'_, Repository>,
    id: String,
    input: UpdateStudySessionInput,
) -> Result<StudySession, String> {
    repository.update_study_session(id, input)
}
#[tauri::command]
fn complete_study_session(
    repository: State<'_, Repository>,
    id: String,
    ended_at: Option<i64>,
) -> Result<StudySession, String> {
    repository.complete_study_session(id, ended_at)
}
#[tauri::command]
fn get_study_session(
    repository: State<'_, Repository>,
    id: String,
) -> Result<Option<StudySession>, String> {
    repository.get_study_session(id)
}
#[tauri::command]
fn list_study_sessions(
    repository: State<'_, Repository>,
    range_start: Option<i64>,
    range_end: Option<i64>,
    space_id: Option<String>,
) -> Result<Vec<StudySession>, String> {
    repository.list_study_sessions(range_start, range_end, space_id)
}
#[tauri::command]
fn list_recent_study_sessions(
    repository: State<'_, Repository>,
    limit: u32,
    space_id: Option<String>,
) -> Result<Vec<StudySession>, String> {
    repository.list_recent_study_sessions(limit, space_id)
}
#[tauri::command]
fn delete_study_session(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_study_session(id)
}
#[tauri::command]
fn delete_all_study_sessions(repository: State<'_, Repository>) -> Result<(), String> {
    repository.delete_all_study_sessions()
}
#[tauri::command]
fn recover_interrupted_study_sessions(repository: State<'_, Repository>) -> Result<usize, String> {
    repository.recover_interrupted_study_sessions()
}
#[tauri::command]
fn start_study_session_segment(
    repository: State<'_, Repository>,
    session_id: String,
    started_at: i64,
) -> Result<StudySessionSegment, String> {
    repository.start_study_session_segment(session_id, started_at)
}
#[tauri::command]
fn checkpoint_study_session_segment(
    repository: State<'_, Repository>,
    session_id: String,
    checkpoint_at: i64,
) -> Result<(), String> {
    repository.checkpoint_study_session_segment(session_id, checkpoint_at)
}
#[tauri::command]
fn close_study_session_segment(
    repository: State<'_, Repository>,
    session_id: String,
    ended_at: i64,
) -> Result<(), String> {
    repository.close_study_session_segment(session_id, ended_at)
}
#[tauri::command]
fn get_activity_tracking_preferences(
    repository: State<'_, Repository>,
) -> Result<ActivityTrackingPreferences, String> {
    repository.activity_tracking_preferences()
}
#[tauri::command]
fn save_activity_tracking_preferences(
    repository: State<'_, Repository>,
    preferences: ActivityTrackingPreferences,
) -> Result<(), String> {
    repository.save_activity_tracking_preferences(preferences)
}

#[tauri::command]
async fn apply_window_appearance(
    window: WebviewWindow,
    material: String,
    blur_level: u8,
    theme: String,
) -> Result<String, String> {
    if theme != "light" && theme != "dark" {
        return Err("Unsupported appearance theme.".into());
    }
    if material != "solid" && material != "translucent" {
        return Err("Unsupported background mode.".into());
    }
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let main_thread_window = window.clone();
    window
        .run_on_main_thread(move || {
            let result = apply_window_appearance_on_main_thread(
                &main_thread_window,
                material,
                blur_level,
                theme,
            );
            let _ = sender.send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver.recv().map_err(|error| error.to_string())?
}

fn apply_window_appearance_on_main_thread(
    window: &WebviewWindow,
    material: String,
    blur_level: u8,
    theme: String,
) -> Result<String, String> {
    window
        .set_theme(Some(if theme == "dark" {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }))
        .map_err(|error| error.to_string())?;
    if material == "solid" {
        #[cfg(target_os = "macos")]
        window_vibrancy::clear_vibrancy(window).map_err(|error| error.to_string())?;
        #[cfg(target_os = "windows")]
        {
            let _ = window_vibrancy::clear_acrylic(window);
            let _ = window_vibrancy::clear_blur(window);
        }
        let color = if theme == "dark" {
            tauri::window::Color(32, 32, 32, 255)
        } else {
            tauri::window::Color(250, 250, 250, 255)
        };
        window
            .set_background_color(Some(color))
            .map_err(|error| error.to_string())?;
        return Ok("solid".into());
    }

    window
        .set_background_color(Some(tauri::window::Color(0, 0, 0, 0)))
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState, apply_vibrancy};
        window_vibrancy::clear_vibrancy(window).map_err(|error| error.to_string())?;
        if blur_level == 0 {
            return Ok("translucent:no-blur".into());
        }
        if blur_level > 20 {
            return Err("Unsupported blur amount.".into());
        }
        let effect = match blur_level {
            1..=6 => NSVisualEffectMaterial::Sidebar,
            7..=13 => NSVisualEffectMaterial::WindowBackground,
            14..=20 => NSVisualEffectMaterial::HudWindow,
            _ => unreachable!(),
        };
        apply_vibrancy(window, effect, Some(NSVisualEffectState::Active), None)
            .map_err(|error| error.to_string())?;
        Ok(format!("macos:blur-level-{blur_level}"))
    }

    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::clear_acrylic(window);
        let _ = window_vibrancy::clear_blur(window);
        if blur_level > 20 {
            return Err("Unsupported blur amount.".into());
        }
        if blur_level == 0 {
            return Ok("translucent:no-blur".into());
        }
        window_vibrancy::apply_acrylic(window, None).map_err(|error| error.to_string())?;
        return Ok("windows:native-blur".into());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, blur_level);
        Err("Native translucent backgrounds are not supported on this platform.".into())
    }
}

#[tauri::command]
fn list_user_themes(app: tauri::AppHandle) -> Result<Vec<themes::InstalledTheme>, String> {
    themes::list_user_themes(&app)
}

#[tauri::command]
fn read_installed_theme_css(app: tauri::AppHandle, id: String) -> Result<String, String> {
    themes::read_installed_theme_css(&app, id)
}

#[tauri::command]
fn inspect_theme_package(path: String) -> Result<themes::ThemePackageInfo, String> {
    themes::inspect_theme_package(path)
}

#[tauri::command]
fn install_theme_package(
    app: tauri::AppHandle,
    path: String,
    replace: bool,
    import_scheme: bool,
    gate: State<'_, backup_foundation::WriterGate>,
) -> Result<themes::ThemeManifest, String> {
    themes::install_theme(
        &app.state::<library_root::LibraryRoot>(),
        &gate,
        path,
        replace,
        import_scheme,
    )
}

#[tauri::command]
fn remove_installed_theme(
    app: tauri::AppHandle,
    id: String,
    gate: State<'_, backup_foundation::WriterGate>,
) -> Result<(), String> {
    themes::remove_theme(&app.state::<library_root::LibraryRoot>(), &gate, id)
}

#[tauri::command]
fn export_installed_theme(app: tauri::AppHandle, id: String, path: String) -> Result<(), String> {
    themes::export_theme(&app, id, path)
}

#[tauri::command]
fn export_theme_template(app: tauri::AppHandle, path: String) -> Result<(), String> {
    themes::export_theme_template(&app.state::<library_root::LibraryRoot>(), path)
}

#[tauri::command]
fn save_custom_wallpaper(
    app: tauri::AppHandle,
    path: String,
    gate: State<'_, backup_foundation::WriterGate>,
) -> Result<String, String> {
    themes::save_custom_wallpaper(&app.state::<library_root::LibraryRoot>(), &gate, path)
}

#[tauri::command]
fn list_user_css_snippets(app: tauri::AppHandle) -> Result<Vec<themes::UserCssSnippet>, String> {
    themes::list_user_css_snippets(&app)
}

#[tauri::command]
fn import_user_css_snippet(
    app: tauri::AppHandle,
    path: String,
    gate: State<'_, backup_foundation::WriterGate>,
) -> Result<themes::UserCssSnippet, String> {
    themes::import_user_css_snippet(&app.state::<library_root::LibraryRoot>(), &gate, path)
}

#[tauri::command]
fn read_user_css_snippet(app: tauri::AppHandle, id: String) -> Result<String, String> {
    themes::read_user_css_snippet(&app, id)
}

#[tauri::command]
fn remove_user_css_snippet(
    app: tauri::AppHandle,
    id: String,
    gate: State<'_, backup_foundation::WriterGate>,
) -> Result<(), String> {
    themes::remove_user_css_snippet(&app.state::<library_root::LibraryRoot>(), &gate, id)
}

#[tauri::command]
fn export_user_css_snippet(
    app: tauri::AppHandle,
    id: String,
    path: String,
    values: Option<serde_json::Map<String, serde_json::Value>>,
) -> Result<(), String> {
    themes::export_user_css_snippet(&app.state::<library_root::LibraryRoot>(), id, path, values)
}

#[tauri::command]
fn open_user_css_snippets_folder(app: tauri::AppHandle) -> Result<(), String> {
    let path = themes::user_css_snippets_directory(&app)?;
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| format!("Unable to open CSS snippets folder: {error}"))
}

#[tauri::command]
async fn get_storage_report(app: tauri::AppHandle, repository: State<'_, Repository>) -> Result<storage::StorageReport, String> {
    let repository = repository.inner().clone();
    tauri::async_runtime::spawn_blocking(move || repository.storage_report(|progress| { let _ = app.emit("vellum:storage-scan-progress", progress); }))
        .await.map_err(|error| format!("Storage scan worker failed: {error}"))?
}

#[tauri::command]
fn open_library_folder(app: tauri::AppHandle, repository: State<'_, Repository>) -> Result<(), String> {
    app.opener().open_path(repository.data_root().to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| format!("Unable to open the library folder: {error}"))
}

#[tauri::command]
fn clear_storage_temporary_files(repository: State<'_, Repository>) -> Result<u64, String> {
    repository.clear_storage_temporary_files()
}

#[tauri::command]
fn delete_storage_orphan(repository: State<'_, Repository>, relative: String) -> Result<(), String> {
    repository.delete_storage_orphan(relative)
}

#[tauri::command]
fn delete_previous_library(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_previous_library(id)
}

#[tauri::command]
fn open_previous_library(app: tauri::AppHandle, repository: State<'_, Repository>, id: String) -> Result<(), String> {
    let (libraries, _) = repository.previous_libraries()?;
    let item = libraries.iter().find(|item| item.id == id).ok_or("Previous library is no longer available.")?;
    app.opener().open_path(item.path.clone(), None::<String>)
        .map_err(|error| format!("Unable to reveal the previous library: {error}"))
}

#[tauri::command]
fn inspect_configuration_scheme(path: String) -> Result<configuration_schemes::SchemePreview, String> { configuration_schemes::inspect(path) }
#[tauri::command]
fn export_configuration_scheme(path: String, document: serde_json::Value, preview_path: Option<String>) -> Result<(), String> { configuration_schemes::export(path, document, preview_path) }
#[tauri::command]
fn import_configuration_scheme(app: tauri::AppHandle, path: String) -> Result<configuration_schemes::InstalledScheme, String> { configuration_schemes::import(&app.state::<library_root::LibraryRoot>(), &app.state::<backup_foundation::WriterGate>(), path) }
#[tauri::command]
fn list_configuration_schemes(app: tauri::AppHandle) -> Result<Vec<configuration_schemes::InstalledScheme>, String> { configuration_schemes::list(&app.state::<library_root::LibraryRoot>()) }
#[tauri::command]
fn get_configuration_scheme(app: tauri::AppHandle, id: String) -> Result<configuration_schemes::SchemeDocument, String> { configuration_schemes::get(&app.state::<library_root::LibraryRoot>(), id) }
#[tauri::command]
fn rename_configuration_scheme(app: tauri::AppHandle, id: String, name: String) -> Result<(), String> { configuration_schemes::rename(&app.state::<library_root::LibraryRoot>(), &app.state::<backup_foundation::WriterGate>(), id, name) }
#[tauri::command]
fn remove_configuration_scheme(app: tauri::AppHandle, id: String) -> Result<(), String> { configuration_schemes::remove(&app.state::<library_root::LibraryRoot>(), &app.state::<backup_foundation::WriterGate>(), id) }
#[tauri::command]
fn apply_configuration_scheme(repository: State<'_, Repository>, categories: serde_json::Value, space_ids: Vec<String>) -> Result<(), String> { configuration_schemes::apply(&repository, categories, space_ids) }
#[tauri::command]
fn restore_previous_configuration(repository: State<'_, Repository>) -> Result<bool, String> { configuration_schemes::restore_previous(&repository) }

#[tauri::command]
fn get_workspace_layout(
    repository: State<'_, Repository>,
    space_id: String,
) -> Result<Option<WorkspaceLayout>, String> {
    repository.workspace_layout(space_id)
}

#[tauri::command]
fn save_workspace_layout(
    repository: State<'_, Repository>,
    space_id: String,
    input: SaveWorkspaceLayoutInput,
) -> Result<WorkspaceLayout, String> {
    repository.save_workspace_layout(space_id, input)
}
#[tauri::command]
fn list_workspaces(
    repository: State<'_, Repository>,
    space_id: String,
) -> Result<Vec<Workspace>, String> {
    repository.list_workspaces(space_id)
}
#[tauri::command]
fn create_workspace(
    repository: State<'_, Repository>,
    space_id: String,
    name: String,
) -> Result<Workspace, String> {
    repository.create_workspace(space_id, name)
}
#[tauri::command]
fn get_workspace(
    repository: State<'_, Repository>,
    id: String,
) -> Result<Option<Workspace>, String> {
    repository.workspace(id)
}
#[tauri::command]
fn rename_workspace(
    repository: State<'_, Repository>,
    id: String,
    name: String,
) -> Result<Workspace, String> {
    repository.rename_workspace(id, name)
}
#[tauri::command]
fn save_workspace_state(
    repository: State<'_, Repository>,
    id: String,
    input: SaveWorkspaceInput,
) -> Result<Workspace, String> {
    repository.save_workspace_state(id, input)
}
#[tauri::command]
fn delete_workspace(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_workspace(id)
}
#[tauri::command]
fn get_last_opened_workspace(
    repository: State<'_, Repository>,
    space_id: String,
) -> Result<Option<Workspace>, String> {
    repository.last_opened_workspace(space_id)
}
#[tauri::command]
fn set_last_opened_workspace(
    repository: State<'_, Repository>,
    space_id: String,
    workspace_id: String,
) -> Result<Workspace, String> {
    repository.set_last_opened_workspace(space_id, workspace_id)
}
#[tauri::command]
fn list_notes(repository: State<'_, Repository>, space_id: String) -> Result<Vec<Note>, String> {
    repository.list_notes(space_id)
}
#[tauri::command]
fn create_note(
    repository: State<'_, Repository>,
    space_id: String,
    title: String,
) -> Result<Note, String> {
    repository.create_note(space_id, title)
}
#[tauri::command]
fn import_notes(
    repository: State<'_, Repository>,
    space_id: String,
    source_paths: Vec<String>,
) -> Result<Vec<Note>, String> {
    repository.import_notes(space_id, source_paths)
}
#[tauri::command]
fn recover_document(
    repository: State<'_, Repository>,
    space_id: String,
    id: String,
    path: String,
    accepted_hash: Option<String>,
) -> Result<document_recovery::RecoveryResult, String> {
    document_recovery::recover(
        &repository,
        &space_id,
        &id,
        std::path::Path::new(&path),
        accepted_hash.as_deref(),
    )
}
#[tauri::command]
fn recover_document_root(
    repository: State<'_, Repository>,
    space_id: String,
    root_id: String,
    path: String,
) -> Result<document_recovery::RootRecoveryResult, String> {
    document_recovery::recover_root(
        &repository,
        &space_id,
        &root_id,
        std::path::Path::new(&path),
    )
}
#[tauri::command]
fn list_documents(
    repository: State<'_, Repository>,
    space_id: String,
) -> Result<Vec<ManagedDocument>, String> {
    repository.list_documents(space_id)
}
#[tauri::command]
fn import_documents(
    repository: State<'_, Repository>,
    space_id: String,
    source_paths: Vec<String>,
) -> Result<Vec<ManagedDocument>, String> {
    repository.import_documents(space_id, source_paths)
}
#[tauri::command]
fn insert_note_image(repository: State<'_, Repository>, note_id: String, bytes: Vec<u8>) -> Result<String, String> {
    repository.insert_note_image(note_id, bytes)
}
#[tauri::command]
fn insert_note_image_path(repository: State<'_, Repository>, note_id: String, path: String) -> Result<String, String> {
    repository.insert_note_image_path(note_id, path)
}
#[tauri::command]
fn read_note_image(repository: State<'_, Repository>, note_id: String, hash: String) -> Result<Vec<u8>, String> {
    repository.read_note_image(note_id, hash)
}
#[tauri::command]
fn open_managed_document(
    app: tauri::AppHandle,
    repository: State<'_, Repository>,
    id: String,
) -> Result<(), String> {
    let path = repository.managed_document_path(id)?;
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| format!("Unable to open managed document: {error}"))
}
#[tauri::command]
fn read_managed_document(repository: State<'_, Repository>, id: String) -> Result<Vec<u8>, String> {
    repository.read_managed_document(id)
}
#[tauri::command]
fn rename_document(
    repository: State<'_, Repository>,
    id: String,
    title: String,
) -> Result<ManagedDocument, String> {
    repository.rename_document(id, title)
}
#[tauri::command]
fn list_pdf_annotations(repository: State<'_, Repository>, document_id: String) -> Result<Vec<PdfAnnotation>, String> { repository.list_pdf_annotations(document_id) }
#[tauri::command]
fn create_pdf_annotation(repository: State<'_, Repository>, input: CreatePdfAnnotationInput) -> Result<PdfAnnotation, String> { repository.create_pdf_annotation(input) }
#[tauri::command]
fn update_pdf_annotation(repository: State<'_, Repository>, id: String, color: String, comment: String) -> Result<PdfAnnotation, String> { repository.update_pdf_annotation(id, color, comment) }
#[tauri::command]
fn delete_pdf_annotation(repository: State<'_, Repository>, id: String) -> Result<(), String> { repository.delete_pdf_annotation(id) }
#[tauri::command]
fn save_note(
    repository: State<'_, Repository>,
    id: String,
    content: String,
) -> Result<Note, String> {
    repository.save_note(id, content)
}
#[tauri::command]
fn remove_resource_from_space(repository: State<'_, Repository>, kind: String, id: String, space_id: String) -> Result<(), String> { repository.remove_resource_from_space(kind, id, space_id) }
#[tauri::command]
fn delete_resource_from_library(repository: State<'_, Repository>, kind: String, id: String) -> Result<(), String> { repository.delete_resource_from_library(kind, id) }
#[tauri::command]
fn rename_note(
    repository: State<'_, Repository>,
    id: String,
    title: String,
) -> Result<Note, String> {
    repository.rename_note(id, title)
}
#[tauri::command]
fn list_tasks(
    repository: State<'_, Repository>,
    space_id: Option<String>,
    include_completed: bool,
) -> Result<Vec<Task>, String> {
    repository.list_tasks(space_id, include_completed)
}
#[tauri::command]
fn get_task(repository: State<'_, Repository>, id: String) -> Result<Option<Task>, String> {
    repository.get_task(id)
}
#[tauri::command]
fn create_task(repository: State<'_, Repository>, input: CreateTaskInput) -> Result<Task, String> {
    repository.create_task(input)
}
#[tauri::command]
fn update_task(
    repository: State<'_, Repository>,
    id: String,
    input: UpdateTaskInput,
) -> Result<Task, String> {
    repository.update_task(id, input)
}
#[tauri::command]
fn delete_task(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_task(id)
}
#[tauri::command]
fn list_calendar_events(
    repository: State<'_, Repository>,
    space_id: Option<String>,
    range_start: Option<i64>,
    range_end: Option<i64>,
) -> Result<Vec<CalendarEvent>, String> {
    repository.list_calendar_events(space_id, range_start, range_end)
}
#[tauri::command]
fn get_calendar_event(
    repository: State<'_, Repository>,
    id: String,
) -> Result<Option<CalendarEvent>, String> {
    repository.get_calendar_event(id)
}
#[tauri::command]
fn create_calendar_event(
    repository: State<'_, Repository>,
    input: CreateCalendarEventInput,
) -> Result<CalendarEvent, String> {
    repository.create_calendar_event(input)
}
#[tauri::command]
fn update_calendar_event(
    repository: State<'_, Repository>,
    id: String,
    input: UpdateCalendarEventInput,
) -> Result<CalendarEvent, String> {
    repository.update_calendar_event(id, input)
}
#[tauri::command]
fn split_calendar_event_series(repository: State<'_, Repository>, id: String, end_date: String, input: CreateCalendarEventInput) -> Result<CalendarEvent, String> { repository.split_calendar_event_series(id, end_date, input) }
#[tauri::command]
fn delete_calendar_event(repository: State<'_, Repository>, id: String) -> Result<(), String> {
    repository.delete_calendar_event(id)
}
#[tauri::command]
fn list_tags(repository: State<'_, Repository>) -> Result<Vec<Tag>, String> { repository.list_tags() }
#[tauri::command]
fn list_resource_tags(repository: State<'_, Repository>) -> Result<Vec<ResourceTag>, String> { repository.list_resource_tags() }
#[tauri::command]
fn list_favorites(repository: State<'_, Repository>) -> Result<Vec<Favorite>, String> { repository.list_favorites() }
#[tauri::command]
fn create_tag(repository: State<'_, Repository>, name: String, color: String) -> Result<Tag, String> { repository.create_tag(name, color) }
#[tauri::command]
fn rename_tag(repository: State<'_, Repository>, id: String, name: String, color: String) -> Result<Tag, String> { repository.rename_tag(id, name, color) }
#[tauri::command]
fn merge_tags(repository: State<'_, Repository>, source_id: String, target_id: String) -> Result<(), String> { repository.merge_tags(source_id, target_id) }
#[tauri::command]
fn delete_tag(repository: State<'_, Repository>, id: String) -> Result<(), String> { repository.delete_tag(id) }
#[tauri::command]
fn set_resource_tags(repository: State<'_, Repository>, input: SetResourceTagsInput) -> Result<Vec<ResourceTag>, String> { repository.set_resource_tags(input) }
#[tauri::command]
fn set_favorite(repository: State<'_, Repository>, kind: String, id: String, favorite: bool) -> Result<(), String> { repository.set_favorite(kind, id, favorite) }
#[tauri::command]
fn list_note_templates(repository: State<'_, Repository>, space_id: Option<String>) -> Result<Vec<NoteTemplate>, String> { repository.list_note_templates(space_id) }
#[tauri::command]
fn create_note_template(repository: State<'_, Repository>, space_id: Option<String>, title: String, content: String) -> Result<NoteTemplate, String> { repository.create_note_template(space_id, title, content) }
#[tauri::command]
fn update_note_template(repository: State<'_, Repository>, id: String, space_id: Option<String>, title: String, content: String) -> Result<NoteTemplate, String> { repository.update_note_template(id, space_id, title, content) }
#[tauri::command]
fn duplicate_note_template(repository: State<'_, Repository>, id: String, title: String) -> Result<NoteTemplate, String> { repository.duplicate_note_template(id, title) }
#[tauri::command]
fn delete_note_template(repository: State<'_, Repository>, id: String) -> Result<(), String> { repository.delete_note_template(id) }
#[tauri::command]
fn set_note_template_favorite(repository: State<'_, Repository>, id: String, favorite: bool) -> Result<(), String> { repository.set_note_template_favorite(id, favorite) }
#[tauri::command]
fn mark_note_template_used(repository: State<'_, Repository>, id: String) -> Result<(), String> { repository.mark_note_template_used(id) }
#[tauri::command]
fn import_note_templates(repository: State<'_, Repository>, space_id: Option<String>, paths: Vec<String>) -> Result<Vec<NoteTemplate>, String> { repository.import_note_templates(space_id, paths) }
#[tauri::command]
fn export_note_template(repository: State<'_, Repository>, id: String, path: String) -> Result<(), String> { repository.export_note_template(id, path) }
#[tauri::command]
fn list_reminders(repository: State<'_, Repository>, item_kind: String, item_id: String) -> Result<Vec<Reminder>, String> { repository.list_reminders(item_kind, item_id) }
#[tauri::command]
fn replace_reminders(repository: State<'_, Repository>, item_kind: String, item_id: String, reminders: Vec<ReminderInput>) -> Result<Vec<Reminder>, String> { repository.replace_reminders(item_kind, item_id, reminders) }
#[tauri::command]
fn due_reminders(repository: State<'_, Repository>, at: i64, grace_seconds: i64) -> Result<Vec<DueReminder>, String> { repository.due_reminders(at, grace_seconds) }
#[tauri::command]
fn mark_reminder_delivered(repository: State<'_, Repository>, id: String) -> Result<(), String> { repository.mark_reminder_delivered(id) }
#[tauri::command]
fn reschedule_task_relative_reminders(repository: State<'_, Repository>, id: String, anchor_at: Option<i64>) -> Result<(), String> { repository.reschedule_task_relative_reminders(id, anchor_at) }
#[tauri::command]
fn list_calendar_feed(
    repository: State<'_, Repository>,
    space_id: Option<String>,
    range_start: i64,
    range_end: i64,
    due_date_start: Option<String>,
    due_date_end: Option<String>,
) -> Result<CalendarFeed, String> {
    repository.list_calendar_feed(
        space_id,
        range_start,
        range_end,
        due_date_start,
        due_date_end,
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let legacy_root = library_root::LibraryRoot::resolve(app.handle())?;
            let library_control = library_control::LibraryControl::open(legacy_root)?;
            let library_root = library_control.active_root()?;
            library_control.recover_abandoned_snapshots()?;
            library_root.configure_theme_asset_scope(|path, recursive| {
                app.asset_protocol_scope().allow_directory(path, recursive)
            })?;
            let writer_gate = backup_foundation::WriterGate::default();
            themes::initialize_directories(&library_root, &writer_gate)?;
            let repository = Repository::initialize(&library_root, writer_gate.clone())?;
            space_import::recover(&repository)?;
            library_control.mark_initialized()?;
            app.manage(writer_gate);
            app.manage(QuitControls::default());
            app.manage(library_control);
            app.manage(library_root);
            app.manage(repository);
            app.manage(ExportControls::default());
            app.manage(snapshot_commands::SnapshotControls::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            snapshot_commands::dispose_library_snapshot,
            snapshot_commands::create_library_backup,
            snapshot_commands::cancel_library_backup,
            snapshot_commands::begin_snapshot_preparation,
            snapshot_commands::execute_library_snapshot,
            snapshot_commands::cancel_library_snapshot,
            snapshot_commands::release_snapshot_preparation,
            snapshot_commands::validate_library_backup,
            snapshot_commands::restore_library_backup,
            snapshot_commands::restart_after_library_restore,
            preflight_space_export,
            preflight_space_export_destination,
            show_space_export_location,
            export_space,
            cancel_space_export,
            inspect_space_import,
            preflight_space_import,
            import_space,
            cancel_space_import,
            list_spaces,
            create_space,
            update_space,
            archive_space,
            restore_space,
            delete_space,
            get_active_space_id,
            set_active_space,
            get_view_preferences,
            save_view_preferences,
            create_study_session,
            update_study_session,
            complete_study_session,
            get_study_session,
            list_study_sessions,
            list_recent_study_sessions,
            delete_study_session,
            delete_all_study_sessions,
            recover_interrupted_study_sessions,
            start_study_session_segment,
            checkpoint_study_session_segment,
            close_study_session_segment,
            get_study_statistics,
            get_study_statistics_bounds,
            create_study_goal,
            update_study_goal,
            set_study_goal_enabled,
            list_study_goals,
            delete_study_goal,
            get_activity_tracking_preferences,
            save_activity_tracking_preferences,
            apply_window_appearance,
            list_user_themes,
            read_installed_theme_css,
            inspect_theme_package,
            install_theme_package,
            remove_installed_theme,
            export_installed_theme,
            export_theme_template,
            save_custom_wallpaper,
            list_user_css_snippets,
            import_user_css_snippet,
            read_user_css_snippet,
            remove_user_css_snippet,
            export_user_css_snippet,
            open_user_css_snippets_folder,
            get_storage_report,
            open_library_folder,
            clear_storage_temporary_files,
            delete_storage_orphan,
            delete_previous_library,
            open_previous_library,
            inspect_configuration_scheme,
            export_configuration_scheme,
            import_configuration_scheme,
            list_configuration_schemes,
            get_configuration_scheme,
            rename_configuration_scheme,
            remove_configuration_scheme,
            apply_configuration_scheme,
            restore_previous_configuration,
            get_workspace_layout,
            save_workspace_layout,
            list_workspaces,
            create_workspace,
            get_workspace,
            rename_workspace,
            save_workspace_state,
            delete_workspace,
            get_last_opened_workspace,
            set_last_opened_workspace,
            list_notes,
            create_note,
            import_notes,
            list_documents,
            recover_document,
            recover_document_root,
            import_documents,
            insert_note_image,
            insert_note_image_path,
            read_note_image,
            open_managed_document,
            read_managed_document,
            rename_document,
            list_pdf_annotations,
            create_pdf_annotation,
            update_pdf_annotation,
            delete_pdf_annotation,
            save_note,
            remove_resource_from_space,
            delete_resource_from_library,
            rename_note,
            list_tasks,
            get_task,
            create_task,
            update_task,
            delete_task,
            list_calendar_events,
            get_calendar_event,
            create_calendar_event,
            update_calendar_event,
            split_calendar_event_series,
            delete_calendar_event,
            list_tags,
            list_resource_tags,
            list_favorites,
            create_tag,
            rename_tag,
            merge_tags,
            delete_tag,
            set_resource_tags,
            set_favorite,
            list_note_templates,
            create_note_template,
            update_note_template,
            duplicate_note_template,
            delete_note_template,
            set_note_template_favorite,
            mark_note_template_used,
            import_note_templates,
            export_note_template,
            list_reminders,
            replace_reminders,
            due_reminders,
            mark_reminder_delivered,
            reschedule_task_relative_reminders,
            list_calendar_feed,
            confirm_application_quit
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                let approved = _app
                    .state::<QuitControls>()
                    .0
                    .swap(false, std::sync::atomic::Ordering::AcqRel);
                if !approved {
                    api.prevent_exit();
                    let _ = _app.emit("vellum://quit-requested", ());
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            #[cfg(debug_assertions)]
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = event
            {
                eprintln!("[vellum-close] native window destroyed: {label}");
            }
        });
}
