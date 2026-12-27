import { invoke } from "./persistenceInvoke.ts";
import type { Platform } from "../platform";
import { viewPreferencesRepository } from "./viewPreferences.ts";

export type AppearanceTheme = "light" | "dark" | "system";
export type BackgroundMode = "solid" | "translucent";

export type AppearancePreferences = {
  version: 1;
  activeThemeId: string;
  theme: AppearanceTheme;
  material: BackgroundMode;
  opacity: number;
  blurLevel: number;
  wallpaperSource: "theme" | "custom";
  customWallpaperPath: string | null;
  opacityOverride?: boolean;
  materialOverride?: boolean;
  blurOverride?: boolean;
  /** Previous versions persisted this implementation detail; read it for migration only. */
  nativeMaterial?: string;
};

export const APPEARANCE_PREFERENCE_KEY = "appearance.global";
export const DEFAULT_APPEARANCE: AppearancePreferences = {
  version: 1,
  activeThemeId: "vellum-default",
  theme: "light",
  material: "solid",
  opacity: 0.82,
  blurLevel: 1,
  wallpaperSource: "theme",
  customWallpaperPath: null,
};

/** Maximum CSS blur applied to theme wallpaper; independent of native material support. */
export function maximumWallpaperBlurLevel(_platform: Platform): number {
  return 20;
}

/** Maps continuous wallpaper blur to the separate native material presets supported by Tauri. */
export function nativeBackdropBlurLevel(wallpaperBlurLevel: number): number {
  if (!Number.isFinite(wallpaperBlurLevel) || wallpaperBlurLevel <= 0) return 0;
  if (wallpaperBlurLevel <= 6.6) return 1;
  if (wallpaperBlurLevel <= 13.3) return 7;
  return 14;
}

export function normalizeAppearance(value: Partial<AppearancePreferences> | null, platform: Platform): AppearancePreferences {
  const legacyBlur = value?.nativeMaterial === "window" ? 2 : value?.nativeMaterial === "hud" ? 3 : value?.nativeMaterial ? 1 : DEFAULT_APPEARANCE.blurLevel;
  const opacity = typeof value?.opacity === "number" && Number.isFinite(value.opacity) ? value.opacity : DEFAULT_APPEARANCE.opacity;
  const rawBlur = typeof value?.blurLevel === "number" && Number.isFinite(value.blurLevel) ? value.blurLevel : legacyBlur;
  return {
    version: 1,
    activeThemeId: typeof value?.activeThemeId === "string" && /^[a-z0-9-]+$/.test(value.activeThemeId) ? value.activeThemeId : "vellum-default",
    theme: value?.theme === "dark" || value?.theme === "system" ? value.theme : "light",
    material: value?.material === "translucent" && platform !== "other" ? "translucent" : "solid",
    opacity: Math.min(1, Math.max(0, opacity)),
    blurLevel: Math.min(maximumWallpaperBlurLevel(platform), Math.max(0, Math.round(rawBlur * 10) / 10)),
    // Legacy user wallpaper overrides are ignored; keep the persisted schema readable.
    wallpaperSource: "theme",
    customWallpaperPath: null,
    opacityOverride: value?.opacityOverride ?? value?.opacity !== undefined,
    materialOverride: value?.materialOverride ?? value?.material !== undefined,
    blurOverride: value?.blurOverride ?? value?.blurLevel !== undefined,
  };
}

export const appearanceRepository = {
  async load(platform: Platform): Promise<{ preferences: AppearancePreferences; exists: boolean }> {
    const stored = await viewPreferencesRepository.get<AppearancePreferences>(APPEARANCE_PREFERENCE_KEY);
    return { preferences: normalizeAppearance(stored, platform), exists: stored !== null };
  },
  save: (value: AppearancePreferences) => viewPreferencesRepository.save(APPEARANCE_PREFERENCE_KEY, value),
  applyNative: (value: AppearancePreferences) => invoke<string>("apply_window_appearance", {
    material: value.material,
    blurLevel: value.material === "translucent" ? nativeBackdropBlurLevel(value.blurLevel) : 0,
    theme: value.theme,
  }),
};
