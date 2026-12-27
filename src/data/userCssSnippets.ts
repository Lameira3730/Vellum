import { wrapInCascadeLayer } from "./cssCascade.ts";
import { invoke } from "./persistenceInvoke.ts";
import {
  generateParameterOverrideCss,
  isSafeCssScalar,
  isValidIdentifier,
  type ConfigurableManifest,
  type ParameterScalar,
  type ParameterValues,
} from "./snippetConfig.ts";
import { viewPreferencesRepository } from "./viewPreferences.ts";

export const USER_CSS_SNIPPETS_PREFERENCE_KEY = "appearance.css-snippets";
export const USER_CSS_SNIPPETS_STYLE_ID = "vellum-user-css-snippets";

export type UserCssSnippet = {
  id: string;
  fileName: string;
  kind?: "css" | "velsnippet";
  manifest?: ConfigurableManifest | null;
  previewImage?: number[] | null;
};
export type UserCssSnippetPreference = {
  id: string;
  enabled: boolean;
  order: number;
  values?: ParameterValues;
};
export type UserCssSnippetsPreferences = { version: 1; items: UserCssSnippetPreference[] };

export const DEFAULT_USER_CSS_SNIPPETS_PREFERENCES: UserCssSnippetsPreferences = { version: 1, items: [] };
let applicationRevision = 0;

export const userCssSnippetsRepository = {
  list: () => invoke<UserCssSnippet[]>("list_user_css_snippets"),
  import: (path: string) => invoke<UserCssSnippet>("import_user_css_snippet", { path }),
  read: (id: string) => invoke<string>("read_user_css_snippet", { id }),
  remove: (id: string) => invoke<void>("remove_user_css_snippet", { id }),
  export: (id: string, path: string, values?: ParameterValues) =>
    invoke<void>("export_user_css_snippet", { id, path, values: values ?? null }),
  openFolder: () => invoke<void>("open_user_css_snippets_folder"),
  loadPreferences: () => viewPreferencesRepository.get<UserCssSnippetsPreferences>(USER_CSS_SNIPPETS_PREFERENCE_KEY),
  savePreferences: (preferences: UserCssSnippetsPreferences) => viewPreferencesRepository.save(USER_CSS_SNIPPETS_PREFERENCE_KEY, preferences),
};

function sanitizeStoredValues(raw: unknown): ParameterValues | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const cleaned: ParameterValues = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 128) break;
    if (!isValidIdentifier(key)) continue;
    if (typeof value === "boolean") {
      cleaned[key] = value;
      count++;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      cleaned[key] = value;
      count++;
    } else if (typeof value === "string" && [...value].length <= 200 && isSafeCssScalar(value)) {
      cleaned[key] = value;
      count++;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function normalizeUserCssSnippetsPreferences(value: Partial<UserCssSnippetsPreferences> | null): UserCssSnippetsPreferences {
  const items = Array.isArray(value?.items) ? value.items : [];
  const unique = new Map<string, UserCssSnippetPreference>();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || !item.id || typeof item.enabled !== "boolean") continue;
    const order = typeof item.order === "number" && Number.isFinite(item.order) ? Math.max(0, Math.floor(item.order)) : unique.size;
    const values = sanitizeStoredValues(item.values);
    unique.set(item.id, values ? { id: item.id, enabled: item.enabled, order, values } : { id: item.id, enabled: item.enabled, order });
  }
  return {
    version: 1,
    items: [...unique.values()]
      .sort((left, right) => left.order - right.order)
      .map((item, order) => (item.values ? { ...item, order } : { id: item.id, enabled: item.enabled, order })),
  };
}

export function buildUserCssSnippetsStylesheet(
  snippets: UserCssSnippet[],
  preferences: UserCssSnippetsPreferences,
  contentsById: Map<string, string>,
): string {
  const enabled = preferences.items.filter((item) => item.enabled).sort((left, right) => left.order - right.order);
  const snippetsById = new Map(snippets.map((snippet) => [snippet.id, snippet]));
  const blocks: string[] = [];
  for (const preference of enabled) {
    const snippet = snippetsById.get(preference.id);
    if (!snippet) continue;
    const css = contentsById.get(snippet.id);
    if (css) blocks.push(css);
    if (snippet.manifest && snippet.manifest.parameters.length > 0) {
      const overrides = generateParameterOverrideCss(snippet.manifest, preference.values);
      if (overrides) blocks.push(overrides);
    }
  }
  return wrapInCascadeLayer("user-css-snippets", blocks.join("\n\n"));
}

export async function applyUserCssSnippets(
  snippets: UserCssSnippet[],
  preferences: UserCssSnippetsPreferences,
  readSnippet: (id: string) => Promise<string> = userCssSnippetsRepository.read,
): Promise<void> {
  const revision = ++applicationRevision;
  const enabled = preferences.items.filter((item) => item.enabled).sort((left, right) => left.order - right.order);
  const snippetsById = new Map(snippets.map((snippet) => [snippet.id, snippet]));
  const contentsById = new Map<string, string>();
  const activeContents = await Promise.all(enabled.map(async (preference) => {
    const snippet = snippetsById.get(preference.id);
    if (!snippet) return { id: preference.id, css: "", error: null as unknown };
    try {
      const css = await readSnippet(snippet.id);
      contentsById.set(snippet.id, css);
      return { id: snippet.id, css, error: null as unknown };
    } catch (error) {
      return { id: snippet.id, css: "", error };
    }
  }));
  if (revision !== applicationRevision) return;
  const style = document.getElementById(USER_CSS_SNIPPETS_STYLE_ID) ?? document.createElement("style");
  style.id = USER_CSS_SNIPPETS_STYLE_ID;
  style.dataset.vellumLayer = "user-css-snippets";
  const nextCss = buildUserCssSnippetsStylesheet(snippets, preferences, contentsById);
  style.textContent = nextCss;
  document.head.append(style);
  if (typeof import.meta !== "undefined" && import.meta.env?.DEV) {
    console.info("[css-snippets] applied", {
      enabledIds: enabled.map((item) => item.id),
      bytes: nextCss.length,
    });
  }
  const failure = activeContents.find((result) => result.error);
  if (failure?.error) throw failure.error;
}

export function disableAllUserCssSnippets(preferences: UserCssSnippetsPreferences): UserCssSnippetsPreferences {
  return { version: 1, items: preferences.items.map((item) => ({ ...item, enabled: false })) };
}

export type { ParameterScalar, ParameterValues };
