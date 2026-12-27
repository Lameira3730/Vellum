import { invoke } from "./persistenceInvoke.ts";
import type { DashboardLayout } from "../dashboard/model.ts";

export type SchemeManifest = { format: string; formatVersion: 1; id: string; name: string; author: string; description: string; preview?: string | null };
export type SchemeDocument = { manifest: SchemeManifest; categories: Record<string, unknown>; previewData?: number[] };
export type SchemePreview = { manifest: SchemeManifest; categories: string[]; spaceLayouts: number; noteTemplates: number; document: SchemeDocument };
export type InstalledScheme = { id: string; name: string; author: string; description: string; categories: string[] };
export type SchemeCategory = "globalDashboard" | "spaceDashboard" | "shortcuts" | "editorAppearance" | "taskView" | "calendarView" | "sidebar" | "noteTemplates";

export const configurationSchemes = {
  inspect: (path: string) => invoke<SchemePreview>("inspect_configuration_scheme", { path }),
  export: (path: string, document: SchemeDocument, previewPath: string | null = null) => invoke<void>("export_configuration_scheme", { path, document, previewPath }),
  import: (path: string) => invoke<InstalledScheme>("import_configuration_scheme", { path }),
  list: () => invoke<InstalledScheme[]>("list_configuration_schemes"),
  get: (id: string) => invoke<SchemeDocument>("get_configuration_scheme", { id }),
  rename: (id: string, name: string) => invoke<void>("rename_configuration_scheme", { id, name }),
  remove: (id: string) => invoke<void>("remove_configuration_scheme", { id }),
  apply: (categories: Record<string, unknown>, spaceIds: string[]) => invoke<void>("apply_configuration_scheme", { categories, spaceIds }),
  restorePrevious: () => invoke<boolean>("restore_previous_configuration"),
};

export function sanitizeDashboard(layout: DashboardLayout): DashboardLayout {
  const sanitize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sanitize);
    if (!value || typeof value !== "object") return value;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (/(?:space|resource|note|document|task|event|calendar|workspace|goal).*id|path/i.test(key)) continue;
      result[key] = sanitize(child);
    }
    return result;
  };
  return sanitize(layout) as DashboardLayout;
}

export function portableTemplate(content: string): boolean {
  if (/(?:vellum-image\/|file:\/\/|!\[[^\]]*\]\(|\.\.\/)/i.test(content)) return false;
  return [...content.matchAll(/\]\(([^)]+)\)/g)].every((match) => /^(?:https?:\/\/|mailto:|#)/i.test(match[1].trim()));
}
