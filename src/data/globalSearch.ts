import type { CalendarEvent } from "./calendar.ts";
import type { ManagedDocument } from "./documents.ts";
import type { Note } from "./notes.ts";
import type { PersistentSpace } from "./spaces.ts";
import type { Task } from "./tasks.ts";
import type { WorkspaceRecord } from "./workspace.ts";
import type { Tag } from "./tags.ts";

export type SearchKind = "space" | "note" | "document" | "workspace" | "task" | "event";
export type SearchFilter = "all" | SearchKind;
export type SearchItem =
  | { kind: "space"; id: string; title: string; spaceId: string; spaceName: string; updatedAt: number; source: PersistentSpace }
  | { kind: "note"; id: string; title: string; spaceId: string; spaceName: string; updatedAt: number; content: string; source: Note; tags?: Tag[]; favorite?: boolean }
  | { kind: "document"; id: string; title: string; spaceId: string; spaceName: string; updatedAt: number; filename: string; source: ManagedDocument; tags?: Tag[]; favorite?: boolean }
  | { kind: "workspace"; id: string; title: string; spaceId: string; spaceName: string; updatedAt: number; source: WorkspaceRecord; favorite?: boolean }
  | { kind: "task"; id: string; title: string; spaceId: string | null; spaceName: string; updatedAt: number; content: string; source: Task }
  | { kind: "event"; id: string; title: string; spaceId: string | null; spaceName: string; updatedAt: number; content: string; source: CalendarEvent };

export type SearchMatch = { item: SearchItem; excerpt: string | null; score: number };
export type RecentSearchResource = { kind: SearchKind; id: string; spaceId?: string | null; openedAt: number };
export const MAX_SEARCH_RESULTS = 40;
const recentKey = "vellum.search.recent.v1";

export function readRecentSearchResources(): RecentSearchResource[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is RecentSearchResource => !!item && typeof item.id === "string" && typeof item.openedAt === "number" && (item.spaceId === undefined || item.spaceId === null || typeof item.spaceId === "string") && ["space", "note", "document", "workspace", "task", "event"].includes(item.kind)).slice(0, 24);
  } catch { return []; }
}

export function recordRecentSearchResource(kind: SearchKind, id: string, spaceId?: string | null): void {
  try {
    const next = [{ kind, id, spaceId, openedAt: Date.now() }, ...readRecentSearchResources().filter((item) => item.kind !== kind || item.id !== id || item.spaceId !== spaceId)].slice(0, 24);
    localStorage.setItem(recentKey, JSON.stringify(next));
  } catch { /* Search remains usable when local storage is unavailable. */ }
}

export function forgetRecentSearchResource(kind: SearchKind, id: string): void {
  try { localStorage.setItem(recentKey, JSON.stringify(readRecentSearchResources().filter((item) => item.kind !== kind || item.id !== id))); } catch { /* Search remains usable when local storage is unavailable. */ }
}

export function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().trim();
}

function titleScore(title: string, query: string): number {
  const value = normalizeSearch(title);
  if (value === query) return 1200;
  if (value.startsWith(query)) return 1000;
  if (value.split(/\s+/).some((word) => word.startsWith(query))) return 900;
  if (value.includes(query)) return 800;
  let at = 0;
  let gaps = 0;
  for (const char of query) {
    const found = value.indexOf(char, at);
    if (found < 0) return 0;
    gaps += found - at;
    at = found + 1;
  }
  return Math.max(100, 440 - gaps * 8 - (value.length - query.length));
}

function contentExcerpt(content: string, query: string): string | null {
  const normalized = normalizeSearch(content);
  const at = normalized.indexOf(query);
  if (at < 0) return null;
  const from = Math.max(0, at - 55);
  const to = Math.min(content.length, at + query.length + 85);
  return `${from ? "…" : ""}${content.slice(from, to).replace(/\s+/g, " ").trim()}${to < content.length ? "…" : ""}`;
}

