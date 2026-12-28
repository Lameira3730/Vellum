import type { Platform } from "../platform.ts";

export type CloseAction = "hide" | "quit";

export function nativeCloseAction(platform: Platform): CloseAction {
  return platform === "macos" ? "hide" : "quit";
}

export function isMacWindowCloseShortcut(
  platform: Platform,
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return platform === "macos" && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "w";
}

export function isMacApplicationQuitShortcut(
  platform: Platform,
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return platform === "macos" && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "q";
}
