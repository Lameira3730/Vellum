import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { snapshotPreparation } from "./data/snapshotPreparation";
import { useCallback, useEffect, useRef, useState } from "react";
import { OverlayPortal } from "./OverlayPortal";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Archive, ArrowLeft, Bell, CalendarDays, ChartNoAxesColumnIncreasing, Check, ChevronDown, ChevronRight, EllipsisVertical, Folder, FolderOpen, HardDrive, House, Info, Keyboard, Layers, Library, Moon, MoreHorizontal, PanelLeft, Palette, Pencil, Plus, RefreshCw, Search, Settings, SlidersHorizontal, Sun, Target, Type, X, Play } from "lucide-react";
import { spacesRepository, type PersistentSpace } from "./data/spaces";
import { ActivityTracker } from "./data/activityTracker";
import { createStudySessionsRepository, studySessionsRepository, type ActivityTrackingPreferences } from "./data/studySessions";
import type { Note } from "./data/notes";
import { notesRepository, pendingNotes } from "./data/notes";
import { documentsRepository, type ManagedDocument } from "./data/documents";
import { classifyImportPaths } from "./data/importTypes";
import { beginResizeInteraction } from "./resizeInteraction";
import NoteEditor from "./NoteEditor";
import EditorSettings from "./EditorSettings";
import { currentPlatform, type Platform } from "./platform";
import { appearanceRepository, DEFAULT_APPEARANCE, maximumWallpaperBlurLevel, normalizeAppearance, type AppearancePreferences, type AppearanceTheme, type BackgroundMode } from "./data/appearance";
import { activateTheme, DEFAULT_THEME_ID, isDuplicateThemeError, listInstalledThemes, themePackages, type InstalledTheme, type ThemePackagePreview } from "./data/themes";
import NotesBrowser from "./NotesBrowser";
import DocumentsBrowser from "./DocumentsBrowser";
import GlobalLibrary from "./GlobalLibrary";
import WorkspacesBrowser from "./WorkspacesBrowser";
import TasksView from "./TasksView";
import CalendarView from "./CalendarView";
import DashboardView from "./DashboardView";
import StatisticsView from "./StatisticsView";
import LibraryRestoreDialog from "./LibraryRestoreDialog";
import UpdateModal from "./UpdateModal";
import AboutSettings from "./AboutSettings";
import { updateService } from "./data/updater";
import { invoke } from "./data/persistenceInvoke.ts";
import { closeDiagnostic } from "./data/closeDiagnostics.ts";
import { isMacApplicationQuitShortcut, isMacWindowCloseShortcut, nativeCloseAction, type CloseAction } from "./data/windowLifecycle.ts";
import PdfViewer from "./PdfViewer";
import InlineResourceRename from "./InlineResourceRename";
import Workspace from "./Workspace";
import GlobalSearch from "./GlobalSearch";
import CommandPalette from "./CommandPalette";
import ShortcutsSettings from "./ShortcutsSettings";
import { DEFAULT_SHORTCUT_PREFERENCES, commandShortcutLabel, effectiveShortcut, resolveShortcut, runRegisteredCommand, shortcutPreferencesRepository, SHORTCUT_COMMANDS, type ShortcutCommandId, type ShortcutPreferences } from "./data/shortcuts";
import { recordRecentSearchResource, type SearchItem } from "./data/globalSearch";
import { createEmptyWorkspaceStateJson, workspaceRepository } from "./data/workspace";
import { applyUserCssSnippets, DEFAULT_USER_CSS_SNIPPETS_PREFERENCES, normalizeUserCssSnippetsPreferences, userCssSnippetsRepository, type ParameterValues, type UserCssSnippet, type UserCssSnippetsPreferences } from "./data/userCssSnippets";
import { SnippetConfigModal } from "./SnippetConfigModal";
import "./App.css";
import SpaceExportDialog from "./SpaceExportDialog";
import SpaceImportDialog from "./SpaceImportDialog";
import { createSpaceFolder, dropSidebarItem, EMPTY_SPACE_FOLDER_STATE, normalizeSpaceFolderState, removeSpaceFolder, type SpaceFolder, type SpaceFolderState } from "./data/spaceFolders";
import { containsImageFilePath, INTERNAL_DRAG_TYPES, NativeExternalDragSession, shouldShowExternalDropFeedback, type InternalDragKind, type InternalSidebarDrag } from "./data/dragProtocol";
import LibraryBackupDialog from "./LibraryBackupDialog";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { remindersRepository, readNotificationPreferences, notificationPreferencesKey, showDesktopNotification } from "./data/reminders";
import { NotificationsSettings } from "./NotificationsSettings";
import StorageSettings from "./StorageSettings";
import ConfigurationSchemesSettings from "./ConfigurationSchemesSettings";
import { NoteTemplatePicker } from "./NoteTemplates";
import type { NoteTemplate } from "./data/noteTemplates";

type Theme = AppearanceTheme; type Material = BackgroundMode;
type GlobalView = "home" | "calendar" | "tasks" | "library" | "statistics" | "settings";
type SpaceSection = "overview" | "workspaces" | "notes" | "documents" | "tasks" | "calendar";
type View = { kind: "global"; id: GlobalView } | { kind: "space"; id: SpaceSection } | { kind: "workspace" } | { kind: "note" } | { kind: "document" };
type Space = PersistentSpace;
type NoteOpenRequest = { note: Note; editTitle: boolean };
const globals: { id: Exclude<GlobalView, "settings">; label: string; icon: typeof House }[] = [{ id: "home", label: "Home", icon: House }, { id: "calendar", label: "Calendar", icon: CalendarDays }, { id: "tasks", label: "Tasks", icon: Target }, { id: "library", label: "Library", icon: Library }, { id: "statistics", label: "Statistics", icon: ChartNoAxesColumnIncreasing }];
const sections: SpaceSection[] = ["overview", "workspaces", "notes", "documents", "tasks", "calendar"];

