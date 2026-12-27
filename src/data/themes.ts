import { convertFileSrc } from "@tauri-apps/api/core";
import { rewriteCssUrls, stripCssImportant, wrapInCascadeLayer } from "./cssCascade.ts";
import { invoke } from "./persistenceInvoke.ts";

export const DEFAULT_THEME_ID = "vellum-default";
const ACTIVE_STYLESHEET_ID = "community-theme-stylesheet";
let activationVersion = 0;

function getCatalogUrl(): URL | null {
  return typeof document !== "undefined" ? new URL("themes/catalog.json", document.baseURI) : null;
}

export type ThemeAppearanceDefaults = { material?: "solid" | "translucent"; opacity?: number; blurLevel?: number };
export type ThemeVisualLayout = {
  wallpaper?: { positionX?: number; positionY?: number; size?: string; repeat?: "repeat" | "repeat-x" | "repeat-y" | "no-repeat" | "space" | "round" };
  logo?: { size?: number; maxHeight?: number; objectFit?: "contain" | "cover" | "fill" | "none" | "scale-down"; padding?: number; offsetX?: number; offsetY?: number };
};
export type InstalledTheme = {
  id: string;
  name: string;
  version: string;
  description: string;
  previewUrl: string;
  logoUrl: string | null;
  backgroundImageUrl: string | null;
  logoAlt: string;
  appearanceDefaults: ThemeAppearanceDefaults;
  stylesheetUrl: string;
  installed: boolean;
  hasScheme: boolean;
  colorModes: Array<"light" | "dark" | "system">;
  layout: ThemeVisualLayout;
  previewRevision?: string | null;
  stylesheetRevision?: string | null;
  directory?: string;
};
type ThemeManifest = {
  formatVersion: 1;
  id: string;
  name: string;
  author: string;
  themeVersion: string;
  compatibleThemeApiVersion: string;
  description: string;
  stylesheet: string;
  preview?: string;
  backgroundImage?: string;
  colorModes?: Array<"light" | "dark" | "system">;
  assets: string[];
  branding?: { logo?: string; logoAlt?: string };
  appearanceDefaults?: ThemeAppearanceDefaults;
  layout?: ThemeVisualLayout;
};
export type UserThemeRecord = { manifest: ThemeManifest; directory: string; hasScheme: boolean; previewRevision?: string | null; stylesheetRevision?: string | null };
export type ThemePackagePreview = { manifest: ThemeManifest; hasScheme: boolean; previewImage?: number[] | null };

function safeRelativePath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some((part) => part === ".." || part === ".");
}

function safeWallpaperSize(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const size = value.trim();
  if (["cover", "contain", "auto"].includes(size)) return size;
  const length = "(?:auto|(?:\\d+(?:\\.\\d+)?)(?:px|%|vw|vh))";
  return new RegExp(`^${length}(?:\\s+${length})?$`).test(size) ? size : undefined;
}

function normalizeVisualLayout(value: ThemeVisualLayout | undefined): ThemeVisualLayout {
  const wallpaper = value?.wallpaper;
  const logo = value?.logo;
  const number = (candidate: unknown, min: number, max: number) => typeof candidate === "number" && Number.isFinite(candidate) ? Math.min(max, Math.max(min, candidate)) : undefined;
  const wallpaperLayout = wallpaper ? {
    positionX: number(wallpaper.positionX, 0, 100),
    positionY: number(wallpaper.positionY, 0, 100),
    size: safeWallpaperSize(wallpaper.size),
    repeat: ["repeat", "repeat-x", "repeat-y", "no-repeat", "space", "round"].includes(wallpaper.repeat ?? "") ? wallpaper.repeat : undefined,
  } : undefined;
  const logoLayout = logo ? {
    size: number(logo.size, 1, 512), maxHeight: number(logo.maxHeight, 1, 512),
    objectFit: ["contain", "cover", "fill", "none", "scale-down"].includes(logo.objectFit ?? "") ? logo.objectFit : undefined,
    padding: number(logo.padding, 0, 128), offsetX: number(logo.offsetX, -256, 256), offsetY: number(logo.offsetY, -256, 256),
  } : undefined;
  return { ...(wallpaperLayout ? { wallpaper: wallpaperLayout } : {}), ...(logoLayout ? { logo: logoLayout } : {}) };
}

