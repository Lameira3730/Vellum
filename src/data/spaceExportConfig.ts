import type { SpaceExportMode, SpaceExportRequest, SpaceExportSelection } from "./spaceExport";

export type ExportPreset = "full" | "lightweight" | "custom";
export type ExportCategories = { notes: boolean; documents: boolean; workspaces: boolean; tasks: boolean; calendar: boolean; dashboard: boolean; goals: boolean; activity: boolean };
export const DEFAULT_EXPORT_CATEGORIES: ExportCategories = { notes: true, documents: true, workspaces: true, tasks: true, calendar: true, dashboard: true, goals: true, activity: false };
export function categoriesForPreset(preset: ExportPreset, current = DEFAULT_EXPORT_CATEGORIES): ExportCategories {
  if (preset === "custom") return { ...current };
  return { ...DEFAULT_EXPORT_CATEGORIES };
}
export function modeForPreset(preset: ExportPreset): SpaceExportMode { return preset === "custom" ? "selective" : preset; }
export function selectionForCategories(categories: ExportCategories): SpaceExportSelection {
  return { noteIds: categories.notes ? undefined : [], documentIds: categories.documents ? undefined : [], workspaceIds: categories.workspaces ? undefined : [], includeTasks: categories.tasks, includeCalendarEvents: categories.calendar, includeDashboard: categories.dashboard, includeStudyGoals: categories.goals, includeActivityHistory: categories.activity };
}
export function makeSpaceExportRequest(spaceId: string, exportId: string, preset: ExportPreset, categories: ExportCategories, referencedDocuments: SpaceExportRequest["referencedDocuments"]): SpaceExportRequest {
  return { spaceId, exportId, mode: modeForPreset(preset), selection: selectionForCategories(categories), referencedDocuments };
}
export function defaultSpaceExportFilename(name: string): string {
  const cleaned = name.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/g, "").trim();
  const safe = cleaned && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned) ? cleaned : "Space";
  return `${safe}.vel`;
}
export function destinationError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/hard.?link|unsupported filesystem|operation not supported/i.test(text)) return "This destination filesystem does not support safe archive publication. Choose a local folder on a supported filesystem.";
  return text.replace(/^Error:\s*/, "");
}
