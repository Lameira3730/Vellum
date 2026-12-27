import test from "node:test";
import assert from "node:assert/strict";
import { portableTemplate, sanitizeDashboard } from "../src/data/configurationSchemes.ts";

test("dashboard scheme export strips Space and resource configuration references", () => {
  const source = { schemaVersion: 1 as const, widgets: [{ instanceId: "favorite-1", type: "favorites", position: { x: 0, y: 0, width: 6, height: 2 }, configuration: { limit: 6, spaceId: "private-space", nested: { documentId: "private-document", title: "Favorites" } } }] };
  const portable = sanitizeDashboard(source);
  assert.deepEqual(portable.widgets[0].configuration, { limit: 6, nested: { title: "Favorites" } });
});

test("scheme templates retain portable links and exclude attachment references", () => {
  assert.equal(portableTemplate("# Lecture\n\n[Course page](https://example.test/course)"), true);
  assert.equal(portableTemplate("![Scan](vellum-image/abc.png)"), false);
  assert.equal(portableTemplate("[Paper](paper.pdf)"), false);
  assert.equal(portableTemplate("[Local file](/Users/student/paper.pdf)"), false);
});
