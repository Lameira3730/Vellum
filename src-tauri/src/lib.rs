mod persistence;

use persistence::{Note, Repository, SaveWorkspaceLayoutInput, Space, UpdateSpaceInput, WorkspaceLayout};
use tauri::{Manager, State};

#[tauri::command]
fn list_spaces(repository: State<'_, Repository>, include_archived: bool) -> Result<Vec<Space>, String> {
    repository.list_spaces(include_archived)
}

#[tauri::command]
fn create_space(repository: State<'_, Repository>, name: String) -> Result<Space, String> {
    repository.create_space(name)
}

#[tauri::command]
fn update_space(repository: State<'_, Repository>, id: String, input: UpdateSpaceInput) -> Result<Space, String> {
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
fn get_workspace_layout(repository: State<'_, Repository>, space_id: String) -> Result<Option<WorkspaceLayout>, String> {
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
fn list_notes(repository: State<'_, Repository>, space_id: String) -> Result<Vec<Note>, String> { repository.list_notes(space_id) }
#[tauri::command]
fn create_note(repository: State<'_, Repository>, space_id: String, title: String) -> Result<Note, String> { repository.create_note(space_id, title) }
#[tauri::command]
fn save_note(repository: State<'_, Repository>, id: String, content: String) -> Result<Note, String> { repository.save_note(id, content) }

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            app.manage(Repository::initialize(app.handle())?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_spaces,
            create_space,
            update_space,
            archive_space,
            restore_space,
            delete_space,
            get_active_space_id,
            set_active_space,
            get_workspace_layout,
            save_workspace_layout,
            list_notes,
            create_note,
            save_note
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
