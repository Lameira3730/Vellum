import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { history, indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { Strikethrough, Table, TaskList } from "@lezer/markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { findMathRanges, renderMathToHtml, type SourceRange } from "./data/markdownMath";
import { isMarkdownRangeActive, shouldHideMarkdownSyntax } from "./data/markdownSyntaxVisibility";
import { clipboardHtmlListsToMarkdown, normalizePastedMarkdownLists } from "./data/clipboardMarkdown";
import { copyCodeToClipboard, supportedCodeLanguages, tokenizeCode } from "./data/codeHighlight";
import "katex/dist/katex.min.css";
import { tags } from "@lezer/highlight";
import { Annotation, Compartment, EditorState, Transaction, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, WidgetType } from "@codemirror/view";
import { invoke } from "./data/persistenceInvoke";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { createPortal } from "react-dom";
import { Check, MoreHorizontal, X, ZoomIn, ZoomOut } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { currentPlatform } from "./platform";
import { externalLinks, pdfPageReference, safeHttpUrl, type ExternalLink } from "./data/externalLinks";
import { backlinksFor, noteCatalog, parseWikiLinks, resolveWikiLink, selectedWikiLink, suggestNotes, type NoteCatalog, type WikiLink } from "./data/noteLinks";
import type { Note } from "./data/notes";
import NoteContextMenu, { type NoteMenuKind } from "./NoteContextMenu";
import { clearFormattingEdit, formattingState, inlineFormatEdit, linePrefixEdit, parseVellumSpans, resetDefaultEdit, type InlineFormat, type VellumSpan } from "./data/editorFormatting";
import { closeDiagnostic } from "./data/closeDiagnostics.ts";
import { captureContextSelection, contextMenuSelection, type CapturedContextSelection } from "./data/contextSelection";
import { useEditorPreferences, type EditorMode } from "./data/editorPreferences";
import { noteImageCache, type NoteImageLease } from "./data/noteImageCache";
import type { CSSProperties } from "react";
import type { WorkspaceTabViewState } from "./workspaceHistory";

type MarkdownRange = { from: number; to: number; name: string };
type LinkEditor = { from: number; to: number; text: string; url: string; x: number; y: number; anchor: number; head: number; existing: boolean };
type ImageTarget = { from: number; to: number; alt: string; hash: string; extension: string; width: number | null };
type ContextMenu = { kind: NoteMenuKind; x: number; y: number; anchor: number; head: number; image: ImageTarget | null; doc: EditorState["doc"] };
type ContextPointer = { selection: CapturedContextSelection; doc: EditorState["doc"]; x: number; y: number; at: number };
type MenuWikiPicker = { from: number; to: number; anchor: number; head: number; label: string; query: string; x: number; y: number };
type ImageEdit = { kind: "alt" | "resize"; image: ImageTarget; value: string; x: number; y: number };

function followPdfReference(url: string, sourceId?: string, paneId?: string) {
  const target = pdfPageReference(url);
  if (target) window.dispatchEvent(new CustomEvent("vellum:open-pdf-reference", { detail: { ...target, sourceId, paneId, handled: false } }));
}

function imageAt(editor: EditorView, position: number): ImageTarget | null {
  let image: ImageTarget | null = null;
  syntaxTree(editor.state).iterate({ enter: (node) => {
    if (node.name !== "Image" || position < node.from || position > node.to) return;
    const match = imageReference.exec(editor.state.sliceDoc(node.from, node.to));
    if (match) image = { from: node.from, to: node.to, alt: match[1], hash: match[2], extension: match[3], width: match[4] ? Number(match[4]) : null };
  } });
  return image;
}

function pointerInsideNativeSelection(editor: EditorView, x: number, y: number): boolean {
  const native = window.getSelection();
  if (!native?.rangeCount) return false;
  for (let index = 0; index < native.rangeCount; index += 1) {
    const range = native.getRangeAt(index);
    if (!editor.dom.contains(range.commonAncestorContainer)) continue;
    for (const rect of range.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
    }
  }
  return false;
}

function applyInlineFormat(editor: EditorView, format: InlineFormat, anchor = editor.state.selection.main.anchor, head = editor.state.selection.main.head) {
  if (editor.state.readOnly) return;
  const edit = inlineFormatEdit(editor.state.doc.toString(), anchor, head, format);
  editor.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor, head: edit.head }, scrollIntoView: true });
  editor.focus();
}

class HorizontalRuleWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const rule = document.createElement("hr"); rule.className = "cm-live-horizontal-rule"; return rule; }
}

class ListMarkerWidget extends WidgetType {
  constructor(readonly marker: string) { super(); }
  eq(other: ListMarkerWidget) { return other.marker === this.marker; }
  toDOM() { const marker = document.createElement("span"); marker.className = "cm-live-list-marker"; marker.textContent = /^\s*[-+*]/.test(this.marker) ? "•" : this.marker.trim().replace(/[.)]$/, "."); return marker; }
}

class ReadingTaskWidget extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  eq(other: ReadingTaskWidget) { return this.checked === other.checked; }
  toDOM() { const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = this.checked; checkbox.disabled = true; checkbox.className = "cm-reading-task"; return checkbox; }
}

class ReadingCodeWidget extends WidgetType {
  constructor(readonly source: string, readonly languageName = "", readonly from = 0, readonly to = 0, readonly wrap = true, readonly lineNumbers = false, readonly fontFamily: string | null = null, readonly fontSize: number | null = null, readonly editable = false, readonly changeLanguage?: (from: number, to: number, language: string) => void) { super(); }
  eq(other: ReadingCodeWidget) { return this.source === other.source && this.languageName === other.languageName && this.from === other.from && this.to === other.to && this.wrap === other.wrap && this.lineNumbers === other.lineNumbers && this.fontFamily === other.fontFamily && this.fontSize === other.fontSize && this.editable === other.editable; }
  toDOM() {
    const root = document.createElement("div"); root.className = `cm-code-block${this.wrap ? " is-wrapped" : " is-unwrapped"}${this.lineNumbers ? " has-line-numbers" : ""}`; root.dataset.language = this.languageName.toLowerCase();
    if (this.fontFamily) root.style.setProperty("--note-code-font-family", this.fontFamily === "ui-monospace" ? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" : `"${this.fontFamily.replace(/"/g, "")}", ui-monospace, monospace`);
    if (this.fontSize) root.style.setProperty("--note-code-font-size", `${this.fontSize}px`);
    const controls = document.createElement("div"); controls.className = "cm-code-controls";
    const language = document.createElement("select"); language.className = "cm-code-language"; language.setAttribute("aria-label", "Code language"); language.disabled = !this.editable;
    const plain = document.createElement("option"); plain.value = ""; plain.textContent = "Plain text"; language.append(plain);
    const current = this.languageName ? this.languageName : "";
    if (current && !supportedCodeLanguages.some((item) => item.toLowerCase() === current.toLowerCase())) { const option = document.createElement("option"); option.value = current; option.textContent = current; language.append(option); }
    for (const name of supportedCodeLanguages) { const option = document.createElement("option"); option.value = name; option.textContent = name; language.append(option); }
    language.value = current;
    language.addEventListener("mousedown", (event) => event.stopPropagation());
    language.addEventListener("change", () => { if (this.changeLanguage && language.value !== current) this.changeLanguage(this.from, this.to, language.value); });
    const copy = document.createElement("button"); copy.type = "button"; copy.className = "cm-code-copy"; copy.textContent = "Copy"; copy.setAttribute("aria-label", "Copy code");
    const codeText = codeBody(this.source);
    copy.addEventListener("mousedown", (event) => event.preventDefault());
    copy.addEventListener("click", () => { void copyCodeToClipboard(codeText).then(() => { copy.textContent = "Copied"; setTimeout(() => { copy.textContent = "Copy"; }, 1200); }).catch(() => { copy.textContent = "Unavailable"; setTimeout(() => { copy.textContent = "Copy"; }, 1500); }); });
    controls.append(language, copy); root.append(controls);
    const pre = document.createElement("pre"); pre.className = "cm-code-scroll"; const code = document.createElement("code"); code.className = "cm-code-content"; pre.append(code); root.append(pre);
    let destroyed = false;
    const renderTokens = async () => {
      const tokens = this.languageName ? await tokenizeCode(codeText, this.languageName).catch(() => []) : [];
      if (destroyed) return;
      renderCodeLines(code, codeText, tokens);
    };
    void renderTokens();
    codeWidgetDestroy.set(root, () => { destroyed = true; });
    return root;
  }
  destroy(dom: HTMLElement) { codeWidgetDestroy.get(dom)?.(); codeWidgetDestroy.delete(dom); }
  ignoreEvent(event: Event) { return event.target instanceof HTMLSelectElement || event.target instanceof HTMLButtonElement; }
}

const codeWidgetDestroy = new WeakMap<HTMLElement, () => void>();
function codeBody(source: string) {
  const lines = source.split("\n");
  if (!/^\s*(?:`{3,}|~{3,})/.test(lines[0] ?? "")) return lines.map((line) => line.replace(/^(?: {4}|\t)/, "")).join("\n");
  lines.shift(); if (/^\s*(?:`{3,}|~{3,})\s*$/.test(lines[lines.length - 1] ?? "")) lines.pop();
  return lines.join("\n");
}
function renderCodeLines(root: HTMLElement, source: string, tokens: Array<{ from: number; to: number; className: string }>) {
  root.replaceChildren();
  const lines = source.split("\n"); let offset = 0;
  for (const [index, line] of lines.entries()) {
    const row = document.createElement("span"); row.className = "cm-code-line";
    const lineEnd = offset + line.length;
    let cursor = offset;
    for (const token of tokens) {
      const from = Math.max(cursor, token.from, offset); const to = Math.min(lineEnd, token.to);
      if (to <= from) continue;
      if (from > cursor) row.append(document.createTextNode(source.slice(cursor, from)));
      const span = document.createElement("span"); span.className = token.className; span.textContent = source.slice(from, to); row.append(span); cursor = to;
    }
    if (cursor < lineEnd) row.append(document.createTextNode(source.slice(cursor, lineEnd)));
    if (index < lines.length - 1) row.append(document.createTextNode("\n"));
    root.append(row); offset = lineEnd + 1;
  }
}

class EquationWidget extends WidgetType {
  constructor(readonly latex: string, readonly display: boolean) { super(); }
  eq(other: EquationWidget) { return this.latex === other.latex && this.display === other.display; }
  toDOM() {
    const node = document.createElement(this.display ? "div" : "span"); node.className = `cm-equation${this.display ? " is-display" : " is-inline"}`;
    try { node.innerHTML = renderMathToHtml(this.latex, this.display); }
    catch { node.classList.add("is-invalid"); node.textContent = this.display ? `$$\n${this.latex}\n$$` : `$${this.latex}$`; node.title = "Invalid equation"; }
    return node;
  }
}

class ReadingTableWidget extends WidgetType {
  private imageCleanups: Array<() => void> = [];
  constructor(readonly source: string, readonly catalog?: NoteCatalog | null, readonly spaceId?: string, readonly noteId?: string, readonly paneId?: string, readonly ownerId?: string) { super(); }
  eq(other: ReadingTableWidget) { return this.source === other.source && this.catalog === other.catalog; }
  destroy(dom: HTMLElement) { widgetImageCleanups.get(dom)?.(); widgetImageCleanups.delete(dom); }
  private appendCell(cell: HTMLElement, value: string) {
    const token = /(!\[[^\]\n]*\]\(vellum-image\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)(?: "width=[1-9]\d{0,3}")?\)|\[\[[^\]\n]+\]\]|\[[^\]\n]+\]\((?:https?:\/\/|vellum-pdf\/)[^)\n]+\)|\{\{(?:u|mark|color:[a-z]+|size:[a-z]+)\}\}[^\n]*?\{\{\/(?:u|mark|color|size)\}\}|\*\*[^*\n]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|~~[^~\n]+~~|`[^`\n]+`)/g;
    let cursor = 0;
    for (const match of value.matchAll(token)) {
      const start = match.index;
      if (start > cursor) cell.append(document.createTextNode(value.slice(cursor, start)));
      const raw = match[0];
      if (raw.startsWith("![")) {
        const image = imageReference.exec(raw);
        if (image && this.noteId) {
          const element = document.createElement("img"); element.alt = image[1]; element.className = "cm-live-image";
          element.loading = "lazy"; element.decoding = "async";
          if (image[4]) element.style.width = `${image[4]}px`;
          element.addEventListener("click", () => window.dispatchEvent(new CustomEvent("vellum:preview-note-image", { detail: { ownerId: this.ownerId, noteId: this.noteId, hash: image[2], extension: image[3], alt: image[1] } })));
          reserveImageSize(element, image[2], image[4] ? Number(image[4]) : null);
          this.imageCleanups.push(loadVisibleImage(element, this.noteId, image[2], image[3],
            (lease) => { element.width = lease.width; element.height = lease.height; element.style.aspectRatio = `${lease.width} / ${lease.height}`; element.src = lease.url; },
            () => { element.alt = `${image[1] || "Image"} unavailable`; }));
          cell.append(element);
        } else cell.append(document.createTextNode(raw));
      } else if (raw.startsWith("[[")) {
        const link = parseWikiLinks(raw)[0];
        const target = link && this.catalog && this.spaceId ? resolveWikiLink(link, this.catalog, this.spaceId) : null;
        const button = document.createElement("button");
        button.type = "button"; button.className = target ? "cm-wiki-link" : "cm-wiki-link is-unresolved";
        button.textContent = link?.label ?? target?.title ?? link?.title ?? raw;
        button.disabled = !target;
        if (target) button.addEventListener("click", () => window.dispatchEvent(new CustomEvent("vellum:open-note-link", { detail: { targetId: target.id, targetSpaceId: target.spaceId, sourceId: this.noteId, paneId: this.paneId, mode: "replace", handled: false } })));
        cell.append(button);
      } else if (raw.startsWith("[")) {
        const linked = /^\[([^\]]+)\]\((.+)\)$/.exec(raw);
        const url = linked && (safeHttpUrl(linked[2]) || (pdfPageReference(linked[2]) ? linked[2] : null));
        const button = document.createElement("button"); button.type = "button"; button.className = "cm-live-link"; button.textContent = linked?.[1] ?? raw;
        if (url) button.addEventListener("click", () => { if (pdfPageReference(url)) followPdfReference(url, this.noteId, this.paneId); else void openUrl(url).catch(() => undefined); }); else button.disabled = true;
        cell.append(button);
      } else {
        const span = document.createElement("span");
        const extension = /^\{\{(u|mark|color:([a-z]+)|size:([a-z]+))\}\}([\s\S]*)\{\{\/(?:u|mark|color|size)\}\}$/.exec(raw);
        if (extension && parseVellumSpans(raw).some((item) => item.openFrom === 0 && item.closeTo === raw.length)) {
          const kind = extension[1].split(":")[0];
          const value = extension[2] ?? extension[3];
          span.className = `cm-vellum-${kind}${value ? ` cm-vellum-${kind}-${value}` : ""}`;
          this.appendCell(span, extension[4]);
        } else if (raw.startsWith("{{")) span.textContent = raw;
        else {
          span.className = raw.startsWith("**") ? "cm-live-strong" : raw.startsWith("~~") ? "cm-live-strikethrough" : raw.startsWith("`") ? "cm-live-inline-code" : raw.startsWith("*") ? "cm-live-emphasis" : "";
          this.appendCell(span, raw.slice(raw.startsWith("**") || raw.startsWith("~~") ? 2 : 1, raw.length - (raw.startsWith("**") || raw.startsWith("~~") ? 2 : 1)));
        }
        cell.append(span);
      }
      cursor = start + raw.length;
    }
    if (cursor < value.length) cell.append(document.createTextNode(value.slice(cursor)));
  }
  toDOM() {
    const table = document.createElement("table");
    table.className = "cm-reading-table";
    const lines = this.source.split("\n");
    for (const [index, line] of lines.entries()) {
      if (index === 1) continue;
      const row = table.insertRow();
      const cells = line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/);
      for (const value of cells) {
        const cell = index === 0 ? document.createElement("th") : document.createElement("td");
        this.appendCell(cell, value.trim().replace(/\\\|/g, "|"));
        row.append(cell);
      }
    }
    const cleanups = this.imageCleanups;
    widgetImageCleanups.set(table, () => { for (const cleanup of cleanups) cleanup(); });
    this.imageCleanups = [];
    return table;
  }
}

class WikiWidget extends WidgetType {
  constructor(readonly link: WikiLink, readonly target: Note | null, readonly ownerId: string, readonly sourceId?: string, readonly paneId?: string) { super(); }
  eq(other: WikiWidget) { return this.link.title === other.link.title && this.link.label === other.link.label && this.link.targetId === other.link.targetId && this.link.from === other.link.from && this.target?.title === other.target?.title && this.target?.id === other.target?.id; }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.target ? "cm-wiki-link" : "cm-wiki-link is-unresolved";
    span.textContent = this.link.label ?? this.target?.title ?? this.link.title;
    span.title = this.target ? `Open ${this.target.title}` : "Unresolved note link";
    span.addEventListener("mousedown", (event) => {
      if (!this.target || (!(currentPlatform() === "macos" ? event.metaKey : event.ctrlKey) && !span.closest('[data-editor-mode="reading"]'))) return;
      event.preventDefault(); event.stopPropagation();
      window.dispatchEvent(new CustomEvent("vellum:open-note-link", { detail: { targetId: this.target.id, targetSpaceId: this.target.spaceId, sourceId: this.sourceId, paneId: this.paneId, mode: "replace", handled: false } }));
    });
    span.addEventListener("mouseenter", () => window.dispatchEvent(new CustomEvent("vellum:hover-note-link", { detail: { ownerId: this.ownerId, target: this.target, link: this.link, paneId: this.paneId, rect: span.getBoundingClientRect() } })));
    span.addEventListener("mouseleave", () => window.dispatchEvent(new CustomEvent("vellum:leave-note-link", { detail: { ownerId: this.ownerId } })));
    return span;
  }
}

