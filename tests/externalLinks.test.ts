import { test } from "node:test";
import { strict as assert } from "node:assert";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { externalLinks, safeHttpUrl } from "../src/data/externalLinks.ts";

test("only HTTP and HTTPS destinations are actionable", () => {
  assert.equal(safeHttpUrl("https://example.com"), "https://example.com/");
  assert.equal(safeHttpUrl("http://example.com/path"), "http://example.com/path");
  for (const value of ["javascript:alert(1)", "file:///private/note", "data:text/html,test", "https://user:pass@example.com", "not a URL"]) {
    assert.equal(safeHttpUrl(value), null);
  }
});

test("Markdown link ranges expose labels without images or unsafe links", () => {
  const content = "[Guide](https://example.com/path) ![Image](vellum-image/test.png) [bad](javascript:alert)";
  const state = EditorState.create({ doc: content, extensions: [markdown()] });
  const links = externalLinks(state);
  assert.equal(links.length, 1);
  assert.equal(links[0].text, "Guide");
  assert.equal(links[0].url, "https://example.com/path");
  assert.equal(content.slice(links[0].labelFrom, links[0].labelTo), "Guide");
});
