import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { EditorState } from "@codemirror/state";
import { insertNewlineContinueMarkup, markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { TaskList } from "@lezer/markdown";
import { normalizePastedMarkdownLists } from "../src/data/clipboardMarkdown.ts";

const editorSource = readFileSync(new URL("../src/NoteEditor.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");

test("the Markdown parser keeps ordered, unordered, nested, and task list structure", () => {
  const source = "1. ordered\n   - nested bullet\n   1. nested ordered\n- [ ] open task\n- [x] done task";
  const state = EditorState.create({ doc: source, extensions: [markdown({ extensions: [TaskList] })] });
  const nodes: string[] = [];
  syntaxTree(state).iterate({ enter: (node) => nodes.push(node.name) });
  assert.equal(nodes.filter((name) => name === "OrderedList").length, 2);
  assert.equal(nodes.filter((name) => name === "BulletList").length, 2);
  assert.equal(nodes.filter((name) => name === "ListItem").length, 5);
  assert.equal(nodes.filter((name) => name === "TaskMarker").length, 2);
});

test("list rendering uses line-level hanging indentation and does not wrap a whole list in an inline block", () => {
  assert.match(editorSource, /Decoration\.line\(\{ class: "cm-live-list-line" \}\)/);
  assert.match(editorSource, /ListMarkerWidget/);
  assert.match(styles, /\.cm-live-list-line\s*\{\s*padding-left: 1\.5em;\s*text-indent: -1\.5em;/);
  assert.doesNotMatch(styles, /\.cm-live-list\s*\{[^}]*display:\s*inline-block[^}]*width:\s*100%/);
});

test("rich HTML list paste and list indentation are wired into the editor", () => {
  assert.match(editorSource, /clipboardHtmlListsToMarkdown\(html\)/);
  assert.match(editorSource, /key: "Tab", run: indentMore/);
  assert.match(editorSource, /key: "Shift-Tab", run: indentLess/);
});

test("Enter continues list numbering and exits an empty list item", () => {
  const pressEnter = (doc: string) => {
    const state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ extensions: [TaskList] })] });
    let result = state;
    assert.equal(insertNewlineContinueMarkup({ state, dispatch: (transaction) => { result = transaction.state; } }), true);
    return result.doc.toString();
  };
  assert.equal(pressEnter("1. first"), "1. first\n2. ");
  assert.equal(pressEnter("- "), "");
});

test("plain-text paste joins a detached marker with its item and leaves fenced examples alone", () => {
  assert.equal(normalizePastedMarkdownLists("1.\n\nFirst\n-\nSecond"), "1. First\n- Second");
  const fenced = "```md\n-\nexample\n```";
  assert.equal(normalizePastedMarkdownLists(fenced), fenced);
});
