import { useEffect, useSyncExternalStore } from "react";
import { viewPreferencesRepository } from "./viewPreferences.ts";

export type EditorMode = "live" | "source" | "reading";
export type EditorPreferences = {
  version: 1;
  fontFamily: string | null;
  fontSize: number | null;
  lineHeight: number | null;
  paragraphSpacing: number | null;
  contentWidth: number | "full" | null;
  defaultMode: EditorMode;
  showBacklinks: boolean;
  codeFontFamily: string | null;
  codeFontSize: number | null;
  showCodeLineNumbers: boolean;
  wrapCodeLines: boolean;
};

export const DEFAULT_EDITOR_PREFERENCES: EditorPreferences = {
  version: 1, fontFamily: null, fontSize: null, lineHeight: null,
  paragraphSpacing: null, contentWidth: null, defaultMode: "live", showBacklinks: true,
  codeFontFamily: null, codeFontSize: null, showCodeLineNumbers: false, wrapCodeLines: true,
};
const KEY = "editor.global";
const listeners = new Set<() => void>();
let current = DEFAULT_EDITOR_PREFERENCES;
let loading: Promise<void> | null = null;
let write = Promise.resolve();
let revision = 0;
const notify = () => listeners.forEach((listener) => listener());
const number = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : null;

export function normalizeEditorPreferences(value: Partial<EditorPreferences> | null): EditorPreferences {
  return {
    version: 1,
    fontFamily: typeof value?.fontFamily === "string" && value.fontFamily.trim() && value.fontFamily.length <= 100 && /^[\p{L}\p{N} ._-]+$/u.test(value.fontFamily) ? value.fontFamily.trim() : null,
    fontSize: number(value?.fontSize, 11, 32),
    lineHeight: number(value?.lineHeight, 1.2, 2.5),
    paragraphSpacing: number(value?.paragraphSpacing, 0, 32),
    contentWidth: value?.contentWidth === "full" ? "full" : number(value?.contentWidth, 360, 1400),
    defaultMode: value?.defaultMode === "source" || value?.defaultMode === "reading" ? value.defaultMode : "live",
    showBacklinks: typeof value?.showBacklinks === "boolean" ? value.showBacklinks : true,
    codeFontFamily: typeof value?.codeFontFamily === "string" && value.codeFontFamily.trim() && value.codeFontFamily.length <= 100 && /^[\p{L}\p{N} ._-]+$/u.test(value.codeFontFamily) ? value.codeFontFamily.trim() : null,
    codeFontSize: number(value?.codeFontSize, 10, 28),
    showCodeLineNumbers: typeof value?.showCodeLineNumbers === "boolean" ? value.showCodeLineNumbers : false,
    wrapCodeLines: typeof value?.wrapCodeLines === "boolean" ? value.wrapCodeLines : true,
  };
}

export function loadEditorPreferences(): Promise<void> {
  if (!loading) {
    const startedAt = revision;
    loading = viewPreferencesRepository.get<EditorPreferences>(KEY).then((stored) => {
      if (revision !== startedAt) return;
      current = normalizeEditorPreferences(stored);
      notify();
    }).catch((reason) => { loading = null; throw reason; });
  }
  return loading;
}

export function useEditorPreferences(): EditorPreferences {
  useEffect(() => { void loadEditorPreferences().catch(() => undefined); }, []);
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => current);
}

export function saveEditorPreferences(value: EditorPreferences): Promise<void> {
  revision += 1;
  current = normalizeEditorPreferences(value);
  notify();
  write = write.catch(() => undefined).then(() => viewPreferencesRepository.save(KEY, current));
  return write;
}
