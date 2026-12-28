import type { SelectionRange } from "@codemirror/state";
import type { SourceRange } from "./markdownMath";

/** A collapsed cursor belongs to a syntax range at either boundary. */
export function isMarkdownRangeActive(range: SourceRange, selections: readonly SelectionRange[], reading = false): boolean {
  return !reading && selections.some((selection) => selection.from <= range.to && selection.to >= range.from);
}

export function shouldHideMarkdownSyntax(range: SourceRange, selections: readonly SelectionRange[], reading = false): boolean {
  return !isMarkdownRangeActive(range, selections, reading);
}