const imageReference = /^!\[([^\]]*)\]\(vellum-image\/([a-f0-9]{64})\.(png|jpg|gif|webp)(?: "width=([1-9]\d{0,3})")?\)$/;
const imageMime: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const widgetImageCleanups = new WeakMap<HTMLElement, () => void>();

function displayImageWidth(width: number, height: number) { return Math.min(width, 760, height > 0 ? 480 * width / height : 760); }

function reserveImageSize(element: HTMLElement, hash: string, width: number | null) {
  const dimensions = noteImageCache.dimensions(hash);
  element.style.width = `${width ?? (dimensions ? displayImageWidth(dimensions.width, dimensions.height) : 480)}px`;
  element.style.aspectRatio = dimensions?.width && dimensions.height ? `${dimensions.width} / ${dimensions.height}` : "4 / 3";
}

function loadVisibleImage(element: HTMLElement, noteId: string, hash: string, extension: string, ready: (lease: NoteImageLease) => void, failed: () => void): () => void {
  let disposed = false;
  let started = false;
  let lease: NoteImageLease | null = null;
  const start = () => {
    if (started || disposed) return;
    started = true;
    observer?.disconnect();
    void noteImageCache.acquire(noteId, hash, extension).then((resource) => {
      if (disposed) { resource.release(); return; }
      lease = resource;
      ready(resource);
    }).catch(() => { if (!disposed) failed(); });
  };
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) start();
  }, { root: element.closest(".cm-scroller"), rootMargin: "320px" });
  if (observer) observer.observe(element); else start();
  return () => { disposed = true; observer?.disconnect(); lease?.release(); };
}

class ImageWidget extends WidgetType {
  constructor(readonly ownerId: string, readonly noteId: string, readonly hash: string, readonly extension: string, readonly alt: string, readonly width: number | null, readonly from: number) { super(); }
  eq(other: ImageWidget) { return this.ownerId === other.ownerId && this.noteId === other.noteId && this.hash === other.hash && this.alt === other.alt && this.width === other.width && this.from === other.from; }
  updateDOM(dom: HTMLElement) {
    if (dom.dataset.imageHash !== this.hash || dom.dataset.imageOwner !== this.ownerId || dom.dataset.imageNote !== this.noteId) return false;
    dom.dataset.imageFrom = String(this.from);
    dom.dataset.imageAlt = this.alt;
    dom.dataset.imageWidth = String(this.width);
    dom.setAttribute("aria-label", `${this.alt || "Image"}, click to preview`);
    reserveImageSize(dom, this.hash, this.width);
    const image = dom.querySelector("img");
    if (image) image.alt = this.alt;
    const handle = dom.querySelector(".cm-image-resize-handle");
    handle?.setAttribute("aria-valuenow", String(this.width ?? Math.round(dom.getBoundingClientRect().width)));
    return true;
  }
  toDOM() {
    const frame = document.createElement("span");
    frame.className = "cm-image-frame";
    frame.dataset.imageFrom = String(this.from);
    frame.dataset.imageHash = this.hash;
    frame.dataset.imageOwner = this.ownerId;
    frame.dataset.imageNote = this.noteId;
    frame.dataset.imageAlt = this.alt;
    frame.dataset.imageWidth = String(this.width);
    frame.tabIndex = 0;
    frame.setAttribute("role", "group");
    frame.setAttribute("aria-label", `${this.alt || "Image"}, click to preview`);
    reserveImageSize(frame, this.hash, this.width);
    const image = document.createElement("img");
    image.className = "cm-live-image";
    image.alt = this.alt;
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("click", (event) => {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("vellum:preview-note-image", { detail: { ownerId: this.ownerId, noteId: this.noteId, hash: this.hash, extension: this.extension, alt: image.alt } }));
    });
    const handle = document.createElement("span");
    handle.className = "cm-image-resize-handle";
    handle.setAttribute("role", "slider");
    handle.setAttribute("aria-label", "Image width");
    handle.tabIndex = 0;
    handle.setAttribute("aria-valuemin", "64");
    handle.setAttribute("aria-valuenow", String(this.width ?? 64));
    image.addEventListener("load", () => { if (frame.dataset.imageWidth === "null") handle.setAttribute("aria-valuenow", String(Math.round(frame.getBoundingClientRect().width))); });
    const resize = (width: number) => {
      const max = frame.parentElement?.clientWidth ?? 760;
      const next = Math.round(Math.max(64, Math.min(4096, max, width)));
      frame.style.width = `${next}px`;
      handle.setAttribute("aria-valuenow", String(next));
      return next;
    };
    const commit = (width: number) => { if (!frame.closest('[data-editor-mode="reading"]')) window.dispatchEvent(new CustomEvent("vellum:resize-note-image", { detail: { ownerId: this.ownerId, noteId: this.noteId, from: Number(frame.dataset.imageFrom), hash: this.hash, width } })); };
    handle.addEventListener("pointerdown", (event) => {
      if (frame.closest('[data-editor-mode="reading"]')) return;
      event.preventDefault(); event.stopPropagation();
      const startX = event.clientX;
      const startWidth = frame.getBoundingClientRect().width;
      handle.setPointerCapture(event.pointerId);
      const move = (moveEvent: PointerEvent) => { resize(startWidth + moveEvent.clientX - startX); };
      const end = (endEvent: PointerEvent) => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", end);
        handle.removeEventListener("pointercancel", end);
        if (endEvent.type === "pointerup") commit(resize(startWidth + endEvent.clientX - startX));
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", end);
      handle.addEventListener("pointercancel", end);
    });
    handle.addEventListener("keydown", (event) => {
      if (frame.closest('[data-editor-mode="reading"]')) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault(); event.stopPropagation();
      commit(resize(frame.getBoundingClientRect().width + (event.key === "ArrowRight" ? 16 : -16)));
    });
    frame.append(image, handle);
    widgetImageCleanups.set(frame, loadVisibleImage(frame, this.noteId, this.hash, this.extension, (lease) => {
      if (frame.dataset.imageWidth === "null") frame.style.width = `${displayImageWidth(lease.width, lease.height)}px`;
      frame.style.aspectRatio = `${lease.width} / ${lease.height}`;
      image.width = lease.width;
      image.height = lease.height;
      image.src = lease.url;
    }, () => { image.alt = `${this.alt || "Image"} unavailable`; }));
    return frame;
  }
  destroy(dom: HTMLElement) { widgetImageCleanups.get(dom)?.(); widgetImageCleanups.delete(dom); }
}