export function buildSearchItems(data: {
  spaces: PersistentSpace[];
  notes: Note[];
  documents: ManagedDocument[];
  workspaces: WorkspaceRecord[];
  tasks: Task[];
  events: CalendarEvent[];
  tags?: Tag[];
  assignments?: Array<{ resourceKind: "note" | "document"; resourceId: string; tagId: string }>;
  favorites?: Array<{ resourceKind: "note" | "document" | "workspace"; resourceId: string }>;
}): SearchItem[] {
  const names = new Map(data.spaces.map((space) => [space.id, space.name]));
  const tags = new Map((data.tags ?? []).map((tag) => [tag.id, tag]));
  const assigned = new Map<string, Tag[]>();
  for (const assignment of data.assignments ?? []) { const tag = tags.get(assignment.tagId); if (tag) assigned.set(`${assignment.resourceKind}:${assignment.resourceId}`, [...(assigned.get(`${assignment.resourceKind}:${assignment.resourceId}`) ?? []), tag]); }
  const favoriteSet = new Set((data.favorites ?? []).map((favorite) => `${favorite.resourceKind}:${favorite.resourceId}`));
  const owner = (id: string | null) => id ? names.get(id) ?? "Unknown Space" : "Global";
  return [
    ...data.spaces.map((source): SearchItem => ({ kind: "space", id: source.id, title: source.name, spaceId: source.id, spaceName: source.name, updatedAt: source.updatedAt, source })),
    ...data.notes.filter((note) => names.has(note.spaceId)).map((source): SearchItem => ({ kind: "note", id: source.id, title: source.title, spaceId: source.spaceId, spaceName: owner(source.spaceId), updatedAt: source.updatedAt, content: source.content, source, tags: assigned.get(`note:${source.id}`) ?? [], favorite: favoriteSet.has(`note:${source.id}`) })),
    ...data.documents.filter((document) => names.has(document.spaceId)).map((source): SearchItem => ({ kind: "document", id: source.id, title: source.title, spaceId: source.spaceId, spaceName: owner(source.spaceId), updatedAt: source.updatedAt, filename: source.originalFilename, source, tags: assigned.get(`document:${source.id}`) ?? [], favorite: favoriteSet.has(`document:${source.id}`) })),
    ...data.workspaces.filter((workspace) => names.has(workspace.spaceId)).map((source): SearchItem => ({ kind: "workspace", id: source.id, title: source.name, spaceId: source.spaceId, spaceName: owner(source.spaceId), updatedAt: source.lastOpenedAt || source.updatedAt, source, favorite: favoriteSet.has(`workspace:${source.id}`) })),
    ...data.tasks.filter((task) => !task.spaceId || names.has(task.spaceId)).map((source): SearchItem => ({ kind: "task", id: source.id, title: source.title, spaceId: source.spaceId, spaceName: owner(source.spaceId), updatedAt: source.updatedAt, content: source.description, source })),
    ...data.events.filter((event) => !event.spaceId || names.has(event.spaceId)).map((source): SearchItem => ({ kind: "event", id: source.id, title: source.title, spaceId: source.spaceId, spaceName: owner(source.spaceId), updatedAt: source.updatedAt, content: source.description, source })),
  ];
}

export function searchItems(items: SearchItem[], rawQuery: string, filter: SearchFilter, recent: RecentSearchResource[], limit = MAX_SEARCH_RESULTS): SearchMatch[] {
  const requestedTags = [...rawQuery.matchAll(/#([^\s#]+)/g)].map((match) => normalizeSearch(match[1].replace(/[-_]/g, " ")));
  const query = normalizeSearch(rawQuery.replace(/#[^\s#]+/g, " "));
  const eligible = filter === "all" ? items : items.filter((item) => item.kind === filter);
  const tagFiltered = requestedTags.length ? eligible.filter((item) => (item.kind === "note" || item.kind === "document") && requestedTags.every((requested) => item.tags?.some((tag) => normalizeSearch(tag.name) === requested))) : eligible;
  if (!query && !requestedTags.length) {
    const favorites = tagFiltered.filter((item) => "favorite" in item && item.favorite).map((item) => ({ item, excerpt: null, score: Number.MAX_SAFE_INTEGER }));
    const byKey = new Map(eligible.map((item) => [`${item.kind}:${item.id}:${item.spaceId ?? ""}`, item]));
    const seen = new Set<string>();
    const ordered = [...recent].sort((a, b) => b.openedAt - a.openedAt).flatMap((entry) => {
      const item = byKey.get(`${entry.kind}:${entry.id}:${entry.spaceId ?? ""}`) ?? (entry.spaceId === undefined ? eligible.find((candidate) => candidate.kind === entry.kind && candidate.id === entry.id) : undefined);
      const key = item ? `${item.kind}:${item.id}:${item.spaceId ?? ""}` : "";
      if (!item || seen.has(key)) return [];
      seen.add(key);
      return [{ item, excerpt: null, score: entry.openedAt }];
    });
    const uniqueFavorites = favorites.filter((match) => !ordered.some((recentMatch) => recentMatch.item.kind === match.item.kind && recentMatch.item.id === match.item.id));
    if (!ordered.length && !uniqueFavorites.length) ordered.push(...eligible.filter((item) => item.kind === "workspace" && item.source.lastOpenedAt > 0).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map((item) => ({ item, excerpt: null, score: item.updatedAt })));
    return [...uniqueFavorites, ...ordered].slice(0, limit);
  }
  return tagFiltered.flatMap((item): SearchMatch[] => {
    if (!query) return [{ item, excerpt: null, score: 500 }];
    let score = titleScore(item.title, query);
    if (item.kind === "document") score = Math.max(score, titleScore(item.filename, query) - 30);
    const excerpt = "content" in item ? contentExcerpt(item.content, query) : null;
    if (!score && !excerpt) return [];
    return [{ item, excerpt, score: score || 120 }];
  }).sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt || a.item.title.localeCompare(b.item.title)).slice(0, limit);
}