export default function App() {
  const [platform] = useState<Platform>(currentPlatform); const [theme, setTheme] = useState<Theme>("light"); const [material, setMaterial] = useState<Material>("solid");
  const [backgroundOpacity, setBackgroundOpacity] = useState(0.82); const [blurLevel, setBlurLevel] = useState(1);
  const [systemTheme, setSystemTheme] = useState<"light" | "dark">("light");
  const [activeThemeId, setActiveThemeId] = useState(DEFAULT_THEME_ID); const [installedThemes, setInstalledThemes] = useState<InstalledTheme[]>([]); const [themesReady, setThemesReady] = useState(false);
  const [packagePreview, setPackagePreview] = useState<{ path: string; details: ThemePackagePreview } | null>(null); const [importScheme, setImportScheme] = useState(false);
  const [packagePreviewUrl, setPackagePreviewUrl] = useState<string | null>(null);
  const [pendingThemeRemoval, setPendingThemeRemoval] = useState<string | null>(null);
  const [themeRemovalRunning, setThemeRemovalRunning] = useState(false);
  const [pendingThemeReplacement, setPendingThemeReplacement] = useState<{ path: string; details: ThemePackagePreview; activateAfterInstall: boolean; importScheme: boolean } | null>(null);
  const [themeReplacementRunning, setThemeReplacementRunning] = useState(false);
  const [packageImportLoading, setPackageImportLoading] = useState(false); const [activateAfterInstall, setActivateAfterInstall] = useState(false);
  const [userCssSnippets, setUserCssSnippets] = useState<UserCssSnippet[]>([]);
  const [userCssSnippetsPreferences, setUserCssSnippetsPreferences] = useState<UserCssSnippetsPreferences>(DEFAULT_USER_CSS_SNIPPETS_PREFERENCES);
  const [userCssSnippetsReady, setUserCssSnippetsReady] = useState(false);
  const [pendingSnippetRemoval, setPendingSnippetRemoval] = useState<string | null>(null);
  const [configuringSnippetId, setConfiguringSnippetId] = useState<string | null>(null);
  const [snippetPreviewValues, setSnippetPreviewValues] = useState<ParameterValues | null>(null);
  const cssSnippetPreferenceWrite = useRef<Promise<void>>(Promise.resolve());
  const activityTrackerRef = useRef<ActivityTracker | null>(null);
  const closeLifecycleRef = useRef<Promise<void> | null>(null);
  const allowNativeCloseRef = useRef(false);
  const pendingQuitRef = useRef(false);
  const requestCloseRef = useRef<(action: CloseAction) => Promise<void>>(async () => undefined);
  if (!activityTrackerRef.current) activityTrackerRef.current = new ActivityTracker(studySessionsRepository, undefined, { coordinator: snapshotPreparation, repositoryForPermit: createStudySessionsRepository });
  const activityTracker = activityTrackerRef.current;
  useEffect(() => snapshotPreparation.register(async () => {
    const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    const events = ["pointerdown", "click", "keydown", "beforeinput", "input", "drop", "paste"];
    for (const event of events) document.addEventListener(event, block, true);
    return () => { for (const event of events) document.removeEventListener(event, block, true); };
  }), []);
  useEffect(() => snapshotPreparation.register(async () => activityTracker.suspendSnapshotTimer()), [activityTracker]);
  useEffect(() => snapshotPreparation.register(async () => pendingNotes.freezeEdits()), []);
  useEffect(() => snapshotPreparation.register(async (permit) => {
    if ((await getAllWebviewWindows()).length !== 1) throw new Error("Snapshot preparation requires exactly one application window.");
    await pendingNotes.flush(permit);
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent("vellum:flush-space-export", { detail: { allSpaces: true, permit, waitUntil: (promise: Promise<unknown>) => pending.push(promise) } }));
    const results = await Promise.allSettled(pending);
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure) throw failure.reason;
    await activityTracker.checkpointForSnapshot(createStudySessionsRepository(permit));
  }), [activityTracker]);
  const [activityTrackingEnabled, setActivityTrackingEnabled] = useState(false);
  const [activityTrackingMessage, setActivityTrackingMessage] = useState<string | null>(null);
  const [idleDetectionEnabled, setIdleDetectionEnabled] = useState(true);
  const [idleThresholdMinutes, setIdleThresholdMinutes] = useState<ActivityTrackingPreferences["idleThresholdMinutes"]>(5);
  const [opacityOverride, setOpacityOverride] = useState(false); const [materialOverride, setMaterialOverride] = useState(false); const [blurOverride, setBlurOverride] = useState(false);
  const [reducedTransparency, setReducedTransparency] = useState(false);
  const [appearanceReady, setAppearanceReady] = useState(false); const [appearanceMessage, setAppearanceMessage] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem("vellum.sidebar.open") !== "false"); const [sidebarWidth, setSidebarWidth] = useState(() => Number(localStorage.getItem("vellum.sidebar.width")) || 220);
  const sidebarPreferenceReady = useRef(false); const sidebarPreferenceStored = useRef(false);
  const sidebarResizeCleanup = useRef<(() => void) | null>(null);
  const appShellRef = useRef<HTMLDivElement | null>(null);
  const sidebarResizerRef = useRef<HTMLDivElement | null>(null);
  const sidebarResizeFrame = useRef<number | null>(null);
  const sidebarPendingWidth = useRef(sidebarWidth);
  useEffect(() => () => sidebarResizeCleanup.current?.(), []);
  const [spaces, setSpaces] = useState<Space[]>([]); const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null);
  const [spaceFolderError, setSpaceFolderError] = useState<string | null>(null); const [createSpaceError, setCreateSpaceError] = useState<string | null>(null);
  const [spaceFolderState, setSpaceFolderState] = useState<SpaceFolderState>(EMPTY_SPACE_FOLDER_STATE); const spaceFolderStateRef = useRef(spaceFolderState); const [folderStateReady, setFolderStateReady] = useState(false); const [folderTarget, setFolderTarget] = useState<string | null>(null); const [importFolderTarget, setImportFolderTarget] = useState<string | null>(null);
  const [folderEditingId, setFolderEditingId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: "global", id: "home" }); const [settingsOpen, setSettingsOpen] = useState(false); const [settingsTaskBusy, setSettingsTaskBusy] = useState(false); const [createOpen, setCreateOpen] = useState(false); const [name, setName] = useState(""); const [palette, setPalette] = useState(false); const [commandPalette, setCommandPalette] = useState(false); const [shortcutPreferences, setShortcutPreferences] = useState<ShortcutPreferences>(DEFAULT_SHORTCUT_PREFERENCES); const [noteToOpen, setNoteToOpen] = useState<NoteOpenRequest | null>(null); const [documentToOpen, setDocumentToOpen] = useState<ManagedDocument | null>(null); const [pdfReferencePage, setPdfReferencePage] = useState<number | null>(null);
  const [templateRequest, setTemplateRequest] = useState<{ mode: "create"; spaceId: string } | { mode: "insert"; spaceId: string; noteId: string; paneId?: string; title: string; from: number; to: number } | null>(null);
  const [backupDialogOpen, setBackupDialogOpen] = useState(false);
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [importArchive, setImportArchive] = useState<string | null>(null);
  const [exportSpace, setExportSpace] = useState<Space | null>(null);
  const [spaceToDelete, setSpaceToDelete] = useState<Space | null>(null);
  const [deletingSpace, setDeletingSpace] = useState(false);
  const [deleteSpaceError, setDeleteSpaceError] = useState<string | null>(null);
  const deleteSpaceGuard = useRef(false);
  const [spaceSection, setSpaceSection] = useState<SpaceSection>("overview");
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [taskCreateRequest, setTaskCreateRequest] = useState(0);
  const [eventCreateRequest, setEventCreateRequest] = useState(0);
  const [searchTaskId, setSearchTaskId] = useState<string | null>(null);
  const [searchEventId, setSearchEventId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const raw = await invoke<string | null>("get_view_preferences", { key: notificationPreferencesKey });
          const preferences = readNotificationPreferences(raw);
          if (!active || !preferences.enabled) return;
        const due = await remindersRepository.due();
        for (const entry of due) {
          if (!active) return;
          const delivery = await showDesktopNotification("Vellum reminder", entry.title, () => {
            if (entry.reminder.itemKind === "task") { setSearchTaskId(entry.reminder.itemId); setView({ kind: "global", id: "tasks" }); }
            else { setSearchEventId(entry.reminder.itemId); setView({ kind: "global", id: "calendar" }); }
          }, preferences.sound, false);
          if (delivery.status === "sent") await remindersRepository.delivered(entry.reminder.id);
        }
      } catch { /* Notification delivery retries while the app remains open. */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 30_000);
    document.addEventListener("visibilitychange", poll);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", poll); };
  }, []);
  useEffect(() => {
    const bytes = packagePreview?.details.previewImage;
    if (!bytes?.length) { setPackagePreviewUrl(null); return; }
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    setPackagePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [packagePreview]);
  const active = spaces.find((space) => space.id === activeSpaceId) ?? null;
  const selectedTheme = installedThemes.find((item) => item.id === activeThemeId) ?? null;
  const effectiveTheme = theme === "system" ? systemTheme : theme;
  useEffect(() => {
    let active = true;
    void appearanceRepository.load(platform).then(({ preferences: stored, exists }) => {
      if (!active) return;
      const migrated = exists ? stored : normalizeAppearance({
        theme: localStorage.getItem("vellum.theme") === "dark" ? "dark" : "light",
        material: localStorage.getItem("vellum.material") === "translucent" ? "translucent" : "solid",
      }, platform);
      setTheme(migrated.theme); setMaterial(migrated.material); setBackgroundOpacity(migrated.opacity); setBlurLevel(migrated.blurLevel);
      setActiveThemeId(migrated.activeThemeId); setOpacityOverride(migrated.opacityOverride ?? false); setMaterialOverride(migrated.materialOverride ?? false); setBlurOverride(migrated.blurOverride ?? false);
      setAppearanceReady(true);
      if (!exists) void appearanceRepository.save(migrated).then(() => { localStorage.removeItem("vellum.theme"); localStorage.removeItem("vellum.material"); }).catch((reason) => setAppearanceMessage("Could not save appearance: " + message(reason)));
    }).catch((reason) => { if (active) { setAppearanceMessage("Could not load appearance: " + message(reason)); setAppearanceReady(true); } });
    return () => { active = false; };
  }, [platform]);
  useEffect(() => {
    let active = true;
    void listInstalledThemes().then((items) => {
      if (!active) return;
      setInstalledThemes(items);
    }).catch((reason) => {
      console.error("[theme-catalog] initial theme load failed", reason);
      if (active) setAppearanceMessage("Could not load local themes: " + message(reason));
    }).finally(() => { if (active) setThemesReady(true); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    void updateService.initialize();
    return () => { void updateService.dispose(); };
  }, []);
  useEffect(() => {
    let active = true;
    void Promise.all([userCssSnippetsRepository.list(), userCssSnippetsRepository.loadPreferences()]).then(([snippets, stored]) => {
      if (!active) return;
      const preferences = includeDiscoveredSnippets(snippets, normalizeUserCssSnippetsPreferences(stored));
      setUserCssSnippets(snippets);
      setUserCssSnippetsPreferences(preferences);
      setUserCssSnippetsReady(true);
    }).catch((reason) => {
      if (active) { setAppearanceMessage("Could not load CSS snippets: " + message(reason)); setUserCssSnippetsReady(true); }
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!userCssSnippetsReady) return;
    const effectivePreferences = configuringSnippetId && snippetPreviewValues
      ? {
          ...userCssSnippetsPreferences,
          items: userCssSnippetsPreferences.items.map((item) =>
            item.id === configuringSnippetId ? { ...item, values: snippetPreviewValues } : item,
          ),
        }
      : userCssSnippetsPreferences;
    void applyUserCssSnippets(userCssSnippets, effectivePreferences).catch((reason) => setAppearanceMessage("Could not apply CSS snippets: " + message(reason)));
  }, [userCssSnippetsReady, userCssSnippets, userCssSnippetsPreferences, configuringSnippetId, snippetPreviewValues]);
  useEffect(() => {
    if (!themesReady) return;
    const supportedModes = installedThemes.find((item) => item.id === activeThemeId)?.colorModes ?? ["light", "dark", "system"];
    if (!supportedModes.includes(theme)) setTheme(supportedModes.includes("system") ? "system" : supportedModes.includes("light") ? "light" : supportedModes[0] ?? "light");
  }, [themesReady, activeThemeId, installedThemes, theme]);
  useEffect(() => {
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemTheme(preference.matches ? "dark" : "light");
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-transparency: reduce)");
    const update = () => setReducedTransparency(preference.matches);
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.dataset.material = reducedTransparency ? "solid" : material;
    document.documentElement.style.setProperty("--background-opacity", String(backgroundOpacity));
    document.documentElement.style.setProperty("--app-background-image-blur", `${blurLevel}px`);
  }, [effectiveTheme, material, backgroundOpacity, blurLevel, reducedTransparency]);
  useEffect(() => {
    if (!themesReady) return;
    const selected = installedThemes.find((item) => item.id === activeThemeId) ?? null;
    if (activeThemeId !== DEFAULT_THEME_ID && !selected) {
      void activateTheme(null).then(() => { setActiveThemeId(DEFAULT_THEME_ID); setAppearanceMessage("The saved theme is missing or invalid. Restored Vellum appearance."); });
      return;
    }
    let active = true;
    void activateTheme(selected).catch((reason) => {
      if (active) { setActiveThemeId(DEFAULT_THEME_ID); setAppearanceMessage(message(reason) + " Restored Vellum appearance."); }
    });
    return () => { active = false; };
  }, [themesReady, installedThemes, activeThemeId]);
  useEffect(() => {
    if (!appearanceReady || !themesReady) return;
    const value: AppearancePreferences = { version: 1, activeThemeId, theme, material, opacity: backgroundOpacity, blurLevel, wallpaperSource: "theme", customWallpaperPath: null, opacityOverride, materialOverride, blurOverride };
    const effectiveValue = { ...value, theme: effectiveTheme, material: reducedTransparency ? "solid" as const : value.material };
    let cancelled = false;
    void appearanceRepository.applyNative(effectiveValue).then(() => {
      if (!cancelled) setAppearanceMessage(null);
    }).catch((reason) => {
      if (!cancelled) {
        setAppearanceMessage("Native translucency is unavailable: " + message(reason));
        if (material === "translucent" && !reducedTransparency) setMaterial("solid");
      }
    });
    void appearanceRepository.save(value).catch((reason) => { if (!cancelled) setAppearanceMessage("Could not save appearance: " + message(reason)); });
    return () => { cancelled = true; };
  }, [appearanceReady, themesReady, activeThemeId, theme, effectiveTheme, material, backgroundOpacity, blurLevel, opacityOverride, materialOverride, blurOverride, reducedTransparency]);
  useEffect(() => { localStorage.setItem("vellum.sidebar.open", String(sidebarOpen)); localStorage.setItem("vellum.sidebar.width", String(sidebarWidth)); }, [sidebarOpen, sidebarWidth]);
  useEffect(() => {
    let active = true;
    void invoke<string | null>("get_view_preferences", { key: "sidebar.global" }).then((raw) => {
      if (!active) return;
      if (raw) {
        const value = JSON.parse(raw) as { open?: unknown; width?: unknown };
        sidebarPreferenceStored.current = true;
        if (typeof value.open === "boolean") setSidebarOpen(value.open);
        if (typeof value.width === "number" && Number.isFinite(value.width)) setSidebarWidth(Math.max(176, Math.min(320, value.width)));
      }
      sidebarPreferenceReady.current = true;
    }).catch((reason) => { if (active) setAppearanceMessage("Could not load sidebar preferences: " + message(reason)); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!sidebarPreferenceReady.current || !sidebarPreferenceStored.current) return;
    void invoke("save_view_preferences", { key: "sidebar.global", value: JSON.stringify({ open: sidebarOpen, width: sidebarWidth }) })
      .catch((reason) => setAppearanceMessage("Could not save sidebar preferences: " + message(reason)));
  }, [sidebarOpen, sidebarWidth]);
  useEffect(() => { Promise.all([spacesRepository.list(), spacesRepository.getActiveId()]).then(([items, id]) => { setSpaces(items); setActiveSpaceId(items.some((item) => item.id === id) ? id : items[0]?.id ?? null); }).catch((reason) => setError(message(reason))).finally(() => setLoading(false)); }, []);
  useEffect(() => { let active = true; void invoke<string | null>("get_view_preferences", { key: "sidebar.space-folders" }).then((raw) => { if (!active) return; const stored = raw ? JSON.parse(raw) as SpaceFolderState : EMPTY_SPACE_FOLDER_STATE; const next = normalizeSpaceFolderState(stored, spaces.map((space) => space.id)); spaceFolderStateRef.current = next; setSpaceFolderState(next); setFolderStateReady(true); }).catch((reason) => { if (active) { setSpaceFolderError("Could not load Space folders: " + message(reason)); setFolderStateReady(true); } }); return () => { active = false; }; }, [spaces]);
  useEffect(() => {
    let active = true;
    void activityTracker.start().then((enabled) => {
      if (!active) return;
      const idle = activityTracker.getIdlePreferences();
      setActivityTrackingEnabled(enabled);
      setIdleDetectionEnabled(idle.enabled);
      setIdleThresholdMinutes(idle.thresholdMinutes);
    }).catch((reason) => { if (active) setActivityTrackingMessage("Could not start local activity tracking: " + message(reason)); });
    const tracker = activityTracker;
    const currentWindow = getCurrentWindow();
    const updateFocus = (focused: boolean) => { void tracker.setFocused(focused && !document.hidden); };
    const handleBlur = () => updateFocus(false);
    const handleVisibility = () => updateFocus(!document.hidden && document.hasFocus());
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleVisibility);
    document.addEventListener("visibilitychange", handleVisibility);
    let unlistenFocus: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;
    let unlistenQuit: (() => void) | null = null;
    let focusEventVersion = 0;
    const requestClose = (action: CloseAction): Promise<void> => {
      if (action === "quit") pendingQuitRef.current = true;
      if (closeLifecycleRef.current) {
        closeDiagnostic("shutdown guard already held", { action, quitRequested: pendingQuitRef.current });
        return closeLifecycleRef.current;
      }
      closeDiagnostic("shutdown guard acquired", { action });
      let completed = false;
      const lifecycle = (async () => {
        try {
          closeDiagnostic("snapshot preparation requested", { action });
          await snapshotPreparation.prepare(async () => {
            const pending: Promise<unknown>[] = [];
            closeDiagnostic("persistence participants flushing notes, workspace, PDF, and editor state");
            window.dispatchEvent(new CustomEvent("vellum:flush-space-export", {
              detail: { allSpaces: true, waitUntil: (promise: Promise<unknown>) => pending.push(promise) },
            }));
            const results = await Promise.allSettled(pending);
            const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
            if (failure) throw failure.reason;
            closeDiagnostic("workspace persistence and PDF/editor state capture completed");
          });
          closeDiagnostic("snapshot preparation completed");
          if (platform === "macos" && !pendingQuitRef.current) {
            await tracker.setFocused(false);
            closeDiagnostic("macOS close pauses study tracking and hides the main window");
            await currentWindow.hide();
            closeDiagnostic("macOS main window hidden; application remains running");
            if (!pendingQuitRef.current) { completed = true; return; }
          }
          closeDiagnostic("ActivityTracker shutdown started");
          await tracker.shutdown();
          closeDiagnostic("ActivityTracker shutdown completed");
          if (platform === "macos") {
            closeDiagnostic("requesting coordinated application quit");
            await invoke<void>("confirm_application_quit");
            closeDiagnostic("coordinated application quit accepted");
          } else {
            allowNativeCloseRef.current = true;
            closeDiagnostic("programmatic window.close called");
            await currentWindow.close();
            closeDiagnostic("programmatic window.close resolved");
          }
          completed = true;
        } catch (reason) {
          allowNativeCloseRef.current = false;
          pendingQuitRef.current = false;
          closeDiagnostic("shutdown failed", message(reason));
          setError("Could not safely close Vellum: " + message(reason));
          if (platform === "macos") await tracker.setFocused(!document.hidden && document.hasFocus()).catch(() => undefined);
        } finally {
          if (!completed) pendingQuitRef.current = false;
          closeLifecycleRef.current = null;
          closeDiagnostic("shutdown guard released", { completed });
        }
      })();
      closeLifecycleRef.current = lifecycle;
      return lifecycle;
    };
    requestCloseRef.current = requestClose;
    void currentWindow.onFocusChanged(async ({ payload: focused }) => {
      const version = ++focusEventVersion;
      const minimized = focused ? await currentWindow.isMinimized().catch(() => false) : false;
      if (version === focusEventVersion) updateFocus(focused && !minimized);
    }).then((unlisten) => { if (active) unlistenFocus = unlisten; else unlisten(); }).catch(() => undefined);
    void currentWindow.onCloseRequested(async (event) => {
      closeDiagnostic("native CloseRequested event received", { allowNativeClose: allowNativeCloseRef.current, shutdownInProgress: !!closeLifecycleRef.current });
      if (allowNativeCloseRef.current) { closeDiagnostic("subsequent CloseRequested permitted"); return; }
      event.preventDefault();
      closeDiagnostic("preventDefault called");
      await requestClose(nativeCloseAction(platform));
    }).then((unlisten) => { if (active) unlistenClose = unlisten; else unlisten(); }).catch(() => undefined);
    void listen("vellum://quit-requested", () => { void requestClose("quit"); }).then((unlisten) => { if (active) unlistenQuit = unlisten; else unlisten(); }).catch((reason) => setError("Could not listen for application quit: " + message(reason)));
    const handleInteraction = () => tracker.recordInteraction();
    const activityEvents: Array<keyof WindowEventMap> = ["keydown", "pointerdown", "pointermove", "pointerup", "wheel", "touchstart"];
    for (const eventName of activityEvents) window.addEventListener(eventName, handleInteraction, { capture: true, passive: true });
    return () => {
      active = false;
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleVisibility);
      document.removeEventListener("visibilitychange", handleVisibility);
      for (const eventName of activityEvents) window.removeEventListener(eventName, handleInteraction, { capture: true });
      unlistenFocus?.();
      unlistenClose?.();
      unlistenQuit?.();
      if (requestCloseRef.current === requestClose) requestCloseRef.current = async () => undefined;
    };
  }, [activityTracker]);
  useEffect(() => {
    const eligible = view.kind === "workspace" || view.kind === "note" || view.kind === "document";
    void activityTracker.setContext(activeSpaceId, eligible).catch((reason) => setActivityTrackingMessage("Could not update the local study session: " + message(reason)));
  }, [activityTracker, activeSpaceId, view]);
  useEffect(() => {
    const openSettings = () => setSettingsOpen(true);
    const openBackup = () => setBackupDialogOpen(true);
    const openRestore = () => setRestoreDialogOpen(true);
    window.addEventListener("vellum:open-activity-settings", openSettings);
    window.addEventListener("vellum:open-backup-dialog", openBackup);
    window.addEventListener("vellum:open-restore-dialog", openRestore);
    return () => {
      window.removeEventListener("vellum:open-activity-settings", openSettings);
      window.removeEventListener("vellum:open-backup-dialog", openBackup);
      window.removeEventListener("vellum:open-restore-dialog", openRestore);
    };
  }, []);
  const toggleActivityTracking = async (enabled: boolean) => {
    setActivityTrackingMessage(null);
    try { await activityTracker.setEnabled(enabled); setActivityTrackingEnabled(enabled); }
    catch (reason) { setActivityTrackingMessage("Could not save activity tracking preference: " + message(reason)); }
  };
  const updateIdlePreferences = async (enabled: boolean, thresholdMinutes: ActivityTrackingPreferences["idleThresholdMinutes"]) => {
    setActivityTrackingMessage(null);
    try { await activityTracker.setIdlePreferences(enabled, thresholdMinutes); setIdleDetectionEnabled(enabled); setIdleThresholdMinutes(thresholdMinutes); }
    catch (reason) { setActivityTrackingMessage("Could not save idle detection settings: " + message(reason)); }
  };
  useEffect(() => { void shortcutPreferencesRepository.load().then(setShortcutPreferences).catch((reason) => setError("Could not load keyboard shortcuts: " + message(reason))); }, []);
  const saveShortcuts = (value: ShortcutPreferences) => { setShortcutPreferences(value); void shortcutPreferencesRepository.save(value).catch((reason) => setError("Could not save keyboard shortcuts: " + message(reason))); };
  const saveFolderState = async (value: SpaceFolderState) => { const normalized = normalizeSpaceFolderState(value, value.spaces.map((item) => item.id)); try { await invoke("save_view_preferences", { key: "sidebar.space-folders", value: JSON.stringify(normalized) }); } catch (reason) { setSpaceFolderError("Could not save Space folder organization: " + message(reason)); throw reason; } spaceFolderStateRef.current = normalized; setSpaceFolderState(normalized); setSpaceFolderError(null); };
  const revealSpaceFolder = (id: string) => { const current = spaceFolderStateRef.current; const placement = current.spaces.find((item) => item.id === id); if (!placement?.folderId) return; const folder = current.folders.find((item) => item.id === placement.folderId); if (folder && !folder.expanded) void saveFolderState({ ...current, folders: current.folders.map((item) => item.id === folder.id ? { ...item, expanded: true } : item) }).catch(() => undefined); };
  const selectSpace = async (id: string) => { try { revealSpaceFolder(id); await spacesRepository.setActiveId(id); setActiveSpaceId(id); setSpaceSection("overview"); const target = spaces.find((space) => space.id === id); const last = target ? await workspaceRepository.getLastOpenedWorkspace(target.id) : null; if (target && last) { try { const workspace = await workspaceRepository.getWorkspace(last.id); if (workspace?.spaceId === target.id) { await openWorkspaceById(target, workspace.id, "workspaces"); return; } } catch { /* Missing or archived workspace falls back to Space Overview. */ } } setActiveWorkspaceId(null); setView({ kind: "space", id: "overview" }); recordRecentSearchResource("space", id, id); } catch (reason) { setError(message(reason)); } };
  const openStorageSpace = async (id: string) => { try { await spacesRepository.setActiveId(id); setActiveSpaceId(id); setActiveWorkspaceId(null); setSpaceSection("documents"); setView({ kind: "space", id: "documents" }); } catch (reason) { setError(message(reason)); } };
  const create = async (event: React.FormEvent) => { event.preventDefault(); setCreateSpaceError(null); try { const space = await spacesRepository.create(name); setSpaces((items) => [space, ...items]); const current = spaceFolderStateRef.current; const order = folderTarget ? current.spaces.filter((item) => item.folderId === folderTarget).length : Math.max(-1, ...current.folders.map((item) => item.order), ...current.spaces.filter((item) => item.folderId === null).map((item) => item.order)) + 1; const next = { ...current, spaces: [...current.spaces, { id: space.id, folderId: folderTarget, order }] }; await saveFolderState(next); setActiveSpaceId(space.id); setActiveWorkspaceId(null); setName(""); setCreateOpen(false); setFolderTarget(null); setView({ kind: "space", id: "overview" }); recordRecentSearchResource("space", space.id, space.id); } catch (reason) { setCreateSpaceError(message(reason)); } };
  const deleteSpace = async () => {
    if (!spaceToDelete || deleteSpaceGuard.current) return;
    deleteSpaceGuard.current = true; setDeletingSpace(true); setDeleteSpaceError(null);
    const deletingActive = activeSpaceId === spaceToDelete.id;
    const eligible = view.kind === "workspace" || view.kind === "note" || view.kind === "document";
    try {
      if (deletingActive) await activityTracker.setContext(null, false);
      await spacesRepository.remove(spaceToDelete.id);
      window.dispatchEvent(new Event("vellum:notes-reload"));
      await saveFolderState({ ...spaceFolderStateRef.current, spaces: spaceFolderStateRef.current.spaces.filter((item) => item.id !== spaceToDelete.id) });
      setSpaces((items) => items.filter((item) => item.id !== spaceToDelete.id));
      if (deletingActive) { setActiveSpaceId(null); setActiveWorkspaceId(null); setNoteToOpen(null); setDocumentToOpen(null); setView({ kind: "global", id: "home" }); }
      setSpaceToDelete(null);
    } catch (reason) {
      setDeleteSpaceError(message(reason));
      if (deletingActive) void activityTracker.setContext(activeSpaceId, eligible).catch((error) => setActivityTrackingMessage("Could not restore the local study session: " + message(error)));
    } finally { deleteSpaceGuard.current = false; setDeletingSpace(false); }
  };
  const addFolder = async () => (await createSpaceFolder(spaceFolderStateRef.current, saveFolderState)).folderId;
  const renameFolder = async (id: string, value: string) => { const name = value.trim(); const folder = spaceFolderStateRef.current.folders.find((item) => item.id === id); if (!folder || !name || folder.name === name) return; await saveFolderState({ ...spaceFolderStateRef.current, folders: spaceFolderStateRef.current.folders.map((item) => item.id === id ? { ...item, name } : item) }); };
  const createFolderAndEdit = async () => { try { setFolderEditingId(await addFolder()); } catch { /* saveFolderState reports the actionable error */ } };
  const beginFolderRename = (id: string) => setFolderEditingId(id);
  const deleteFolder = async (id: string) => { try { await saveFolderState(removeSpaceFolder(spaceFolderStateRef.current, id)); } catch { /* saveFolderState reports the failure beside the folder controls */ } };
  const openWorkspace = async (space: Space, section: SpaceSection) => {
    try {
      let workspace = await workspaceRepository.getLastOpenedWorkspace(space.id);
      if (!workspace) {
        const workspaces = await workspaceRepository.listWorkspaces(space.id);
        const existing = workspaces.find((item) => item.name === "Default") ?? workspaces[0];
        workspace = existing ?? await createInitialWorkspace(space.id, "Default");
      }
      await openWorkspaceById(space, workspace.id, section);
    } catch (reason) { setError(message(reason)); }
  };
  const openWorkspaceById = async (space: Space, workspaceId: string, section: SpaceSection) => {
    revealSpaceFolder(space.id);
    const workspace = await workspaceRepository.getWorkspace(workspaceId);
    if (!workspace) throw new Error("Workspace not found.");
    if (workspace.spaceId !== space.id) throw new Error("Workspace does not belong to this Space.");
    if (activeSpaceId !== space.id) await spacesRepository.setActiveId(space.id);
    setActiveSpaceId(space.id);
    await workspaceRepository.setLastOpenedWorkspace(space.id, workspace.id);
    setActiveWorkspaceId(workspace.id);
    setSpaceSection(section);
    setView({ kind: "workspace" });
    recordRecentSearchResource("workspace", workspace.id, space.id);
  };
  const openWorkspaceFromBrowser = (space: Space, workspaceId: string) => {
    void openWorkspaceById(space, workspaceId, "workspaces").catch((reason) => setError(message(reason)));
  };
  const navigateTasks = (createTask = false) => {
    if (createTask) setTaskCreateRequest((request) => request + 1);
    setView({ kind: "global", id: "tasks" });
  };
  const navigateCalendar = (createEvent = false) => {
    if (createEvent) setEventCreateRequest((request) => request + 1);
    setView({ kind: "global", id: "calendar" });
  };
  const shortcutContext = view.kind === "workspace" ? "workspace" : view.kind === "note" ? "editor" : view.kind === "document" ? "pdf" : view.kind === "global" && view.id === "calendar" ? "calendar" : "global";
  const executeCommand = (id: string) => {
    const actions: Partial<Record<ShortcutCommandId, () => void>> = {
      "search.open": () => setPalette(true), "search.quick": () => setPalette(true), "palette.open": () => setCommandPalette(true),
      "navigation.home": () => setView({ kind: "global", id: "home" }), "navigation.calendar": () => setView({ kind: "global", id: "calendar" }),
      "navigation.tasks": () => setView({ kind: "global", id: "tasks" }), "navigation.library": () => setView({ kind: "global", id: "library" }),
      "navigation.settings": () => setSettingsOpen(true), "task.create": () => navigateTasks(true), "calendar.create": () => navigateCalendar(true),
      "note-template.new": () => { if (activeSpaceId) setTemplateRequest({ mode: "create", spaceId: activeSpaceId }); },
      "note-template.insert": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "editor.insert-equation": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "editor.insert-inline-equation": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "editor.insert-code-block": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "resource.rename": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.replace": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.new-tab": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.close-tab": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.next-tab": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.previous-tab": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.split-right": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.split-below": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.focus-next-pane": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.maximize-pane": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.reopen-tab": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
      "workspace.reopen-pane": () => window.dispatchEvent(new CustomEvent("vellum:shortcut-command", { detail: id })),
    };
    runRegisteredCommand(id, actions);
  };
  useEffect(() => {
    const request = (event: Event) => {
      const detail = (event as CustomEvent<{ mode: "insert"; spaceId: string; noteId: string; paneId?: string; title: string; from: number; to: number }>).detail;
      if (detail?.mode === "insert") setTemplateRequest(detail);
    };
    window.addEventListener("vellum:note-template-picker-request", request);
    return () => window.removeEventListener("vellum:note-template-picker-request", request);
  }, []);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isMacWindowCloseShortcut(platform, event)) {
        event.preventDefault();
        event.stopPropagation();
        void requestCloseRef.current("hide");
        return;
      }
      if (isMacApplicationQuitShortcut(platform, event)) {
        event.preventDefault();
        event.stopPropagation();
        void requestCloseRef.current("quit");
        return;
      }
      if (settingsOpen) return;
      if (event.isComposing || event.key === "Process" || event.key === "Dead" || event.repeat) return;
      const target = event.target as HTMLElement | null;
      const typing = !!target?.closest("input, textarea, select, [contenteditable=true], .cm-content");
      const activeContext = target?.closest(".cm-content") ? "editor" : shortcutContext;
      const command = resolveShortcut(event, activeContext as "global" | "workspace" | "editor" | "pdf" | "calendar", shortcutPreferences, platform);
      const binding = command && effectiveShortcut(SHORTCUT_COMMANDS.find((item) => item.id === command.id)!, shortcutPreferences, platform);
      if (!command || (typing && !binding?.primary && !binding?.meta && !binding?.ctrl)) return;
      event.preventDefault(); event.stopPropagation(); executeCommand(command.id);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [settingsOpen, shortcutContext, shortcutPreferences, platform]);
  const openGlobalNote = async (note: Note) => {
    try { await spacesRepository.setActiveId(note.spaceId); setActiveSpaceId(note.spaceId); setSpaceSection("notes"); setNoteToOpen({ note, editTitle: false }); setView({ kind: "note" }); recordRecentSearchResource("note", note.id, note.spaceId); }
    catch (reason) { setError(message(reason)); }
  };
  useEffect(() => {
    const follow = (event: Event) => {
      const detail = (event as CustomEvent<{ targetId: string; targetSpaceId: string; sourceId?: string; handled: boolean }>).detail;
      queueMicrotask(() => {
        if (detail.handled) return;
        void (async () => {
          if (detail.sourceId) await pendingNotes.save(detail.sourceId);
          const target = (await notesRepository.list(detail.targetSpaceId)).find((note) => note.id === detail.targetId);
          if (!target) throw new Error("Linked note is unavailable.");
          await openGlobalNote(target);
        })().catch((reason) => setError(message(reason)));
      });
    };
    window.addEventListener("vellum:open-note-link", follow);
    return () => window.removeEventListener("vellum:open-note-link", follow);
  });
  const openGlobalDocument = async (document: ManagedDocument) => {
    try { await spacesRepository.setActiveId(document.spaceId); setActiveSpaceId(document.spaceId); setSpaceSection("documents"); setPdfReferencePage(null); setDocumentToOpen(document); setView({ kind: "document" }); recordRecentSearchResource("document", document.id, document.spaceId); }
    catch (reason) { setError(message(reason)); }
  };
  useEffect(() => {
    const follow = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId: string; page: number; sourceId?: string; handled: boolean }>).detail;
      queueMicrotask(() => {
        if (detail.handled) return;
        void (async () => {
          if (detail.sourceId) await pendingNotes.save(detail.sourceId);
          const lists = await Promise.all(spaces.map((space) => documentsRepository.list(space.id)));
          const document = lists.flat().find((item) => item.id === detail.documentId && item.fileType.toLowerCase() === "pdf");
          if (!document) throw new Error("Referenced PDF is unavailable.");
          await spacesRepository.setActiveId(document.spaceId);
          setActiveSpaceId(document.spaceId); setSpaceSection("documents"); setPdfReferencePage(detail.page); setDocumentToOpen(document); setView({ kind: "document" });
          window.requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("vellum:pdf-go-to-page", { detail: { documentId: document.id, page: detail.page } })));
        })().catch((reason) => setError(message(reason)));
      });
    };
    window.addEventListener("vellum:open-pdf-reference", follow);
    return () => window.removeEventListener("vellum:open-pdf-reference", follow);
  }, [spaces]);
  const resize = (event: React.PointerEvent<HTMLDivElement>) => {
    sidebarPreferenceStored.current = true;
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    sidebarPendingWidth.current = startWidth;
    sidebarResizeCleanup.current?.();
    sidebarResizeCleanup.current = beginResizeInteraction(event, {
      bodyClasses: ["is-resizing-sidebar"],
      onMove: (pointer) => {
        sidebarPendingWidth.current = Math.max(176, Math.min(320, startWidth + pointer.clientX - startX));
        if (sidebarResizeFrame.current !== null) return;
        sidebarResizeFrame.current = window.requestAnimationFrame(() => {
          sidebarResizeFrame.current = null;
          appShellRef.current?.style.setProperty("--sidebar-width", sidebarOpen ? `${sidebarPendingWidth.current}px` : "0px");
          sidebarResizerRef.current?.setAttribute("aria-valuenow", String(Math.round(sidebarPendingWidth.current)));
        });
      },
      onFinish: (committed) => {
        if (sidebarResizeFrame.current !== null) window.cancelAnimationFrame(sidebarResizeFrame.current);
        sidebarResizeFrame.current = null;
        const finalWidth = committed ? sidebarPendingWidth.current : startWidth;
        sidebarPendingWidth.current = finalWidth;
        appShellRef.current?.style.setProperty("--sidebar-width", sidebarOpen ? `${finalWidth}px` : "0px");
        sidebarResizerRef.current?.setAttribute("aria-valuenow", String(Math.round(finalWidth)));
        if (committed) setSidebarWidth(finalWidth);
      },
    });
  };
  const openSearchResult = async (item: SearchItem, newTab: boolean) => {
    if (newTab && view.kind === "workspace" && activeSpaceId === item.spaceId && (item.kind === "note" || item.kind === "document")) {
      const detail = { item, handled: false };
      window.dispatchEvent(new CustomEvent("vellum:search-new-tab", { detail }));
      if (detail.handled) { recordRecentSearchResource(item.kind, item.id, item.spaceId); return; }
    }
    if (item.kind === "space") { revealSpaceFolder(item.id); await spacesRepository.setActiveId(item.id); setActiveSpaceId(item.id); setActiveWorkspaceId(null); setSpaceSection("overview"); setView({ kind: "space", id: "overview" }); }
    else if (item.kind === "workspace") { const space = spaces.find((entry) => entry.id === item.spaceId); if (!space) throw new Error("Space is unavailable."); await openWorkspaceById(space, item.id, "workspaces"); }
    else if (item.kind === "note") { revealSpaceFolder(item.spaceId); await spacesRepository.setActiveId(item.spaceId); setActiveSpaceId(item.spaceId); setNoteToOpen({ note: item.source, editTitle: false }); setSpaceSection("notes"); setView({ kind: "note" }); }
    else if (item.kind === "document") { revealSpaceFolder(item.spaceId); await spacesRepository.setActiveId(item.spaceId); setActiveSpaceId(item.spaceId); setPdfReferencePage(null); setDocumentToOpen(item.source); setSpaceSection("documents"); setView({ kind: "document" }); }
    else if (item.kind === "task") { setSearchTaskId(item.id); setView({ kind: "global", id: "tasks" }); }
    else { setSearchEventId(item.id); setView({ kind: "global", id: "calendar" }); }
    recordRecentSearchResource(item.kind, item.id, item.spaceId);
  };
  const importTheme = async () => {
    setAppearanceMessage(null);
    setPackagePreview(null);
    try {
      const selectedPath = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Vellum Theme", extensions: ["veltheme"] }],
      });
      if (!selectedPath) { setAppearanceMessage("Theme import cancelled: no file was selected."); return; }
      if (Array.isArray(selectedPath)) { setAppearanceMessage("Theme import expected one package but the picker returned multiple paths."); return; }
      if (!selectedPath.toLocaleLowerCase().endsWith(".veltheme")) {
        setAppearanceMessage("Choose a Vellum theme package with the .veltheme extension.");
        return;
      }
      setPackagePreview(null);
      setPackageImportLoading(true);
      setAppearanceMessage("Inspecting theme package…");
      const details = await themePackages.inspect(selectedPath);
      setPackagePreview({ path: selectedPath, details });
      setImportScheme(false);
      setActivateAfterInstall(false);
      setAppearanceMessage(null);
    } catch (reason) {
      console.error("[theme-import] inspection failed", reason);
      setAppearanceMessage("Theme preview failed: " + diagnosticMessage(reason));
    } finally { setPackageImportLoading(false); }
  };
  const commitThemeInstall = async (
    path: string,
    details: ThemePackagePreview,
    replace: boolean,
    shouldActivate: boolean,
    shouldImportScheme: boolean,
  ) => {
    await themePackages.install(path, replace, shouldImportScheme && details.hasScheme);
    if (shouldImportScheme && details.hasScheme) window.dispatchEvent(new Event("vellum:configuration-schemes-changed"));
    const updated = await listInstalledThemes();
    setInstalledThemes(updated);
    if (shouldActivate) setActiveThemeId(details.manifest.id);
    setPackagePreview(null);
    setPendingThemeReplacement(null);
    setAppearanceMessage(
      details.hasScheme && shouldImportScheme
        ? "Theme installed. Its configuration scheme was imported separately and was not applied to existing layouts."
        : shouldActivate
          ? "Theme installed and activated."
          : "Theme installed.",
    );
  };
  const installTheme = async () => {
    if (!packagePreview) return;
    const { path, details } = packagePreview;
    const duplicate = installedThemes.some((item) => item.id === details.manifest.id);
    if (duplicate) {
      setPendingThemeReplacement({ path, details, activateAfterInstall, importScheme });
      setPackagePreview(null);
      return;
    }
    try {
      await commitThemeInstall(path, details, false, activateAfterInstall, importScheme);
    } catch (reason) {
      if (isDuplicateThemeError(reason)) {
        setPendingThemeReplacement({ path, details, activateAfterInstall, importScheme });
        setPackagePreview(null);
        return;
      }
      console.error("[theme-import] installation failed", { id: details.manifest.id, reason });
      setAppearanceMessage("Theme installation failed: " + diagnosticMessage(reason));
    }
  };
  const confirmThemeReplacement = async () => {
    if (!pendingThemeReplacement || themeReplacementRunning) return;
    const { path, details, activateAfterInstall: shouldActivate, importScheme: shouldImportScheme } = pendingThemeReplacement;
    setThemeReplacementRunning(true);
    try {
      await commitThemeInstall(path, details, true, shouldActivate, shouldImportScheme);
    } catch (reason) {
      console.error("[theme-import] replacement failed", { id: details.manifest.id, reason });
      setAppearanceMessage("Theme replacement failed: " + diagnosticMessage(reason));
      setPendingThemeReplacement(null);
    } finally {
      setThemeReplacementRunning(false);
    }
  };
  const requestThemeRemoval = (themeId: string) => {
    if (themeId === DEFAULT_THEME_ID || themeRemovalRunning) return;
    const selected = installedThemes.find((item) => item.id === themeId && item.installed);
    if (selected) setPendingThemeRemoval(selected.id);
  };
  const confirmThemeRemoval = async () => {
    if (!pendingThemeRemoval || themeRemovalRunning) return;
    const themeId = pendingThemeRemoval;
    const wasActive = activeThemeId === themeId;
    setThemeRemovalRunning(true);
    try {
      if (wasActive) {
        setActiveThemeId(DEFAULT_THEME_ID);
        await activateTheme(null);
      }
      await themePackages.remove(themeId);
      setInstalledThemes((current) => current.filter((item) => item.id !== themeId));
      try { setInstalledThemes(await listInstalledThemes()); } catch (reason) { setAppearanceMessage("Theme removed, but the gallery refresh failed: " + message(reason)); }
      setPendingThemeRemoval(null);
      if (!appearanceMessage) setAppearanceMessage("Theme removed.");
    } catch (reason) {
      if (wasActive) { setActiveThemeId(themeId); const previous = installedThemes.find((item) => item.id === themeId); if (previous) void activateTheme(previous); }
      setAppearanceMessage("Theme removal failed: " + diagnosticMessage(reason));
    } finally { setThemeRemovalRunning(false); }
  };
  const exportTheme = async (themeId: string) => {
    const selected = installedThemes.find((item) => item.id === themeId && item.installed);
    if (!selected) return;
    try {
      const destination = await save({ defaultPath: `${selected.id}.veltheme`, filters: [{ name: "Vellum theme", extensions: ["veltheme"] }] });
      if (destination) { await themePackages.export(selected.id, destination); setAppearanceMessage("Theme exported."); }
    } catch (reason) { setAppearanceMessage("Theme export failed: " + message(reason)); }
  };
  const exportThemeTemplate = async () => {
    try {
      const destination = await save({ defaultPath: "vellum-theme-template.veltheme", filters: [{ name: "Vellum theme", extensions: ["veltheme"] }] });
      if (destination) { await themePackages.exportTemplate(destination); setAppearanceMessage("Theme template exported."); }
    } catch (reason) { setAppearanceMessage("Theme template export failed: " + message(reason)); }
  };
  const saveUserCssSnippetPreferences = (preferences: UserCssSnippetsPreferences) => {
    setUserCssSnippetsPreferences(preferences);
    cssSnippetPreferenceWrite.current = userCssSnippetsRepository.savePreferences(preferences);
    void cssSnippetPreferenceWrite.current.catch((reason) => setAppearanceMessage("Could not save CSS snippet settings: " + message(reason)));
  };
  const refreshUserCssSnippets = async () => {
    try {
      const snippets = await userCssSnippetsRepository.list();
      setUserCssSnippets(snippets);
      const next = includeDiscoveredSnippets(snippets, userCssSnippetsPreferences);
      if (JSON.stringify(next) !== JSON.stringify(userCssSnippetsPreferences)) saveUserCssSnippetPreferences(next);
      setAppearanceMessage("CSS snippets refreshed.");
    } catch (reason) { setAppearanceMessage("Could not refresh CSS snippets: " + message(reason)); }
  };
  const importUserCssSnippet = async () => {
    try {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "CSS snippet", extensions: ["css", "velsnippet"] }] });
      if (!path || Array.isArray(path)) return;
      const imported = await userCssSnippetsRepository.import(path);
      const snippets = await userCssSnippetsRepository.list();
      setUserCssSnippets(snippets);
      const current = includeDiscoveredSnippets(snippets, userCssSnippetsPreferences);
      const nextOrder = Math.max(-1, ...current.items.map((item) => item.order)) + 1;
      const exists = current.items.some((item) => item.id === imported.id);
      saveUserCssSnippetPreferences({ version: 1, items: exists ? current.items.map((item) => item.id === imported.id ? { ...item, enabled: true } : item) : [...current.items, { id: imported.id, enabled: true, order: nextOrder }] });
      setAppearanceMessage(`Imported CSS snippet “${imported.manifest?.name ?? imported.fileName}”.`);
    } catch (reason) { setAppearanceMessage("CSS snippet import failed: " + message(reason)); }
  };
  const exportUserCssSnippet = async (id: string, includeValues: boolean) => {
    const snippet = userCssSnippets.find((item) => item.id === id);
    if (!snippet) return;
    const isPackage = snippet.kind === "velsnippet";
    const ext = isPackage ? "velsnippet" : "css";
    try {
      const destination = await save({
        defaultPath: snippet.fileName,
        filters: [{ name: isPackage ? "Vellum Snippet" : "CSS snippet", extensions: [ext] }],
      });
      if (!destination) return;
      const storedValues = includeValues
        ? userCssSnippetsPreferences.items.find((item) => item.id === id)?.values
        : undefined;
      await userCssSnippetsRepository.export(id, destination, storedValues);
      setAppearanceMessage(includeValues ? "Snippet exported with customized values." : "Snippet exported.");
    } catch (reason) {
      setAppearanceMessage("Snippet export failed: " + message(reason));
    }
  };
  const applySnippetConfiguration = (id: string, values: ParameterValues) => {
    const current = includeDiscoveredSnippets(userCssSnippets, userCssSnippetsPreferences);
    saveUserCssSnippetPreferences({
      version: 1,
      items: current.items.map((item) => (item.id === id ? { ...item, values } : item)),
    });
    setConfiguringSnippetId(null);
    setSnippetPreviewValues(null);
    setAppearanceMessage("Snippet settings saved.");
  };
  const openUserCssSnippetsFolder = async () => {
    try { await userCssSnippetsRepository.openFolder(); }
    catch (reason) { setAppearanceMessage("Could not open CSS snippets folder: " + message(reason)); }
  };
  const confirmUserCssSnippetRemoval = async () => {
    if (!pendingSnippetRemoval) return;
    const id = pendingSnippetRemoval;
    try {
      await userCssSnippetsRepository.remove(id);
      setUserCssSnippets((current) => current.filter((snippet) => snippet.id !== id));
      saveUserCssSnippetPreferences({ version: 1, items: userCssSnippetsPreferences.items.filter((item) => item.id !== id) });
      setPendingSnippetRemoval(null);
      try { setUserCssSnippets(await userCssSnippetsRepository.list()); setAppearanceMessage("CSS snippet removed."); }
      catch (reason) { setAppearanceMessage("CSS snippet removed, but the list could not be refreshed: " + message(reason)); }
    } catch (reason) { setAppearanceMessage("CSS snippet removal failed: " + message(reason)); }
  };
  const toggleUserCssSnippet = (id: string, enabled: boolean) => saveUserCssSnippetPreferences({ version: 1, items: includeDiscoveredSnippets(userCssSnippets, userCssSnippetsPreferences).items.map((item) => item.id === id ? { ...item, enabled } : item) });
  const moveUserCssSnippet = (id: string, offset: -1 | 1) => saveUserCssSnippetPreferences(moveSnippetPreference(userCssSnippets, userCssSnippetsPreferences, id, offset));
  const disableAllUserCssSnippets = () => saveUserCssSnippetPreferences({ version: 1, items: userCssSnippetsPreferences.items.map((item) => ({ ...item, enabled: false })) });
  const resetBackground = () => {
    const defaults = selectedTheme?.appearanceDefaults ?? (activeThemeId === DEFAULT_THEME_ID ? DEFAULT_APPEARANCE : undefined);
    setMaterial(defaults?.material ?? DEFAULT_APPEARANCE.material); setMaterialOverride(false);
    setBackgroundOpacity(defaults?.opacity ?? DEFAULT_APPEARANCE.opacity); setOpacityOverride(false);
      setBlurLevel(Math.min(maximumWallpaperBlurLevel(platform), Math.max(0, defaults?.blurLevel ?? DEFAULT_APPEARANCE.blurLevel))); setBlurOverride(false);
  };
  const renderGlobal = (globalView: GlobalView) => (<Global view={globalView} spaces={spaces} loading={loading} create={() => setCreateOpen(true)} select={(id) => void selectSpace(id)} theme={theme} setTheme={setTheme} material={material} setMaterial={(value) => { setMaterial(value); setMaterialOverride(true); }} backgroundOpacity={backgroundOpacity} setBackgroundOpacity={(value) => { setBackgroundOpacity(value); setOpacityOverride(true); }} blurLevel={blurLevel} setBlurLevel={(value) => { setBlurLevel(value); setBlurOverride(true); }} resetBackground={resetBackground} activeThemeId={activeThemeId} installedThemes={installedThemes} selectTheme={(id) => { const selected = installedThemes.find((item) => item.id === id); if (id !== DEFAULT_THEME_ID && !selected) return; setActiveThemeId(id); const modes = selected?.colorModes ?? ["light", "dark", "system"]; if (!modes.includes(theme)) setTheme(modes.includes("light") ? "light" : modes[0] ?? "light"); const defaults = selected?.appearanceDefaults ?? (id === DEFAULT_THEME_ID ? DEFAULT_APPEARANCE : undefined); if (defaults?.material && !materialOverride) setMaterial(defaults.material); if (typeof defaults?.opacity === "number" && !opacityOverride) setBackgroundOpacity(Math.min(1, Math.max(0, defaults.opacity))); if (typeof defaults?.blurLevel === "number" && !blurOverride) setBlurLevel(Math.min(maximumWallpaperBlurLevel(platform), Math.max(0, defaults.blurLevel))); }} platform={platform} appearanceMessage={appearanceMessage} reducedTransparency={reducedTransparency} activityTrackingEnabled={activityTrackingEnabled} activityTrackingMessage={activityTrackingMessage} toggleActivityTracking={toggleActivityTracking} idleDetectionEnabled={idleDetectionEnabled} idleThresholdMinutes={idleThresholdMinutes} updateIdlePreferences={updateIdlePreferences} importTheme={importTheme} removeTheme={requestThemeRemoval} exportTheme={exportTheme} exportThemeTemplate={exportThemeTemplate} cssSnippets={userCssSnippets} cssSnippetPreferences={userCssSnippetsPreferences} importCssSnippet={importUserCssSnippet} refreshCssSnippets={() => void refreshUserCssSnippets()} openCssSnippetsFolder={() => void openUserCssSnippetsFolder()} toggleCssSnippet={toggleUserCssSnippet} moveCssSnippet={moveUserCssSnippet} disableAllCssSnippets={disableAllUserCssSnippets} configureCssSnippet={(id) => { setSnippetPreviewValues(null); setConfiguringSnippetId(id); }} exportCssSnippet={(id, includeValues) => void exportUserCssSnippet(id, includeValues)} removeCssSnippet={(id) => setPendingSnippetRemoval(id)} openWorkspace={(space, id) => void openWorkspaceById(space, id, "workspaces").catch((reason) => setError(message(reason)))} openNote={openGlobalNote} openDocument={openGlobalDocument} openTasks={() => navigateTasks()} openCalendar={() => navigateCalendar()} createTask={() => navigateTasks(true)} createEvent={() => navigateCalendar(true)} taskCreateRequest={taskCreateRequest} onTaskCreateHandled={() => setTaskCreateRequest(0)} eventCreateRequest={eventCreateRequest} onEventCreateHandled={() => setEventCreateRequest(0)} searchTaskId={searchTaskId} onSearchTaskHandled={() => setSearchTaskId(null)} searchEventId={searchEventId} onSearchEventHandled={() => setSearchEventId(null)} shortcutPreferences={shortcutPreferences} saveShortcuts={saveShortcuts} openStorageSpace={openStorageSpace} settingsOpen={settingsOpen} closeSettings={() => setSettingsOpen(false)} settingsCloseBlocked={packageImportLoading || themeReplacementRunning || themeRemovalRunning || backupDialogOpen || restoreDialogOpen || settingsTaskBusy} onSettingsBusyChange={setSettingsTaskBusy} />);
  const title = view.kind === "workspace" ? (active?.name ?? "Space") + " · Workspace" : view.kind === "note" ? (active?.name ?? "Space") + " · Note" : view.kind === "document" ? (active?.name ?? "Space") + " · Document" : view.kind === "space" ? (active?.name ?? "Space") + " · " + label(view.id) : label(view.id);
  return <div ref={appShellRef} className="app-shell" style={{ "--sidebar-width": sidebarOpen ? sidebarWidth + "px" : "0px" } as React.CSSProperties}>
    <div className="app-background" aria-hidden="true" />
    <aside className="sidebar"><div className="sidebar-material" /><div className="sidebar-content"><div className="sidebar-brand-row"><div className="brand">{selectedTheme?.logoUrl ? <img src={selectedTheme.logoUrl} alt={selectedTheme?.logoAlt ?? "Vellum theme logo"} /> : "Vellum."}</div><button className="sidebar-search-trigger icon-button" type="button" onClick={() => setPalette(true)} aria-label="Search" aria-keyshortcuts="Meta+P Control+P" title={commandShortcutLabel("search.open", platform)}><Search size={16} /></button></div><nav className="navigation-list">{globals.map(({ id, label: text, icon: Icon }) => <Nav key={id} label={text} icon={<Icon size={16} />} active={view.kind === "global" && view.id === id} onClick={() => setView({ kind: "global", id })} />)}</nav><div className="sidebar-rule" /><section><div className="spaces-heading"><span>Spaces</span><SpaceAddMenu create={() => { setFolderTarget(null); setCreateSpaceError(null); setCreateOpen(true); }} newFolder={() => void createFolderAndEdit()} importSpace={() => { setImportFolderTarget(null); void openDialog({ multiple: false, directory: false, filters: [{ name: "Vellum Space", extensions: ["vel"] }] }).then((path) => { if (typeof path === "string") setImportArchive(path); }).catch((reason) => setSpaceFolderError("Could not open Space archive: " + message(reason))); }} /></div><SpaceSidebar spaces={spaces} state={spaceFolderState} activeId={activeSpaceId} activeView={view} ready={folderStateReady} error={spaceFolderError} clearError={() => setSpaceFolderError(null)} select={selectSpace} save={saveFolderState} createInFolder={(id) => { setFolderTarget(id); setCreateSpaceError(null); setCreateOpen(true); }} importInFolder={(id) => { setImportFolderTarget(id); void openDialog({ multiple: false, directory: false, filters: [{ name: "Vellum Space", extensions: ["vel"] }] }).then((path) => { if (typeof path === "string") setImportArchive(path); }).catch((reason) => setSpaceFolderError("Could not open Space archive: " + message(reason))); }} editingFolderId={folderEditingId} clearFolderEditing={() => setFolderEditingId(null)} beginFolderRename={beginFolderRename} renameFolder={renameFolder} deleteFolder={(id) => void deleteFolder(id)} exportSpace={(space) => setExportSpace(space)} deleteSpace={(space) => { setDeleteSpaceError(null); setSpaceToDelete(space); }} /></section></div><nav className="sidebar-footer"><Nav label="Settings" icon={<Settings size={16} />} active={settingsOpen} onClick={() => setSettingsOpen(true)} /></nav><div ref={sidebarResizerRef} className="sidebar-resizer" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={176} aria-valuemax={320} aria-valuenow={Math.round(sidebarWidth)} tabIndex={0} onPointerDown={resize} onKeyDown={(event) => { if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return; event.preventDefault(); sidebarPreferenceStored.current = true; setSidebarWidth((width) => Math.max(176, Math.min(320, width + (event.key === "ArrowRight" ? 8 : -8)))); }} /></aside>
    <main className="main-workspace"><header className="topbar"><button className="icon-button" onClick={() => { sidebarPreferenceStored.current = true; setSidebarOpen((open) => !open); }}><PanelLeft size={16} /></button><span className="study-pulse" /><span className="crumb">{title}</span><button className="icon-button" onClick={() => setPalette(true)} aria-label={`Global search (${commandShortcutLabel("search.open", platform)})`} title={commandShortcutLabel("search.open", platform)}><Search size={16} /></button></header><div className="content-area">{view.kind === "workspace" && active && activeWorkspaceId ? <Workspace workspaceId={activeWorkspaceId} space={active} leave={() => setView({ kind: "space", id: spaceSection })} switchWorkspace={(id) => openWorkspaceById(active, id, spaceSection)} manageWorkspaces={() => { setSpaceSection("workspaces"); setView({ kind: "space", id: "workspaces" }); }} platform={platform} noteToOpen={null} onNoteOpened={() => setNoteToOpen(null)} /> : view.kind === "note" && active && noteToOpen ? <StandaloneNoteEditor note={noteToOpen.note} editTitle={noteToOpen.editTitle} back={() => { setNoteToOpen(null); setView({ kind: "space", id: "notes" }); }} /> : view.kind === "document" && active && documentToOpen ? <StandaloneDocumentViewer document={documentToOpen} initialPage={pdfReferencePage} back={() => { setDocumentToOpen(null); setPdfReferencePage(null); setView({ kind: "space", id: "documents" }); }} /> : view.kind === "space" && active ? <SpaceHome space={active} spaces={spaces} section={view.id} setSection={(id) => { setSpaceSection(id); setView({ kind: "space", id }); }} open={() => void openWorkspace(active, view.id)} openWorkspaceById={(id) => openWorkspaceFromBrowser(active, id)} openNote={(note, editTitle = false) => { setSpaceSection("notes"); setNoteToOpen({ note, editTitle }); setView({ kind: "note" }); recordRecentSearchResource("note", note.id, note.spaceId); }} openDocument={(document) => { setSpaceSection("documents"); setDocumentToOpen(document); setView({ kind: "document" }); recordRecentSearchResource("document", document.id, document.spaceId); }} /> : view.kind === "global" ? renderGlobal(view.id) : null}{view.kind !== "global" && settingsOpen && renderGlobal("settings")}</div></main>
      <ExternalFileDropController activeSpace={active} spaces={spaces} view={view} navigate={(section) => { setNoteToOpen(null); setSpaceSection(section); setView({ kind: "space", id: section }); }} />
      {error && <div className="app-error-toast" role="alert"><span>{error}</span><button className="icon-button" onClick={() => setError(null)} aria-label="Dismiss error"><X size={14} /></button></div>}
    {spaceToDelete && <Modal close={() => { if (!deletingSpace) setSpaceToDelete(null); }}><header><h2>Delete Space?</h2><button className="icon-button" disabled={deletingSpace} onClick={() => setSpaceToDelete(null)} aria-label="Cancel Space deletion"><X size={16} /></button></header><div className="compact-form"><p>Delete “{spaceToDelete.name}” and its Space-specific tasks, events, goals, and workspace layouts? Documents and notes are retained on this device. Study history is preserved.</p>{deleteSpaceError && <p role="alert">Could not delete Space: {deleteSpaceError}</p>}<div className="dialog-actions"><button className="button quiet" disabled={deletingSpace} onClick={() => setSpaceToDelete(null)}>Cancel</button><button className="button" disabled={deletingSpace} onClick={() => void deleteSpace()}>{deletingSpace ? "Deleting…" : "Delete Space"}</button></div></div></Modal>}
    {importArchive && <SpaceImportDialog archivePath={importArchive} folders={spaceFolderState.folders} initialFolderId={importFolderTarget} close={() => { setImportArchive(null); setImportFolderTarget(null); }} imported={async (spaceId, folderId) => { const items = await spacesRepository.list(); setSpaces(items); const current = normalizeSpaceFolderState(spaceFolderStateRef.current, items.map((item) => item.id)); const assigned = { ...current, spaces: current.spaces.map((item) => item.id === spaceId ? { ...item, folderId, order: current.spaces.filter((entry) => entry.folderId === folderId).length } : item) }; await saveFolderState(assigned); }} openSpace={async (id) => { revealSpaceFolder(id); await spacesRepository.setActiveId(id); setActiveSpaceId(id); setActiveWorkspaceId(null); setSpaceSection("overview"); setView({ kind: "space", id: "overview" }); }} />}
    {exportSpace && <SpaceExportDialog space={exportSpace} platform={platform} close={() => setExportSpace(null)} />}
    {backupDialogOpen && <LibraryBackupDialog platform={platform} close={() => setBackupDialogOpen(false)} />}
    {restoreDialogOpen && <LibraryRestoreDialog platform={platform} close={() => setRestoreDialogOpen(false)} />}
    <UpdateModal />
    {createOpen && <Modal close={() => setCreateOpen(false)}><header><h2>Create Space</h2><button className="icon-button" onClick={() => setCreateOpen(false)}><X size={16} /></button></header><form className="compact-form" onSubmit={create}><label htmlFor="space-name">Name</label><input id="space-name" autoFocus value={name} onChange={(event) => setName(event.target.value)} />{createSpaceError && <p className="form-error" role="alert">Could not create Space: {createSpaceError}</p>}{folderTarget && <p className="form-hint">This Space will be created inside {spaceFolderState.folders.find((folder) => folder.id === folderTarget)?.name ?? "the selected folder"}.</p>}<div className="dialog-actions"><button type="button" className="button quiet" onClick={() => { setCreateOpen(false); setFolderTarget(null); }}>Cancel</button><button className="button">Create Space</button></div></form></Modal>}
    {packageImportLoading && <Modal close={() => undefined}><header><h2>Validating theme</h2></header><div className="theme-import-loading" role="status">Checking package files and manifest…</div></Modal>}
    {packagePreview && <Modal close={() => setPackagePreview(null)}><header><h2>Install theme</h2><button className="icon-button" onClick={() => setPackagePreview(null)} aria-label="Close"><X size={16} /></button></header><div className="theme-import-dialog"><img className="theme-import-preview" src={packagePreviewUrl || installedThemes.find((item) => item.id === packagePreview.details.manifest.id)?.previewUrl || "/themes/vellum-preview.png"} alt="Theme interface preview" /><div className="theme-import-metadata"><strong>{packagePreview.details.manifest.name}</strong><span>By {packagePreview.details.manifest.author}</span><span>Version {packagePreview.details.manifest.themeVersion}</span></div><label className="theme-import-check"><input type="checkbox" checked={activateAfterInstall} onChange={(event) => setActivateAfterInstall(event.target.checked)} />Activate after installation</label>{packagePreview.details.hasScheme && <label className="theme-import-check"><input type="checkbox" checked={importScheme} onChange={(event) => setImportScheme(event.target.checked)} />Import configuration scheme separately</label>}<div className="dialog-actions"><button className="button quiet" onClick={() => setPackagePreview(null)}>Cancel</button><button className="button" onClick={() => void installTheme()}>Install theme</button></div></div></Modal>}
    {pendingThemeReplacement && <Modal close={() => { if (!themeReplacementRunning) setPendingThemeReplacement(null); }}><header><h2>Replace existing theme?</h2><button className="icon-button" disabled={themeReplacementRunning} onClick={() => setPendingThemeReplacement(null)} aria-label="Cancel theme replacement"><X size={16} /></button></header><div className="compact-form"><p>A theme with ID “{pendingThemeReplacement.details.manifest.id}” is already installed. Replace it with “{pendingThemeReplacement.details.manifest.name}” (version {pendingThemeReplacement.details.manifest.themeVersion})?</p><div className="dialog-actions"><button className="button quiet" disabled={themeReplacementRunning} onClick={() => setPendingThemeReplacement(null)}>Cancel</button><button className="button" disabled={themeReplacementRunning} onClick={() => void confirmThemeReplacement()}>{themeReplacementRunning ? "Replacing…" : "Replace theme"}</button></div></div></Modal>}
    {pendingThemeRemoval && <Modal close={() => { if (!themeRemovalRunning) setPendingThemeRemoval(null); }}><header><h2>Remove theme?</h2><button className="icon-button" disabled={themeRemovalRunning} onClick={() => setPendingThemeRemoval(null)} aria-label="Cancel theme removal"><X size={16} /></button></header><div className="compact-form"><p>Remove “{installedThemes.find((item) => item.id === pendingThemeRemoval)?.name ?? pendingThemeRemoval}” from this device? The original .veltheme file and personal data will not be changed.</p><div className="dialog-actions"><button className="button quiet" disabled={themeRemovalRunning} onClick={() => setPendingThemeRemoval(null)}>Cancel</button><button className="button" disabled={themeRemovalRunning} onClick={() => void confirmThemeRemoval()}>{themeRemovalRunning ? "Removing…" : "Remove theme"}</button></div></div></Modal>}
    {pendingSnippetRemoval && <Modal close={() => setPendingSnippetRemoval(null)}><header><h2>Remove CSS snippet?</h2><button className="icon-button" onClick={() => setPendingSnippetRemoval(null)} aria-label="Cancel snippet removal"><X size={16} /></button></header><div className="compact-form"><p>Remove “{userCssSnippets.find((snippet) => snippet.id === pendingSnippetRemoval)?.fileName ?? pendingSnippetRemoval}” from Vellum?</p><div className="dialog-actions"><button className="button quiet" onClick={() => setPendingSnippetRemoval(null)}>Cancel</button><button className="button" onClick={() => void confirmUserCssSnippetRemoval()}>Remove snippet</button></div></div></Modal>}
    {configuringSnippetId && (() => {
      const snippet = userCssSnippets.find((item) => item.id === configuringSnippetId);
      if (!snippet?.manifest) return null;
      const storedValues = userCssSnippetsPreferences.items.find((item) => item.id === configuringSnippetId)?.values;
      return (
        <SnippetConfigModal
          manifest={snippet.manifest}
          initialValues={storedValues}
          previewImage={snippet.previewImage}
          onPreview={(nextValues) => setSnippetPreviewValues(nextValues)}
          onApply={(nextValues) => applySnippetConfiguration(snippet.id, nextValues)}
          onCancel={() => {
            setConfiguringSnippetId(null);
            setSnippetPreviewValues(null);
          }}
        />
      );
    })()}
    {palette && <GlobalSearch close={() => setPalette(false)} open={openSearchResult} currentWorkspaceSpaceId={view.kind === "workspace" ? activeSpaceId : null} />}
    {commandPalette && <CommandPalette close={() => setCommandPalette(false)} context={shortcutContext} preferences={shortcutPreferences} platform={platform} execute={executeCommand} />}
    {templateRequest && <NoteTemplatePicker spaceId={templateRequest.spaceId} spaceName={spaces.find((space) => space.id === templateRequest!.spaceId)?.name ?? ""} noteTitle={templateRequest.mode === "insert" ? templateRequest.title : ""} mode={templateRequest.mode} onClose={() => setTemplateRequest(null)} onCreate={async (title, content) => { if (templateRequest.mode !== "create") return; const note = await notesRepository.create(templateRequest.spaceId, title); await openGlobalNote(await notesRepository.save(note.id, content)); }} onInsert={async (content, cursor, _template: NoteTemplate) => { if (templateRequest.mode !== "insert") return; window.dispatchEvent(new CustomEvent("vellum:note-template-apply", { detail: { ...templateRequest, content, cursor } })); }} />}
  </div>;
}