function resolveThemeResource(catalogUrl: URL, manifestUrl: URL, path: string, themeId: string): URL {
  if (!safeRelativePath(path)) throw new Error("Theme contains an invalid resource path.");
  const resolved = new URL(path, manifestUrl);
  if (resolved.origin !== catalogUrl.origin || !resolved.pathname.includes(`/themes/${themeId}/`)) {
    throw new Error("Theme resource escapes its local package.");
  }
  return resolved;
}

async function loadJson<T>(url: URL): Promise<T> {
  const response = await fetch(url, { credentials: "omit", mode: "same-origin", cache: "no-cache" });
  if (!response.ok) throw new Error(`Could not load local theme resource (${response.status}).`);
  return response.json() as Promise<T>;
}

export function buildUserInstalledTheme(
  { manifest, directory, hasScheme, previewRevision, stylesheetRevision }: UserThemeRecord,
  toAssetUrl: (filePath: string) => string = convertFileSrc,
): InstalledTheme | null {
  if (
    manifest.formatVersion !== 1 ||
    manifest.compatibleThemeApiVersion !== "1" ||
    !/^[a-z0-9-]+$/.test(manifest.id) ||
    !Array.isArray(manifest.assets) ||
    !safeRelativePath(manifest.stylesheet)
  ) {
    return null;
  }
  const cleanDirectory = directory.replace(/\\/g, "/").replace(/\/$/, "");
  const resource = (path: string) => toAssetUrl(`${cleanDirectory}/${path}`);
  const logo = typeof manifest.branding?.logo === "string" && manifest.assets.includes(manifest.branding.logo)
    ? resource(manifest.branding.logo)
    : null;
  const backgroundImageUrl = manifest.backgroundImage && manifest.assets.includes(manifest.backgroundImage)
    ? resource(manifest.backgroundImage)
    : null;
  const previewUrl = manifest.preview && previewRevision
    ? `${resource(manifest.preview)}?rev=${encodeURIComponent(previewRevision)}`
    : logo ?? "";
  const stylesheetUrl = stylesheetRevision
    ? `${resource(manifest.stylesheet)}?rev=${encodeURIComponent(stylesheetRevision)}`
    : resource(manifest.stylesheet);
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.themeVersion,
    description: manifest.description,
    previewUrl,
    logoUrl: logo,
    backgroundImageUrl,
    logoAlt: manifest.branding?.logoAlt ?? manifest.name,
    appearanceDefaults: manifest.appearanceDefaults ?? {},
    stylesheetUrl,
    installed: true,
    hasScheme,
    colorModes: manifest.colorModes?.length ? manifest.colorModes : ["light", "dark", "system"],
    layout: normalizeVisualLayout(manifest.layout),
    previewRevision,
    stylesheetRevision,
    directory: cleanDirectory,
  };
}

export type ListThemesDeps = {
  loadBundledThemes?: () => Promise<InstalledTheme[]>;
  loadUserThemes?: () => Promise<UserThemeRecord[]>;
  toAssetUrl?: (filePath: string) => string;
};