const compositionChanged = Annotation.define<boolean>();
const externalDocumentSync = Annotation.define<boolean>();
const catalogChanged = Annotation.define<boolean>();
const readingChanged = Annotation.define<boolean>();
const sourceHighlight = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, color: "var(--text-primary)", fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "var(--accent)" },
  { tag: tags.monospace, color: "var(--text-secondary)" },
]));

type LivePreviewState = { decorations: DecorationSet; composing: boolean; wikiLinks: WikiLink[]; spans: VellumSpan[] };

function paragraphDecorations(state: EditorState): DecorationSet {
  const starts = new Set<number>();
  syntaxTree(state).iterate({ enter: (node) => {
    if (node.name !== "Paragraph" && !/^ATXHeading[1-6]$/.test(node.name) && !["FencedCode", "Table", "HorizontalRule"].includes(node.name)) return;
    starts.add(state.doc.lineAt(Math.max(node.from, node.to - 1)).from);
  } });
  return Decoration.set([...starts].sort((a, b) => a - b).map((from) => Decoration.line({ class: "cm-note-paragraph-end" }).range(from)));
}
const paragraphSpacingField = StateField.define<DecorationSet>({
  create: paragraphDecorations,
  update: (value, transaction) => transaction.docChanged ? paragraphDecorations(transaction.state) : value.map(transaction.changes),
  provide: (field) => EditorView.decorations.from(field),
});
const sourceCodeField = StateField.define<DecorationSet>({
  create: (state) => sourceCodeDecorations(state),
  update: (value, transaction) => transaction.docChanged ? sourceCodeDecorations(transaction.state) : value.map(transaction.changes),
  provide: (field) => EditorView.decorations.from(field),
});
function sourceCodeDecorations(state: EditorState) {
  const marks: Range<Decoration>[] = [];
  syntaxTree(state).iterate({ enter: (node) => { if (["FencedCode", "CodeBlock"].includes(node.name) && node.from < node.to) marks.push(Decoration.mark({ class: "cm-source-code-block" }).range(node.from, node.to)); } });
  return Decoration.set(marks);
}

type CodeDisplayPreferences = { wrapCodeLines: boolean; showCodeLineNumbers: boolean; codeFontFamily: string | null; codeFontSize: number | null };
const createLivePreviewField = (noteId?: string, ownerId?: string, spaceId?: string, paneId?: string, getCatalog?: () => NoteCatalog | null, isReading?: () => boolean, getCodePreferences?: () => CodeDisplayPreferences, changeCodeLanguage?: (from: number, to: number, language: string) => void) => {
  let imageWidgets = new Map<number, ImageWidget>();
  const build = (state: EditorState, wikiLinks: WikiLink[], spans: VellumSpan[]) => {
    const previous = imageWidgets;
    const next = new Map<number, ImageWidget>();
    const imageWidget = (hash: string, extension: string, alt: string, width: number | null, from: number) => {
      const old = previous.get(from);
      const widget = old && old.hash === hash && old.extension === extension && old.alt === alt && old.width === width
        ? old : new ImageWidget(ownerId ?? "", noteId ?? "", hash, extension, alt, width, from);
      next.set(from, widget);
      return widget;
    };
    const decorations = buildLivePreviewDecorations(state, noteId, ownerId, spaceId, paneId, getCatalog?.(), wikiLinks, spans, isReading?.(), imageWidget, getCodePreferences?.() ?? { wrapCodeLines: true, showCodeLineNumbers: false, codeFontFamily: null, codeFontSize: null }, changeCodeLanguage);
    imageWidgets = next;
    return decorations;
  };
  return StateField.define<LivePreviewState>({
  create: (state) => { const content = state.doc.toString(); const wikiLinks = parseWikiLinks(content); const spans = parseVellumSpans(content); return { decorations: build(state, wikiLinks, spans), composing: false, wikiLinks, spans }; },
  update: (value, transaction) => {
    const composition = transaction.annotation(compositionChanged);
    const composing = composition ?? value.composing;
    if (composing) return { ...value, decorations: Decoration.none, composing };
    const wikiLinks = transaction.docChanged ? parseWikiLinks(transaction.state.doc.toString()) : value.wikiLinks;
    const spans = transaction.docChanged ? parseVellumSpans(transaction.state.doc.toString()) : value.spans;
    return {
      decorations: transaction.docChanged || transaction.selection || composition !== undefined || transaction.annotation(catalogChanged) !== undefined || transaction.annotation(readingChanged) !== undefined
        ? build(transaction.state, wikiLinks, spans)
        : value.decorations.map(transaction.changes),
      composing,
      wikiLinks,
      spans,
    };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });
};

function buildLivePreviewDecorations(state: EditorState, noteId?: string, ownerId?: string, spaceId?: string, paneId?: string, catalog?: NoteCatalog | null, wikiLinks: WikiLink[] = [], spans: VellumSpan[] = [], reading = false, imageWidget?: (hash: string, extension: string, alt: string, width: number | null, from: number) => ImageWidget, codePreferences: CodeDisplayPreferences = { wrapCodeLines: true, showCodeLineNumbers: false, codeFontFamily: null, codeFontSize: null }, changeCodeLanguage?: (from: number, to: number, language: string) => void) {
  const codeBlocks: MarkdownRange[] = [];
  const hiddenBlocks: MarkdownRange[] = [];
  syntaxTree(state).iterate({ enter: (node) => { if (["FencedCode", "CodeBlock"].includes(node.name)) codeBlocks.push({ from: node.from, to: node.to, name: node.name }); else if (reading && node.name === "Table") hiddenBlocks.push({ from: node.from, to: node.to, name: node.name }); } });
  const ranges: MarkdownRange[] = [];
  syntaxTree(state).iterate({ enter: (node) => {
    if (["ATXHeading1", "ATXHeading2", "ATXHeading3", "ATXHeading4", "ATXHeading5", "ATXHeading6", "StrongEmphasis", "Emphasis", "Strikethrough", "InlineCode", "Blockquote", "BulletList", "OrderedList", "HorizontalRule", "Link", "Image"].includes(node.name) && !hiddenBlocks.some((block) => block.from <= node.from && block.to >= node.to)) ranges.push({ from: node.from, to: node.to, name: node.name });
  } });
  const decorations: Range<Decoration>[] = [];
  const listLineStarts = new Set<number>();
  const isActive = (range: SourceRange) => isMarkdownRangeActive(range, state.selection.ranges, reading);
  for (const block of codeBlocks) {
    if (isActive(block)) continue;
    hiddenBlocks.push(block);
    const source = state.sliceDoc(block.from, block.to);
    const opening = source.split("\n", 1)[0] ?? "";
    const languageName = /^\s*(?:`{3,}|~{3,})\s*([^\s{]*)/.exec(opening)?.[1] ?? "";
    decorations.push(Decoration.replace({ widget: new ReadingCodeWidget(source, languageName, block.from, block.to, codePreferences.wrapCodeLines, codePreferences.showCodeLineNumbers, codePreferences.codeFontFamily, codePreferences.codeFontSize, !reading && /^\s*(?:`{3,}|~{3,})/.test(opening), changeCodeLanguage), block: true }).range(block.from, block.to));
  }
  const excludedMath: SourceRange[] = [...codeBlocks];
  syntaxTree(state).iterate({ enter: (node) => { if (node.name === "InlineCode") excludedMath.push({ from: node.from, to: node.to }); } });
  const mathRanges = findMathRanges(state.doc.toString(), excludedMath);
  for (const math of mathRanges) {
    if (isActive(math)) continue;
    decorations.push(Decoration.replace({ widget: new EquationWidget(math.latex, math.display), block: math.display }).range(math.from, math.to));
  }
  const links = externalLinks(state);
  const parentFor = (from: number, to: number, names: string[]) => ranges.find((range) => names.includes(range.name) && range.from <= from && range.to >= to);

  for (const range of ranges) {
    const headingLevel = /^ATXHeading([1-6])$/.exec(range.name)?.[1];
    if (headingLevel) decorations.push(Decoration.mark({ class: "cm-live-heading cm-live-heading-" + headingLevel }).range(range.from, range.to));
    if (range.name === "StrongEmphasis") decorations.push(Decoration.mark({ class: "cm-live-strong" }).range(range.from, range.to));
    if (range.name === "Emphasis") decorations.push(Decoration.mark({ class: "cm-live-emphasis" }).range(range.from, range.to));
    if (range.name === "Strikethrough") decorations.push(Decoration.mark({ class: "cm-live-strikethrough" }).range(range.from, range.to));
    if (range.name === "InlineCode") decorations.push(Decoration.mark({ class: "cm-live-inline-code" }).range(range.from, range.to));
    if (range.name === "Link") {
      const link = links.find((item) => item.from === range.from && item.to === range.to);
      if (link && !isActive(range)) {
        decorations.push(Decoration.replace({}).range(link.from, link.labelFrom));
        decorations.push(Decoration.mark({ class: "cm-live-link cm-live-link-label", attributes: { "data-link-from": String(link.from) } }).range(link.labelFrom, link.labelTo));
        decorations.push(Decoration.replace({}).range(link.labelTo, link.to));
      } else decorations.push(Decoration.mark({ class: "cm-live-link", attributes: link ? { "data-link-from": String(link.from) } : {} }).range(range.from, range.to));
    }
    if (range.name === "Image") {
      const match = imageReference.exec(state.sliceDoc(range.from, range.to));
      if (match && noteId && !isActive(range)) decorations.push(Decoration.replace({ widget: imageWidget?.(match[2], match[3], match[1], match[4] ? Number(match[4]) : null, range.from) ?? new ImageWidget(ownerId ?? "", noteId, match[2], match[3], match[1], match[4] ? Number(match[4]) : null, range.from) }).range(range.from, range.to));
      else decorations.push(Decoration.mark({ class: "cm-live-image-source" }).range(range.from, range.to));
    }
    if (range.name === "Blockquote") decorations.push(Decoration.mark({ class: "cm-live-blockquote" }).range(range.from, range.to));
    if (range.name === "HorizontalRule" && !isActive(range)) decorations.push(Decoration.replace({ widget: new HorizontalRuleWidget(), block: true }).range(range.from, range.to));
  }

  syntaxTree(state).iterate({ enter: (node) => {
    if (node.name !== "ListItem") return;
    let position = node.from;
    while (position <= node.to) {
      const line = state.doc.lineAt(position);
      listLineStarts.add(line.from);
      if (line.to >= node.to || line.to === state.doc.length) break;
      position = line.to + 1;
    }
  } });
  for (const from of listLineStarts) decorations.push(Decoration.line({ class: "cm-live-list-line" }).range(from));

  for (const block of hiddenBlocks) if (block.name === "Table") decorations.push(Decoration.replace({ widget: new ReadingTableWidget(state.sliceDoc(block.from, block.to), catalog, spaceId, noteId, paneId, ownerId), block: true }).range(block.from, block.to));

  for (const link of wikiLinks) {
    if (hiddenBlocks.some((block) => block.from <= link.from && block.to >= link.to)) continue;
    const active = !reading && state.selection.ranges.some((selection) => selection.from <= link.to && selection.to >= link.from);
    const target = catalog && spaceId ? resolveWikiLink(link, catalog, spaceId) : null;
    if (active) decorations.push(Decoration.mark({ class: target ? "cm-wiki-source" : "cm-wiki-source is-unresolved", attributes: { "data-wiki-from": String(link.from) } }).range(link.from, link.to));
    else decorations.push(Decoration.replace({ widget: new WikiWidget(link, target, ownerId ?? "", noteId, paneId) }).range(link.from, link.to));
  }

  for (const span of spans) {
    if (hiddenBlocks.some((block) => block.from <= span.openFrom && block.to >= span.closeTo)) continue;
    const active = !reading && state.selection.ranges.some((selection) => selection.from <= span.closeTo && selection.to >= span.openFrom);
    if (span.contentFrom < span.contentTo) decorations.push(Decoration.mark({ class: `cm-vellum-${span.kind}${span.value ? ` cm-vellum-${span.kind}-${span.value}` : ""}` }).range(span.contentFrom, span.contentTo));
    if (!active) {
      decorations.push(Decoration.replace({}).range(span.openFrom, span.openTo));
      decorations.push(Decoration.replace({}).range(span.closeFrom, span.closeTo));
    } else {
      decorations.push(Decoration.mark({ class: "cm-vellum-marker" }).range(span.openFrom, span.openTo));
      decorations.push(Decoration.mark({ class: "cm-vellum-marker" }).range(span.closeFrom, span.closeTo));
    }
  }

  syntaxTree(state).iterate({ enter: (node) => {
    if (hiddenBlocks.some((block) => block.from <= node.from && block.to >= node.to)) return;
    if (reading && node.name === "TaskMarker") { decorations.push(Decoration.replace({ widget: new ReadingTaskWidget(/[xX]/.test(state.sliceDoc(node.from, node.to))) }).range(node.from, node.to)); return; }
    if (node.name === "ListMark") {
      const active = isActive({ from: node.from, to: node.to });
      const taskMarker = reading && /^\s*\[[ xX]\]/.test(state.sliceDoc(node.to, state.doc.lineAt(node.to).to));
      if (!active && !taskMarker) decorations.push(Decoration.replace({ widget: new ListMarkerWidget(state.sliceDoc(node.from, node.to)) }).range(node.from, node.to));
      return;
    }
    const parent = node.name === "HeaderMark" ? parentFor(node.from, node.to, ["ATXHeading1", "ATXHeading2", "ATXHeading3", "ATXHeading4", "ATXHeading5", "ATXHeading6"])
      : node.name === "EmphasisMark" ? parentFor(node.from, node.to, ["StrongEmphasis", "Emphasis"])
      : node.name === "StrikethroughMark" ? parentFor(node.from, node.to, ["Strikethrough"])
      : node.name === "CodeMark" ? parentFor(node.from, node.to, ["InlineCode"])
      : node.name === "QuoteMark" ? parentFor(node.from, node.to, ["Blockquote"])
      : node.name === "LinkMark" ? parentFor(node.from, node.to, ["Link"])
      : undefined;
    if (parent && shouldHideMarkdownSyntax(parent, state.selection.ranges, reading) && !(node.name === "LinkMark" && links.some((item) => item.from === parent.from && item.to === parent.to))) decorations.push(Decoration.replace({}).range(node.from, node.to));
  } });

  return Decoration.set(decorations.sort((a, b) => a.from - b.from || a.to - b.to));
}

