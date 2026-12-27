import { markdownLanguage } from "@codemirror/lang-markdown";
import { notesRepository, type Note } from "./notes.ts";
import { spacesRepository, type PersistentSpace } from "./spaces.ts";

/**
 * Portable Vellum wiki link format: [[Readable title|optional label]]{#uuid}
 * The suffix provides stable identity through renames and unambiguous archive imports.
 */
export type WikiLink = { from: number; to: number; title: string; label: string | null; targetId: string | null };
export type NoteCatalog = { notes: Note[]; spaces: PersistentSpace[] };

export function suggestNotes(catalog: NoteCatalog, query: string, currentSpaceId: string): Note[] {
  const titleQuery = query.split("|")[0].toLocaleLowerCase();
  return catalog.notes.filter((note) => note.title.toLocaleLowerCase().includes(titleQuery))
    .sort((a, b) => Number(b.spaceId === currentSpaceId) - Number(a.spaceId === currentSpaceId) || a.title.localeCompare(b.title))
    .slice(0, 8);
}

export function selectedWikiLink(note: Note, query: string, labelOverride?: string): string {
  const title = note.title.replace(/[\[\]|\r\n]/g, " ").trim() || "Note";
  const label = (labelOverride ?? query.split("|")[1])?.trim().replace(/[\[\]|\r\n]/g, " ");
  return `[[${title}${label ? `|${label}` : ""}]]{#${note.id}}`;
}

const wikiPattern = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\](?:\{#([^}\n]*)\}|(?!\{#))/gi;
let cached: Promise<NoteCatalog> | null = null;
const seenSavedNotes = new WeakSet<Note>();
// Derived from Markdown on catalog load, then refreshed for the one saved note.
// Backlinks are never stored in archives and can be rebuilt after restore/import.
const parsedByCatalog = new WeakMap<NoteCatalog, Map<string, WikiLink[]>>();

function parsedLinks(catalog: NoteCatalog): Map<string, WikiLink[]> {
  let index = parsedByCatalog.get(catalog);
  if (!index) {
    index = new Map(catalog.notes.map((note) => [note.id, parseWikiLinks(note.content)]));
    parsedByCatalog.set(catalog, index);
  }
  return index;
}

/** Parse wiki links from markdown content, excluding code blocks and inline code. */
export function parseWikiLinks(content: string): WikiLink[] {
  const excluded: Array<[number, number]> = [];
  
  // Exclude code blocks and inline code.
  try {
    markdownLanguage.parser.parse(content).iterate({ enter: (node) => {
      if (["FencedCode", "CodeBlock", "InlineCode", "CodeText", "Autolink"].includes(node.name)) {
        excluded.push([node.from, node.to]);
      }
    } });
  } catch { return []; }
  
  const links: WikiLink[] = [];
  for (const match of content.matchAll(wikiPattern)) {
    const from = match.index;
    const to = from + match[0].length;
    
    // Skip code spans and blocks.
    if (excluded.some(([start, end]) => from < end && to > start)) continue;
    
    links.push({ 
      from, 
      to, 
      title: match[1] || "",
      label: match[2] ?? null,
      // An invalid suffix is still an explicit identity. Keep it unresolved;
      // never fall back to a note that happens to have the readable title.
      targetId: match[3] === undefined ? null : match[3].toLowerCase() || "invalid"
    });
  }
  
  return links;
}

/** Resolve a wiki link using stable UUID when available. */
export function resolveWikiLink(link: WikiLink, catalog: NoteCatalog, _currentSpaceId: string): Note | null {
  // Explicit identities must never fall back to their readable titles.
  if (link.targetId) {
    const targetId = link.targetId.toLowerCase();
    return catalog.notes.find((note) => note.id.toLowerCase() === targetId) || null;
  }
  
  // A handwritten title has no identity or Space qualifier. Resolve it only
  // when unique across the library, including the current Space.
  const global = catalog.notes.filter(
    (note) => note.title.toLowerCase() === link.title.toLowerCase()
  );
  return global.length === 1 ? global[0] : null;
}

/** Get notes that reference this note. */
export function backlinksFor(targetId: string, catalog: NoteCatalog): Array<{ note: Note; excerpt: string }> {
  const index = parsedLinks(catalog);
  return catalog.notes.flatMap((note) => {
    // Skip the note itself
    if (note.id.toLowerCase() === targetId.toLowerCase()) return [];
    
    const links = index.get(note.id) ?? [];
    const matchedLinks: WikiLink[] = [];
    
    for (const link of links) {
      const resolved = resolveWikiLink(link, catalog, note.spaceId);
      if (resolved?.id.toLowerCase() === targetId.toLowerCase()) {
        matchedLinks.push(link);
      }
    }
    
    if (!matchedLinks.length) return [];
    
    // Return first match with context excerpt (truncated to ~100 chars)
    const link = matchedLinks[0];
    return [{ 
      note,
      excerpt: note.content.slice(
        Math.max(0, link.from - 48),
        Math.min(note.content.length, link.to + 48)
      ).replace(/\s+/g, " ").trim() 
    }];
  });
}

/** Load the full note catalog from storage. */
export function noteCatalog(force = false): Promise<NoteCatalog> {
  if (force) cached = null;
  return cached ??= spacesRepository.list(true).then(async (spaces) => ({ 
    spaces, 
    notes: (await Promise.all(spaces.map((space) => notesRepository.list(space.id)))).flat() 
  })).catch((error) => { 
    console.error("Failed to load note catalog:", error);
    cached = null;
    throw error; 
  });
}

/** Update the catalog when a note is saved. */
export function updateCatalogNote(note: Note): void {
  // The repository emits one object per save; multiple mounted editors see
  // the same event, so process it only once.
  if (seenSavedNotes.has(note)) return;
  seenSavedNotes.add(note);
  
  if (!cached) return;
  
  cached = cached.then((catalog) => {
    const existingIndex = catalog.notes.findIndex(n => n.id === note.id);
    const next = { ...catalog, notes: existingIndex >= 0 ? catalog.notes.map(item => item.id === note.id ? note : item) : [...catalog.notes, note] };
    const index = new Map(parsedLinks(catalog));
    index.set(note.id, parseWikiLinks(note.content));
    parsedByCatalog.set(next, index);
    return next;
  });
}

/** Invalidate cache on reload events. */
export function invalidateNoteCatalog(): void {
  cached = null;
}

if (typeof window !== "undefined") {
  window.addEventListener("vellum:note-saved", (event) => updateCatalogNote((event as CustomEvent<Note>).detail));
  window.addEventListener("vellum:notes-reload", () => invalidateNoteCatalog());
  window.addEventListener("focus", () => invalidateNoteCatalog());
}
