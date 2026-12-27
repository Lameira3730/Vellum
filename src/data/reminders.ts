import { invoke } from "./persistenceInvoke.ts";
import { invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";
import { isPermissionGranted, onAction, registerActionTypes, requestPermission } from "@tauri-apps/plugin-notification";
import { currentPlatform } from "../platform";

export type Reminder = { id: string; itemKind: "task" | "event"; itemId: string; triggerAt: number; offsetSeconds: number | null; deliveryState: "pending" | "claimed" | "delivered" | "missed"; createdAt: number; updatedAt: number };
export type ReminderInput = { triggerAt: number; offsetSeconds: number | null };
export type DueReminder = { reminder: Reminder; title: string };

export const remindersRepository = {
  list: (itemKind: "task" | "event", itemId: string) => invoke<Reminder[]>("list_reminders", { itemKind, itemId }),
  replace: (itemKind: "task" | "event", itemId: string, reminders: ReminderInput[]) => invoke<Reminder[]>("replace_reminders", { itemKind, itemId, reminders }),
  due: (at = Math.floor(Date.now() / 1000)) => invoke<DueReminder[]>("due_reminders", { at, graceSeconds: 900 }),
  delivered: (id: string) => invoke<void>("mark_reminder_delivered", { id }),
  rescheduleTask: (id: string, anchorAt: number | null) => invoke<void>("reschedule_task_relative_reminders", { id, anchorAt }),
};

export const notificationPreferencesKey = "notifications.global";
export type NotificationPreferences = { version: 1; enabled: boolean; sound: boolean; taskDefaultSeconds: number | null; eventDefaultSeconds: number | null };
export const defaultNotificationPreferences: NotificationPreferences = { version: 1, enabled: true, sound: true, taskDefaultSeconds: 3600, eventDefaultSeconds: 900 };

export function readNotificationPreferences(raw: string | null): NotificationPreferences {
  if (!raw) return defaultNotificationPreferences;
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationPreferences>;
    return { version: 1, enabled: parsed.enabled !== false, sound: parsed.sound !== false, taskDefaultSeconds: validOffset(parsed.taskDefaultSeconds, 3600), eventDefaultSeconds: validOffset(parsed.eventDefaultSeconds, 900) };
  } catch { return defaultNotificationPreferences; }
}
function validOffset(value: unknown, fallback: number): number | null { return value === null ? null : typeof value === "number" && Number.isFinite(value) ? value : fallback; }

export type NotificationDeliveryResult = { status: "sent" } | { status: "permission-required" } | { status: "denied" } | { status: "unavailable"; reason?: string } | { status: "failed"; reason?: string };

const reminderActionType = "vellum-reminder";
let actionSetup: Promise<void> | null = null;
let nextNotificationId = 1;
const notificationActions = new Map<number, () => void>();

async function ensureNotificationActions(): Promise<void> {
  if (!actionSetup) actionSetup = (async () => {
    await registerActionTypes([{ id: reminderActionType, actions: [{ id: "open", title: "Open Vellum" }] }]);
    await onAction((event) => {
      if (event.actionId !== "open" && event.actionId !== "tap") return;
      const id = event.notification?.id;
      if (id === undefined) return;
      const open = notificationActions.get(id);
      if (open) { notificationActions.delete(id); open(); }
    });
  })();
  return actionSetup;
}

export async function showDesktopNotification(title: string, body: string, onClick?: () => void, sound = true, requestPermissionIfNeeded = true): Promise<NotificationDeliveryResult> {
  if (!isTauri()) return { status: "unavailable", reason: "Native notifications require the Vellum desktop application." };
  try {
    if (!await isPermissionGranted()) {
      if (!requestPermissionIfNeeded) return { status: "permission-required" };
      const permission = await requestPermission();
      if (permission !== "granted") return { status: "denied" };
    }
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }

  let id: number | undefined;
  try {
    if (onClick) {
      await ensureNotificationActions();
      id = nextNotificationId++;
      if (nextNotificationId > 2_000_000_000) nextNotificationId = 1;
      notificationActions.set(id, onClick);
    }
    // Invoke the plugin's native Rust command directly so delivery failures are observable here.
    const systemSound = sound ? (currentPlatform() === "windows" ? "Default" : "Ping") : undefined;
    await tauriInvoke<void>("plugin:notification|notify", { options: { title, body, ...(id === undefined ? {} : { id, actionTypeId: reminderActionType }), ...(systemSound ? { sound: systemSound } : {}) } });
    return { status: "sent" };
  } catch (error) {
    if (id !== undefined) notificationActions.delete(id);
    return { status: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
}
