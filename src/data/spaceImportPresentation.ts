import type { ImportResourceSummary, SpaceImportInspection, SpaceImportPreflight } from "./spaceExport";

export function resourceCounts(resources: ImportResourceSummary[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const resource of resources) counts.set(resource.kind, (counts.get(resource.kind) ?? 0) + 1);
  return [...counts.entries()];
}

export function potentiallyUnresolved(inspection: SpaceImportInspection): ImportResourceSummary[] {
  return inspection.resources.filter((resource) => resource.kind === "document" && resource.availability !== "included" && resource.availability !== "included-copy");
}

export function importBlockReason(name: string, preflight: SpaceImportPreflight): string | null {
  if (!name.trim()) return "Enter a Space name.";
  if (preflight.spaceNameConflict) return "A Space with this name already exists. Choose a different name.";
  return null;
}
