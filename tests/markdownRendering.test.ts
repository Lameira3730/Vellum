import assert from "node:assert/strict";
import test from "node:test";
import { findMathRanges, renderMathToHtml } from "../src/data/markdownMath.ts";
import { copyCodeToClipboard, codeLanguage, supportedCodeLanguages, tokenizeCode } from "../src/data/codeHighlight.ts";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { Strikethrough } from "@lezer/markdown";
import { isMarkdownRangeActive, shouldHideMarkdownSyntax } from "../src/data/markdownSyntaxVisibility.ts";

test("finds inline and display math but skips currency, escapes, and protected code", () => {
  const source = "Price $5.00 and $10. Inline $x^2$; escaped \\$nope$. ` $code$ `\n```tex\n$hidden$\n```\n$$\\frac{1}{2}$$";
  const fencedFrom = source.indexOf("```tex");
  const fencedTo = source.indexOf("```", fencedFrom + 4) + 3;
  const inlineFrom = source.indexOf("` $code$");
  const inlineTo = source.indexOf("`", inlineFrom + 1) + 1;
  const ranges = findMathRanges(source, [{ from: fencedFrom, to: fencedTo }, { from: inlineFrom, to: inlineTo }]);
  assert.deepEqual(ranges.map(({ latex, display }) => [latex, display]), [["x^2", false], ["\\frac{1}{2}", true]]);
});

test("KaTeX renders valid TeX and rejects invalid TeX without executing content", () => {
  const html = renderMathToHtml("\\frac{a}{b}", true);
  assert.match(html, /katex-display/);
  assert.throws(() => renderMathToHtml("\\notARealCommand{", false));
  const untrusted = renderMathToHtml("\\href{javascript:alert(1)}{link}", false);
  assert.doesNotMatch(untrusted, /<a\b|href=/i);
});

test("supports lazy CodeMirror grammars for requested languages and highlights source", async () => {
  for (const language of supportedCodeLanguages) assert.ok(codeLanguage(language), `${language} grammar is registered`);
  const rust = await tokenizeCode("fn main() { let answer: i32 = 42; }", "rust");
  assert.ok(rust.some((token) => token.className.includes("cm-code-keyword")));
  assert.ok(rust.some((token) => token.className.includes("cm-code-type")));
});

test("copies code exactly through the clipboard API", async () => {
  let copied = "";
  await copyCodeToClipboard("\tconst x = 1;\n", { writeText: async (value) => { copied = value; } });
  assert.equal(copied, "\tconst x = 1;\n");
});

test("Live Preview hides all six heading markers until their heading is active", () => {
  const source = "# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six\nTail";
  const state = EditorState.create({ doc: source, extensions: [markdown()] });
  const headings: Array<{ from: number; to: number; mark: { from: number; to: number } }> = [];
  let heading: { from: number; to: number; mark?: { from: number; to: number } } | undefined;
  syntaxTree(state).iterate({ enter: (node) => {
    if (/^ATXHeading[1-6]$/.test(node.name)) { heading = { from: node.from, to: node.to }; headings.push(heading); }
    else if (node.name === "HeaderMark" && heading && heading.from === node.from) heading.mark = { from: node.from, to: node.to };
  } });
  assert.equal(headings.length, 6);
  for (const item of headings) {
    assert.ok(item.mark, "heading has a parsed marker");
    const inactive = EditorState.create({ doc: source, selection: { anchor: source.length }, extensions: [markdown()] });
    assert.equal(shouldHideMarkdownSyntax(item, inactive.selection.ranges), true);
    assert.equal(isMarkdownRangeActive(item, inactive.selection.ranges), false);

    const active = EditorState.create({ doc: source, selection: { anchor: item.from + item.mark.to - item.mark.from }, extensions: [markdown()] });
    assert.equal(shouldHideMarkdownSyntax(item, active.selection.ranges), false);
    assert.equal(isMarkdownRangeActive(item, active.selection.ranges), true);

    const movedAway = EditorState.create({ doc: source, selection: { anchor: source.length }, extensions: [markdown()] });
    assert.equal(shouldHideMarkdownSyntax(item, movedAway.selection.ranges), true);
  }
});

test("Live Preview range activation stays local to the formatted element", () => {
  const source = "**bold** and *italic* ~~strike~~ `code` [label](https://example.com)\n> quote";
  const state = EditorState.create({ doc: source, extensions: [markdown({ extensions: [Strikethrough] })] });
  const formatted: Array<{ from: number; to: number }> = [];
  syntaxTree(state).iterate({ enter: (node) => {
    if (["StrongEmphasis", "Emphasis", "Strikethrough", "InlineCode", "Link", "Blockquote"].includes(node.name)) formatted.push({ from: node.from, to: node.to });
  } });
  assert.equal(formatted.length, 6);
  const atBold = EditorState.create({ doc: source, selection: { anchor: 3 }, extensions: [markdown()] });
  assert.equal(isMarkdownRangeActive(formatted[0], atBold.selection.ranges), true);
  assert.equal(formatted.slice(1).some((range) => isMarkdownRangeActive(range, atBold.selection.ranges)), false);
  assert.ok(formatted.slice(1).every((range) => shouldHideMarkdownSyntax(range, atBold.selection.ranges)));
});
