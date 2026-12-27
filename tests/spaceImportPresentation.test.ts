import assert from "node:assert/strict";
import test from "node:test";
import { importBlockReason, potentiallyUnresolved, resourceCounts } from "../src/data/spaceImportPresentation.ts";
import type { SpaceImportInspection, SpaceImportPreflight } from "../src/data/spaceExport.ts";

const inspection: SpaceImportInspection = { archiveId: "archive", formatVersion: 1, archiveBytes: 120, referenceRoots: ["root"], includedRecords: ["records/notes.json"], mode: "full", spaceName: "Study", entryCount: 2, uncompressedBytes: 300, featureFlags: [], warnings: [], resources: [{ kind: "note", title: "Note", availability: "included", bytes: 10 }, { kind: "document", title: "PDF", availability: "included-copy", bytes: 10 }, { kind: "document", title: "Reference", availability: "external-reference", bytes: 0 }, { kind: "document", title: "Missing", availability: "source-missing", bytes: 0 }] };
const preflight: SpaceImportPreflight = { inspection, spaceNameConflict: false, requiredBytes: 10, availableBytes: 100, warnings: [] };

test("inspection resource counts include each resource kind", () => { assert.deepEqual(resourceCounts(inspection.resources), [["note", 1], ["document", 3]]); });
test("references and missing files require attention, embedded copies do not", () => { assert.deepEqual(potentiallyUnresolved(inspection).map((item) => item.title), ["Reference", "Missing"]); });
test("preflight blocks empty names and name conflicts before confirmation", () => { assert.match(importBlockReason(" ", preflight)!, /name/); assert.match(importBlockReason("Study", { ...preflight, spaceNameConflict: true })!, /already exists/); assert.equal(importBlockReason("New", preflight), null); });
