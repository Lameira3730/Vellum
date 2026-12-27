import { HighlightStyle, LanguageDescription } from "@codemirror/language";
import { highlightTree, tags } from "@lezer/highlight";
import { languages } from "@codemirror/language-data";

export const supportedCodeLanguages = ["Rust", "Python", "Java", "JavaScript", "TypeScript", "C", "C++", "C#", "SQL", "HTML", "CSS", "JSON", "Bash", "YAML"] as const;
const codeHighlight = HighlightStyle.define([
  { tag: tags.keyword, class: "cm-code-keyword" },
  { tag: tags.controlKeyword, class: "cm-code-keyword" },
  { tag: tags.definition(tags.variableName), class: "cm-code-definition" },
  { tag: tags.typeName, class: "cm-code-type" },
  { tag: tags.className, class: "cm-code-type" },
  { tag: tags.string, class: "cm-code-string" },
  { tag: tags.number, class: "cm-code-number" },
  { tag: tags.bool, class: "cm-code-number" },
  { tag: tags.comment, class: "cm-code-comment" },
  { tag: tags.operator, class: "cm-code-operator" },
  { tag: tags.regexp, class: "cm-code-string" },
  { tag: tags.special(tags.string), class: "cm-code-string" },
]);

export type CodeToken = { from: number; to: number; className: string };

export async function copyCodeToClipboard(source: string, clipboard: Pick<Clipboard, "writeText"> | undefined = navigator.clipboard) {
  if (!clipboard?.writeText) throw new Error("Clipboard access is unavailable in this WebView.");
  await clipboard.writeText(source);
}

export function codeLanguage(name: string) {
  return LanguageDescription.matchLanguageName(languages, name, false);
}

export async function tokenizeCode(source: string, languageName: string): Promise<CodeToken[]> {
  const description = codeLanguage(languageName);
  if (!description) return [];
  const support = await description.load();
  const tokens: CodeToken[] = [];
  highlightTree(support.language.parser.parse(source), codeHighlight, (from, to, className) => {
    if (className) tokens.push({ from, to, className });
  });
  return tokens;
}
