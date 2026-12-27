import { invoke } from "./persistenceInvoke.ts";

export type ViewGroupBy = "none" | "dueDate" | "space" | "priority" | "status";
export type ViewSortBy = "dueDate" | "priority" | "title" | "createdAt";
export type ViewDensity = "compact" | "comfortable";
export type CalendarTimeFormat = "system" | "12-hour" | "24-hour";

export type CalendarViewPreferences = {
  version: 1;
  defaultView: "month" | "week" | "day";
  density: ViewDensity;
  showWeekends: boolean;
  showWeekNumbers: boolean;
  startHour: number;
  endHour: number;
  timeFormat: CalendarTimeFormat;
  showEvents: boolean;
  showTaskDeadlines: boolean;
  showScheduledTasks: boolean;
  spaceFilter: string;
};

export const DEFAULT_CALENDAR_VIEW_PREFERENCES: CalendarViewPreferences = {
  version: 1,
  defaultView: "month",
  density: "comfortable",
  showWeekends: true,
  showWeekNumbers: false,
  startHour: 8,
  endHour: 20,
  timeFormat: "system",
  showEvents: true,
  showTaskDeadlines: true,
  showScheduledTasks: true,
  spaceFilter: "all",
};

export type ViewPreferences = {
  version: 1;
  groupBy: ViewGroupBy;
  sortBy: ViewSortBy;
  sortDirection: "ascending" | "descending";
  density: ViewDensity;
  visible: { dueDate: boolean; priority: boolean; space: boolean; description: boolean };
  showCompleted: boolean;
};

export const DEFAULT_TASK_VIEW_PREFERENCES: ViewPreferences = {
  version: 1,
  groupBy: "dueDate",
  sortBy: "dueDate",
  sortDirection: "ascending",
  density: "comfortable",
  visible: { dueDate: true, priority: true, space: true, description: true },
  showCompleted: false,
};

const pendingPreferenceWrites = new Set<Promise<void>>();
let preferenceWriteFailure: unknown;
export async function drainPreferenceWrites(): Promise<void> {
  while (pendingPreferenceWrites.size) await Promise.allSettled([...pendingPreferenceWrites]);
  if (preferenceWriteFailure !== undefined) {
    const failure = preferenceWriteFailure;
    preferenceWriteFailure = undefined;
    throw failure;
  }
}

export const viewPreferencesRepository = {
  async get<T>(key: string): Promise<Partial<T> | null> {
    const raw = await invoke<string | null>("get_view_preferences", { key });
    if (!raw) return null;
    try { return JSON.parse(raw) as Partial<T>; } catch { return null; }
  },
  save: <T,>(key: string, value: T) => {
    const write = invoke<void>("save_view_preferences", { key, value: JSON.stringify(value) });
    pendingPreferenceWrites.add(write);
    void write.then(() => pendingPreferenceWrites.delete(write), (error) => { pendingPreferenceWrites.delete(write); preferenceWriteFailure = error; });
    return write;
  },
};

export function mergeCalendarViewPreferences(value: Partial<CalendarViewPreferences> | null): CalendarViewPreferences {
  const merged = { ...DEFAULT_CALENDAR_VIEW_PREFERENCES, ...value };
  return {
    ...merged,
    startHour: Number.isInteger(merged.startHour) ? Math.min(23, Math.max(0, merged.startHour)) : DEFAULT_CALENDAR_VIEW_PREFERENCES.startHour,
    endHour: Number.isInteger(merged.endHour) ? Math.min(24, Math.max(1, merged.endHour)) : DEFAULT_CALENDAR_VIEW_PREFERENCES.endHour,
  };
}

export function mergeViewPreferences(value: Partial<ViewPreferences> | null): ViewPreferences {
  return {
    ...DEFAULT_TASK_VIEW_PREFERENCES,
    ...value,
    visible: { ...DEFAULT_TASK_VIEW_PREFERENCES.visible, ...value?.visible },
  };
}
