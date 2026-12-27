import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "./data/persistenceInvoke.ts";
import { defaultLibraryViewPreferences, tagsRepository, type Favorite, type LibraryViewPreferences, type ResourceTag, type Tag } from "./data/tags";

export function useLibraryMetadata() {
  const [tags, setTags] = useState<Tag[]>([]), [assignments, setAssignments] = useState<ResourceTag[]>([]), [favorites, setFavorites] = useState<Favorite[]>([]);
  const [view, setView] = useState<LibraryViewPreferences>(defaultLibraryViewPreferences);
  const refresh = useCallback(async () => { const [nextTags, nextAssignments, nextFavorites] = await Promise.all([tagsRepository.list(), tagsRepository.assignments(), tagsRepository.favorites()]); setTags(nextTags); setAssignments(nextAssignments); setFavorites(nextFavorites); }, []);
  useEffect(() => { let active = true; const load = async () => { try { const [nextTags, nextAssignments, nextFavorites, raw] = await Promise.all([tagsRepository.list(), tagsRepository.assignments(), tagsRepository.favorites(), invoke<string | null>("get_view_preferences", { key: "view.library.global" })]); if (!active) return; setTags(nextTags); setAssignments(nextAssignments); setFavorites(nextFavorites); if (raw) { const parsed = JSON.parse(raw) as Partial<LibraryViewPreferences>; if (parsed.version === 1) setView({ version: 1, showTags: parsed.showTags !== false, showFavorites: parsed.showFavorites !== false }); } } catch { /* Keep empty catalog and visible indicators when preferences are unavailable. */ } }; void load(); const changed = () => { void refresh().catch(() => undefined); }; window.addEventListener("vellum:tags-changed", changed); window.addEventListener("vellum:favorites-changed", changed); return () => { active = false; window.removeEventListener("vellum:tags-changed", changed); window.removeEventListener("vellum:favorites-changed", changed); }; }, [refresh]);
  const saveView = useCallback(async (next: LibraryViewPreferences) => { setView(next); await invoke<void>("save_view_preferences", { key: "view.library.global", value: JSON.stringify(next) }); }, []);
  const favoriteSet = useMemo(() => new Set(favorites.map((item) => `${item.resourceKind}:${item.resourceId}`)), [favorites]);
  const tagIds = useCallback((kind: "note" | "document", id: string) => assignments.filter((item) => item.resourceKind === kind && item.resourceId === id).map((item) => item.tagId), [assignments]);
  return { tags, assignments, favorites, favoriteSet, tagIds, view, saveView, refresh };
}