type DropSection = SpaceSection | "workspace" | "global";
type DropSummary = { kind: "progress" | "result" | "error"; text: string };

function ExternalFileDropController({ activeSpace, spaces, view, navigate }: { activeSpace: Space | null; spaces: Space[]; view: View; navigate: (section: "notes" | "documents") => void }) {
  const [dragging, setDragging] = useState(false);
  const [summary, setSummary] = useState<DropSummary | null>(null);
  const [pendingPaths, setPendingPaths] = useState<string[] | null>(null);
  const [destinationId, setDestinationId] = useState("");
  const internalDragKind = useRef<InternalDragKind | null>(null);
  const nativeDragSession = useRef(new NativeExternalDragSession());
  const section = dropSection(view);

  useEffect(() => {
    const clear = () => { nativeDragSession.current.cancel(); setDragging(false); };
    const start = (event: Event) => { internalDragKind.current = ((event as CustomEvent<{ kind?: InternalDragKind }>).detail?.kind ?? "space"); clear(); };
    const end = () => { internalDragKind.current = null; clear(); };
    const blur = () => { internalDragKind.current = null; clear(); };
    window.addEventListener("vellum:internal-drag-start", start);
    window.addEventListener("vellum:internal-drag-end", end);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("vellum:internal-drag-start", start); window.removeEventListener("vellum:internal-drag-end", end); window.removeEventListener("blur", blur); };
  }, []);

  useEffect(() => {
    if (!destinationId || !spaces.some((space) => space.id === destinationId)) setDestinationId(spaces[0]?.id ?? "");
  }, [destinationId, spaces]);

  const importPaths = useCallback(async (spaceId: string, paths: string[], sourceSection: DropSection) => {
    const { notes, documents, unsupported } = classifyImportPaths(paths);
    if (!notes.length && !documents.length) {
      setSummary({ kind: "error", text: "No supported note or document files were dropped." });
      return;
    }
    setSummary({ kind: "progress", text: "Importing dropped files…" });
    const operations: Array<PromiseSettledResult<{ length: number }>> = await Promise.all([
      notes.length ? notesRepository.import(spaceId, notes).then((items) => ({ length: items.length })) : Promise.resolve({ length: 0 }),
      documents.length ? documentsRepository.import(spaceId, documents).then((items) => ({ length: items.length })) : Promise.resolve({ length: 0 }),
    ].map(async (operation) => {
      try { return { status: "fulfilled", value: await operation } as PromiseFulfilledResult<{ length: number }>; }
      catch (reason) { return { status: "rejected", reason } as PromiseRejectedResult; }
    }));
    const importedNotes = operations[0].status === "fulfilled" ? operations[0].value.length : 0;
    const importedDocuments = operations[1].status === "fulfilled" ? operations[1].value.length : 0;
    const failures = operations.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    const parts = [importedNotes ? importedNotes + " note" + (importedNotes === 1 ? "" : "s") : "", importedDocuments ? importedDocuments + " document" + (importedDocuments === 1 ? "" : "s") : "", unsupported.length ? unsupported.length + " unsupported file" + (unsupported.length === 1 ? "" : "s") : ""].filter(Boolean);
    if (failures.length) {
      setSummary({ kind: "error", text: (parts.length ? "Imported " + parts.join(", ") + ". " : "") + message(failures[0].reason) });
    } else {
      setSummary({ kind: "result", text: "Imported " + parts.join(", ") + "." });
    }
    if ((importedNotes || importedDocuments) && !(notes.length && documents.length) && sourceSection !== "workspace") {
      if (importedNotes && sourceSection !== "notes") navigate("notes");
      if (importedDocuments && sourceSection !== "documents") navigate("documents");
    }
  }, [navigate]);

  const handleDrop = useCallback((paths: string[]) => {
    setDragging(false);
    if (section === "workspace") {
      setSummary({ kind: "error", text: "External file drops are not available in Workspace yet." });
      return;
    }
    if (!activeSpace) {
      setPendingPaths(paths);
      return;
    }
    void importPaths(activeSpace.id, paths, section);
  }, [activeSpace, importPaths, section]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "leave") {
        nativeDragSession.current.cancel();
        setDragging(false);
        if (section === "workspace") window.dispatchEvent(new CustomEvent("vellum:external-workspace-drop", { detail: payload }));
        return;
      }
      if (internalDragKind.current !== null) { nativeDragSession.current.cancel(); setDragging(false); return; }
      if (payload.type === "enter") {
        const accepted = nativeDragSession.current.enter(internalDragKind.current, payload.paths);
        if (section === "workspace") window.dispatchEvent(new CustomEvent("vellum:external-workspace-drop", { detail: accepted ? payload : { type: "leave" } }));
      } else if (payload.type === "drop") {
        const paths = nativeDragSession.current.consumeDrop(internalDragKind.current, payload.paths);
        setDragging(false);
        if (!paths) {
          if (section === "workspace") window.dispatchEvent(new CustomEvent("vellum:external-workspace-drop", { detail: { type: "leave" } }));
          return;
        }
        const scale = window.devicePixelRatio || 1;
        const target = document.elementFromPoint(payload.position.x / scale, payload.position.y / scale);
        const isImageForNote = containsImageFilePath(paths) && !!target?.closest(".note-editor");
        const detail = { paths, position: payload.position, handled: false };
        if (isImageForNote) window.dispatchEvent(new CustomEvent("vellum:note-image-drop", { detail }));
        if (detail.handled) {
          if (section === "workspace") window.dispatchEvent(new CustomEvent("vellum:external-workspace-drop", { detail: { type: "leave" } }));
          return;
        }
        if (section === "workspace") {
          window.dispatchEvent(new CustomEvent("vellum:external-workspace-drop", { detail: { ...payload, paths } }));
          return;
        }
        handleDrop(paths);
        return;
      } else if (!nativeDragSession.current.isActive(internalDragKind.current)) {
        setDragging(false);
        return;
      }

      const position = "position" in payload ? payload.position : null;
      const active = nativeDragSession.current.isActive(internalDragKind.current);
      const overNoteEditor = !!position && !!document.elementFromPoint(position.x / (window.devicePixelRatio || 1), position.y / (window.devicePixelRatio || 1))?.closest(".note-editor");
      setDragging(shouldShowExternalDropFeedback(nativeDragSession.current, internalDragKind.current, overNoteEditor));
      if (section === "workspace" && active) {
        window.dispatchEvent(new CustomEvent("vellum:external-workspace-drop", { detail: payload }));
      }
    }).then((listener) => {
      if (disposed) listener(); else unlisten = listener;
    }).catch((reason) => setSummary({ kind: "error", text: "Native file drop is unavailable: " + message(reason) }));
    return () => { disposed = true; unlisten?.(); };
  }, [handleDrop, section]);

  const confirmDestination = () => {
    if (!pendingPaths || !destinationId) return;
    const paths = pendingPaths;
    setPendingPaths(null);
    void importPaths(destinationId, paths, "global");
  };
  return <>{dragging && <div className="external-drop-feedback" aria-hidden="true"><span>Drop files to import{activeSpace ? " into “" + activeSpace.name + "”" : " into a Space"}</span></div>}{summary && <div className={"external-drop-summary is-" + summary.kind} role="status"><span>{summary.text}</span><button className="icon-button" onClick={() => setSummary(null)} aria-label="Dismiss import status"><X size={14} /></button></div>}{pendingPaths && <div className="modal-backdrop" role="presentation"><section className="dialog drop-destination-dialog" role="dialog" aria-modal="true" aria-labelledby="drop-destination-title"><header><h2 id="drop-destination-title">Import dropped files</h2><button className="icon-button" onClick={() => setPendingPaths(null)} aria-label="Cancel import"><X size={16} /></button></header>{spaces.length ? <div className="compact-form"><label htmlFor="drop-destination">Destination Space</label><select id="drop-destination" value={destinationId} onChange={(event) => setDestinationId(event.target.value)}>{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select><div className="dialog-actions"><button type="button" className="button quiet" onClick={() => setPendingPaths(null)}>Cancel</button><button className="button" onClick={confirmDestination}>Import</button></div></div> : <div className="compact-form"><p>Create a Space before importing files.</p><div className="dialog-actions"><button className="button" onClick={() => setPendingPaths(null)}>Close</button></div></div>}</section></div>}</>;
}

