import test from "node:test";
import assert from "node:assert/strict";
import { createSpaceFolder, dropSidebarItem, EMPTY_SPACE_FOLDER_STATE, normalizeSpaceFolderState } from "../src/data/spaceFolders.ts";
import { INTERNAL_DRAG_TYPES, readInternalSidebarDrag, shouldHandleExternalFileDrag } from "../src/data/dragProtocol.ts";
import { classifyImportPaths } from "../src/data/importTypes.ts";

const folder = (id, order, expanded = true) => ({ id, name: id, order, expanded });
const placement = (id, folderId, order) => ({ id, folderId, order });
const rootOrder = (state) => [
  ...state.folders.map((item) => ({ kind: "folder", id: item.id, order: item.order })),
  ...state.spaces.filter((item) => item.folderId === null).map((item) => ({ kind: "space", id: item.id, order: item.order })),
].sort((a, b) => a.order - b.order).map(({ kind, id }) => `${kind}:${id}`);

test("New Folder creates independent default folders and persists each before returning for inline edit", async () => {
  let stored = { ...EMPTY_SPACE_FOLDER_STATE, spaces: [{ id: "space-a", folderId: null, order: 0 }] };
  const ids = ["folder-a", "folder-b"];
  const created = [];
  const persist = async (next) => { stored = structuredClone(next); };

  for (const id of ids) {
    const result = await createSpaceFolder(stored, persist, () => id);
    created.push(result.folderId);
    assert.equal(stored.folders.at(-1).name, "Untitled Folder");
    assert.equal(stored.folders.at(-1).expanded, true);
  }

  assert.deepEqual(created, ids);
  assert.deepEqual(stored.folders.map(({ id, order }) => ({ id, order })), [
    { id: "folder-a", order: 1 },
    { id: "folder-b", order: 2 },
  ]);
  assert.equal(stored.spaces[0].folderId, null);
});

test("folder creation reports persistence failure and does not report a created folder", async () => {
  await assert.rejects(
    createSpaceFolder(EMPTY_SPACE_FOLDER_STATE, async () => { throw new Error("SQLite unavailable"); }, () => "folder-failed"),
    /SQLite unavailable/,
  );
});

test("Space drops move into empty folders, between folders, back to root and reorder within folders", () => {
  const initial = { version: 1, folders: [folder("empty", 0), folder("alpha", 1), folder("beta", 2)], spaces: [placement("root-space", null, 3), placement("a", "alpha", 0), placement("b", "alpha", 1), placement("d", "alpha", 2), placement("c", "beta", 0)] };
  let state = dropSidebarItem(initial, { kind: "space", id: "root-space" }, { kind: "folder", id: "empty", intent: "inside" });
  assert.equal(state.spaces.find((item) => item.id === "root-space").folderId, "empty");
  state = dropSidebarItem(state, { kind: "space", id: "a" }, { kind: "folder", id: "beta", intent: "inside" });
  assert.equal(state.spaces.find((item) => item.id === "a").folderId, "beta");
  state = dropSidebarItem(state, { kind: "space", id: "a" }, { kind: "root-end" });
  assert.equal(state.spaces.find((item) => item.id === "a").folderId, null);
  state = dropSidebarItem(state, { kind: "space", id: "d" }, { kind: "space", id: "b", folderId: "alpha", side: "before" });
  assert.deepEqual(state.spaces.filter((item) => item.folderId === "alpha").sort((a, b) => a.order - b.order).map((item) => item.id), ["d", "b"]);
  state = dropSidebarItem(state, { kind: "space", id: "c" }, { kind: "space", id: "d", folderId: "alpha", side: "after" });
  assert.deepEqual(state.spaces.filter((item) => item.folderId === "alpha").sort((a, b) => a.order - b.order).map((item) => item.id), ["d", "c", "b"]);
});

test("folder drops preserve contents and reorder against root Spaces and other folders", () => {
  const initial = { version: 1, folders: [folder("first", 0), folder("second", 2)], spaces: [placement("root-a", null, 1), placement("inside", "first", 0), placement("root-b", null, 3)] };
  const aboveSpace = dropSidebarItem(initial, { kind: "folder", id: "second" }, { kind: "space", id: "root-a", folderId: null, side: "before" });
  assert.deepEqual(rootOrder(aboveSpace), ["folder:first", "folder:second", "space:root-a", "space:root-b"]);
  const belowFolder = dropSidebarItem(initial, { kind: "folder", id: "first" }, { kind: "folder", id: "second", intent: "insert", side: "after" });
  assert.deepEqual(rootOrder(belowFolder), ["space:root-a", "folder:second", "folder:first", "space:root-b"]);
  assert.equal(belowFolder.spaces.find((item) => item.id === "inside").folderId, "first");
  const belowSpace = dropSidebarItem(initial, { kind: "folder", id: "second" }, { kind: "space", id: "root-a", folderId: null, side: "after" });
  assert.deepEqual(rootOrder(belowSpace), ["folder:first", "space:root-a", "folder:second", "space:root-b"]);
  const restarted = normalizeSpaceFolderState(JSON.parse(JSON.stringify(belowSpace)), ["root-a", "inside", "root-b"]);
  assert.deepEqual(rootOrder(restarted), rootOrder(belowSpace));
});

test("internal Space, folder and workspace-tab protocols never pass through as external file drops", () => {
  const values = new Map([[INTERNAL_DRAG_TYPES.space, "space-uuid"], [INTERNAL_DRAG_TYPES.folder, "folder-uuid"], [INTERNAL_DRAG_TYPES["workspace-tab"], "tab-uuid"]]);
  assert.deepEqual(readInternalSidebarDrag({ getData: (type) => type === INTERNAL_DRAG_TYPES.space ? values.get(type) : "" }), { kind: "space", id: "space-uuid" });
  assert.deepEqual(readInternalSidebarDrag({ getData: (type) => type === INTERNAL_DRAG_TYPES.folder ? values.get(type) : "" }), { kind: "folder", id: "folder-uuid" });
  assert.equal(shouldHandleExternalFileDrag("workspace-tab"), false);
  assert.equal(shouldHandleExternalFileDrag("space"), false);
  assert.equal(shouldHandleExternalFileDrag("folder"), false);
  const finderPdf = { getData: () => "" };
  assert.equal(readInternalSidebarDrag(finderPdf), null);
  assert.equal(shouldHandleExternalFileDrag(null, []), false);
  assert.equal(shouldHandleExternalFileDrag(null, ["/external/lecture.pdf"]), true); // Finder/Explorer file drags remain eligible when supported files are present.
  assert.deepEqual(classifyImportPaths(["/external/lecture.pdf"]).documents, ["/external/lecture.pdf"]);
});
