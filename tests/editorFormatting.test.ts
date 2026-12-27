import { test } from "node:test";
import { strict as assert } from "node:assert";
import { clearFormattingEdit, formattingState, inlineFormatEdit, linePrefixEdit, parseVellumSpans, resetDefaultEdit } from "../src/data/editorFormatting.ts";

const apply = (source: string, anchor: number, head: number, format: Parameters<typeof inlineFormatEdit>[3]) => { const edit = inlineFormatEdit(source, anchor, head, format); return { text: source.slice(0, edit.from) + edit.insert + source.slice(edit.to), edit }; };

test("repeated bold toggles and combined emphasis keep the other style", () => {
  assert.equal(apply("**Example**", 2, 9, "bold").text, "Example");
  assert.equal(apply("***Example***", 3, 10, "bold").text, "*Example*");
  assert.equal(apply("***Example***", 3, 10, "italic").text, "**Example**");
  const first = apply("Example", 0, 7, "bold");
  assert.equal(apply(first.text, first.edit.anchor, first.edit.head, "bold").text, "Example");
});

test("boolean styles toggle off without removing nested unrelated styles", () => {
  for (const [format, source, start] of [["italic", "*word*", 1], ["strike", "~~word~~", 2], ["underline", "{{u}}word{{/u}}", 5], ["highlight", "{{mark}}word{{/mark}}", 8], ["code", "`word`", 1]] as const) {
    assert.equal(apply(source, start, start + 4, format).text, "word", format);
  }
  assert.equal(apply("**{{u}}word{{/u}}**", 7, 11, "underline").text, "**word**");
});

test("heading detection follows the Markdown tree and ignores code fences", () => {
  assert.equal(formattingState("## Title", 4, 9).heading, 2);
  assert.equal(formattingState("```\n# Code\n```", 6, 10).heading, 0);
  assert.equal(formattingState("# One\nTwo", 2, 9).heading, "mixed");
});

test("partial and mixed selections do not nest duplicate bold markers", () => {
  assert.equal(apply("**abcdef**", 4, 6, "bold").text, "**ab**cd**ef**");
  assert.equal(formattingState("**one** two", 0, 11).bold, "mixed");
  assert.equal(apply("**one** two", 0, 11, "bold").text, "**one two**");
  assert.equal(apply("**one** two", 4, 11, "bold").text, "**one two**");
});

test("colors and sizes replace their active markers", () => {
  assert.equal(apply("{{color:red}}word{{/color}}", 13, 17, "color:blue").text, "{{color:blue}}word{{/color}}");
  assert.equal(apply("{{size:small}}word{{/size}}", 14, 18, "large").text, "{{size:large}}word{{/size}}");
  assert.equal(apply("{{color:red}}abcdef{{/color}}", 15, 17, "color:blue").text, "{{color:red}}ab{{/color}}{{color:blue}}cd{{/color}}{{color:red}}ef{{/color}}");
  assert.equal(apply("{{color:red}}word{{/color}}", 13, 17, "color:red").text, "{{color:red}}word{{/color}}");
  assert.equal(apply("{{size:small}}word{{/size}}", 14, 18, "small").text, "{{size:small}}word{{/size}}");
  const mixed = "{{color:red}}one{{/color}} two";
  assert.equal(formattingState(mixed, 13, mixed.length).color, "mixed");
  assert.equal(apply(mixed, 13, mixed.length, "color:blue").text, "{{color:blue}}one two{{/color}}");
});

test("active state and clearing nested styles keep ordinary Markdown content", () => {
  const source = "**{{color:red}}word{{/color}}**";
  assert.equal(formattingState(source, source.indexOf("word"), source.indexOf("word") + 4).bold, true);
  assert.equal(formattingState(source, source.indexOf("word") + 4, source.indexOf("word") + 4).color, "red");
  const edit = clearFormattingEdit(source, source.indexOf("word"), source.indexOf("word") + 4);
  assert.equal(source.slice(0, edit.from) + edit.insert + source.slice(edit.to), "word");
  const partial = clearFormattingEdit("**abcdef**", 4, 6);
  assert.equal("**abcdef**".slice(0, partial.from) + partial.insert + "**abcdef**".slice(partial.to), "**ab**cd**ef**");
  const colorPartial = clearFormattingEdit("{{color:red}}abcdef{{/color}}", 15, 17, false, "color");
  assert.equal("{{color:red}}abcdef{{/color}}".slice(0, colorPartial.from) + colorPartial.insert + "{{color:red}}abcdef{{/color}}".slice(colorPartial.to), "{{color:red}}ab{{/color}}cd{{color:red}}ef{{/color}}");
  const mixed = "{{color:red}}one{{/color}} two";
  const mixedReset = clearFormattingEdit(mixed, 13, mixed.length, false, "color");
  assert.equal(mixed.slice(0, mixedReset.from) + mixedReset.insert + mixed.slice(mixedReset.to), "one two");
});

test("reset clears color, size and heading while retaining bold", () => {
  const source = "## **{{color:red}}{{size:small}}word{{/size}}{{/color}}**";
  const from = source.indexOf("word"), to = from + 4;
  const edit = resetDefaultEdit(source, from, to);
  assert.equal(source.slice(0, edit.from) + edit.insert + source.slice(edit.to), "**word**");
});

test("inline Markdown formatting preserves a reversed selection and can be undone as one change", () => {
  const edit = inlineFormatEdit("one word two", 8, 4, "bold");
  assert.deepEqual(edit, { from: 4, to: 8, insert: "**word**", anchor: 10, head: 6 });
  const wrapped = "one **word** two";
  const remove = inlineFormatEdit(wrapped, edit.anchor, edit.head, "bold");
  assert.deepEqual(remove, { from: 4, to: 12, insert: "word", anchor: 8, head: 4 });
});

test("inline code toggles off when its full syntax is selected", () => {
  assert.equal(inlineFormatEdit("a `code` sample", 2, 8, "code").insert, "code");
});

test("restricted style markers parse only approved values outside code", () => {
  const content = "{{color:blue}}blue {{u}}line{{/u}}{{/color}} `{{mark}}code{{/mark}}` {{color:url}}no{{/color}}";
  const spans = parseVellumSpans(content);
  assert.deepEqual(spans.map((span) => [span.kind, span.value]), [["u", null], ["color", "blue"]]);
  assert.equal(content.slice(spans[0].contentFrom, spans[0].contentTo), "line");
});

test("line styles replace an existing heading or list prefix", () => {
  assert.deepEqual(linePrefixEdit("## Title", "heading:3"), { remove: 3, insert: "### " });
  assert.deepEqual(linePrefixEdit("- [ ] Task", "bullet"), { remove: 6, insert: "- " });
  assert.deepEqual(linePrefixEdit("# Title", "normal"), { remove: 2, insert: "" });
});