async function loadBundledCatalogThemes(): Promise<InstalledTheme[]> {
  const catalogUrl = getCatalogUrl();
  if (!catalogUrl) return [];
  const catalog = await loadJson<{ version: number; themes: unknown[] }>(catalogUrl);
  if (catalog.version !== 1 || !Array.isArray(catalog.themes)) throw new Error("Theme catalog version is invalid.");
  const themes: InstalledTheme[] = [];
  for (const entry of catalog.themes) {
    if (!safeRelativePath(entry)) continue;
    const manifestUrl = new URL(entry, catalogUrl);
    try {
      const manifest = await loadJson<ThemeManifest>(manifestUrl);
      if (manifest.formatVersion !== 1 || manifest.compatibleThemeApiVersion !== "1" || !manifest.author || !manifest.themeVersion || !/^[a-z0-9-]+$/.test(manifest.id) || !manifestUrl.pathname.includes(`/themes/${manifest.id}/`)) continue;
      if (!Array.isArray(manifest.assets) || manifest.assets.some((asset) => !safeRelativePath(asset))) continue;
      const stylesheetUrl = resolveThemeResource(catalogUrl, manifestUrl, manifest.stylesheet, manifest.id);
      const previewUrl = manifest.preview ? resolveThemeResource(catalogUrl, manifestUrl, manifest.preview, manifest.id) : null;
      const logoUrl = manifest.branding?.logo ? resolveThemeResource(catalogUrl, manifestUrl, manifest.branding.logo, manifest.id).href : null;
      const backgroundImageUrl = manifest.backgroundImage ? resolveThemeResource(catalogUrl, manifestUrl, manifest.backgroundImage, manifest.id).href : null;
      if (manifest.backgroundImage && !manifest.assets.includes(manifest.backgroundImage)) continue;
      const assetsValid = await Promise.all(manifest.assets.map(async (asset) => {
        const url = resolveThemeResource(catalogUrl, manifestUrl, asset, manifest.id);
        const response = await fetch(url, { credentials: "omit", mode: "same-origin", cache: "no-cache" });
        if (!response.ok) return false;
        if (!url.pathname.endsWith(".svg")) return true;
        const svg = await response.text();
        return !/<script\b|<foreignObject\b|\b(?:https?:|file:|data:|javascript:)/i.test(svg.replace(/http:\/\/www\.w3\.org\/2000\/svg/gi, "")) && !/\bhref\s*=\s*["'](?!#)/i.test(svg);
      }));
      if (assetsValid.some((valid) => !valid)) continue;
      const cssResponse = await fetch(stylesheetUrl, { credentials: "omit", mode: "same-origin", cache: "no-cache" });
      if (!cssResponse.ok) continue;
      const css = await cssResponse.text();
      if (!isSafeThemeCss(css, manifest.assets)) continue;
      themes.push({ id: manifest.id, name: manifest.name, version: manifest.themeVersion, description: manifest.description, previewUrl: previewUrl?.href ?? logoUrl ?? "", logoUrl, backgroundImageUrl, logoAlt: manifest.branding?.logoAlt ?? manifest.name, appearanceDefaults: manifest.appearanceDefaults ?? {}, stylesheetUrl: stylesheetUrl.href, installed: false, hasScheme: false, colorModes: manifest.colorModes?.length ? manifest.colorModes : ["light", "dark", "system"], layout: normalizeVisualLayout(manifest.layout) });
    } catch (reason) {
      console.warn("[theme-catalog] bundled theme skipped", entry, reason);
    }
  }
  return themes;
}

export async function listInstalledThemes(deps: ListThemesDeps = {}): Promise<InstalledTheme[]> {
  const themes: InstalledTheme[] = [];
  try {
    const bundled = await (deps.loadBundledThemes ? deps.loadBundledThemes() : loadBundledCatalogThemes());
    themes.push(...bundled);
    console.info("[theme-catalog] bundled themes loaded", bundled.map((item) => item.id));
  } catch (reason) {
    console.warn("[theme-catalog] bundled catalog load failed", reason);
  }

  const hasTauriRuntime = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (!deps.loadUserThemes && typeof window !== "undefined" && !hasTauriRuntime) {
    console.info("[theme-discovery] skipping list_user_themes outside Tauri runtime");
    return themes;
  }

  try {
    console.info("[theme-discovery] invoking list_user_themes");
    const userThemes = await (deps.loadUserThemes
      ? deps.loadUserThemes()
      : invoke<UserThemeRecord[]>("list_user_themes"));
    console.info("[theme-discovery] list_user_themes returned", userThemes.map((item) => item.manifest?.id));
    for (const record of userThemes) {
      const installed = buildUserInstalledTheme(record, deps.toAssetUrl ?? convertFileSrc);
      if (!installed) {
        console.warn("[theme-discovery] skipping user theme with invalid manifest fields", record.manifest?.id);
        continue;
      }
      const previous = themes.findIndex((item) => item.id === installed.id);
      if (previous < 0) themes.push(installed);
      else themes[previous] = installed;
    }
  } catch (reason) {
    console.error("[theme-discovery] list_user_themes failed", reason);
    throw reason;
  }

  console.info("[theme-catalog] refreshed", { total: themes.length, ids: themes.map((item) => item.id) });
  return themes;
}

export function isDuplicateThemeError(reason: unknown): boolean {
  const text = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : String(reason);
  return /already installed/i.test(text);
}

export const themePackages = {
  inspect: (path: string) => invoke<ThemePackagePreview>("inspect_theme_package", { path }),
  install: (path: string, replace: boolean, importScheme: boolean) => invoke<ThemeManifest>("install_theme_package", { path, replace, importScheme }),
  remove: (id: string) => invoke<void>("remove_installed_theme", { id }),
  export: (id: string, path: string) => invoke<void>("export_installed_theme", { id, path }),
  exportTemplate: (path: string) => invoke<void>("export_theme_template", { path }),
  saveWallpaper: (path: string) => invoke<string>("save_custom_wallpaper", { path }),
};

export function isSafeThemeCss(css: string, allowedAssets: string[]): boolean {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (/@import\b|expression\s*\(|\b(?:https?:|file:|data:|javascript:)/i.test(withoutComments)) return false;
  const urls = [...withoutComments.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)].map((match) => match[2].trim());
  return urls.every((path) => safeRelativePath(path) && allowedAssets.includes(path));
}

export type ActivateThemeDeps = {
  readUserThemeCss?: (id: string) => Promise<string>;
  fetchBundledCss?: (url: string) => Promise<string>;
  toAssetUrl?: (filePath: string) => string;
};

async function loadThemeCss(theme: InstalledTheme, deps: ActivateThemeDeps): Promise<string> {
  const toAssetUrl = deps.toAssetUrl ?? convertFileSrc;
  if (theme.installed) {
    const hasTauriRuntime = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!deps.readUserThemeCss && !hasTauriRuntime) {
      return "";
    }
    const rawCss = deps.readUserThemeCss
      ? await deps.readUserThemeCss(theme.id)
      : await invoke<string>("read_installed_theme_css", { id: theme.id });
    const stripped = stripCssImportant(rawCss);
    if (!theme.directory) return stripped;
    return rewriteCssUrls(stripped, (assetPath) => toAssetUrl(`${theme.directory}/${assetPath}`));
  }
  const rawCss = deps.fetchBundledCss
    ? await deps.fetchBundledCss(theme.stylesheetUrl)
    : await fetch(theme.stylesheetUrl, { credentials: "omit", mode: "same-origin", cache: "no-cache" }).then(async (res) => {
        if (!res.ok) throw new Error(`Could not activate theme “${theme.name}”.`);
        return res.text();
      });
  const stripped = stripCssImportant(rawCss);
  return rewriteCssUrls(stripped, (assetPath) => new URL(assetPath, theme.stylesheetUrl).href);
}