function dropSection(view: View): DropSection {
  if (view.kind === "space") return view.id;
  if (view.kind === "note") return "notes";
  if (view.kind === "document") return "documents";
  return view.kind;
}

function Nav({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void }) { return <button className={"nav-row " + (active ? "is-active" : "")} aria-current={active ? "page" : undefined} onClick={onClick}>{icon}<span>{label}</span></button>; }
function SpaceAddMenu({ create, newFolder, importSpace }: { create: () => void; newFolder: () => void; importSpace: () => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    container.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const outside = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); setOpen(false); trigger.current?.focus(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const items = Array.from(container.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[index]?.focus();
  };
  return <div className="space-add-menu" ref={container} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}><button ref={trigger} className="icon-button" aria-label="Add Space or folder" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}><Plus size={16} /></button>{open && <div className="split-menu-popover space-add-popover" role="menu" onKeyDown={keyDown} onMouseDown={(event) => event.preventDefault()}><button role="menuitem" onClick={() => { setOpen(false); create(); }}>New Space</button><button role="menuitem" onClick={() => { setOpen(false); newFolder(); }}>New Folder</button><button role="menuitem" onClick={() => { setOpen(false); importSpace(); }}>Import Space…</button></div>}</div>;
}

type SidebarDrag = InternalSidebarDrag;
function SpaceSidebar({ spaces, state, activeId, activeView, ready, error, clearError, select, save, createInFolder, importInFolder, editingFolderId, clearFolderEditing, beginFolderRename, renameFolder, deleteFolder, exportSpace, deleteSpace }: { spaces: Space[]; state: SpaceFolderState; activeId: string | null; activeView: View; ready: boolean; error: string | null; clearError: () => void; select: (id: string) => void; save: (state: SpaceFolderState) => Promise<void>; createInFolder: (id: string) => void; importInFolder: (id: string) => void; editingFolderId: string | null; clearFolderEditing: () => void; beginFolderRename: (id: string) => void; renameFolder: (id: string, name: string) => Promise<void>; deleteFolder: (id: string) => void; exportSpace: (space: Space) => void; deleteSpace: (space: Space) => void }) {
  const [folderMenu, setFolderMenu] = useState<string | null>(null); const [spaceMenu, setSpaceMenu] = useState<string | null>(null); const [over, setOver] = useState<string | null>(null); const [dropSide, setDropSide] = useState<"before" | "after">("before"); const [dragKind, setDragKind] = useState<SidebarDrag["kind"] | null>(null); const [dragExpandedId, setDragExpandedId] = useState<string | null>(null); const [folderDraft, setFolderDraft] = useState(""); const folderNameInput = useRef<HTMLInputElement>(null); const renamePending = useRef(false); const draggingRef = useRef<SidebarDrag | null>(null); const movedRef = useRef(false); const hoverFolderRef = useRef<string | null>(null); const hoverTimer = useRef<number | null>(null);
  useEffect(() => { if (!editingFolderId) return; const folder = state.folders.find((item) => item.id === editingFolderId); if (!folder) { clearFolderEditing(); return; } setFolderDraft(folder.name); requestAnimationFrame(() => { folderNameInput.current?.focus(); folderNameInput.current?.select(); }); }, [editingFolderId]);
  const finishRename = async (id: string, value: string) => { if (renamePending.current) return; const folder = state.folders.find((item) => item.id === id); if (!folder) { clearFolderEditing(); return; } const name = value.trim(); if (!name || name === folder.name) { setFolderDraft(folder.name); clearFolderEditing(); return; } renamePending.current = true; try { await renameFolder(id, name); clearFolderEditing(); } catch { /* parent displays an actionable persistence error; keep editing active */ } finally { renamePending.current = false; } };
  const placements = new Map(state.spaces.map((item) => [item.id, item]));
  const spaceRows = (folderId: string | null) => spaces.filter((space) => (placements.get(space.id)?.folderId ?? null) === folderId).sort((a, b) => (placements.get(a.id)?.order ?? 0) - (placements.get(b.id)?.order ?? 0));
  const clearFeedback = () => { if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); hoverTimer.current = null; hoverFolderRef.current = null; draggingRef.current = null; setDragKind(null); setDragExpandedId(null); setOver(null); document.body.classList.remove("is-dragging-sidebar-item"); window.dispatchEvent(new CustomEvent("vellum:internal-drag-end")); };
  const targetAt = (item: SidebarDrag, x: number, y: number): { target: Parameters<typeof dropSidebarItem>[2]; key: string; side: "before" | "after"; folderHover: SpaceFolder | null } | null => {
    const element = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!element) return null;
    const sideOf = (node: HTMLElement) => y < node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2 ? "before" as const : "after" as const;
    const rootEnd = element.closest<HTMLElement>("[data-sidebar-root-end]");
    if (rootEnd) return { target: { kind: "root-end" }, key: "root-end", side: "after", folderHover: null };
    const folderNode = element.closest<HTMLElement>("[data-sidebar-folder-id]");
    if (folderNode) {
      const folder = state.folders.find((entry) => entry.id === folderNode.dataset.sidebarFolderId);
      if (folder) return { target: { kind: "folder", id: folder.id, intent: item.kind === "space" ? "inside" : "insert", side: sideOf(folderNode) }, key: "folder:" + folder.id, side: sideOf(folderNode), folderHover: item.kind === "space" ? folder : null };
    }
    const spaceNode = element.closest<HTMLElement>("[data-sidebar-drop-space]");
    if (spaceNode) {
      const id = spaceNode.dataset.sidebarDropSpace ?? "";
      const folderId = spaceNode.dataset.sidebarSpaceFolderId || null;
      if (item.kind === "folder" && folderId) {
        const folder = state.folders.find((entry) => entry.id === folderId);
        if (folder) return { target: { kind: "folder", id: folder.id, intent: "insert", side: sideOf(spaceNode) }, key: "folder:" + folder.id, side: sideOf(spaceNode), folderHover: null };
      }
      if (id) return { target: { kind: "space", id, folderId, side: sideOf(spaceNode) }, key: "space:" + id, side: sideOf(spaceNode), folderHover: null };
    }
    if (element.closest('[data-vellum="space-folders"]')) return { target: { kind: "root-end" }, key: "root-end", side: "after", folderHover: null };
    return null;
  };
  const persistDrop = (item: SidebarDrag, target: Parameters<typeof dropSidebarItem>[2]) => { let next = dropSidebarItem(state, item, target); const destinationFolderId = target.kind === "folder" && target.intent === "inside" ? target.id : target.kind === "space" ? target.folderId ?? null : null; if (item.kind === "space" && destinationFolderId) next = { ...next, folders: next.folders.map((folder) => folder.id === destinationFolderId ? { ...folder, expanded: true } : folder) }; void save(next).catch(() => undefined).finally(clearFeedback); };
  const startPointerDrag = (event: React.PointerEvent<HTMLElement>, item: SidebarDrag) => {
    if (event.button !== 0 || !event.isPrimary || (event.target as HTMLElement).closest(".space-menu-trigger, .sidebar-folder-name-input")) return;
    const startX = event.clientX; const startY = event.clientY; const pointerId = event.pointerId; let active = false;
    const cancel = () => { window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", cancel, true); window.removeEventListener("keydown", keyDown, true); if (active) clearFeedback(); };
    const updateTarget = (x: number, y: number) => {
      const result = targetAt(item, x, y);
      if (!result) { setOver(null); if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); hoverTimer.current = null; hoverFolderRef.current = null; return null; }
      setOver(result.key); setDropSide(result.side);
      const folder = result.folderHover;
      if (folder && !folder.expanded && dragExpandedId !== folder.id && hoverFolderRef.current !== folder.id) {
        if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
        hoverFolderRef.current = folder.id;
        hoverTimer.current = window.setTimeout(() => { setDragExpandedId(folder.id); hoverTimer.current = null; }, 650);
      } else if (!folder && hoverTimer.current !== null) { window.clearTimeout(hoverTimer.current); hoverTimer.current = null; hoverFolderRef.current = null; }
      return result;
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      if (!active && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) >= 5) {
        active = true; movedRef.current = true; draggingRef.current = item; setDragKind(item.kind); document.body.classList.add("is-dragging-sidebar-item"); window.dispatchEvent(new CustomEvent("vellum:internal-drag-start", { detail: { kind: item.kind, id: item.id, type: INTERNAL_DRAG_TYPES[item.kind] } }));
      }
      if (active) { pointer.preventDefault(); updateTarget(pointer.clientX, pointer.clientY); }
    };
    const up = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", cancel, true); window.removeEventListener("keydown", keyDown, true);
      if (active) {
        pointer.preventDefault(); const result = updateTarget(pointer.clientX, pointer.clientY);
        if (result) persistDrop(item, result.target); else clearFeedback();
        window.setTimeout(() => { movedRef.current = false; }, 0);
      }
    };
    const keyDown = (key: KeyboardEvent) => { if (key.key === "Escape" && active) { key.preventDefault(); key.stopPropagation(); cancel(); movedRef.current = false; } };
    window.addEventListener("pointermove", move, true); window.addEventListener("pointerup", up, true); window.addEventListener("pointercancel", cancel, true); window.addEventListener("keydown", keyDown, true);
  };
  const folderNodes = [...state.folders].sort((a, b) => a.order - b.order).map((folder) => {
    const folderTargetClass = over === "folder:" + folder.id ? (dragKind === "space" ? "is-drop-inside" : `is-drop-${dropSide}`) : "";
    return <div key={folder.id} className="sidebar-folder-block" data-vellum="space-folder" data-space-folder-id={folder.id}>
      <div className={`sidebar-folder-row ${folderTargetClass}`} data-sidebar-folder-id={folder.id} onContextMenu={(event) => { event.preventDefault(); setFolderMenu(folder.id); }} onPointerDown={(event) => startPointerDrag(event, { kind: "folder", id: folder.id })}>
        {editingFolderId === folder.id ? <div className="sidebar-folder-toggle is-editing">{folder.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Folder size={14} /><input ref={folderNameInput} className="sidebar-folder-name-input" aria-label="Folder name" value={folderDraft} onChange={(event) => setFolderDraft(event.target.value)} onBlur={(event) => void finishRename(folder.id, event.currentTarget.value)} onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); void finishRename(folder.id, folderDraft); } else if (event.key === "Escape") { event.preventDefault(); setFolderDraft(folder.name); clearFolderEditing(); } }} /></div> : <button className="sidebar-folder-toggle" aria-label={`${folder.expanded ? "Collapse" : "Expand"} ${folder.name}`} aria-expanded={folder.expanded} onClick={(event) => { if (movedRef.current) { event.preventDefault(); event.stopPropagation(); movedRef.current = false; return; } void save({ ...state, folders: state.folders.map((item) => item.id === folder.id ? { ...item, expanded: !item.expanded } : item) }).catch(console.error); }}>{folder.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Folder size={14} /><span>{folder.name}</span></button>}
        <button className="icon-button space-menu-trigger" aria-label={`Options for folder ${folder.name}`} aria-haspopup="menu" aria-expanded={folderMenu === folder.id} onPointerDown={(event) => event.stopPropagation()} onClick={() => setFolderMenu(folderMenu === folder.id ? null : folder.id)}><EllipsisVertical size={15} /></button>{folderMenu === folder.id && <div className="split-menu-popover space-context-menu" role="menu"><button role="menuitem" onClick={() => { setFolderMenu(null); createInFolder(folder.id); }}>New Space here</button><button role="menuitem" onClick={() => { setFolderMenu(null); importInFolder(folder.id); }}>Import Space here…</button><button role="menuitem" onClick={() => { setFolderMenu(null); beginFolderRename(folder.id); }}>Rename folder…</button><button role="menuitem" onClick={() => { setFolderMenu(null); deleteFolder(folder.id); }}>Delete folder</button></div>}
      </div>{(folder.expanded || dragExpandedId === folder.id) && <div className="sidebar-folder-children">{spaceRows(folder.id).map((space) => renderSpace(space, folder.id))}</div>}</div>;
  });
  function renderSpace(space: Space, folderId: string | null) { const nested = folderId !== null; const targetClass = over === "space:" + space.id ? `is-drop-${dropSide}` : ""; return <div key={space.id} data-sidebar-drop-space={space.id} data-sidebar-space-folder-id={folderId ?? ""} className={`space-row-wrap ${nested ? "is-nested" : ""} ${targetClass}`} onPointerDown={(event) => startPointerDrag(event, { kind: "space", id: space.id })}><button className={"space-row " + (activeId === space.id && activeView.kind !== "global" ? "is-active" : "")} onClick={(event) => { if (movedRef.current) { event.preventDefault(); event.stopPropagation(); movedRef.current = false; return; } select(space.id); }}><span className="space-glyph">◇</span><span>{space.name}</span></button><button className="icon-button space-menu-trigger" aria-label={`Options for ${space.name}`} aria-haspopup="menu" aria-expanded={spaceMenu === space.id} onPointerDown={(event) => event.stopPropagation()} onClick={() => setSpaceMenu(spaceMenu === space.id ? null : space.id)}><EllipsisVertical size={15} /></button>{spaceMenu === space.id && <div className="split-menu-popover space-context-menu" role="menu"><button role="menuitem" onClick={() => { setSpaceMenu(null); exportSpace(space); }}>Export Space…</button><button role="menuitem" onClick={() => { setSpaceMenu(null); deleteSpace(space); }}>Delete Space…</button></div>}</div>; }
  const rootItems = [...state.folders.map((folder) => ({ kind: "folder" as const, id: folder.id, order: folder.order })), ...spaceRows(null).map((space) => ({ kind: "space" as const, id: space.id, order: placements.get(space.id)?.order ?? 0 }))].sort((a, b) => a.order - b.order);
  return <>{error && <div className="sidebar-folder-error" role="alert"><span>{error}</span><button className="icon-button" onClick={clearError} aria-label="Dismiss Space folder error"><X size={13} /></button></div>}<div className="space-list" data-vellum="space-folders">{ready && rootItems.map((item) => item.kind === "folder" ? folderNodes.find((node) => (node as React.ReactElement).key === item.id) : renderSpace(spaces.find((space) => space.id === item.id)!, null))}{dragKind === "space" && draggingRef.current && placements.get(draggingRef.current.id)?.folderId && <div className="sidebar-root-drop-target" data-sidebar-root-end>Move to Spaces</div>}</div></>;
}

