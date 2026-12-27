import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export type ExternalLink = { from: number; to: number; labelFrom: number; labelTo: number; text: string; url: string };

export function pdfPageReference(value: string): { documentId: string; page: number } | null {
  const match = /^vellum-pdf\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#page=([1-9]\d{0,5})$/i.exec(value);
  return match ? { documentId: match[1], page: Number(match[2]) } : null;
}

export function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function externalLinks(state: EditorState): ExternalLink[] {
  const links: ExternalLink[] = [];
  syntaxTree(state).iterate({ enter: (node) => {
    if (node.name !== "Link") return;
    let urlFrom = -1; let urlTo = -1; let labelTo = -1;
    const cursor = node.node.cursor();
    if (cursor.firstChild()) do {
      if (cursor.name === "URL") { urlFrom = cursor.from; urlTo = cursor.to; }
      if (cursor.name === "LinkMark" && cursor.from > node.from && labelTo < 0) labelTo = cursor.from;
    } while (cursor.nextSibling());
    if (urlFrom < 0 || labelTo < 0) return;
    const raw = state.sliceDoc(urlFrom, urlTo);
    const url = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
    if (!safeHttpUrl(url) && !pdfPageReference(url)) return;
    links.push({ from: node.from, to: node.to, labelFrom: node.from + 1, labelTo, text: state.sliceDoc(node.from + 1, labelTo), url });
  } });
  return links;
}