function insertEditorBlock(editor: EditorView, kind: "equation" | "inline-equation" | "code", selection: { from: number; to: number } = editor.state.selection.main) {
  const text = kind === "equation" ? "$$\n\n$$" : kind === "inline-equation" ? "$ $" : "```\n\n```";
  const cursor = kind === "equation" ? 3 : kind === "inline-equation" ? 1 : 4;
  editor.dispatch({ changes: { from: selection.from, to: selection.to, insert: text }, selection: { anchor: selection.from + cursor }, scrollIntoView: true });
  editor.focus();
}

export default function NoteEditor({ noteId, spaceId, paneId, tabId, title, content, active = true, viewState, onViewStateChange, onChange, onRename, startTitleEdit, onTitleEditStarted }: { noteId?: string; spaceId?: string; paneId?: string; tabId?: string; title: string; content: string; active?: boolean; viewState?: WorkspaceTabViewState; onViewStateChange?: (state: WorkspaceTabViewState) => void; onChange: (content: string) => void; onRename: (title: string) => Promise<void>; startTitleEdit: boolean; onTitleEditStarted: () => void }) {
  const preferences = useEditorPreferences();
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const legacyModeKey = `vellum.editor.mode.${paneId ?? `standalone.${noteId ?? "new"}`}`;
  const modeKey = tabId ? `vellum.editor.mode.tab.${tabId}` : legacyModeKey;
  const readStoredMode = () => {
    const stored = sessionStorage.getItem(modeKey) ?? (tabId ? sessionStorage.getItem(legacyModeKey) : null);
    return stored === "source" || stored === "reading" || stored === "live" ? stored : null;
  };
  const [editorMode, setEditorMode] = useState<EditorMode>(() => viewState?.editorMode ?? readStoredMode() ?? preferences.defaultMode);
  const editorModeRef = useRef(editorMode);
  editorModeRef.current = editorMode;
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const viewStateChangeRef = useRef(onViewStateChange);
  viewStateChangeRef.current = onViewStateChange;
  const viewStateRef = useRef(viewState);
  viewStateRef.current = viewState;
  const viewStateTimer = useRef<number | null>(null);
  const initialViewState = useRef(viewState);
  const titleInput = useRef<HTMLInputElement>(null);
  const onChangeRef = useRef(onChange);
  const composingRef = useRef(false);
  const pendingExternalContent = useRef<string | null>(null);
  const syncExternalContentRef = useRef<(nextContent: string) => void>(() => undefined);
  const editingRef = useRef(false);
  const persistedTitle = useRef(title);
  const initialTitleFocusFor = useRef<string | null>(null);
  const mode = useRef(new Compartment());
  const readOnlyMode = useRef(new Compartment());
  const editableMode = useRef(new Compartment());
  const selectionMode = useRef(new Compartment());
  const contextPointer = useRef<ContextPointer | null>(null);
  const ownerId = useRef(crypto.randomUUID());
  const catalogRef = useRef<NoteCatalog | null>(null);
  const changeCodeLanguage = (from: number, _to: number, nextLanguage: string) => {
    const editor = view.current;
    if (!editor || editor.state.readOnly) return;
    const line = editor.state.doc.lineAt(from);
    const opening = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line.text);
    if (!opening) return;
    const rest = opening[3].trimStart();
    const extra = rest.replace(/^\S+/, "").trimStart();
    const updated = `${opening[1]}${opening[2]}${nextLanguage ? ` ${nextLanguage}` : ""}${extra ? ` ${extra}` : ""}`;
    editor.dispatch({ changes: { from: line.from, to: line.to, insert: updated } });
    editor.focus();
  };
  const previewField = useRef(createLivePreviewField(noteId, ownerId.current, spaceId, paneId, () => catalogRef.current, () => editorModeRef.current === "reading", () => preferencesRef.current, changeCodeLanguage));
  const [catalog, setCatalog] = useState<NoteCatalog | null>(null);
  const [wikiQuery, setWikiQuery] = useState<{ from: number; query: string; x: number; y: number } | null>(null);
  const wikiQueryRef = useRef<typeof wikiQuery>(null);
  const [wikiIndex, setWikiIndex] = useState(0);
  const wikiIndexRef = useRef(0);
  const [wikiHover, setWikiHover] = useState<{ target: Note | null; link: WikiLink; x: number; y: number } | null>(null);
  const wikiHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ hash: string; extension: string; alt: string } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [linkEditor, setLinkEditor] = useState<LinkEditor | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [hoverLink, setHoverLink] = useState<(ExternalLink & { x: number; y: number }) | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [menuWiki, setMenuWiki] = useState<MenuWikiPicker | null>(null);
  const [menuWikiIndex, setMenuWikiIndex] = useState(0);
  const menuWikiRef = useRef<HTMLDivElement>(null);
  const [imageEdit, setImageEdit] = useState<ImageEdit | null>(null);
  const imageEditRef = useRef<HTMLDivElement>(null);
  onChangeRef.current = onChange;
  wikiQueryRef.current = wikiQuery;
  wikiIndexRef.current = wikiIndex;

  const captureViewState = useCallback((immediate = false) => {
    const editor = view.current;
    if (!editor || !viewStateChangeRef.current) return;
    const publish = () => {
      viewStateTimer.current = null;
      const current = view.current;
      if (!current) return;
      viewStateChangeRef.current?.({
        scrollTop: current.scrollDOM.scrollTop,
        scrollLeft: current.scrollDOM.scrollLeft,
        cursor: current.state.selection.main.head,
        selectionAnchor: current.state.selection.main.anchor,
        editorMode: editorModeRef.current,
      });
    };
    if (viewStateTimer.current !== null) window.clearTimeout(viewStateTimer.current);
    if (immediate) publish();
    else viewStateTimer.current = window.setTimeout(publish, 180);
  }, []);

  useEffect(() => {
    if (active) return;
    setPreview(null);
    setContextMenu(null);
    setMenuWiki(null);
    setImageEdit(null);
    setLinkEditor(null);
    setWikiQuery(null);
    setWikiHover(null);
    setHoverLink(null);
    setModeMenuOpen(false);
  }, [active]);

  useEffect(() => {
    const flush = () => { if (activeRef.current) { captureViewState(true); closeDiagnostic("editor state captured"); } };
    window.addEventListener("vellum:flush-note-view-state", flush);
    return () => window.removeEventListener("vellum:flush-note-view-state", flush);
  }, [captureViewState]);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const outside = (event: PointerEvent) => { if (!modeMenuRef.current?.contains(event.target as Node)) setModeMenuOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setModeMenuOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape, true); };
  }, [modeMenuOpen]);

  const chooseMode = (next: EditorMode) => {
    sessionStorage.setItem(modeKey, next);
    editorModeRef.current = next;
    setEditorMode(next);
    captureViewState(true);
    setModeMenuOpen(false);
  };

  useEffect(() => {
    if (!active) return;
    let firstFrame = 0;
    let secondFrame = 0;
    firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        const editor = view.current;
        if (!editor) return;
        if (view.current !== editor || !activeRef.current) return;
        editor.requestMeasure({
          read: () => viewStateRef.current,
          write: (current) => {
            if (view.current !== editor || !activeRef.current) return;
            editor.scrollDOM.scrollTop = Math.max(0, current?.scrollTop ?? 0);
            editor.scrollDOM.scrollLeft = Math.max(0, current?.scrollLeft ?? 0);
          },
        });
      });
    });
    return () => { cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); };
  }, [active]);

  useEffect(() => {
    if (!menuWiki && !imageEdit) return;
    const outside = (event: PointerEvent) => {
      if (menuWiki && !menuWikiRef.current?.contains(event.target as Node)) setMenuWiki(null);
      if (imageEdit && !imageEditRef.current?.contains(event.target as Node)) setImageEdit(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [menuWiki, imageEdit]);

  const suggestions = wikiQuery && catalog ? suggestNotes(catalog, wikiQuery.query, spaceId ?? "") : [];
  const backlinks = useMemo(() => catalog && noteId ? backlinksFor(noteId, catalog) : [], [catalog, noteId]);
  const suggestionRef = useRef<Note[]>([]);
  suggestionRef.current = suggestions;

  const chooseWiki = (target: Note, editor: EditorView) => {
    const query = wikiQueryRef.current;
    if (!query) return;
    const cursor = editor.state.selection.main.head;
    if (editor.state.sliceDoc(query.from, Math.min(cursor, editor.state.doc.length)) !== `[[${query.query}`) return;
    const markdown = selectedWikiLink(target, query.query);
    editor.dispatch({ changes: { from: query.from, to: cursor, insert: markdown }, selection: { anchor: query.from + markdown.length } });
    wikiQueryRef.current = null;
    setWikiQuery(null);
    editor.focus();
  };

  const followWiki = (target: Note, mode: "replace" | "new" = "replace") => {
    window.dispatchEvent(new CustomEvent("vellum:open-note-link", { detail: { targetId: target.id, targetSpaceId: target.spaceId, sourceId: noteId, paneId, mode, handled: false } }));
    setWikiHover(null);
  };

  useEffect(() => {
    let active = true;
    const refresh = (force = false) => { void noteCatalog(force).then((next) => { if (!active) return; catalogRef.current = next; setCatalog(next); view.current?.dispatch({ annotations: catalogChanged.of(true) }); }).catch((reason) => setImageError(String(reason))); };
    const saved = () => refresh();
    const reload = () => refresh();
    refresh();
    window.addEventListener("vellum:note-saved", saved);
    window.addEventListener("vellum:notes-reload", reload);
    window.addEventListener("focus", reload);
    return () => { active = false; window.removeEventListener("vellum:note-saved", saved); window.removeEventListener("vellum:notes-reload", reload); window.removeEventListener("focus", reload); };
  }, []);

  const beginLinkEdit = (editor: EditorView, link?: ExternalLink, captured?: { anchor: number; head: number }) => {
    const selection = captured ?? editor.state.selection.main;
    const selectionFrom = Math.min(selection.anchor, selection.head);
    const selectionTo = Math.max(selection.anchor, selection.head);
    const existing = link ?? externalLinks(editor.state).find((item) => selectionFrom >= item.from && selectionTo <= item.to);
    const from = existing?.from ?? selectionFrom;
    const to = existing?.to ?? selectionTo;
    const coords = editor.coordsAtPos(from);
    setLinkEditor({ from, to, text: existing?.text ?? editor.state.sliceDoc(selectionFrom, selectionTo), url: existing?.url ?? "", x: coords?.left ?? 24, y: (coords?.bottom ?? 80) + 6, anchor: selection.anchor, head: selection.head, existing: !!existing });
    setHoverLink(null);
    setLinkError(null);
  };

  const confirmLink = () => {
    const editor = view.current;
    if (!editor || !linkEditor) return;
    const url = safeHttpUrl(linkEditor.url) || (pdfPageReference(linkEditor.url) ? linkEditor.url : null);
    if (!url || !linkEditor.text.trim() || /[\[\]\n]/.test(linkEditor.text)) { setLinkError("Enter link text and a valid URL or PDF page reference."); return; }
    const markdown = `[${linkEditor.text.trim()}](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})`;
    const labelStart = linkEditor.from + 1;
    const labelEnd = labelStart + linkEditor.text.trim().length;
    const mapPosition = (position: number) => linkEditor.existing ? Math.min(labelEnd, Math.max(labelStart, labelStart + position - (linkEditor.from + 1))) : position === linkEditor.from ? labelStart : labelEnd;
    editor.dispatch({ changes: { from: linkEditor.from, to: linkEditor.to, insert: markdown }, selection: { anchor: mapPosition(linkEditor.anchor), head: mapPosition(linkEditor.head) } });
    setLinkEditor(null);
    editor.focus();
  };

  const scheduleHideLink = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => setHoverLink(null), 180); };
  useEffect(() => () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); }, []);

  const syncExternalContent = useCallback((nextContent: string) => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === nextContent) return;
    if (composingRef.current || editor.composing) {
      pendingExternalContent.current = nextContent;
      return;
    }
    const { anchor, head } = editor.state.selection.main;
    const end = nextContent.length;
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: nextContent },
      selection: { anchor: Math.min(anchor, end), head: Math.min(head, end) },
      annotations: [externalDocumentSync.of(true), Transaction.addToHistory.of(false)],
    });
  }, []);
  syncExternalContentRef.current = syncExternalContent;

  useEffect(() => {
    persistedTitle.current = title;
    if (!editingRef.current) setTitleDraft(title);
  }, [title]);

  const beginTitleEdit = (selectTitle = false) => {
    editingRef.current = true;
    setTitleDraft(persistedTitle.current);
    setTitleError(null);
    setEditingTitle(true);
    if (selectTitle) requestAnimationFrame(() => titleInput.current?.select());
  };
  const cancelTitleEdit = () => {
    editingRef.current = false;
    setTitleDraft(persistedTitle.current);
    setTitleError(null);
    setEditingTitle(false);
  };
  const commitTitleEdit = async (focusEditor = false) => {
    if (!editingRef.current) return;
    const nextTitle = titleDraft.trim();
    if (!nextTitle) {
      editingRef.current = false;
      setTitleDraft(persistedTitle.current);
      setTitleError(null);
      setEditingTitle(false);
      if (focusEditor) view.current?.focus();
      return;
    }
    if (nextTitle === persistedTitle.current) {
      cancelTitleEdit();
      if (focusEditor) view.current?.focus();
      return;
    }
    editingRef.current = false;
    setEditingTitle(false);
    try {
      await onRename(nextTitle);
      persistedTitle.current = nextTitle;
      setTitleDraft(nextTitle);
      setTitleError(null);
      if (focusEditor) view.current?.focus();
    } catch (reason) {
      editingRef.current = false;
      setTitleDraft(persistedTitle.current);
      setTitleError(reason instanceof Error ? reason.message : String(reason));
      setEditingTitle(false);
    }
  };

  useEffect(() => {
    const focusKey = noteId ?? title;
    if (!startTitleEdit || editingRef.current || initialTitleFocusFor.current === focusKey) return;
    initialTitleFocusFor.current = focusKey;
    beginTitleEdit(true);
    onTitleEditStarted();
  }, [noteId, title, startTitleEdit, onTitleEditStarted]);

  useEffect(() => {
    const next = viewState?.editorMode ?? readStoredMode() ?? preferences.defaultMode;
    editorModeRef.current = next;
    setEditorMode(next);
  }, [modeKey, preferences.defaultMode, viewState?.editorMode]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const scrollTop = editor.scrollDOM.scrollTop;
    const scrollLeft = editor.scrollDOM.scrollLeft;
    editor.dispatch({ effects: [mode.current.reconfigure(editorMode === "source" ? [] : previewField.current), readOnlyMode.current.reconfigure(EditorState.readOnly.of(editorMode === "reading")), editableMode.current.reconfigure(EditorView.editable.of(editorMode !== "reading"))], annotations: readingChanged.of(true) });
    requestAnimationFrame(() => { if (view.current === editor) { editor.scrollDOM.scrollTop = scrollTop; editor.scrollDOM.scrollLeft = scrollLeft; } });
    setContextMenu(null); setMenuWiki(null); setLinkEditor(null);
  }, [editorMode]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({ effects: mode.current.reconfigure(editorMode === "source" ? [] : previewField.current), annotations: readingChanged.of(true) });
  }, [preferences.wrapCodeLines, preferences.showCodeLineNumbers, preferences.codeFontFamily, preferences.codeFontSize]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const show = contextMenu !== null || menuWiki !== null || linkEditor !== null;
    editor.dispatch({ effects: selectionMode.current.reconfigure(show ? drawSelection() : []) });
  }, [contextMenu !== null, menuWiki !== null, linkEditor !== null]);

  const insertImage = async (file: File, editor: EditorView, position?: number) => {
    if (!noteId) return;
    try {
      setImageError(null);
      const bytes = [...new Uint8Array(await file.arrayBuffer())];
      const reference = await invoke<string>("insert_note_image", { noteId, bytes });
      if (view.current !== editor) return;
      const from = Math.min(position ?? editor.state.selection.main.from, editor.state.doc.length);
      const to = position === undefined ? editor.state.selection.main.to : from;
      const markdown = `![Image](${reference})`;
      editor.dispatch({ changes: { from, to, insert: markdown }, selection: { anchor: from + markdown.length } });
      editor.focus();
    } catch (reason) {
      setImageError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const insertImageFromPicker = async () => {
    const editor = view.current;
    if (!editor || !noteId) return;
    const position = editor.state.selection.main.from;
    try {
      const path = await open({ multiple: false, directory: false, title: "Insert image", filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }] });
      if (!path) return;
      setImageError(null);
      const reference = await invoke<string>("insert_note_image_path", { noteId, path });
      if (view.current !== editor) return;
      const from = Math.min(position, editor.state.doc.length);
      const markdown = `![Image](${reference})`;
      editor.dispatch({ changes: { from, insert: markdown }, selection: { anchor: from + markdown.length } });
      editor.focus();
    } catch (reason) { setImageError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const imageMarkdown = (image: ImageTarget, alt = image.alt, reference = `vellum-image/${image.hash}.${image.extension}`, width = image.width) =>
    `![${alt}](${reference}${width ? ` "width=${width}"` : ""})`;
  const currentImage = (editor: EditorView, image: ImageTarget) => {
    const found = imageAt(editor, image.from);
    return found?.from === image.from && found.hash === image.hash ? found : null;
  };
  const applyContextAction = (action: string) => {
    const menu = contextMenu;
    const editor = view.current;
    setContextMenu(null);
    if (action === "insert-template" && editor && noteId && spaceId) {
      window.dispatchEvent(new CustomEvent("vellum:note-template-picker-request", { detail: { mode: "insert", spaceId, noteId, paneId, title, from: menu ? Math.min(menu.anchor, menu.head) : editor.state.selection.main.from, to: menu ? Math.max(menu.anchor, menu.head) : editor.state.selection.main.to } }));
      return;
    }
    if (!menu || !editor || editor.state.doc !== menu.doc) return;
    if (["insert-equation", "insert-inline-equation", "code-block"].includes(action)) {
      insertEditorBlock(editor, action === "insert-equation" ? "equation" : action === "insert-inline-equation" ? "inline-equation" : "code", { from: Math.min(menu.anchor, menu.head), to: Math.max(menu.anchor, menu.head) });
      return;
    }
    setImageError(null);
    const report = (reason: unknown) => setImageError(reason instanceof Error ? reason.message : String(reason));
    const from = Math.min(menu.anchor, menu.head);
    const to = Math.max(menu.anchor, menu.head);
    const original = editor.state.doc.toString();
    if (["bold", "italic", "strike", "code", "underline", "highlight", "small", "large"].includes(action) || (action.startsWith("color:") && action !== "color:default")) {
      applyInlineFormat(editor, action as InlineFormat, menu.anchor, menu.head);
      return;
    }
    if (action === "color:default") {
      const edit = clearFormattingEdit(original, menu.anchor, menu.head, false, "color");
      editor.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor, head: edit.head } });
      editor.focus();
      return;
    }
    if (action === "size:default") { const edit = clearFormattingEdit(original, menu.anchor, menu.head, false, "size"); editor.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor, head: edit.head } }); editor.focus(); return; }
    if (action === "clear-formatting" || action === "reset-default") {
      const edit = resetDefaultEdit(original, menu.anchor, menu.head, action === "clear-formatting");
      editor.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor, head: edit.head } });
      editor.focus();
      return;
    }
    if (action.startsWith("heading:") || ["bullet", "number", "checklist", "quote"].includes(action)) {
      const first = editor.state.doc.lineAt(from).number;
      const last = editor.state.doc.lineAt(to > from ? to - 1 : to).number;
      const changes = [];
      for (let number = first; number <= last; number += 1) {
        const line = editor.state.doc.line(number);
        const style = linePrefixEdit(line.text, action === "heading:0" ? "normal" : action as "bullet" | "number" | "checklist" | "quote" | `heading:${number}`);
        changes.push({ from: line.from, to: line.from + style.remove, insert: style.insert });
      }
      editor.dispatch({ changes, scrollIntoView: true });
      editor.focus();
      return;
    }
    if (action === "external-link") { beginLinkEdit(editor, undefined, { anchor: menu.anchor, head: menu.head }); return; }
    if (action === "note-link") {
      setMenuWikiIndex(0);
      setMenuWiki({ from, to, anchor: menu.anchor, head: menu.head, label: original.slice(from, to), query: "", x: menu.x, y: menu.y });
      return;
    }
    if (action === "insert-image") { void insertImageFromPicker(); return; }
    if (["code-block", "table", "divider"].includes(action)) {
      const line = editor.state.doc.lineAt(menu.head);
      const at = line.text.trim() ? line.to : line.from;
      const leading = line.text.trim() ? "\n\n" : "";
      const template = action === "code-block" ? "```\n\n```" : action === "table" ? "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |" : "---";
      const insert = leading + template + "\n";
      const cursor = at + leading.length + (action === "code-block" ? 4 : action === "table" ? template.indexOf("Column 1") : template.length);
      editor.dispatch({ changes: { from: at, insert }, selection: { anchor: cursor }, scrollIntoView: true });
      editor.focus();
      return;
    }
    if (action === "copy" || action === "cut") {
      const text = original.slice(from, to);
      if (!navigator.clipboard?.writeText) { report("Clipboard access is unavailable in this WebView."); return; }
      void navigator.clipboard.writeText(text).then(() => {
        if (action === "cut" && editor.state.doc.toString() === original) editor.dispatch({ changes: { from, to, insert: "" }, selection: { anchor: from } });
        editor.focus();
      }).catch(report);
      return;
    }
    if (action === "paste") {
      if (!navigator.clipboard?.readText) { report("Clipboard access is unavailable in this WebView."); return; }
      void navigator.clipboard.readText().then((text) => {
        if (view.current !== editor || editor.state.doc.toString() !== original) return;
        editor.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true });
        editor.focus();
      }).catch(report);
      return;
    }
    const image = menu.image;
    if (!image) return;
    if (action === "image-open") { setPreview({ hash: image.hash, extension: image.extension, alt: image.alt }); setZoom(1); return; }
    if (action === "image-alt" || action === "image-resize") { setImageEdit({ kind: action === "image-alt" ? "alt" : "resize", image, value: action === "image-alt" ? image.alt : String(image.width ?? 320), x: menu.x, y: menu.y }); return; }
    if (action === "image-remove") {
      const found = currentImage(editor, image);
      if (found) editor.dispatch({ changes: { from: found.from, to: found.to, insert: "" }, selection: { anchor: found.from } });
      editor.focus();
      return;
    }
    if (action === "image-copy" && noteId) {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") { report("Image clipboard access is unavailable in this WebView."); return; }
      try {
        const mime = imageMime[image.extension];
        const png = noteImageCache.acquire(noteId, image.hash, image.extension).then(async (resource) => {
          try {
            if (mime === "image/png") return resource.blob;
            const bitmap = await createImageBitmap(resource.blob);
            try {
              const canvas = document.createElement("canvas");
              canvas.width = bitmap.width; canvas.height = bitmap.height;
              const context = canvas.getContext("2d");
              if (!context) throw new Error("Unable to prepare image for the clipboard.");
              context.drawImage(bitmap, 0, 0);
              return await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Unable to copy the image.")), "image/png"));
            } finally { bitmap.close(); }
          } finally { resource.release(); }
        });
        void navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).catch(report);
      } catch (reason) { report(reason); }
      return;
    }
    if (action === "image-replace" && noteId) {
      void (async () => {
        const path = await open({ multiple: false, directory: false, title: "Replace image", filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }] });
        if (!path) return;
        const reference = await invoke<string>("insert_note_image_path", { noteId, path });
        if (view.current !== editor) return;
        const found = currentImage(editor, image);
        if (!found) throw new Error("The image changed before it could be replaced.");
        const replacement = imageMarkdown(found, found.alt, reference);
        editor.dispatch({ changes: { from: found.from, to: found.to, insert: replacement }, selection: { anchor: found.from + replacement.length } });
        editor.focus();
      })().catch(report);
    }
  };

  const commitImageEdit = () => {
    const editor = view.current;
    if (!editor || !imageEdit) return;
    const found = currentImage(editor, imageEdit.image);
    if (!found) { setImageError("The image changed before it could be edited."); setImageEdit(null); return; }
    const width = imageEdit.kind === "resize" ? Number(imageEdit.value) : found.width;
    if (imageEdit.kind === "resize" && (!Number.isInteger(width) || width! < 64 || width! > 4096)) { setImageError("Image width must be between 64 and 4096 pixels."); return; }
    if (imageEdit.kind === "alt" && /[\[\]\r\n]/.test(imageEdit.value)) { setImageError("Alt text cannot contain brackets or line breaks."); return; }
    const replacement = imageMarkdown(found, imageEdit.kind === "alt" ? imageEdit.value : found.alt, undefined, width);
    editor.dispatch({ changes: { from: found.from, to: found.to, insert: replacement }, selection: { anchor: found.from + replacement.length } });
    setImageEdit(null);
    editor.focus();
  };

  useEffect(() => {
    const command = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!active) return;
      if (["editor.insert-equation", "editor.insert-inline-equation", "editor.insert-code-block"].includes(id)) {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return;
        insertEditorBlock(editor, id === "editor.insert-equation" ? "equation" : id === "editor.insert-inline-equation" ? "inline-equation" : "code");
        return;
      }
      if (id !== "note-template.insert" || !noteId || !spaceId) return;
      const editor = view.current;
      if (!editor) return;
      window.dispatchEvent(new CustomEvent("vellum:note-template-picker-request", { detail: { mode: "insert", spaceId, noteId, paneId, title, from: editor.state.selection.main.from, to: editor.state.selection.main.to } }));
    };
    const apply = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId: string; noteId: string; paneId?: string; from: number; to: number; content: string; cursor: number }>).detail;
      if (!active || detail.spaceId !== spaceId || detail.noteId !== noteId || detail.paneId !== paneId) return;
      const editor = view.current;
      if (!editor) return;
      const from = Math.min(Math.max(0, detail.from), editor.state.doc.length);
      const to = Math.min(Math.max(from, detail.to), editor.state.doc.length);
      editor.dispatch({ changes: { from, to, insert: detail.content }, selection: { anchor: from + Math.min(detail.cursor, detail.content.length) } });
      editor.focus();
    };
    window.addEventListener("vellum:shortcut-command", command);
    window.addEventListener("vellum:note-template-apply", apply);
    return () => { window.removeEventListener("vellum:shortcut-command", command); window.removeEventListener("vellum:note-template-apply", apply); };
  }, [active, noteId, paneId, spaceId, title]);

  useEffect(() => {
    const resize = (event: Event) => {
      const { ownerId: targetOwnerId, from, hash, width } = (event as CustomEvent<{ ownerId: string; from: number; hash: string; width: number }>).detail;
      if (targetOwnerId !== ownerId.current) return;
      const editor = view.current;
      if (!editor) return;
      const text = editor.state.doc.sliceString(from, Math.min(editor.state.doc.length, from + 160));
      const match = /^!\[([^\]]*)\]\(vellum-image\/([a-f0-9]{64})\.(png|jpg|gif|webp)(?: "width=[1-9]\d{0,3}")?\)/.exec(text);
      if (!match || match[2] !== hash) return;
      const replacement = `![${match[1]}](vellum-image/${hash}.${match[3]} "width=${width}")`;
      editor.dispatch({ changes: { from, to: from + match[0].length, insert: replacement } });
    };
    const previewImage = (event: Event) => { const detail = (event as CustomEvent<{ ownerId: string; hash: string; extension: string; alt: string }>).detail; if (detail.ownerId === ownerId.current) { setPreview(detail); setZoom(1); } };
    window.addEventListener("vellum:resize-note-image", resize);
    window.addEventListener("vellum:preview-note-image", previewImage);
    return () => { window.removeEventListener("vellum:resize-note-image", resize); window.removeEventListener("vellum:preview-note-image", previewImage); };
  }, [noteId]);

  useEffect(() => {
    const hover = (event: Event) => {
      const detail = (event as CustomEvent<{ ownerId: string; target: Note | null; link: WikiLink; rect: DOMRect }>).detail;
      if (detail.ownerId === ownerId.current) { if (wikiHoverTimer.current) clearTimeout(wikiHoverTimer.current); setWikiHover({ target: detail.target, link: detail.link, x: detail.rect.left, y: detail.rect.bottom + 5 }); }
    };
    const leave = (event: Event) => { if ((event as CustomEvent<{ ownerId: string }>).detail.ownerId === ownerId.current) wikiHoverTimer.current = setTimeout(() => setWikiHover(null), 180); };
    window.addEventListener("vellum:hover-note-link", hover);
    window.addEventListener("vellum:leave-note-link", leave);
    return () => { window.removeEventListener("vellum:hover-note-link", hover); window.removeEventListener("vellum:leave-note-link", leave); if (wikiHoverTimer.current) clearTimeout(wikiHoverTimer.current); };
  }, []);

  useEffect(() => {
    if (!preview || !noteId) return;
    let mounted = true;
    let lease: NoteImageLease | null = null;
    void noteImageCache.acquire(noteId, preview.hash, preview.extension).then((resource) => {
      if (!mounted) { resource.release(); return; }
      lease = resource;
      setPreviewUrl(resource.url);
    }).catch((reason) => setImageError(reason instanceof Error ? reason.message : String(reason)));
    return () => { mounted = false; lease?.release(); setPreviewUrl(null); };
  }, [noteId, preview]);

  useEffect(() => {
    if (!preview) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); setPreview(null); } };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [preview]);

  useEffect(() => {
    const handleNativeDrop = (event: Event) => {
      const detail = (event as CustomEvent<{ paths: string[]; position: { x: number; y: number }; handled: boolean }>).detail;
      const editor = view.current;
      if (!editor || !noteId) return;
      const x = detail.position.x / window.devicePixelRatio;
      const y = detail.position.y / window.devicePixelRatio;
      const rect = editor.dom.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      const path = detail.paths.find((candidate) => /\.(png|jpe?g|gif|webp)$/i.test(candidate));
      if (!path) return;
      detail.handled = true;
      const position = editor.posAtCoords({ x, y }) ?? editor.state.selection.main.from;
      void invoke<string>("insert_note_image_path", { noteId, path }).then((reference) => {
        if (view.current !== editor) return;
        const from = Math.min(position, editor.state.doc.length);
        const markdown = `![Image](${reference})`;
        editor.dispatch({ changes: { from, insert: markdown }, selection: { anchor: from + markdown.length } });
        editor.focus();
      }).catch((reason) => setImageError(reason instanceof Error ? reason.message : String(reason)));
    };
    window.addEventListener("vellum:note-image-drop", handleNativeDrop);
    return () => window.removeEventListener("vellum:note-image-drop", handleNativeDrop);
  }, [noteId]);

  useEffect(() => {
    if (!mount.current) return;
    const saved = initialViewState.current;
    const cursor = Math.min(saved?.cursor ?? 0, content.length);
    const anchor = Math.min(saved?.selectionAnchor ?? cursor, content.length);
    const state = EditorState.create({
      doc: content,
      selection: { anchor, head: Math.min(saved?.cursor ?? saved?.selectionAnchor ?? 0, content.length) },
      extensions: [
        history(),
        markdown({ extensions: [Strikethrough, Table, TaskList], codeLanguages: languages }),
        sourceHighlight,
        sourceCodeField,
        paragraphSpacingField,
        mode.current.of(editorModeRef.current === "source" ? [] : previewField.current),
        readOnlyMode.current.of(EditorState.readOnly.of(editorModeRef.current === "reading")),
        editableMode.current.of(EditorView.editable.of(editorModeRef.current !== "reading")),
        selectionMode.current.of([]),
        EditorView.lineWrapping,
        keymap.of([
          { key: "Tab", run: indentMore },
          { key: "Shift-Tab", run: indentLess },
          { key: "Mod-b", run: (editor) => { applyInlineFormat(editor, "bold"); return true; } },
          { key: "Mod-i", run: (editor) => { applyInlineFormat(editor, "italic"); return true; } },
          { key: "ArrowDown", run: () => { if (!wikiQueryRef.current || !suggestionRef.current.length) return false; setWikiIndex((value) => { wikiIndexRef.current = Math.min(value + 1, suggestionRef.current.length - 1); return wikiIndexRef.current; }); return true; } },
          { key: "ArrowUp", run: () => { if (!wikiQueryRef.current || !suggestionRef.current.length) return false; setWikiIndex((value) => { wikiIndexRef.current = Math.max(0, value - 1); return wikiIndexRef.current; }); return true; } },
          { key: "Enter", run: (editor) => { if (!wikiQueryRef.current) return false; const note = suggestionRef.current[wikiIndexRef.current]; if (!note) return false; chooseWiki(note, editor); return true; } },
          { key: "Escape", run: () => { if (!wikiQueryRef.current) return false; wikiQueryRef.current = null; setWikiQuery(null); return true; } },
          { key: "Mod-k", run: (editor) => { if (!editor.state.readOnly) beginLinkEdit(editor); return true; } },
          { key: "Mod-z", run: undo },
          { key: "Mod-Shift-z", run: redo },
          { key: "Mod-y", run: redo },
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) setHoverLink(null);
          if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(externalDocumentSync))) onChangeRef.current(update.state.doc.toString());
          if (activeRef.current && (update.docChanged || update.selectionSet)) captureViewState();
          if (update.docChanged || update.selectionSet) {
            const cursor = update.state.selection.main;
            if (!cursor.empty || update.view.composing) { wikiQueryRef.current = null; setWikiQuery(null); return; }
            let code = false;
            for (let node = syntaxTree(update.state).resolveInner(cursor.head, -1); node; node = node.parent!) if (["FencedCode", "CodeBlock", "InlineCode", "CodeText"].includes(node.name)) { code = true; break; }
            const line = update.state.doc.lineAt(cursor.head);
            const match = !code && /\[\[([^\]\n]{0,80})$/.exec(line.text.slice(0, cursor.head - line.from));
            if (match) {
              const coords = update.view.coordsAtPos(cursor.head);
              const next = { from: cursor.head - match[0].length, query: match[1], x: coords?.left ?? 24, y: (coords?.bottom ?? 80) + 5 };
              wikiQueryRef.current = next; setWikiQuery(next); wikiIndexRef.current = 0; setWikiIndex(0);
            } else if (wikiQueryRef.current) { wikiQueryRef.current = null; setWikiQuery(null); }
          }
        }),
        EditorView.domEventHandlers({
          contextmenu: (event, editor) => {
            event.preventDefault();
            event.stopPropagation();
            if (editor.state.readOnly) return true;
            if (editor.composing || composingRef.current) return true;
            const pointer = contextPointer.current;
            contextPointer.current = null;
            const recentPointer = pointer && pointer.doc === editor.state.doc && Date.now() - pointer.at < 1500 && Math.abs(pointer.x - event.clientX) < 5 && Math.abs(pointer.y - event.clientY) < 5 ? pointer : null;
            const imageElement = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-image-from]") : null;
            const keyboard = !recentPointer && event.clientX === 0 && event.clientY === 0;
            const position = imageElement ? Number(imageElement.dataset.imageFrom) : keyboard ? null : editor.posAtCoords({ x: event.clientX, y: event.clientY });
            const image = position === null ? null : imageAt(editor, position);
            const selection = recentPointer?.selection ?? captureContextSelection(editor.state.selection.main.anchor, editor.state.selection.main.head, keyboard ? null : position);
            const target = contextMenuSelection(selection, position);
            if (!image && (editor.state.selection.main.anchor !== target.anchor || editor.state.selection.main.head !== target.head)) editor.dispatch({ selection: target });
            const current = editor.state.selection.main;
            setHoverLink(null); setWikiHover(null); setWikiQuery(null);
            setContextMenu({ kind: image ? "image" : current.empty ? "empty" : "selection", x: event.clientX, y: event.clientY, anchor: current.anchor, head: current.head, image, doc: editor.state.doc });
            return true;
          },
          paste: (event, editor) => {
            if (editor.state.readOnly) { event.preventDefault(); return true; }
            const file = [...(event.clipboardData?.files ?? [])].find((item) => item.type.startsWith("image/"));
            if (file && noteId) { event.preventDefault(); void insertImage(file, editor); return true; }
            const html = event.clipboardData?.getData("text/html") ?? "";
            const richList = html ? clipboardHtmlListsToMarkdown(html) : null;
            if (richList) {
              event.preventDefault();
              const selection = editor.state.selection.main;
              const before = selection.from ? editor.state.sliceDoc(selection.from - 1, selection.from) : "";
              const after = selection.to < editor.state.doc.length ? editor.state.sliceDoc(selection.to, selection.to + 1) : "";
              const insert = `${before && before !== "\n" ? "\n" : ""}${richList}${after && after !== "\n" ? "\n" : ""}`;
              editor.dispatch({ changes: { from: selection.from, to: selection.to, insert }, selection: { anchor: selection.from + insert.length } });
              return true;
            }
            const pasted = event.clipboardData?.getData("text/plain").trim() ?? "";
            const normalizedList = normalizePastedMarkdownLists(pasted);
            if (normalizedList !== pasted) {
              event.preventDefault();
              const selection = editor.state.selection.main;
              const before = selection.from ? editor.state.sliceDoc(selection.from - 1, selection.from) : "";
              const after = selection.to < editor.state.doc.length ? editor.state.sliceDoc(selection.to, selection.to + 1) : "";
              const insert = `${before && before !== "\n" ? "\n" : ""}${normalizedList}${after && after !== "\n" ? "\n" : ""}`;
              editor.dispatch({ changes: { from: selection.from, to: selection.to, insert }, selection: { anchor: selection.from + insert.length } });
              return true;
            }
            const url = safeHttpUrl(pasted);
            if (!url) return false;
            const selection = editor.state.selection.main;
            const label = editor.state.sliceDoc(selection.from, selection.to) || pasted;
            if (/[\[\]\n]/.test(label)) return false;
            event.preventDefault();
            const markdown = `[${label}](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})`;
            editor.dispatch({ changes: { from: selection.from, to: selection.to, insert: markdown }, selection: { anchor: selection.from + 1, head: selection.from + 1 + label.length } });
            return true;
          },
          mousedown: (event, editor) => {
            if (event.button === 2 || (currentPlatform() === "macos" && event.ctrlKey && event.button === 0)) return false;
            if (!(currentPlatform() === "macos" ? event.metaKey : event.ctrlKey) && !editor.state.readOnly) return false;
            const wikiElement = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-wiki-from]") : null;
            const wikiLink = wikiElement && parseWikiLinks(editor.state.doc.toString()).find((item) => item.from === Number(wikiElement.dataset.wikiFrom));
            const wikiTarget = wikiLink && catalogRef.current && spaceId ? resolveWikiLink(wikiLink, catalogRef.current, spaceId) : null;
            if (wikiTarget) { event.preventDefault(); followWiki(wikiTarget); return true; }
            const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-link-from]") : null;
            const link = target && externalLinks(editor.state).find((item) => item.from === Number(target.dataset.linkFrom));
            if (!link) return false;
            event.preventDefault();
            if (pdfPageReference(link.url)) followPdfReference(link.url, noteId, paneId);
            else void openUrl(link.url).catch((reason) => setImageError(reason instanceof Error ? reason.message : String(reason)));
            return true;
          },
          mouseover: (event, editor) => {
            const wikiElement = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-wiki-from]") : null;
            const wikiLink = wikiElement && parseWikiLinks(editor.state.doc.toString()).find((item) => item.from === Number(wikiElement.dataset.wikiFrom));
            if (wikiElement && wikiLink) {
              if (wikiHoverTimer.current) clearTimeout(wikiHoverTimer.current);
              const rect = wikiElement.getBoundingClientRect();
              setWikiHover({ target: catalogRef.current && spaceId ? resolveWikiLink(wikiLink, catalogRef.current, spaceId) : null, link: wikiLink, x: rect.left, y: rect.bottom + 5 });
              return false;
            }
            const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-link-from]") : null;
            const link = target && externalLinks(editor.state).find((item) => item.from === Number(target.dataset.linkFrom));
            if (!link || !target) return false;
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
            const rect = target.getBoundingClientRect();
            setHoverLink({ ...link, x: rect.left, y: rect.bottom + 5 });
            return false;
          },
          mouseout: (event) => { if (event.target instanceof HTMLElement && event.target.closest("[data-link-from]")) scheduleHideLink(); if (event.target instanceof HTMLElement && event.target.closest("[data-wiki-from]")) wikiHoverTimer.current = setTimeout(() => setWikiHover(null), 180); return false; },
          mouseleave: () => { scheduleHideLink(); return false; },
          dragover: (event) => {
            if (![...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file" && item.type.startsWith("image/"))) return false;
            event.preventDefault();
            return true;
          },
          drop: (event, editor) => {
            if (editor.state.readOnly) { event.preventDefault(); return true; }
            const file = [...(event.dataTransfer?.files ?? [])].find((item) => item.type.startsWith("image/"));
            if (!file || !noteId) return false;
            event.preventDefault();
            // Tauri's native path event owns desktop file drops. Handling the
            // HTML DataTransfer here as well can insert the same image twice.
            if (isTauri()) return true;
            const position = editor.posAtCoords({ x: event.clientX, y: event.clientY });
            void insertImage(file, editor, position ?? undefined);
            return true;
          },
          compositionstart: (event, editor) => {
            void event;
            composingRef.current = true;
            editor.dispatch({ annotations: compositionChanged.of(true) });
            return false;
          },
          compositionend: (event, editor) => {
            void event;
            composingRef.current = false;
            editor.dispatch({ annotations: compositionChanged.of(false) });
            requestAnimationFrame(() => {
              const pending = pendingExternalContent.current;
              pendingExternalContent.current = null;
              if (pending !== null) syncExternalContentRef.current(pending);
            });
            return false;
          },
        }),
        EditorView.contentAttributes.of({ "aria-label": `Editing ${title}`, spellcheck: "false" }),
        EditorView.theme({
          "&": { height: "100%", backgroundColor: "var(--canvas)", color: "var(--text-primary)" },
          ".cm-scroller": { overflow: "auto", fontFamily: "var(--note-editor-font-family, var(--font-ui))", lineHeight: "var(--note-editor-line-height, 1.75)" },
          ".cm-content": { minHeight: "100%", maxWidth: "var(--note-editor-content-width, 760px)", margin: "0 auto", padding: "0 12px 48px", caretColor: "var(--text-primary)", fontSize: "var(--note-editor-font-size, 16px)" },
          ".cm-line": { padding: "0" },
          ".cm-gutters": { display: "none" },
          ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text-primary)" },
          ".cm-selectionBackground, ::selection": { backgroundColor: "var(--surface-selected)" },
          "&.cm-focused": { outline: "none" },
          ".cm-activeLine": { backgroundColor: "transparent" },
        }),
      ],
    });
    const parent = mount.current;
    const editor = new EditorView({ state, parent });
    const captureSecondaryPointer = (event: MouseEvent | PointerEvent) => {
      if (event.button !== 2 && !(currentPlatform() === "macos" && event.ctrlKey && event.button === 0)) return;
      let position = editor.posAtCoords({ x: event.clientX, y: event.clientY });
      const main = editor.state.selection.main;
      if (!main.empty && pointerInsideNativeSelection(editor, event.clientX, event.clientY)) position = Math.max(main.from, Math.min(main.to - 1, position ?? main.from));
      const selection = captureContextSelection(main.anchor, main.head, position);
      contextPointer.current = { selection, doc: editor.state.doc, x: event.clientX, y: event.clientY, at: Date.now() };
      if (selection.inside) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    parent.addEventListener("pointerdown", captureSecondaryPointer, true);
    parent.addEventListener("mousedown", captureSecondaryPointer, true);
    const onScroll = () => { if (activeRef.current) captureViewState(); };
    editor.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    view.current = editor;
    return () => { captureViewState(true); if (viewStateTimer.current !== null) window.clearTimeout(viewStateTimer.current); editor.scrollDOM.removeEventListener("scroll", onScroll); parent.removeEventListener("pointerdown", captureSecondaryPointer, true); parent.removeEventListener("mousedown", captureSecondaryPointer, true); contextPointer.current = null; editor.destroy(); view.current = null; };
  }, []);

  useEffect(() => {
    syncExternalContent(content);
  }, [content, syncExternalContent]);

  useEffect(() => {
    captureViewState(true);
  }, [captureViewState, editorMode]);

  useEffect(() => {
    const update = (event: KeyboardEvent) => view.current?.dom.classList.toggle("cm-mod-open-links", currentPlatform() === "macos" ? event.metaKey : event.ctrlKey);
    const clear = () => view.current?.dom.classList.remove("cm-mod-open-links");
    window.addEventListener("keydown", update);
    window.addEventListener("keyup", update);
    window.addEventListener("blur", clear);
    return () => { window.removeEventListener("keydown", update); window.removeEventListener("keyup", update); window.removeEventListener("blur", clear); };
  }, []);

  const menuWikiSuggestions = menuWiki && catalog ? suggestNotes(catalog, menuWiki.query, spaceId ?? "") : [];
  const insertMenuWiki = (target: Note) => {
    const editor = view.current;
    if (!editor || !menuWiki) return;
    if (editor.state.sliceDoc(menuWiki.from, menuWiki.to) !== menuWiki.label) { setMenuWiki(null); return; }
    const markdown = selectedWikiLink(target, "", menuWiki.label);
    const labelFrom = menuWiki.from + (markdown.includes("|") ? markdown.indexOf("|") + 1 : 2);
    const labelTo = menuWiki.from + markdown.indexOf("]]", labelFrom - menuWiki.from);
    const selection = menuWiki.from === menuWiki.to ? { anchor: menuWiki.from + markdown.length } : menuWiki.anchor <= menuWiki.head ? { anchor: labelFrom, head: labelTo } : { anchor: labelTo, head: labelFrom };
    editor.dispatch({ changes: { from: menuWiki.from, to: menuWiki.to, insert: markdown }, selection, scrollIntoView: true });
    setMenuWiki(null);
    editor.focus();
  };
  const menuWikiPopover = menuWiki ? createPortal(<div ref={menuWikiRef} className="note-menu-wiki-picker" role="dialog" aria-label="Link to another note" style={{ left: Math.max(8, Math.min(menuWiki.x, window.innerWidth - 296)), top: Math.max(8, Math.min(menuWiki.y, window.innerHeight - 260)) }}>
    <input autoFocus aria-label="Search notes" value={menuWiki.query} onChange={(event) => { setMenuWiki((current) => current && { ...current, query: event.target.value }); setMenuWikiIndex(0); }} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); setMenuWiki(null); view.current?.focus(); }
      if (event.key === "ArrowDown") { event.preventDefault(); setMenuWikiIndex((index) => Math.min(index + 1, menuWikiSuggestions.length - 1)); }
      if (event.key === "ArrowUp") { event.preventDefault(); setMenuWikiIndex((index) => Math.max(0, index - 1)); }
      if (event.key === "Enter" && menuWikiSuggestions[menuWikiIndex]) { event.preventDefault(); insertMenuWiki(menuWikiSuggestions[menuWikiIndex]); }
    }} />
    <div role="listbox" aria-label="Notes">{menuWikiSuggestions.length ? menuWikiSuggestions.map((note, index) => <button key={note.id} type="button" role="option" aria-selected={index === menuWikiIndex} className={index === menuWikiIndex ? "is-active" : ""} onMouseDown={(event) => event.preventDefault()} onClick={() => insertMenuWiki(note)}><span>{note.title}</span><small>{catalog?.spaces.find((space) => space.id === note.spaceId)?.name}</small></button>) : <p>No matching notes</p>}</div>
  </div>, document.body) : null;

  const imageEditPopover = imageEdit ? createPortal(<div ref={imageEditRef} className="note-image-edit-popover" role="dialog" aria-label={imageEdit.kind === "alt" ? "Edit image alt text" : "Resize image"} style={{ left: Math.max(8, Math.min(imageEdit.x, window.innerWidth - 260)), top: Math.max(8, Math.min(imageEdit.y, window.innerHeight - 115)) }}>
    <label>{imageEdit.kind === "alt" ? "Alt text" : "Width in pixels"}<input autoFocus type={imageEdit.kind === "resize" ? "number" : "text"} min={imageEdit.kind === "resize" ? 64 : undefined} max={imageEdit.kind === "resize" ? 4096 : undefined} value={imageEdit.value} onChange={(event) => { setImageError(null); setImageEdit((current) => current && { ...current, value: event.target.value }); }} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "Escape") { event.preventDefault(); setImageEdit(null); view.current?.focus(); } if (event.key === "Enter") { event.preventDefault(); commitImageEdit(); } }} /></label>
    <div><button type="button" onClick={() => { setImageEdit(null); view.current?.focus(); }}>Cancel</button><button type="button" onClick={commitImageEdit}>Apply</button></div>
  </div>, document.body) : null;

  const linkPopover = linkEditor ? createPortal(<div className="note-link-popover" role="dialog" aria-label="Edit link" style={{ left: Math.max(8, Math.min(linkEditor.x, window.innerWidth - 288)), top: Math.max(8, Math.min(linkEditor.y, window.innerHeight - 170)) }} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "Escape") { event.preventDefault(); setLinkEditor(null); view.current?.focus(); } else if (event.key === "Enter") { event.preventDefault(); confirmLink(); } }}><label>Text<input autoFocus value={linkEditor.text} onChange={(event) => setLinkEditor((value) => value && { ...value, text: event.target.value })} /></label><label>URL<input value={linkEditor.url} onChange={(event) => { setLinkError(null); setLinkEditor((value) => value && { ...value, url: event.target.value }); }} placeholder="https://" /></label>{linkError && <p role="alert">{linkError}</p>}<div className="note-link-actions"><button type="button" onClick={() => { setLinkEditor(null); view.current?.focus(); }}>Cancel</button><button type="button" onClick={confirmLink}>Save link</button></div></div>, document.body) : null;

  const hoverPopover = hoverLink && !linkEditor ? createPortal(<div className="note-link-hover" role="group" aria-label={`Link to ${hoverLink.url}`} style={{ left: Math.max(8, Math.min(hoverLink.x, window.innerWidth - 190)), top: Math.max(8, Math.min(hoverLink.y, window.innerHeight - 45)) }} onMouseEnter={() => { if (hoverTimer.current) clearTimeout(hoverTimer.current); }} onMouseLeave={scheduleHideLink}><button type="button" onClick={() => { if (pdfPageReference(hoverLink.url)) followPdfReference(hoverLink.url, noteId, paneId); else void openUrl(hoverLink.url).catch((reason) => setImageError(String(reason))); setHoverLink(null); }}>Open</button><button type="button" onClick={() => { if (view.current) beginLinkEdit(view.current, hoverLink); }}>Edit</button><button type="button" onClick={() => { void navigator.clipboard.writeText(hoverLink.url).catch((reason) => setImageError(String(reason))); setHoverLink(null); }}>Copy link</button></div>, document.body) : null;

  const wikiPopover = wikiQuery ? createPortal(<div className="note-wiki-suggestions" role="listbox" aria-label="Link to note" style={{ left: Math.max(8, Math.min(wikiQuery.x, window.innerWidth - 288)), top: Math.max(8, Math.min(wikiQuery.y, window.innerHeight - 230)) }}>{suggestions.length ? suggestions.map((note, index) => <button key={note.id} role="option" aria-selected={index === wikiIndex} className={index === wikiIndex ? "is-active" : ""} onMouseDown={(event) => { event.preventDefault(); if (view.current) chooseWiki(note, view.current); }}><span>{note.title}</span><small>{catalog?.spaces.find((space) => space.id === note.spaceId)?.name}</small></button>) : <span className="note-wiki-empty">No matching notes</span>}</div>, document.body) : null;
  const wikiHoverPopover = wikiHover ? createPortal(<div className="note-wiki-hover" style={{ left: Math.max(8, Math.min(wikiHover.x, window.innerWidth - 230)), top: Math.max(8, Math.min(wikiHover.y, window.innerHeight - 42)) }} onMouseEnter={() => { if (wikiHoverTimer.current) clearTimeout(wikiHoverTimer.current); }} onMouseLeave={() => setWikiHover(null)}>{wikiHover.target ? <><button onClick={() => followWiki(wikiHover.target!)}>{wikiHover.target.spaceId === spaceId ? "Open" : `Open in ${catalog?.spaces.find((space) => space.id === wikiHover.target?.spaceId)?.name ?? "other Space"}`}</button>{paneId && wikiHover.target.spaceId === spaceId && <button onClick={() => followWiki(wikiHover.target!, "new")}>Open in New Tab</button>}</> : <span>Unresolved note</span>}</div>, document.body) : null;
  const font = preferences.fontFamily;
  const editorStyle = {
    ...(font ? { "--note-editor-font-family": font === "system-ui" || font === "ui-monospace" ? `${font}, var(--font-ui)` : `"${font.replace(/"/g, "")}", var(--font-ui)` } : {}),
    ...(preferences.fontSize ? { "--note-editor-font-size": `${preferences.fontSize}px` } : {}),
    ...(preferences.lineHeight ? { "--note-editor-line-height": String(preferences.lineHeight) } : {}),
    ...(preferences.paragraphSpacing !== null ? { "--note-editor-paragraph-spacing": `${preferences.paragraphSpacing}px` } : {}),
    ...(preferences.contentWidth ? { "--note-editor-content-width": preferences.contentWidth === "full" ? "none" : `${preferences.contentWidth}px` } : {}),
    ...(preferences.codeFontFamily ? { "--note-code-font-family": preferences.codeFontFamily === "ui-monospace" ? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" : `"${preferences.codeFontFamily.replace(/"/g, "")}", ui-monospace, monospace` } : {}),
    ...(preferences.codeFontSize ? { "--note-code-font-size": `${preferences.codeFontSize}px` } : {}),
  } as CSSProperties;
  const modeControl = <div ref={modeMenuRef} className="note-editor-mode-menu"><button type="button" className="icon-button" aria-label={`Editor mode: ${editorMode === "live" ? "Live Preview" : editorMode === "source" ? "Source" : "Reading"}`} title="Editor mode" aria-haspopup="menu" aria-expanded={modeMenuOpen} onClick={() => setModeMenuOpen((open) => !open)}><MoreHorizontal size={17} /></button>{modeMenuOpen && <div role="menu" className="note-editor-mode-popover" aria-label="Editor mode" onKeyDown={(event) => { if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return; event.preventDefault(); const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")]; const index = buttons.indexOf(document.activeElement as HTMLButtonElement); buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }}>{([['live', 'Live Preview'], ['source', 'Source'], ['reading', 'Reading']] as const).map(([value, name]) => <button key={value} type="button" role="menuitemradio" aria-checked={editorMode === value} onClick={() => chooseMode(value)}><span>{name}</span>{editorMode === value && <Check size={13} aria-hidden="true" />}</button>)}</div>}</div>;
  return <section className="note-editor" data-editor-mode={editorMode} style={editorStyle}><div className="note-editor-heading"><h1 className="note-title-heading">{editingTitle ? <input ref={titleInput} className="note-title-input" autoFocus value={titleDraft} onChange={(event) => { setTitleDraft(event.target.value); setTitleError(null); }} onBlur={() => void commitTitleEdit()} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); void commitTitleEdit(true); } if (event.key === "Escape") { event.preventDefault(); cancelTitleEdit(); } }} aria-label="Note title" aria-describedby={titleError ? "note-title-error" : undefined} /> : <button className="note-title" type="button" onClick={() => beginTitleEdit()} aria-label="Rename note">{title}</button>}</h1>{modeControl}</div>{titleError && <p className="note-title-error" id="note-title-error" role="alert">{titleError}</p>}{imageError && <p className="note-title-error" role="alert">{imageError}</p>}<div className="note-editor-view" ref={mount} />{preview && createPortal(<div className="note-image-preview" role="dialog" aria-modal="true" aria-label={preview.alt || "Image preview"} onClick={() => setPreview(null)}><div className="note-image-preview-controls" onClick={(event) => event.stopPropagation()}><button type="button" aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(0.25, value / 1.25))}><ZoomOut size={17} /></button><span>{Math.round(zoom * 100)}%</span><button type="button" aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(8, value * 1.25))}><ZoomIn size={17} /></button><button type="button" aria-label="Close preview" onClick={() => setPreview(null)}><X size={17} /></button></div>{previewUrl && <div className="note-image-preview-scroll" onClick={(event) => event.stopPropagation()}><img src={previewUrl} alt={preview.alt} style={{ zoom }} /></div>}</div>, document.body)}{linkPopover}{hoverPopover}{wikiPopover}{wikiHoverPopover}{menuWikiPopover}{imageEditPopover}{contextMenu && createPortal(<NoteContextMenu kind={contextMenu.kind} x={contextMenu.x} y={contextMenu.y} formatting={formattingState(contextMenu.doc.toString(), contextMenu.anchor, contextMenu.head)} onAction={applyContextAction} onClose={(restoreFocus) => { setContextMenu(null); if (restoreFocus) view.current?.focus(); }} />, document.body)}{preferences.showBacklinks && <div className="note-backlinks"><button type="button" onClick={() => setBacklinksOpen((open) => !open)} aria-expanded={backlinksOpen}>Backlinks{backlinks.length ? ` · ${backlinks.length}` : ""}</button>{backlinksOpen && <div className="note-backlinks-list">{backlinks.length ? backlinks.map(({ note, excerpt }, index) => <button key={`${note.id}-${index}`} onClick={() => followWiki(note)}><span>{note.title}</span><small>{catalog?.spaces.find((space) => space.id === note.spaceId)?.name}</small><em>{excerpt}</em></button>) : <p>No backlinks</p>}</div>}</div>}</section>;
}