function Global({ view, spaces, loading, create, select, shortcutPreferences, saveShortcuts, openStorageSpace, settingsOpen, closeSettings, settingsCloseBlocked, onSettingsBusyChange, theme, setTheme, material, setMaterial, backgroundOpacity, setBackgroundOpacity, blurLevel, setBlurLevel, resetBackground, activeThemeId, installedThemes, selectTheme, platform, appearanceMessage, reducedTransparency, activityTrackingEnabled, activityTrackingMessage, toggleActivityTracking, idleDetectionEnabled, idleThresholdMinutes, updateIdlePreferences, importTheme, removeTheme, exportTheme, exportThemeTemplate, cssSnippets, cssSnippetPreferences, importCssSnippet, refreshCssSnippets, openCssSnippetsFolder, toggleCssSnippet, moveCssSnippet, disableAllCssSnippets, configureCssSnippet, exportCssSnippet, removeCssSnippet, openWorkspace, openNote, openDocument, openTasks, openCalendar, createTask, createEvent, taskCreateRequest, onTaskCreateHandled, eventCreateRequest, onEventCreateHandled, searchTaskId, onSearchTaskHandled, searchEventId, onSearchEventHandled }: {
  view: GlobalView;
  shortcutPreferences: ShortcutPreferences;
  saveShortcuts: (value: ShortcutPreferences) => void;
  openStorageSpace: (id: string) => void;
  settingsOpen: boolean;
  closeSettings: () => void;
  settingsCloseBlocked: boolean;
  onSettingsBusyChange: (busy: boolean) => void;
  spaces: Space[];
  loading: boolean;
  create: () => void;
  select: (id: string) => void;
  theme: Theme;
  setTheme: (value: Theme) => void;
  material: Material;
  setMaterial: (value: Material) => void;
  backgroundOpacity: number;
  setBackgroundOpacity: (value: number) => void;
  blurLevel: number;
  setBlurLevel: (value: number) => void;
  resetBackground: () => void;
  activeThemeId: string;
  installedThemes: InstalledTheme[];
  selectTheme: (id: string) => void;
  platform: Platform;
  appearanceMessage: string | null;
  reducedTransparency: boolean;
  activityTrackingEnabled: boolean;
  activityTrackingMessage: string | null;
  toggleActivityTracking: (enabled: boolean) => void;
  idleDetectionEnabled: boolean;
  idleThresholdMinutes: ActivityTrackingPreferences["idleThresholdMinutes"];
  updateIdlePreferences: (enabled: boolean, thresholdMinutes: ActivityTrackingPreferences["idleThresholdMinutes"]) => Promise<void>;
  importTheme: () => void;
  removeTheme: (id: string) => void;
  exportTheme: (id: string) => void;
  exportThemeTemplate: () => void;
  cssSnippets: UserCssSnippet[];
  cssSnippetPreferences: UserCssSnippetsPreferences;
  importCssSnippet: () => void;
  refreshCssSnippets: () => void;
  openCssSnippetsFolder: () => void;
  toggleCssSnippet: (id: string, enabled: boolean) => void;
  moveCssSnippet: (id: string, offset: -1 | 1) => void;
  disableAllCssSnippets: () => void;
  configureCssSnippet: (id: string) => void;
  exportCssSnippet: (id: string, includeValues: boolean) => void;
  removeCssSnippet: (id: string) => void;
  openWorkspace: (space: Space, id: string) => void;
  openNote: (note: Note) => void;
  openDocument: (document: ManagedDocument) => void;
  openTasks: () => void;
  openCalendar: () => void;
  createTask: () => void;
  createEvent: () => void;
  taskCreateRequest: number;
  onTaskCreateHandled: () => void;
  eventCreateRequest: number;
  onEventCreateHandled: () => void;
  searchTaskId: string | null;
  onSearchTaskHandled: () => void;
  searchEventId: string | null;
  onSearchEventHandled: () => void;
}) {
  type SettingsSection = "general" | "appearance" | "editor" | "shortcuts" | "storage" | "backup" | "configuration" | "about";
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [themeMenu, setThemeMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [cssSnippetMenu, setCssSnippetMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!themeMenu && !cssSnippetMenu) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest(".theme-card-menu, .theme-card-menu-trigger")) setThemeMenu(null);
      if (!target?.closest(".css-snippet-menu, .css-snippet-menu-trigger")) setCssSnippetMenu(null);
    };
    const closeEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { setThemeMenu(null); setCssSnippetMenu(null); } };
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeEscape);
    return () => { window.removeEventListener("pointerdown", closeOutside); window.removeEventListener("keydown", closeEscape); };
  }, [themeMenu, cssSnippetMenu]);
  useEffect(() => {
    const showActivitySettings = () => setSettingsSection("general");
    window.addEventListener("vellum:open-activity-settings", showActivitySettings);
    return () => window.removeEventListener("vellum:open-activity-settings", showActivitySettings);
  }, []);
  const selectedTheme = installedThemes.find((item) => item.id === activeThemeId);
  const colorModes = selectedTheme?.colorModes ?? ["light", "dark", "system"];
  const settingsCategories: { id: SettingsSection; label: string; icon: typeof Bell }[] = [
    { id: "general", label: "General", icon: Bell }, { id: "appearance", label: "Appearance", icon: Palette },
    { id: "editor", label: "Editor", icon: Type }, { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
    { id: "storage", label: "Storage", icon: HardDrive }, { id: "backup", label: "Backup & Restore", icon: Archive },
    { id: "configuration", label: "Configuration", icon: SlidersHorizontal }, { id: "about", label: "About", icon: Info },
  ];
  const settingsOverlay = settingsOpen ? <SettingsModal close={closeSettings} closeDisabled={settingsCloseBlocked}>
    <header className="settings-modal-header"><h2 id="settings-dialog-title">Settings</h2><button className="icon-button settings-modal-close" aria-label="Close Settings" title="Close Settings" disabled={settingsCloseBlocked} onClick={closeSettings}><X size={16} strokeWidth={1.7} /></button></header>
    <div className="settings-modal-body">
      <aside className="sidebar settings-navigation-sidebar"><div className="sidebar-content settings-navigation-content"><nav className="navigation-list settings-navigation" aria-label="Settings categories">{settingsCategories.map(({ id, label: categoryLabel, icon: Icon }) => <Nav key={id} icon={<Icon size={15} strokeWidth={1.7} aria-hidden="true" />} label={categoryLabel} active={settingsSection === id} onClick={() => setSettingsSection(id)} />)}</nav></div></aside>
      <div className="settings-content" role="region" aria-label={settingsCategories.find((category) => category.id === settingsSection)?.label} data-settings-section={settingsSection}>
        {settingsSection === "general" && <><NotificationsSettings />
          <section className="setting-group activity-tracking-settings"><h2>Activity tracking</h2><p>Record time spent studying in a Space workspace, note, or document.</p><label className="activity-tracking-toggle"><input type="checkbox" checked={activityTrackingEnabled} onChange={(event) => void toggleActivityTracking(event.target.checked)} /><span>Track study sessions automatically</span></label><div className="activity-idle-controls"><label className="activity-tracking-toggle"><input type="checkbox" checked={idleDetectionEnabled} disabled={!activityTrackingEnabled} onChange={(event) => void updateIdlePreferences(event.target.checked, idleThresholdMinutes)} /><span>Pause after inactivity</span></label><label className="activity-idle-threshold">After<select value={idleThresholdMinutes} disabled={!activityTrackingEnabled || !idleDetectionEnabled} onChange={(event) => void updateIdlePreferences(idleDetectionEnabled, Number(event.target.value) as ActivityTrackingPreferences["idleThresholdMinutes"])}>{[1, 3, 5, 10, 15, 30].map((minutes) => <option key={minutes} value={minutes}>{minutes} {minutes === 1 ? "minute" : "minutes"}</option>)}</select></label></div>{activityTrackingMessage && <p className="appearance-note" role="status">{activityTrackingMessage}</p>}</section>
        </>}
        {settingsSection === "appearance" && <>{appearanceMessage && <p className="status-message" role="status">{appearanceMessage}</p>}
          <section className="settings-appearance-section appearance-color-mode" data-vellum="settings-appearance-section"><h2>Color mode</h2><div className="color-mode-grid">{(["light", "dark", "system"] as const).map((mode) => <button key={mode} className={"color-mode-card " + (theme === mode ? "is-active" : "")} disabled={!colorModes.includes(mode)} onClick={() => setTheme(mode)} aria-pressed={theme === mode}><span className={"mode-preview mode-preview-" + mode} aria-hidden="true"><i /><i /><i /></span><span className="mode-label">{mode === "light" ? <Sun size={14} /> : mode === "dark" ? <Moon size={14} /> : <Layers size={14} />}{label(mode)}</span>{theme === mode && <Check size={14} className="mode-check" />}</button>)}</div></section>
          <section className="settings-appearance-section installed-themes" data-vellum="settings-appearance-section"><div className="appearance-section-heading"><div><h2>Installed themes</h2><p>Theme appearance stays separate from your content and layouts.</p></div><div className="theme-actions"><button className="text-action" onClick={exportThemeTemplate}>Create theme template</button><button className="button quiet" onClick={importTheme}>Import theme…</button></div></div><div className="theme-gallery">{[{ id: DEFAULT_THEME_ID, name: "Vellum Default", version: "Default", previewUrl: "/themes/vellum-preview.png", description: "The original neutral Vellum appearance.", installed: false }, ...installedThemes].map((item) => <article key={item.id} className={"theme-card " + (activeThemeId === item.id ? "is-active" : "")} data-theme-id={item.id} onContextMenu={(event) => { if (!item.installed) return; event.preventDefault(); event.stopPropagation(); setThemeMenu({ id: item.id, x: event.clientX, y: event.clientY }); }}><div className="theme-card-select" role="button" tabIndex={0} onClick={() => selectTheme(item.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectTheme(item.id); } }} aria-label={"Apply " + item.name}><span className="theme-card-preview">{item.previewUrl ? <img draggable={false} src={item.previewUrl} alt={item.name + " interface preview"} /> : <span className="theme-preview-placeholder" />}{activeThemeId === item.id && <span className="theme-active-check" title="Active theme" aria-label="Active theme"><Check size={12} /></span>}</span><span className="theme-card-meta"><strong>{item.name}</strong><small>Version {item.version}</small>{item.id !== DEFAULT_THEME_ID && <button className="icon-button theme-card-menu-trigger" title="Theme options" aria-label="Theme options" aria-haspopup="menu" aria-expanded={themeMenu?.id === item.id} onClick={(event) => { event.preventDefault(); event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); setThemeMenu((current) => current?.id === item.id ? null : { id: item.id, x: rect.right, y: rect.bottom }); }}><EllipsisVertical size={16} /></button>}</span></div></article>)}</div>{themeMenu && <div className="theme-card-menu" role="menu" style={{ left: Math.max(8, Math.min(themeMenu.x, window.innerWidth - 180)), top: Math.max(8, Math.min(themeMenu.y, window.innerHeight - 120)) }}><button role="menuitem" onClick={() => { if (activeThemeId !== themeMenu.id) selectTheme(themeMenu.id); setThemeMenu(null); }}>Apply theme</button><button role="menuitem" onClick={() => { exportTheme(themeMenu.id); setThemeMenu(null); }}>Export theme…</button><button role="menuitem" onClick={() => setThemeMenu(null)}>Show in Finder or File Explorer</button><button role="menuitem" onClick={() => { removeTheme(themeMenu.id); setThemeMenu(null); }}>Remove theme</button></div>}</section>
          <section className="settings-appearance-section user-css-snippets" data-vellum="settings-appearance-section"><div className="appearance-section-heading"><div><h2>User CSS snippets</h2><p>Local CSS overrides load above the active theme.</p></div><div className="snippet-toolbar"><button className="text-action" disabled={!cssSnippetPreferences.items.some((item) => item.enabled)} onClick={disableAllCssSnippets}>Disable all</button><button className="icon-button" onClick={refreshCssSnippets} aria-label="Refresh snippets" title="Refresh snippets"><RefreshCw size={14} /></button><button className="icon-button" onClick={openCssSnippetsFolder} aria-label="Open snippets folder" title="Open snippets folder"><FolderOpen size={14} /></button><button className="button quiet" onClick={importCssSnippet}>Import CSS…</button></div></div>{cssSnippets.length === 0 ? <p className="snippet-empty">No CSS snippets installed.</p> : <div className="snippet-list">{sortCssSnippets(cssSnippets, cssSnippetPreferences).map((snippet, index, ordered) => { const preference = cssSnippetPreferences.items.find((item) => item.id === snippet.id); const isConfigurable = Boolean(snippet.manifest && snippet.manifest.parameters.length > 0); return <div key={snippet.id} className="css-snippet-row" data-snippet-id={snippet.id}><label className="css-snippet-toggle"><input type="checkbox" checked={preference?.enabled ?? false} onChange={(event) => toggleCssSnippet(snippet.id, event.target.checked)} /><i aria-hidden="true" /><span>{snippet.manifest?.name ?? snippet.fileName}</span></label><div className="css-snippet-row-actions">{isConfigurable && <button className="icon-button css-snippet-config-trigger" title={`Configure ${snippet.manifest?.name ?? snippet.fileName}`} aria-label={`Configure ${snippet.manifest?.name ?? snippet.fileName}`} onClick={() => configureCssSnippet(snippet.id)}><SlidersHorizontal size={15} /></button>}<button className="icon-button css-snippet-menu-trigger" title="Snippet options" aria-label={`Options for ${snippet.fileName}`} aria-haspopup="menu" aria-expanded={cssSnippetMenu?.id === snippet.id} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setCssSnippetMenu((current) => current?.id === snippet.id ? null : { id: snippet.id, x: rect.right, y: rect.bottom }); }}><EllipsisVertical size={16} /></button></div>{cssSnippetMenu?.id === snippet.id && <div className="css-snippet-menu" role="menu" style={{ left: Math.max(8, Math.min(cssSnippetMenu.x, window.innerWidth - 208)), top: Math.max(8, Math.min(cssSnippetMenu.y, window.innerHeight - 190)) }}>{isConfigurable && <button role="menuitem" onClick={() => { configureCssSnippet(snippet.id); setCssSnippetMenu(null); }}>Configure…</button>}<button role="menuitem" disabled={index === 0} onClick={() => { moveCssSnippet(snippet.id, -1); setCssSnippetMenu(null); }}>Move earlier</button><button role="menuitem" disabled={index === ordered.length - 1} onClick={() => { moveCssSnippet(snippet.id, 1); setCssSnippetMenu(null); }}>Move later</button><button role="menuitem" onClick={() => { exportCssSnippet(snippet.id, false); setCssSnippetMenu(null); }}>Export…</button>{isConfigurable && <button role="menuitem" onClick={() => { exportCssSnippet(snippet.id, true); setCssSnippetMenu(null); }}>Export with customized values…</button>}<button role="menuitem" onClick={() => { refreshCssSnippets(); setCssSnippetMenu(null); }}>Refresh snippets</button><button role="menuitem" onClick={() => { removeCssSnippet(snippet.id); setCssSnippetMenu(null); }}>Remove snippet</button></div>}</div>; })}</div>}</section>
          <section className="settings-appearance-section background-settings subdued" data-vellum="settings-appearance-section"><div className="appearance-section-heading"><h2>Window appearance</h2><button className="text-action" onClick={resetBackground}>Reset to theme defaults</button></div><label className="translucency-toggle"><span><strong>Translucent window</strong></span><input type="checkbox" checked={material === "translucent"} disabled={platform === "other" || reducedTransparency} onChange={(event) => setMaterial(event.target.checked ? "translucent" : "solid")} /><i aria-hidden="true" /></label><label className="appearance-slider"><span>Opacity <output>{Math.round(backgroundOpacity * 100)}%</output></span><input aria-label="Background opacity" type="range" min="0" max="100" step="1" value={Math.round(backgroundOpacity * 100)} onChange={(event) => setBackgroundOpacity(Number(event.target.value) / 100)} /></label><label className="appearance-slider"><span>Blur <output>{Number(blurLevel.toFixed(1))}px</output></span><input aria-label="Background blur" type="range" min="0" max="20" step="0.1" value={blurLevel} onChange={(event) => setBlurLevel(Number(event.target.value))} /></label>{reducedTransparency && <p className="appearance-note" role="status">Your system accessibility setting disables transparency.</p>}{appearanceMessage && <p className="appearance-note" role="status">{appearanceMessage}</p>}</section>
        </>}
        {settingsSection === "editor" && <EditorSettings />}
        {settingsSection === "shortcuts" && <ShortcutsSettings preferences={shortcutPreferences} platform={platform} save={saveShortcuts} />}
        {settingsSection === "storage" && <StorageSettings openSpace={openStorageSpace} />}
        {settingsSection === "backup" && <section className="setting-group library-backup-settings"><div className="appearance-section-heading"><div><h2>Backup &amp; Restore</h2><p>Create or restore a portable backup of your library.</p></div><div className="theme-actions"><button className="button quiet" disabled={platform !== "macos" || settingsCloseBlocked} onClick={() => window.dispatchEvent(new Event("vellum:open-restore-dialog"))}>Restore backup…</button><button className="button" disabled={platform !== "macos" || settingsCloseBlocked} onClick={() => window.dispatchEvent(new Event("vellum:open-backup-dialog"))}>Create backup…</button></div></div><p className="library-backup-limit-note">Referenced external documents are not copied automatically. The previous library is retained after a restore.</p>{platform !== "macos" && <p className="appearance-note" role="status">Library backup creation and restore are currently available on macOS only.</p>}</section>}
        {settingsSection === "configuration" && <ConfigurationSchemesSettings spaces={spaces} shortcuts={shortcutPreferences} onBusyChange={onSettingsBusyChange} />}
        {settingsSection === "about" && <AboutSettings />}
      </div>
    </div>
  </SettingsModal> : null;
  if (view === "settings") return settingsOverlay;
  if (view === "statistics") return <><StatisticsView spaces={spaces} trackingEnabled={activityTrackingEnabled} openTrackingSettings={() => window.dispatchEvent(new Event("vellum:open-activity-settings"))} />{settingsOverlay}</>;
  if (view === "library") return <><section className="page"><GlobalLibrary spaces={spaces} openNote={openNote} openDocument={openDocument} /></section>{settingsOverlay}</>;
  if (view === "tasks") return <><section className="page"><TasksView spaceId={null} spaces={spaces} showHeader composerRequest={taskCreateRequest} onComposerRequestHandled={onTaskCreateHandled} focusTaskId={searchTaskId} onFocusTaskHandled={onSearchTaskHandled} /></section>{settingsOverlay}</>;
  if (view === "calendar") return <><section className="page calendar-page"><CalendarView spaceId={null} spaces={spaces} createRequest={eventCreateRequest} onCreateRequestHandled={onEventCreateHandled} focusEventId={searchEventId} onFocusEventHandled={onSearchEventHandled} /></section>{settingsOverlay}</>;
  if (view !== "home") return <><Placeholder title={label(view)} />{settingsOverlay}</>;
  return <><section className="page">{loading ? <p className="empty-state">Loading Spaces…</p> : <DashboardView scope={{ kind: "global" }} spaces={spaces} openSpace={select} openWorkspace={openWorkspace} openNote={openNote} openDocument={openDocument} openTasks={openTasks} openCalendar={openCalendar} createSpace={create} createTask={createTask} createEvent={createEvent} trackingEnabled={activityTrackingEnabled} />}</section>{settingsOverlay}</>;
}
function SpaceHome({ space, spaces, section, setSection, open, openWorkspaceById, openNote, openDocument }: { space: Space; spaces: Space[]; section: SpaceSection; setSection: (id: SpaceSection) => void; open: () => void; openWorkspaceById: (id: string) => void; openNote: (note: Note, editTitle?: boolean) => void; openDocument: (document: ManagedDocument) => void }) {
  const [composerRequest, setComposerRequest] = useState(0);
  const [eventComposerRequest, setEventComposerRequest] = useState(0);
  useEffect(() => { setComposerRequest(0); setEventComposerRequest(0); }, [space.id]);
  const goToTasks = (create = false) => {
    if (create) setComposerRequest((request) => request + 1);
    setSection("tasks");
  };
  const goToCalendar = (create = false) => {
    if (create) setEventComposerRequest((request) => request + 1);
    setSection("calendar");
  };
  return (
    <section className="page">
      <PageHeader title={space.name} extra={<><button className="text-action resume-workspace" onClick={open}><Play size={14} />Continue Workspace</button><button className="text-action" onClick={open}>Open workspace</button></>} />
      <div className="context-tabs">{sections.map((id) => <button className={section === id ? "is-active" : ""} key={id} onClick={() => setSection(id)}>{label(id)}</button>)}</div>
      {section === "overview" ? <DashboardView key={space.id} scope={{ kind: "space", spaceId: space.id }} spaces={spaces} openSpace={() => undefined} openWorkspace={(target, id) => { if (target.id === space.id) openWorkspaceById(id); }} openNote={openNote} openDocument={openDocument} openTasks={() => goToTasks()} openCalendar={() => goToCalendar()} createSpace={() => undefined} createTask={() => goToTasks(true)} createEvent={() => goToCalendar(true)} />
        : section === "workspaces" ? <WorkspacesBrowser spaceId={space.id} openWorkspace={openWorkspaceById} />
          : section === "notes" ? <NotesBrowser spaceId={space.id} spaceName={space.name} openNote={openNote} />
            : section === "documents" ? <DocumentsBrowser spaceId={space.id} openDocument={openDocument} />
              : section === "tasks" ? <TasksView key={space.id} spaceId={space.id} spaces={spaces} composerRequest={composerRequest} onComposerRequestHandled={() => setComposerRequest(0)} />
                : section === "calendar" ? <CalendarView key={space.id} spaceId={space.id} spaces={spaces} createRequest={eventComposerRequest} onCreateRequestHandled={() => setEventComposerRequest(0)} />
                  : <Placeholder title={label(section)} />}
    </section>
  );
}
function StandaloneNoteEditor({ note, editTitle, back }: { note: Note; editTitle: boolean; back: () => void }) {
  const [document, setDocument] = useState(note);
  const documentRef = useRef(note);
  const revisionRef = useRef(0);
  const saveTimer = useRef<number | null>(null);

  useEffect(() => {
    const pending = pendingNotes.get(note.id);
    documentRef.current = pending ? { ...note, content: pending.content } : note;
    revisionRef.current = pending?.revision ?? 0;
    setDocument(documentRef.current);
  }, [note]);
  useEffect(() => () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      const current = documentRef.current;
      void pendingNotes.save(current.id).catch((error) => console.error("Unable to save note on close:", error));
    }
  }, []);

  const persist = useCallback(async (id: string, revision: number, permit?: import("./data/snapshotPreparation").FlushPermit) => {
    const current = documentRef.current;
    if (current.id !== id || revisionRef.current !== revision) return;
    const saved = await pendingNotes.save(id, permit);
    if (!saved || documentRef.current.id !== id || revisionRef.current !== revision) return;
    documentRef.current = { ...documentRef.current, updatedAt: saved.updatedAt };
    setDocument(documentRef.current);
  }, []);
  const save = useCallback((content: string) => {
    const next = { ...documentRef.current, content };
    documentRef.current = next;
    setDocument(next);
    const revision = pendingNotes.stage(next.id, content).revision;
    revisionRef.current = revision;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = null; void persist(next.id, revision).catch((error) => console.error("Unable to save note:", error)); }, 500);
  }, [persist]);
  const rename = async (title: string) => {
    const renamed = await notesRepository.rename(documentRef.current.id, title);
    documentRef.current = { ...documentRef.current, title: renamed.title, updatedAt: renamed.updatedAt };
    setDocument(documentRef.current);
  };
  useEffect(() => {
    const flushForExport = (event: Event) => {
      if (!(event instanceof CustomEvent) || (!event.detail?.allSpaces && event.detail?.spaceId !== note.spaceId) || typeof event.detail.waitUntil !== "function") return;
      event.detail.waitUntil((async () => {
        if (saveTimer.current !== null) { window.clearTimeout(saveTimer.current); saveTimer.current = null; }
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const revision = revisionRef.current;
          await persist(documentRef.current.id, revision, event.detail.permit);
          if (revisionRef.current === revision) return;
        }
        throw new Error("A note kept changing while export was preparing. Try again after editing stops.");
      })());
    };
    window.addEventListener("vellum:flush-space-export", flushForExport);
    return () => window.removeEventListener("vellum:flush-space-export", flushForExport);
  }, [note.spaceId, persist]);
  return <section className="standalone-note"><header className="standalone-note-toolbar"><button className="text-action" onClick={back}>← Notes</button><span>Notes</span><span>›</span><span>{document.title}</span></header><div className="standalone-note-canvas"><NoteEditor key={document.id} noteId={document.id} spaceId={document.spaceId} title={document.title} content={document.content} onChange={save} onRename={rename} startTitleEdit={editTitle} onTitleEditStarted={() => undefined} /></div></section>;
}
function StandaloneDocumentViewer({ document: initialDocument, initialPage, back }: { document: ManagedDocument; initialPage: number | null; back: () => void }) {
  const [document, setDocument] = useState(initialDocument);
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setDocument(initialDocument); setRenaming(false); setMenuOpen(false); setError(null); }, [initialDocument]);
  const openExternally = async () => { setOpening(true); setError(null); try { await documentsRepository.openExternally(document.id); } catch (reason) { setError(message(reason)); } finally { setOpening(false); } };
  const isPdf = document.fileType.toLocaleLowerCase() === "pdf";
  return <section className="standalone-note standalone-document"><header className="standalone-note-toolbar"><button className="icon-button" onClick={back} aria-label="Back to Documents"><ArrowLeft size={16} /></button><span>Documents</span><span>›</span>{renaming ? <InlineResourceRename resource={{ id: document.id, title: document.title, kind: isPdf ? "pdf" : "document", fileType: document.fileType }} onRenamed={(title) => { setDocument((current) => ({ ...current, title })); setRenaming(false); }} onCancel={() => setRenaming(false)} /> : <span>{document.title}</span>}<div className="standalone-document-actions"><button className="icon-button" onClick={() => setMenuOpen((open) => !open)} aria-label="Document options" aria-haspopup="menu" aria-expanded={menuOpen}><MoreHorizontal size={16} /></button>{menuOpen && <div className="split-menu-popover standalone-document-menu" role="menu"><button role="menuitem" onClick={() => { setRenaming(true); setMenuOpen(false); }}><Pencil size={14} aria-hidden="true" />Rename</button></div>}</div></header>{error && <p className="status-message" role="alert">{error}</p>}{isPdf ? <div className="standalone-document-canvas"><PdfViewer documentId={document.id} title={document.title} readingState={initialPage ? { pdfPage: initialPage } : undefined} /></div> : <div className="standalone-document-unavailable"><p>{document.title}</p><span>Preview is not available for this document type.</span><button className="button quiet" onClick={() => void openExternally()} disabled={opening}>{opening ? "Opening…" : "Open Externally"}</button></div>}</section>;
}
function SettingsModal({ children, close, closeDisabled }: { children: React.ReactNode; close: () => void; closeDisabled: boolean }) {
  return <OverlayPortal className="settings-overlay-backdrop" label="Settings" dismiss={closeDisabled ? undefined : close}>
    <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-dialog-title" tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>{children}</section>
  </OverlayPortal>;
}
function Modal({ children, close }: { children: React.ReactNode; close: () => void }) { return <OverlayPortal className="modal-backdrop" dismiss={close} dismissOnBackdrop><section className="dialog" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>{children}</section></OverlayPortal>; }
function PageHeader({ title, extra }: { title: string; extra?: React.ReactNode }) { return <header className="page-header"><h1>{title}</h1>{extra}</header>; } function Placeholder({ title }: { title: string }) { return <div className="placeholder-page"><PageHeader title={title} /><p>This view is ready for local content.</p></div>; }
async function createInitialWorkspace(spaceId: string, name: string) {
  const workspace = await workspaceRepository.createWorkspace(spaceId, name);
  try {
    return await workspaceRepository.saveWorkspaceState(workspace.id, { version: 1, stateJson: createEmptyWorkspaceStateJson() });
  } catch (reason) {
    await workspaceRepository.deleteWorkspace(workspace.id).catch(() => undefined);
    throw reason;
  }
}
function includeDiscoveredSnippets(snippets: UserCssSnippet[], preferences: UserCssSnippetsPreferences): UserCssSnippetsPreferences {
  const available = new Set(snippets.map((snippet) => snippet.id));
  const items = preferences.items.filter((item) => available.has(item.id));
  const known = new Set(items.map((item) => item.id));
  for (const snippet of snippets) {
    if (known.has(snippet.id)) continue;
    items.push({ id: snippet.id, enabled: false, order: items.length ? Math.max(...items.map((item) => item.order)) + 1 : 0 });
  }
  return { version: 1, items: [...items].sort((left, right) => left.order - right.order).map((item, order) => ({ ...item, order })) };
}
function sortCssSnippets(snippets: UserCssSnippet[], preferences: UserCssSnippetsPreferences): UserCssSnippet[] {
  const order = new Map(preferences.items.map((item) => [item.id, item.order]));
  return [...snippets].sort((left, right) => (order.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.id) ?? Number.MAX_SAFE_INTEGER) || left.fileName.localeCompare(right.fileName));
}
function moveSnippetPreference(snippets: UserCssSnippet[], preferences: UserCssSnippetsPreferences, id: string, offset: -1 | 1): UserCssSnippetsPreferences {
  const normalized = includeDiscoveredSnippets(snippets, preferences);
  const items = [...normalized.items].sort((left, right) => left.order - right.order);
  const index = items.findIndex((item) => item.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= items.length) return normalized;
  [items[index], items[target]] = [items[target], items[index]];
  return { version: 1, items: items.map((item, order) => ({ ...item, order })) };
}
function label(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); } function message(value: unknown) { return value instanceof Error ? value.message : String(value); } function diagnosticMessage(value: unknown) { if (typeof value === "string") return value; if (value instanceof Error) return value.stack ?? value.message; try { return JSON.stringify(value); } catch { return String(value); } }
