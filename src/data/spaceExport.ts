import { invoke } from "./persistenceInvoke.ts";
import { listen } from "@tauri-apps/api/event";
import { DASHBOARD_WIDGET_REGISTRY } from "../dashboard/model";

export type SpaceExportMode = "full" | "lightweight" | "selective";
export type ReferencedDocumentPolicy =
  | { kind: "embed" }
  | { kind: "portableReference"; rootPath: string }
  | { kind: "exclude" };
export type SpaceExportSelection = {
  noteIds?: string[];
  documentIds?: string[];
  workspaceIds?: string[];
  includeTasks: boolean;
  includeCalendarEvents: boolean;
  includeDashboard: boolean;
  includeStudyGoals: boolean;
  includeActivityHistory: boolean;
};
export type SpaceExportRequest = {
  exportId: string;
  spaceId: string;
  mode: SpaceExportMode;
  selection: SpaceExportSelection;
  referencedDocuments: Record<string, ReferencedDocumentPolicy>;
  widgetReferenceDeclarations?: WidgetReferenceDeclaration[];
};
export type WidgetReferenceDeclaration = {
  widgetType: string;
  widgetVersion: number;
  referenceContractVersion: number;
  references: Array<{ pointer: string; target: "space" | "note" | "document" | "task" | "event" | "goal"; required: boolean; onMissing: "unresolved" | "omit-widget" }>;
};
export type ReferencedDocumentPreflight = { id: string; title: string; sourceAvailable: boolean; size: number | null };
export type SpaceExportPreflight = {
  space: { id: string; name: string; archived: boolean; metadataJson: string; createdAt: number; updatedAt: number };
  notes: number;
  managedDocuments: number;
  referencedDocuments: ReferencedDocumentPreflight[];
  workspaces: number;
  tasks: number;
  calendarEvents: number;
  dashboardAvailable: boolean;
  studyGoals: number;
  activitySessions: number;
  binaryBytes: number;
  estimatedArchiveBytes: number;
  warnings: string[];
};
export type SpaceExportProgress = { exportId: string; phase: string; completedBytes: number; totalBytes: number; message: string };
export type SpaceExportResult = { exportId: string; destination: string; archiveBytes: number; fileCount: number; sha256: string };

export type SpaceImportRequest = { importId: string; archivePath: string; newSpaceName?: string; referenceRoots?: Record<string, string>; widgetReferenceDeclarations?: WidgetReferenceDeclaration[] };
export type ImportResourceSummary = { kind: string; title: string; availability: string; bytes: number };
export type SpaceImportInspection = { archiveId: string; formatVersion: number; archiveBytes: number; referenceRoots: string[]; includedRecords: string[]; mode: SpaceExportMode; spaceName: string; entryCount: number; uncompressedBytes: number; featureFlags: string[]; resources: ImportResourceSummary[]; warnings: string[] };
export type SpaceImportPreflight = { inspection: SpaceImportInspection; spaceNameConflict: boolean; requiredBytes: number; availableBytes: number; warnings: string[] };
export type SpaceImportProgress = { importId: string; phase: string; completedBytes: number; totalBytes: number; message: string };
export type SpaceImportResult = { importId: string; spaceId: string; spaceName: string; remappedRecords: number; unresolvedResources: number };

const widgetDeclarations = new Map<string, WidgetReferenceDeclaration>();
for (const widgetType of Object.keys(DASHBOARD_WIDGET_REGISTRY)) {
  const references: WidgetReferenceDeclaration["references"] = [{ pointer: "/spaceId", target: "space", required: false, onMissing: "unresolved" }];
  if (widgetType === "studyGoalProgress") references.push({ pointer: "/goalId", target: "goal", required: false, onMissing: "unresolved" });
  widgetDeclarations.set(widgetType, { widgetType, widgetVersion: 1, referenceContractVersion: 1, references });
}
/** Registers portable references for a community widget without changing the Rust archive engine. */
export function registerSpaceExportWidgetReferences(declaration: WidgetReferenceDeclaration): () => void {
  widgetDeclarations.set(declaration.widgetType, declaration);
  return () => { if (widgetDeclarations.get(declaration.widgetType) === declaration) widgetDeclarations.delete(declaration.widgetType); };
}

type FlushRequest = { spaceId: string; waitUntil: (promise: Promise<unknown>) => void };
export async function flushSpaceForExport(spaceId: string): Promise<void> {
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent<FlushRequest>("vellum:flush-space-export", { detail: { spaceId, waitUntil: (promise) => pending.push(promise) } }));
  const results = await Promise.allSettled(pending);
  const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) throw failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason));
}

export const spaceExportRepository = {
  preflight: (request: SpaceExportRequest) => invoke<SpaceExportPreflight>("preflight_space_export", { request }),
  preflightDestination: (request: SpaceExportRequest, destination: string) => invoke<SpaceExportPreflight>("preflight_space_export_destination", { request, destination }),
  showLocation: (path: string) => invoke<void>("show_space_export_location", { path }),
  async export(request: SpaceExportRequest, destination: string, onProgress?: (progress: SpaceExportProgress) => void, alreadyFlushed = false): Promise<SpaceExportResult> {
    if (!alreadyFlushed) await flushSpaceForExport(request.spaceId);
    const declarations = new Map([...widgetDeclarations.values()].map((item) => [`${item.widgetType}:${item.widgetVersion}`, item]));
    for (const item of request.widgetReferenceDeclarations ?? []) declarations.set(`${item.widgetType}:${item.widgetVersion}`, item);
    const exportRequest = { ...request, widgetReferenceDeclarations: [...declarations.values()] };
    const unlisten = onProgress ? await listen<SpaceExportProgress>("vellum:space-export-progress", ({ payload }) => {
      if (payload.exportId === request.exportId) onProgress(payload);
    }) : () => undefined;
    try { return await invoke<SpaceExportResult>("export_space", { request: exportRequest, destination }); }
    finally { unlisten(); }
  },
  cancel: (exportId: string) => invoke<boolean>("cancel_space_export", { exportId }),
};

export const spaceImportRepository = {
  inspect: (request: SpaceImportRequest) => invoke<SpaceImportInspection>("inspect_space_import", { request }),
  preflight: (request: SpaceImportRequest) => invoke<SpaceImportPreflight>("preflight_space_import", { request }),
  async import(request: SpaceImportRequest, onProgress?: (progress: SpaceImportProgress) => void): Promise<SpaceImportResult> {
    const declarations = new Map([...widgetDeclarations.values()].map((item) => [`${item.widgetType}:${item.widgetVersion}`, item]));
    for (const item of request.widgetReferenceDeclarations ?? []) declarations.set(`${item.widgetType}:${item.widgetVersion}`, item);
    const importRequest = { ...request, widgetReferenceDeclarations: [...declarations.values()] };
    const unlisten = onProgress ? await listen<SpaceImportProgress>("vellum:space-import-progress", ({ payload }) => {
      if (payload.importId === request.importId) onProgress(payload);
    }) : () => undefined;
    try { return await invoke<SpaceImportResult>("import_space", { request: importRequest }); }
    finally { unlisten(); }
  },
  cancel: (importId: string) => invoke<boolean>("cancel_space_import", { importId }),
};
