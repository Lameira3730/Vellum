import assert from "node:assert/strict";
import test from "node:test";
import { findMathRanges, renderMathToHtml } from "../src/data/markdownMath.ts";
import { copyCodeToClipboard, codeLanguage, supportedCodeLanguages, tokenizeCode } from "../src/data/codeHighlight.ts";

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
