import assert from "node:assert/strict";
import test from "node:test";
import { resolveTemplate } from "../src/data/noteTemplates.ts";

test("resolves safe note template variables and records cursor location", () => {
  const result = resolveTemplate("# {{title}}\n{{date}} {{time}} · {{space}}\n{{cursor}}body", {
    title: "Seminar",
    date: new Date(2026, 11, 27, 9, 5),
    space: "History",
  });
  assert.equal(result.content, "# Seminar\n2026-12-27 09:05 · History\nbody");
  assert.equal(result.cursor, "# Seminar\n2026-12-27 09:05 · History\n".length);
});

test("preserves unknown variables as text and does not evaluate expressions", () => {
  const result = resolveTemplate("{{unknown}} {{process.exit()}} {{cursor}}", {
    title: "Title", date: new Date(2026, 0, 2, 3, 4), space: "Space",
  });
  assert.equal(result.content, "{{unknown}} {{process.exit()}} ");
  assert.equal(result.cursor, result.content.length);
});
