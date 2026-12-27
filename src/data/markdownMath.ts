import katex from "katex";

export type SourceRange = { from: number; to: number };
export type MathRange = SourceRange & { latex: string; display: boolean };

function escaped(source: string, index: number) {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function overlaps(range: SourceRange, excluded: readonly SourceRange[]) {
  return excluded.some((item) => item.from < range.to && item.to > range.from);
}

function currencyLike(value: string) {
  const trimmed = value.trim();
  return /^[-+]?\d[\d,]*(?:\.\d+)?$/.test(trimmed) || /^\d[\d,]*(?:\.\d+)?\s+and\s*$/i.test(trimmed) || /^\d[\d,]*(?:\.\d+)?\s*[-–]\s*$/.test(trimmed);
}

export function findMathRanges(source: string, excluded: readonly SourceRange[] = []): MathRange[] {
  const found: MathRange[] = [];
  for (let index = 0; index < source.length;) {
    if (source[index] !== "$" || escaped(source, index)) { index += 1; continue; }
    const display = source[index + 1] === "$";
    const delimiter = display ? "$$" : "$";
    if (!display && source[index - 1] === "$") { index += 1; continue; }
    const before = source[index - 1] ?? "";
    if (!display && /[\p{L}\p{N}]/u.test(before)) { index += 1; continue; }
    let end = -1;
    for (let cursor = index + delimiter.length; cursor < source.length; cursor += 1) {
      if (display && source[cursor] === "\n" && source[cursor + 1] !== "$") continue;
      if (source.startsWith(delimiter, cursor) && !escaped(source, cursor)) { end = cursor; break; }
      if (!display && source[cursor] === "\n") break;
    }
    if (end < 0) { index += delimiter.length; continue; }
    const contentFrom = index + delimiter.length;
    const latex = source.slice(contentFrom, end);
    const range = { from: index, to: end + delimiter.length, latex, display };
    const after = source[end + delimiter.length] ?? "";
    if (!latex.trim() || (!display && /[\p{L}\p{N}]/u.test(after)) || (!display && currencyLike(latex)) || overlaps(range, excluded)) { index = end + delimiter.length; continue; }
    found.push(range);
    index = range.to;
  }
  return found;
}

export function renderMathToHtml(latex: string, display: boolean) {
  return katex.renderToString(latex, { displayMode: display, throwOnError: true, trust: false, output: "htmlAndMathml", strict: "ignore" });
}
