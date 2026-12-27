import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchItems, searchItems, type RecentSearchResource } from "../src/data/globalSearch.ts";

const space = (id: string, name: string) => ({ id, name, archived: false, metadataJson: "{}", createdAt: 1, updatedAt: 1 });
const spaces = [space("space-a", "École"), space("space-b", "Research")];
const notes = [
  { id: "note-a", spaceId: "space-a", title: "Café", content: "A study of coastal maps and tides.", updatedAt: 8 },
  { id: "note-b", spaceId: "space-a", title: "Coastal field notes", content: "A quiet café near campus.", updatedAt: 9 },
];
const document = (spaceId: string) => ({ id: "shared", spaceId, title: "Field guide", originalFilename: "résumé.pdf", available: true, referenceRoot: null, replacement: false, fileType: "pdf", size: 20, createdAt: 1, updatedAt: 3 });
const items = buildSearchItems({
  spaces, notes, documents: [document("space-a"), document("space-b")],
  workspaces: [{ id: "workspace-a", spaceId: "space-a", name: "Reading desk", version: 1, stateJson: "{}", createdAt: 1, updatedAt: 2, lastOpenedAt: 12 }],
  tasks: [{ id: "task-a", spaceId: "space-a", title: "Review notes", description: "Check the bibliography", status: "pending", priority: "none", dueDate: null, scheduledStart: null, scheduledEnd: null, createdAt: 1, updatedAt: 3, completedAt: null }],
  events: [{ id: "event-a", spaceId: null, title: "Seminar", description: "Coastal research", startAt: 1, endAt: 2, allDay: false, createdAt: 1, updatedAt: 2 }],
});

test("exact accent-insensitive title matches outrank fuzzy and content matches", () => {
  const results = searchItems(items, "CAFE", "all", []);
  assert.equal(results[0].item.id, "note-a");
  assert.equal(results[1].item.id, "note-b");
  assert.match(results[1].excerpt ?? "", /café/i);
  assert.equal(searchItems(items, "rsm", "document", [])[0].item.id, "shared");
});

test("search includes all resource types and respects filters and limits", () => {
  assert.deepEqual(new Set(items.map((item) => item.kind)), new Set(["space", "note", "document", "workspace", "task", "event"]));
  assert.equal(searchItems(items, "bibliography", "task", [])[0].item.id, "task-a");
  assert.equal(searchItems(items, "coastal", "event", [])[0].item.id, "event-a");
  assert.equal(searchItems(items, "reading", "workspace", [])[0].item.id, "workspace-a");
  assert.equal(searchItems(items, "eColE", "space", [])[0].item.id, "space-a");
  assert.equal(searchItems(items, "coastal", "all", [], 1).length, 1);
});

test("recent shared documents retain their owning Space", () => {
  const recent: RecentSearchResource[] = [{ kind: "document", id: "shared", spaceId: "space-b", openedAt: 20 }];
  const results = searchItems(items, "", "all", recent);
  assert.equal(results[0].item.spaceId, "space-b");
  assert.equal(results[0].item.spaceName, "Research");
  assert.equal(searchItems(items, "", "task", recent).length, 0);
});

test("#tag filters require every requested tag and keep normal ranking", () => {
  const tagged = buildSearchItems({
    spaces, notes, documents: [], workspaces: [], tasks: [], events: [],
    tags: [{ id: "tag-reading", name: "Reading", color: "#789abc", createdAt: 1, updatedAt: 1 }, { id: "tag-exam", name: "Exam Prep", color: "#123456", createdAt: 1, updatedAt: 1 }],
    assignments: [
      { resourceKind: "note", resourceId: "note-a", tagId: "tag-reading" },
      { resourceKind: "note", resourceId: "note-a", tagId: "tag-exam" },
      { resourceKind: "note", resourceId: "note-b", tagId: "tag-reading" },
    ],
  });
  assert.deepEqual(searchItems(tagged, "#reading #exam-prep", "all", []).map((match) => match.item.id), ["note-a"]);
  assert.deepEqual(searchItems(tagged, "cafe #reading", "all", []).map((match) => match.item.id), ["note-a", "note-b"]);
});

test("empty search puts favorites before recent resources", () => {
  const favoriteItems = buildSearchItems({
    spaces, notes, documents: [], workspaces: [], tasks: [], events: [],
    favorites: [{ resourceKind: "note", resourceId: "note-b" }],
  });
  const results = searchItems(favoriteItems, "", "all", [{ kind: "note", id: "note-a", spaceId: "space-a", openedAt: 99 }]);
  assert.deepEqual(results.map((match) => match.item.id), ["note-b", "note-a"]);
});
