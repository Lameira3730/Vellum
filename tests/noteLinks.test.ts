import { test } from "node:test";
import { strict as assert } from "node:assert";
import { backlinksFor, parseWikiLinks, resolveWikiLink, selectedWikiLink, suggestNotes, type NoteCatalog } from "../src/data/noteLinks.ts";

const a = { id: "11111111-1111-4111-8111-111111111111", spaceId: "s1", title: "Renamed", content: "", updatedAt: 1 };
const b = { id: "22222222-2222-4222-8222-222222222222", spaceId: "s2", title: "Duplicate", content: "", updatedAt: 1 };
const c = { id: "33333333-3333-4333-8333-333333333333", spaceId: "s3", title: "Duplicate", content: "", updatedAt: 1 };
const catalog: NoteCatalog = { notes: [a, b, c], spaces: [] };

test("autocomplete favors the current Space and inserts a stable labeled reference", () => {
  assert.deepEqual(suggestNotes(catalog, "dup", "s3").map((note) => note.id), [c.id, b.id]);
  const markdown = selectedWikiLink(c, "dup|My label");
  assert.equal(markdown, `[[Duplicate|My label]]{#${c.id}}`);
  assert.equal(resolveWikiLink(parseWikiLinks(markdown)[0], catalog, "s1")?.id, c.id);
});

test("wiki links skip code and retain labels and stable IDs", () => {
  const content = `[[Old|Label]]{#${a.id}} \`[[Ignored]]\`\n\n\`\`\`md\n[[Also ignored]]\n\`\`\``;
  const links = parseWikiLinks(content);
  assert.equal(links.length, 1);
  assert.equal(links[0].label, "Label");
  assert.equal(resolveWikiLink(links[0], catalog, "s1")?.title, "Renamed");
});

test("duplicate titles and missing IDs never select an unrelated note", () => {
  assert.equal(resolveWikiLink(parseWikiLinks("[[Duplicate]]")[0], catalog, "s1"), null);
  assert.equal(resolveWikiLink(parseWikiLinks("[[Duplicate]]")[0], catalog, "s2"), null);
  assert.equal(resolveWikiLink(parseWikiLinks(`[[Duplicate]]{#${b.id}}`)[0], catalog, "s1")?.id, b.id);
  assert.equal(resolveWikiLink(parseWikiLinks("[[Duplicate]]{#44444444-4444-4444-8444-444444444444}")[0], catalog, "s2"), null);
  assert.equal(resolveWikiLink(parseWikiLinks("[[Renamed]]{#broken}")[0], catalog, "s1"), null);
  assert.equal(parseWikiLinks("[[Renamed]]{#broken").length, 0);
});

test("backlinks follow UUIDs after rename and update from saved content", () => {
  const source = { ...b, content: `See [[Old]]{#${a.id}}.` };
  const backlink = backlinksFor(a.id, { ...catalog, notes: [a, source, c] });
  assert.equal(backlink.length, 1);
  assert.equal(backlink[0].note.id, source.id);
  assert.match(backlink[0].excerpt, /See \[\[Old\]\]/);
  assert.equal(backlinksFor(a.id, { ...catalog, notes: [a, { ...source, content: "Removed" }, c] }).length, 0);
});

test("handwritten unique titles resolve and code does not create backlinks", () => {
  const source = { ...b, content: `[[Renamed]] \`[[Renamed]]\`\n\n~~~md\n[[Renamed]]\n~~~\n\n    [[Renamed]]\n\n\`\`[[Renamed]]\`\`` };
  assert.equal(backlinksFor(a.id, { ...catalog, notes: [a, source, c] }).length, 1);
  assert.equal(parseWikiLinks(source.content).length, 1);
});
