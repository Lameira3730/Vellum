import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { snapshotPreparation, type FlushPermit, type TrackerOperationPermit } from "./snapshotPreparation.ts";

// Commands which mutate the local library. Reads and cancellation stay available.
const writes = new Set([
  "create_space", "update_space", "archive_space", "restore_space", "delete_space", "set_active_space",
  "insert_note_image", "insert_note_image_path", "create_note", "import_notes", "save_note", "rename_note", "import_documents", "rename_document", "recover_document", "recover_document_root", "remove_resource_from_space", "delete_resource_from_library",
  "create_pdf_annotation", "update_pdf_annotation", "delete_pdf_annotation",
  "save_workspace_layout", "create_workspace", "rename_workspace", "save_workspace_state", "delete_workspace", "set_last_opened_workspace",
  "create_task", "update_task", "delete_task", "create_calendar_event", "update_calendar_event", "delete_calendar_event", "split_calendar_event_series",
  "replace_reminders", "mark_reminder_delivered", "reschedule_task_relative_reminders",
  "create_tag", "rename_tag", "merge_tags", "delete_tag", "set_resource_tags", "set_favorite",
  "create_note_template", "update_note_template", "duplicate_note_template", "delete_note_template", "set_note_template_favorite", "mark_note_template_used", "import_note_templates",
  "create_study_goal", "update_study_goal", "set_study_goal_enabled", "delete_study_goal", "create_study_session", "update_study_session", "complete_study_session", "delete_study_session", "delete_all_study_sessions", "recover_interrupted_study_sessions", "start_study_session_segment", "checkpoint_study_session_segment", "close_study_session_segment", "save_activity_tracking_preferences",
  "save_view_preferences", "install_theme_package", "remove_installed_theme", "save_custom_wallpaper", "import_user_css_snippet", "remove_user_css_snippet", "import_space",
  "clear_storage_temporary_files", "delete_storage_orphan", "delete_previous_library",
  "import_configuration_scheme", "rename_configuration_scheme", "remove_configuration_scheme", "apply_configuration_scheme", "restore_previous_configuration",
]);
const trackerWrites = new Set([
  "create_study_session", "update_study_session", "complete_study_session", "delete_study_session",
  "recover_interrupted_study_sessions", "start_study_session_segment", "checkpoint_study_session_segment",
  "close_study_session_segment", "save_activity_tracking_preferences",
  "get_activity_tracking_preferences",
]);
const searchableWrites = new Set([
  "create_space", "update_space", "archive_space", "restore_space", "delete_space",
  "create_note", "import_notes", "save_note", "rename_note", "import_documents", "rename_document", "recover_document", "recover_document_root", "remove_resource_from_space", "delete_resource_from_library",
  "create_workspace", "rename_workspace", "delete_workspace",
  "create_task", "update_task", "delete_task",
  "create_calendar_event", "update_calendar_event", "delete_calendar_event", "split_calendar_event_series",
  "import_space", "restore_library_backup",
  "create_tag", "rename_tag", "merge_tags", "delete_tag", "set_resource_tags", "set_favorite",
]);
let preferenceTail: Promise<unknown> = Promise.resolve();
export function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions, permit?: FlushPermit | TrackerOperationPermit): Promise<T> {
  if (permit && snapshotPreparation.isTrackerPermit(permit) && !trackerWrites.has(command)) return Promise.reject(new Error("Tracker permit cannot authorize this command."));
  if (command === "save_view_preferences") {
    const previous = preferenceTail;
    const result = snapshotPreparation.runMutation(() => previous.catch(() => undefined).then(() => tauriInvoke<T>(command, args, options)), permit);
    preferenceTail = result;
    return result;
  }
  const run = () => tauriInvoke<T>(command, args, options).then((result) => {
    if (searchableWrites.has(command) && typeof window !== "undefined") window.dispatchEvent(new Event("vellum:search-resources-changed"));
    return result;
  });
  return writes.has(command) ? snapshotPreparation.runMutation(run, permit) : run();
}
