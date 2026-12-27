import { markdownLanguage } from "@codemirror/lang-markdown";

export type InlineFormat = "bold" | "italic" | "strike" | "code" | "underline" | "highlight" | "small" | "large" | `color:${TextColor}`;
export type TextColor = "muted" | "red" | "orange" | "green" | "blue" | "purple";
export type VellumSpan = { kind: "u" | "mark" | "color" | "size"; value: string | null; openFrom: number; openTo: number; contentFrom: number; contentTo: number; closeFrom: number; closeTo: number };
export type TextEdit = { from: number; to: number; insert: string; anchor: number; head: number };
export type FormatValue = boolean | "mixed";
export type FormattingState = { bold: FormatValue; italic: FormatValue; underline: FormatValue; strike: FormatValue; highlight: FormatValue; code: FormatValue; color: TextColor | "mixed" | null; size: "small" | "large" | "mixed" | null; heading: number | "mixed" };
type StyleRange = { kind: string; value: string | null; openFrom: number; openTo: number; contentFrom: number; contentTo: number; closeFrom: number; closeTo: number };

export const textColors: TextColor[] = ["muted", "red", "orange", "green", "blue", "purple"];

function delimiters(format: InlineFormat, selected: string): [string, string] {
  if (format === "bold") return ["**", "**"];
  if (format === "italic") return ["*", "*"];
  if (format === "strike") return ["~~", "~~"];
  if (format === "code") {
    const longest = Math.max(0, ...[...selected.matchAll(/`+/g)].map((match) => match[0].length));
    const ticks = "`".repeat(longest + 1);
    const padding = selected.startsWith("`") || selected.endsWith("`") ? " " : "";
    return [ticks + padding, padding + ticks];
  }
  if (format === "underline") return ["{{u}}", "{{/u}}"];
  if (format === "highlight") return ["{{mark}}", "{{/mark}}"];
  if (format === "small" || format === "large") return [`{{size:${format}}}`, "{{/size}}"];
  return [`{{color:${format.slice(6)}}}`, "{{/color}}"];
}

function styleRanges(content: string): StyleRange[] {
  const ranges: StyleRange[] = parseVellumSpans(content).map((span) => ({ ...span, kind: span.kind === "u" ? "underline" : span.kind === "mark" ? "highlight" : span.kind }));
  markdownLanguage.parser.parse(content).iterate({ enter: (node) => {
    const kind = ({ StrongEmphasis: "bold", Emphasis: "italic", Strikethrough: "strike", InlineCode: "code" } as Record<string, string>)[node.name];
    if (!kind) return;
    const cursor = node.node.cursor();
    const marks: Array<{ from: number; to: number }> = [];
    if (cursor.firstChild()) do { if (["EmphasisMark", "StrikethroughMark", "CodeMark"].includes(cursor.name)) marks.push({ from: cursor.from, to: cursor.to }); } while (cursor.nextSibling());
    if (marks.length < 2) return;
    ranges.push({ kind, value: null, openFrom: marks[0].from, openTo: marks[0].to, contentFrom: marks[0].to, contentTo: marks[marks.length - 1].from, closeFrom: marks[marks.length - 1].from, closeTo: marks[marks.length - 1].to });
  } });
  return ranges;
}

function valueAt(ranges: StyleRange[], kind: string, position: number): string | null {
  return ranges.filter((range) => range.kind === kind && range.contentFrom <= position && position < range.contentTo).sort((a, b) => a.contentTo - a.contentFrom - (b.contentTo - b.contentFrom))[0]?.value ?? (ranges.some((range) => range.kind === kind && range.contentFrom <= position && position < range.contentTo) ? "active" : null);
}

export function formattingState(content: string, anchor: number, head: number): FormattingState {
  const ranges = styleRanges(content);
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  const positions = from === to ? [] : Array.from({ length: to - from }, (_, index) => from + index).filter((position) => !ranges.some((range) => position >= range.openFrom && position < range.openTo || position >= range.closeFrom && position < range.closeTo));
  const values = (kind: string) => from === to ? [valueAt(ranges, kind, from) ?? valueAt(ranges, kind, Math.max(0, from - 1))] : [...new Set(positions.map((position) => valueAt(ranges, kind, position)))];
  const boolean = (kind: string): FormatValue => { const found = values(kind); return found.length > 1 ? "mixed" : found[0] !== null && found[0] !== undefined; };
  const valued = (kind: string) => { const found = values(kind); return found.length > 1 ? "mixed" : found[0] === "active" ? null : found[0] ?? null; };
  const lines = content.slice(0, from).split("\n").length;
  const last = content.slice(0, Math.max(from, to - 1)).split("\n").length;
  const allLines = content.split("\n");
  const headingStarts = new Map<number, number>();
  markdownLanguage.parser.parse(content).iterate({ enter: (node) => {
    const level = /^ATXHeading([1-6])$/.exec(node.name);
    if (level) headingStarts.set(node.from, Number(level[1]));
  } });
  let lineStart = content.slice(0, from).lastIndexOf("\n") + 1;
  const headings = new Set<number>();
  for (const line of allLines.slice(lines - 1, last)) {
    headings.add(headingStarts.get(lineStart) ?? 0);
    lineStart += line.length + 1;
  }
  return { bold: boolean("bold"), italic: boolean("italic"), underline: boolean("underline"), strike: boolean("strike"), highlight: boolean("highlight"), code: boolean("code"), color: valued("color") as FormattingState["color"], size: valued("size") as FormattingState["size"], heading: headings.size === 1 ? [...headings][0] : "mixed" };
}

/** A single CodeMirror change keeps formatting inside the normal undo history. */
export function inlineFormatEdit(content: string, anchor: number, head: number, format: InlineFormat): TextEdit {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const selected = content.slice(from, to);
  const [open, close] = delimiters(format, selected);
  const kind = format.startsWith("color:") ? "color" : format === "small" || format === "large" ? "size" : format;
  const active = styleRanges(content).filter((range) => range.kind === kind && range.contentFrom <= from && range.contentTo >= to).sort((a, b) => a.contentTo - a.contentFrom - (b.contentTo - b.contentFrom))[0];
  if (active) {
    if ((kind === "color" || kind === "size") && active.value === (kind === "color" ? format.slice(6) : format)) return { from, to: from, insert: "", anchor, head };
    if ((kind === "color" || kind === "size") && active.value !== (kind === "color" ? format.slice(6) : format)) {
      const oldOpen = content.slice(active.openFrom, active.openTo), oldClose = content.slice(active.closeFrom, active.closeTo);
      const before = content.slice(active.contentFrom, from), after = content.slice(to, active.contentTo);
      const insert = (before ? oldOpen + before + oldClose : "") + open + selected + close + (after ? oldOpen + after + oldClose : "");
      const start = active.openFrom + (before ? oldOpen.length + before.length + oldClose.length : 0) + open.length;
      return { from: active.openFrom, to: active.closeTo, insert, anchor: anchor <= head ? start : start + selected.length, head: anchor <= head ? start + selected.length : start };
    }
    const prefix = content.slice(active.openFrom, active.openTo), suffix = content.slice(active.closeFrom, active.closeTo);
    const before = content.slice(active.contentFrom, from), after = content.slice(to, active.contentTo);
    const otherMarkers = new Set<number>();
    for (const range of styleRanges(content)) if (range !== active && range.kind !== kind) for (const [left, right] of [[range.openFrom, range.openTo], [range.closeFrom, range.closeTo]]) for (let position = left; position < right; position += 1) otherMarkers.add(position);
    if ([...before].every((_, index) => otherMarkers.has(active.contentFrom + index)) && [...after].every((_, index) => otherMarkers.has(to + index))) {
      const insert = content.slice(active.contentFrom, active.contentTo);
      return { from: active.openFrom, to: active.closeTo, insert, anchor: anchor - prefix.length, head: head - prefix.length };
    }
    const insert = (before ? prefix + before + suffix : "") + selected + (after ? prefix + after + suffix : "");
    const start = active.openFrom + (before ? prefix.length + before.length + suffix.length : 0);
    return { from: active.openFrom, to: active.closeTo, insert, anchor: anchor <= head ? start : start + selected.length, head: anchor <= head ? start + selected.length : start };
  }
  const contained = styleRanges(content).filter((range) => range.kind === kind && range.openFrom >= from && range.closeTo <= to);
  if (contained.length === 1 && contained[0].openFrom === from && contained[0].closeTo === to) {
    if ((kind === "color" || kind === "size") && contained[0].value !== (kind === "color" ? format.slice(6) : format)) {
      const old = contained[0];
      const next = content.slice(old.openFrom, old.openTo).replace(old.value ?? "", kind === "color" ? format.slice(6) : format);
      const insert = next + content.slice(old.contentFrom, old.contentTo) + content.slice(old.closeFrom, old.closeTo);
      return { from, to, insert, anchor: anchor <= head ? from + next.length : from + insert.length - (old.closeTo - old.closeFrom), head: anchor <= head ? from + insert.length - (old.closeTo - old.closeFrom) : from + next.length };
    }
    const insert = content.slice(contained[0].contentFrom, contained[0].contentTo);
    return { from, to, insert, anchor: anchor <= head ? from : from + insert.length, head: anchor <= head ? from + insert.length : from };
  }
  if (contained.length) {
    const removed = new Set<number>();
    for (const range of contained) for (const [start, end] of [[range.openFrom, range.openTo], [range.closeFrom, range.closeTo]]) for (let index = start; index < end; index += 1) removed.add(index);
    const normalized = [...selected].filter((_, index) => !removed.has(from + index)).join("");
    const insert = open + normalized + close;
    const start = from + open.length;
    return { from, to, insert, anchor: anchor <= head ? start : start + normalized.length, head: anchor <= head ? start + normalized.length : start };
  }
  const overlapping = styleRanges(content).filter((range) => range.kind === kind && range.contentFrom < to && range.contentTo > from);
  if (overlapping.length) {
    const start = Math.min(from, ...overlapping.map((range) => range.openFrom));
    const end = Math.max(to, ...overlapping.map((range) => range.closeTo));
    const removed = new Set<number>();
    for (const range of overlapping) for (const [left, right] of [[range.openFrom, range.openTo], [range.closeFrom, range.closeTo]]) for (let position = left; position < right; position += 1) removed.add(position);
    const plain = [...content.slice(start, end)].filter((_, index) => !removed.has(start + index)).join("");
    const mapped = (position: number) => start + open.length + position - start - [...removed].filter((removedPosition) => removedPosition < position).length;
    return { from: start, to: end, insert: open + plain + close, anchor: mapped(anchor), head: mapped(head) };
  }
  const wrapped = content.slice(from - open.length, from) === open && content.slice(to, to + close.length) === close;
  const start = wrapped ? from - open.length : from;
  const end = wrapped ? to + close.length : to;
  const insert = wrapped ? selected : open + selected + close;
  const selectionStart = wrapped ? start : start + open.length;
  const selectionEnd = selectionStart + selected.length;
  return { from: start, to: end, insert, anchor: anchor <= head ? selectionStart : selectionEnd, head: anchor <= head ? selectionEnd : selectionStart };
}

export function clearFormattingEdit(content: string, anchor: number, head: number, defaultsOnly = false, onlyKind?: "color" | "size"): TextEdit {
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  const affected = styleRanges(content).filter((range) => (!onlyKind || range.kind === onlyKind) && (!defaultsOnly || range.kind === "color" || range.kind === "size") && ((range.contentFrom <= from && range.contentTo >= to) || (range.contentFrom < to && range.contentTo > from) || (range.openFrom >= from && range.closeTo <= to)));
  if (affected.length === 1) {
    const range = affected[0];
    const open = content.slice(range.openFrom, range.openTo), close = content.slice(range.closeFrom, range.closeTo);
    const before = from > range.contentFrom ? content.slice(range.contentFrom, Math.min(from, range.contentTo)) : "";
    const after = to < range.contentTo ? content.slice(Math.max(to, range.contentFrom), range.contentTo) : "";
    const prefix = from < range.contentFrom ? content.slice(from, range.openFrom) : "";
    const inner = content.slice(Math.max(from, range.contentFrom), Math.min(to, range.contentTo));
    const suffix = to > range.contentTo ? content.slice(range.closeTo, to) : "";
    const selected = prefix + inner + suffix;
    const insert = (before ? open + before + close : "") + selected + (after ? open + after + close : "");
    const start = Math.min(from, range.openFrom), end = Math.max(to, range.closeTo);
    const selectionStart = start + (before ? open.length + before.length + close.length : 0);
    return { from: start, to: end, insert, anchor: anchor <= head ? selectionStart : selectionStart + selected.length, head: anchor <= head ? selectionStart + selected.length : selectionStart };
  }
  const start = Math.min(from, ...affected.map((range) => range.openFrom));
  const end = Math.max(to, ...affected.map((range) => range.closeTo));
  const removed = new Set<number>();
  for (const range of affected) for (const [left, right] of [[range.openFrom, range.openTo], [range.closeFrom, range.closeTo]]) for (let position = left; position < right; position += 1) removed.add(position);
  const insert = [...content.slice(start, end)].filter((_, index) => !removed.has(start + index)).join("");
  const mapped = (position: number) => position - start - [...removed].filter((removedPosition) => removedPosition < position).length;
  return { from: start, to: end, insert, anchor: start + mapped(anchor), head: start + mapped(head) };
}

export function resetDefaultEdit(content: string, anchor: number, head: number, clearAll = false): TextEdit {
  const cleared = clearFormattingEdit(content, anchor, head, !clearAll);
  let result = content.slice(0, cleared.from) + cleared.insert + content.slice(cleared.to);
  let nextAnchor = cleared.anchor, nextHead = cleared.head;
  const from = Math.min(nextAnchor, nextHead), to = Math.max(nextAnchor, nextHead);
  let offset = 0;
  for (const line of result.split("\n")) {
    const prefix = /^#{1,6}\s+/.exec(line)?.[0] ?? "";
    if (prefix && offset <= to && offset + line.length >= from) {
      result = result.slice(0, offset) + result.slice(offset + prefix.length);
      if (nextAnchor > offset) nextAnchor = Math.max(offset, nextAnchor - prefix.length);
      if (nextHead > offset) nextHead = Math.max(offset, nextHead - prefix.length);
    }
    offset += line.length + 1 - (prefix && offset <= to && offset + line.length >= from ? prefix.length : 0);
  }
  let start = 0;
  while (start < content.length && start < result.length && content[start] === result[start]) start += 1;
  let oldEnd = content.length, newEnd = result.length;
  while (oldEnd > start && newEnd > start && content[oldEnd - 1] === result[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
  return { from: start, to: oldEnd, insert: result.slice(start, newEnd), anchor: nextAnchor, head: nextHead };
}

/** Only this bounded literal extension is styled; no HTML is interpreted. */
export function parseVellumSpans(content: string): VellumSpan[] {
  const excluded: Array<[number, number]> = [];
  try {
    markdownLanguage.parser.parse(content).iterate({ enter: (node) => {
      if (["FencedCode", "CodeBlock", "InlineCode", "CodeText"].includes(node.name)) excluded.push([node.from, node.to]);
    } });
  } catch { return []; }
  const stack: Array<{ kind: VellumSpan["kind"]; value: string | null; from: number; to: number }> = [];
  const spans: VellumSpan[] = [];
  const token = /\{\{(\/)?(u|mark|color|size)(?::([a-z]+))?\}\}/g;
  for (const match of content.matchAll(token)) {
    const from = match.index;
    const to = from + match[0].length;
    if (excluded.some(([start, end]) => from < end && to > start)) continue;
    const kind = match[2] as VellumSpan["kind"];
    const value = match[3] ?? null;
    if (!match[1]) {
      if ((kind === "color" && !textColors.includes(value as TextColor)) || (kind === "size" && value !== "small" && value !== "large") || ((kind === "u" || kind === "mark") && value)) continue;
      stack.push({ kind, value, from, to });
    } else if (!value && stack[stack.length - 1]?.kind === kind) {
      const start = stack.pop()!;
      spans.push({ kind, value: start.value, openFrom: start.from, openTo: start.to, contentFrom: start.to, contentTo: from, closeFrom: from, closeTo: to });
    }
  }
  return spans;
}

export function linePrefixEdit(line: string, kind: "normal" | `heading:${number}` | "bullet" | "number" | "checklist" | "quote"): { remove: number; insert: string } {
  const heading = /^#{1,6}\s+/.exec(line)?.[0] ?? "";
  const list = /^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|>\s+)/.exec(line)?.[0] ?? "";
  const remove = (kind === "normal" || kind.startsWith("heading:")) ? heading.length : list.length;
  const insert = kind === "normal" ? "" : kind.startsWith("heading:") ? "#".repeat(Number(kind.slice(8))) + " " : kind === "bullet" ? "- " : kind === "number" ? "1. " : kind === "checklist" ? "- [ ] " : "> ";
  return { remove, insert };
}
