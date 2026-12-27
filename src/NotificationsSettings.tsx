import { useEffect, useState } from "react";
import { defaultNotificationPreferences, notificationPreferencesKey, readNotificationPreferences, showDesktopNotification, type NotificationPreferences } from "./data/reminders";
import { invoke } from "./data/persistenceInvoke.ts";
import { currentPlatform } from "./platform";
import { openUrl } from "@tauri-apps/plugin-opener";

export function NotificationsSettings() {
  const [settings, setSettings] = useState<NotificationPreferences>(defaultNotificationPreferences);
  const [message, setMessage] = useState("");
  useEffect(() => { let active = true; void invoke<string | null>("get_view_preferences", { key: notificationPreferencesKey }).then((raw) => { if (active) setSettings(readNotificationPreferences(raw)); }); return () => { active = false; }; }, []);
  const update = (patch: Partial<NotificationPreferences>) => {
    const next = { ...settings, ...patch }; setSettings(next); setMessage("");
    void invoke<void>("save_view_preferences", { key: notificationPreferencesKey, value: JSON.stringify(next) }).catch(() => setMessage("Could not save notification preferences."));
  };
  const test = async () => {
    if (!settings.enabled) { setMessage("Turn on desktop notifications to send a test."); return; }
    const result = await showDesktopNotification("Vellum test notification", "Notifications are ready while Vellum is running.", undefined, settings.sound);
    setMessage(result.status === "sent" ? "Test notification sent." : result.status === "permission-required" ? "Allow Vellum notifications in system notification settings, then try again." : result.status === "denied" ? "Notifications are blocked for Vellum. Allow them in system notification settings." : result.status === "unavailable" ? "Native notifications are unavailable. Restart Vellum and try again." : `Vellum could not deliver the notification${result.reason ? `: ${result.reason}` : "."}`);
  };
  const openSystemSettings = async () => {
    const url = currentPlatform() === "macos" ? "x-apple.systempreferences:com.apple.Notifications-Settings.extension" : "ms-settings:notifications";
    try { await openUrl(url); } catch { setMessage("Could not open system notification settings. Open Notifications in System Settings or Windows Settings."); }
  };
  const offsetOptions = [{ value: 0, label: "At time" }, { value: 600, label: "10 minutes before" }, { value: 900, label: "15 minutes before" }, { value: 3600, label: "1 hour before" }, { value: 86400, label: "1 day before" }];
  return <section className="setting-group notification-settings" data-vellum="notification-settings"><h2>Reminders &amp; notifications</h2><p>Vellum checks reminders locally while it is running. Notifications are not scheduled after Vellum quits; overdue reminders up to 15 minutes are delivered when you return.</p>
    <label className="notification-setting-row"><span>Desktop notifications</span><input type="checkbox" checked={settings.enabled} onChange={(event) => update({ enabled: event.target.checked })} /></label>
    <label className="notification-setting-row"><span>Use system notification sound</span><input type="checkbox" checked={settings.sound} onChange={(event) => update({ sound: event.target.checked })} /></label>
    <div className="notification-defaults"><label>Default task reminder<select value={settings.taskDefaultSeconds ?? "none"} onChange={(event) => update({ taskDefaultSeconds: event.target.value === "none" ? null : Number(event.target.value) })}><option value="none">None</option>{offsetOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label>Default event reminder<select value={settings.eventDefaultSeconds ?? "none"} onChange={(event) => update({ eventDefaultSeconds: event.target.value === "none" ? null : Number(event.target.value) })}><option value="none">None</option>{offsetOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></div>
    <button className="button quiet" type="button" onClick={() => void test()}>Send test notification</button>{message && <small role="status">{message}{message.includes("system notification settings") && <button className="text-action" type="button" onClick={() => void openSystemSettings()}>Open notification settings</button>}</small>}
    <small>On Windows, native notifications require an installed Vellum build. Clicking a reminder notification opens its task or event while the app is running; Windows may stop reporting clicks after the toast moves to Action Center.</small>
  </section>;
}