export async function activateTheme(
  theme: InstalledTheme | null,
  backgroundOverrideUrl: string | null = null,
  deps: ActivateThemeDeps = {},
): Promise<void> {
  const activation = ++activationVersion;
  applyThemeLayout(theme?.layout);
  const previous = document.getElementById(ACTIVE_STYLESHEET_ID);
  if (!theme) {
    previous?.remove();
    delete document.documentElement.dataset.communityTheme;
    document.documentElement.style.removeProperty("--app-background-image");
    return;
  }
  const normalizedCss = await loadThemeCss(theme, deps);
  if (activation !== activationVersion) return;
  const next = document.createElement("style");
  next.id = ACTIVE_STYLESHEET_ID;
  if (next.dataset) next.dataset.vellumLayer = "community-theme";
  next.textContent = wrapInCascadeLayer("community-theme", normalizedCss);
  document.head.append(next);
  previous?.remove();
  const userSnippets = document.getElementById("vellum-user-css-snippets");
  if (userSnippets) document.head.append(userSnippets);
  document.documentElement.dataset.communityTheme = theme.id;
  const image = backgroundOverrideUrl ?? theme.backgroundImageUrl;
  if (image) document.documentElement.style.setProperty("--app-background-image", `url(${JSON.stringify(image)})`);
  else document.documentElement.style.removeProperty("--app-background-image");
}

function applyThemeLayout(layout: ThemeVisualLayout | undefined): void {
  const root = document.documentElement.style;
  const wallpaper = layout?.wallpaper;
  const logo = layout?.logo;
  const setWallpaperValue = (name: string, value: string | undefined) => value === undefined ? root.removeProperty(name) : root.setProperty(name, value);
  setWallpaperValue("--theme-wallpaper-position-x", wallpaper?.positionX === undefined ? undefined : `${wallpaper.positionX}%`);
  setWallpaperValue("--theme-wallpaper-position-y", wallpaper?.positionY === undefined ? undefined : `${wallpaper.positionY}%`);
  setWallpaperValue("--theme-wallpaper-size", safeWallpaperSize(wallpaper?.size));
  setWallpaperValue("--theme-wallpaper-repeat", wallpaper?.repeat);
  root.setProperty("--theme-logo-size", `${logo?.size ?? 32}px`);
  root.setProperty("--theme-logo-max-height", `${logo?.maxHeight ?? 52}px`);
  root.setProperty("--theme-logo-object-fit", logo?.objectFit ?? "contain");
  root.setProperty("--theme-logo-padding", `${logo?.padding ?? 0}px`);
  root.setProperty("--theme-logo-offset-x", `${logo?.offsetX ?? 0}px`);
  root.setProperty("--theme-logo-offset-y", `${logo?.offsetY ?? 0}px`);
}
