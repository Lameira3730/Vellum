export type Platform = "macos" | "windows" | "other";

/** Browser-safe platform detection used only for presentation details. */
export function currentPlatform(): Platform {
  const value = navigator.platform ?? navigator.userAgent;
  if (/mac/i.test(value)) return "macos";
  if (/win/i.test(value)) return "windows";
  return "other";
}

export function shortcut(_modifier: "primary", key: string, platform = currentPlatform()): string {
  return platform === "macos" ? `⌘ ${key}` : `Ctrl + ${key}`;
}

export function materialLabel(platform: Platform): string {
  if (platform === "macos") return "Translucent (Vibrancy when available)";
  if (platform === "windows") return "Translucent (Mica/Acrylic when available)";
  return "Translucent";
}
