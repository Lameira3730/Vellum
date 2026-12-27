export const DASHBOARD_LAYOUT_VERSION = 1 as const;
export const DASHBOARD_GRID_COLUMNS = 12;
export const DASHBOARD_GRID_MAX_START_ROW = 10_000;

export type DashboardWidgetType =
  | "continueWorking"
  | "upcomingTasks"
  | "agenda"
  | "recentNotes"
  | "recentDocuments"
  | "favorites"
  | "spaces"
  | "quickActions"
  | "studyTime"
  | "studyStreak"
  | "studyGoalProgress"
  | "studyActivityChart"
  | "activityHeatmap"
  | "recentStudySessions";
export type DashboardStudyPeriod = "today" | "thisWeek" | "thisMonth" | "thisYear" | "allTime";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = Record<string, JsonValue>;
export type GridPosition = { x: number; y: number; width: number; height: number };
export type WidgetSizeLimits = { minWidth: number; maxWidth: number; minHeight: number; maxHeight: number };

export type DashboardWidgetConfigurationMap = {
  continueWorking: WidgetCommonConfiguration & { showWorkspaceName: boolean };
  upcomingTasks: WidgetCommonConfiguration & { limit: number; includeDeadlines: boolean };
  agenda: WidgetCommonConfiguration & { days: number; includeTasks: boolean };
  recentNotes: WidgetCommonConfiguration & { limit: number };
  recentDocuments: WidgetCommonConfiguration & { limit: number };
  favorites: WidgetCommonConfiguration & { limit: number };
  spaces: WidgetCommonConfiguration & { limit: number; includeArchived: boolean };
  quickActions: WidgetCommonConfiguration & { showCreateTask: boolean; showCreateEvent: boolean };
  studyTime: WidgetCommonConfiguration & { period: DashboardStudyPeriod; showComparison: boolean };
  studyStreak: WidgetCommonConfiguration & { metric: "current" | "longest" };
  studyGoalProgress: WidgetCommonConfiguration & { goalId?: string; limit: number };
  studyActivityChart: WidgetCommonConfiguration & { period: DashboardStudyPeriod; aggregation: "daily" | "weekly" | "monthly" };
  activityHeatmap: WidgetCommonConfiguration & { months: 3 | 6 | 12 };
  recentStudySessions: WidgetCommonConfiguration & { limit: number };
};
export type WidgetCommonConfiguration = { title?: string; spaceId?: string };

export type DashboardWidgetInstance<T extends DashboardWidgetType = DashboardWidgetType> = {
  instanceId: string;
  type: T;
  position: GridPosition;
  configuration: DashboardWidgetConfigurationMap[T];
};

export type UnknownDashboardWidgetInstance = {
  instanceId: string;
  type: string;
  position: GridPosition;
  configuration: JsonObject;
};

export type DashboardWidget = DashboardWidgetInstance | UnknownDashboardWidgetInstance;
export type DashboardLayout = {
  schemaVersion: typeof DASHBOARD_LAYOUT_VERSION;
  widgets: DashboardWidget[];
};
export type DashboardScope = { kind: "global" } | { kind: "space"; spaceId: string };

export function dashboardPreferenceKey(scope: DashboardScope): string {
  return scope.kind === "global" ? "dashboard.global" : `dashboard.space.${scope.spaceId}`;
}

export type DashboardWidgetDefinition<T extends DashboardWidgetType> = {
  type: T;
  label: string;
  description: string;
  defaultPosition: GridPosition;
  sizeLimits: WidgetSizeLimits;
  defaultConfiguration: DashboardWidgetConfigurationMap[T];
  validateConfiguration: (value: unknown) => value is DashboardWidgetConfigurationMap[T];
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isLimit(value: unknown): value is number { return Number.isInteger(value) && typeof value === "number" && value >= 1 && value <= 20; }
function isBoolean(value: unknown): value is boolean { return typeof value === "boolean"; }
function isStudyPeriod(value: unknown): value is DashboardStudyPeriod { return value === "today" || value === "thisWeek" || value === "thisMonth" || value === "thisYear" || value === "allTime"; }
function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isObject(value) && Object.values(value).every(isJsonValue);
}
function configGuard<K extends keyof DashboardWidgetConfigurationMap>(keys: readonly string[], check: (value: Record<string, unknown>) => boolean): (value: unknown) => value is DashboardWidgetConfigurationMap[K] {
  return (value: unknown): value is DashboardWidgetConfigurationMap[K] => isObject(value)
    && Object.keys(value).every((key) => [...keys, "title", "spaceId"].includes(key))
    && (value.title === undefined || (typeof value.title === "string" && value.title.length <= 80))
    && (value.spaceId === undefined || typeof value.spaceId === "string")
    && check(value);
}

export const DASHBOARD_WIDGET_REGISTRY = {
  continueWorking: {
    type: "continueWorking", label: "Continue working", description: "Return to a recently opened workspace.", defaultPosition: { x: 0, y: 0, width: 6, height: 2 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 1, maxHeight: 5 }, defaultConfiguration: { showWorkspaceName: true },
    validateConfiguration: configGuard<"continueWorking">(["showWorkspaceName"], (value) => isBoolean(value.showWorkspaceName)),
  },
  upcomingTasks: {
    type: "upcomingTasks", label: "Upcoming tasks", description: "Pending work and approaching deadlines.", defaultPosition: { x: 6, y: 0, width: 6, height: 3 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 5, includeDeadlines: true },
    validateConfiguration: configGuard<"upcomingTasks">(["limit", "includeDeadlines"], (value) => isLimit(value.limit) && isBoolean(value.includeDeadlines)),
  },
  agenda: {
    type: "agenda", label: "Agenda", description: "Upcoming events and scheduled tasks.", defaultPosition: { x: 0, y: 2, width: 6, height: 4 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { days: 7, includeTasks: true },
    validateConfiguration: configGuard<"agenda">(["days", "includeTasks"], (value) => Number.isInteger(value.days) && typeof value.days === "number" && value.days >= 1 && value.days <= 31 && isBoolean(value.includeTasks)),
  },
  recentNotes: {
    type: "recentNotes", label: "Recent notes", description: "Notes you have recently edited.", defaultPosition: { x: 6, y: 3, width: 6, height: 3 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 5 },
    validateConfiguration: configGuard<"recentNotes">(["limit"], (value) => isLimit(value.limit)),
  },
  recentDocuments: {
    type: "recentDocuments", label: "Recent documents", description: "Recently updated library documents.", defaultPosition: { x: 0, y: 6, width: 6, height: 3 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 5 },
    validateConfiguration: configGuard<"recentDocuments">(["limit"], (value) => isLimit(value.limit)),
  },
  favorites: {
    type: "favorites", label: "Favorites", description: "Quick access to favorite notes, documents, and workspaces.", defaultPosition: { x: 6, y: 6, width: 6, height: 3 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 6 },
    validateConfiguration: configGuard<"favorites">(["limit"], (value) => isLimit(value.limit)),
  },
  spaces: {
    type: "spaces", label: "Spaces", description: "Quick access to your study Spaces.", defaultPosition: { x: 6, y: 6, width: 6, height: 3 }, sizeLimits: { minWidth: 3, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 8, includeArchived: false },
    validateConfiguration: configGuard<"spaces">(["limit", "includeArchived"], (value) => isLimit(value.limit) && isBoolean(value.includeArchived)),
  },
  quickActions: {
    type: "quickActions", label: "Quick actions", description: "Create a Space, task, or calendar event.", defaultPosition: { x: 0, y: 9, width: 12, height: 1 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 1, maxHeight: 2 }, defaultConfiguration: { showCreateTask: true, showCreateEvent: true },
    validateConfiguration: configGuard<"quickActions">(["showCreateTask", "showCreateEvent"], (value) => isBoolean(value.showCreateTask) && isBoolean(value.showCreateEvent)),
  },
  studyTime: {
    type: "studyTime", label: "Study time", description: "Active study time for a selected period.", defaultPosition: { x: 0, y: 10, width: 4, height: 2 }, sizeLimits: { minWidth: 3, maxWidth: 12, minHeight: 1, maxHeight: 4 }, defaultConfiguration: { period: "thisWeek", showComparison: true },
    validateConfiguration: configGuard<"studyTime">(["period", "showComparison"], (value) => isStudyPeriod(value.period) && isBoolean(value.showComparison)),
  },
  studyStreak: {
    type: "studyStreak", label: "Study streak", description: "Current or longest consecutive study streak.", defaultPosition: { x: 4, y: 10, width: 4, height: 2 }, sizeLimits: { minWidth: 3, maxWidth: 12, minHeight: 1, maxHeight: 3 }, defaultConfiguration: { metric: "current" },
    validateConfiguration: configGuard<"studyStreak">(["metric"], (value) => value.metric === "current" || value.metric === "longest"),
  },
  studyGoalProgress: {
    type: "studyGoalProgress", label: "Study goal progress", description: "Progress toward optional daily and weekly study goals.", defaultPosition: { x: 8, y: 10, width: 4, height: 3 }, sizeLimits: { minWidth: 3, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 3 },
    validateConfiguration: configGuard<"studyGoalProgress">(["goalId", "limit"], (value) => (value.goalId === undefined || typeof value.goalId === "string") && isLimit(value.limit)),
  },
  studyActivityChart: {
    type: "studyActivityChart", label: "Study activity chart", description: "Daily, weekly, or monthly active study time.", defaultPosition: { x: 0, y: 13, width: 8, height: 4 }, sizeLimits: { minWidth: 6, maxWidth: 12, minHeight: 3, maxHeight: 8 }, defaultConfiguration: { period: "thisMonth", aggregation: "daily" },
    validateConfiguration: configGuard<"studyActivityChart">(["period", "aggregation"], (value) => isStudyPeriod(value.period) && (value.aggregation === "daily" || value.aggregation === "weekly" || value.aggregation === "monthly")),
  },
  activityHeatmap: {
    type: "activityHeatmap", label: "Activity heatmap", description: "A compact view of recent daily study activity.", defaultPosition: { x: 8, y: 13, width: 4, height: 4 }, sizeLimits: { minWidth: 5, maxWidth: 12, minHeight: 3, maxHeight: 6 }, defaultConfiguration: { months: 12 },
    validateConfiguration: configGuard<"activityHeatmap">(["months"], (value) => value.months === 3 || value.months === 6 || value.months === 12),
  },
  recentStudySessions: {
    type: "recentStudySessions", label: "Recent study sessions", description: "Recently recorded active study sessions.", defaultPosition: { x: 0, y: 17, width: 6, height: 3 }, sizeLimits: { minWidth: 4, maxWidth: 12, minHeight: 2, maxHeight: 8 }, defaultConfiguration: { limit: 5 },
    validateConfiguration: configGuard<"recentStudySessions">(["limit"], (value) => isLimit(value.limit)),
  },
} satisfies { [K in DashboardWidgetType]: DashboardWidgetDefinition<K> };

export function isDashboardWidgetType(value: string): value is DashboardWidgetType {
  return Object.prototype.hasOwnProperty.call(DASHBOARD_WIDGET_REGISTRY, value);
}

export function defaultDashboardLayout(scope: "global" | "space"): DashboardLayout {
  const types: DashboardWidgetType[] = scope === "global"
    ? ["continueWorking", "upcomingTasks", "agenda", "recentNotes", "recentDocuments", "spaces", "quickActions"]
    : ["continueWorking", "upcomingTasks", "agenda", "recentNotes", "recentDocuments", "quickActions"];
  return {
    schemaVersion: DASHBOARD_LAYOUT_VERSION,
    widgets: types.map((type, index) => {
      const definition = DASHBOARD_WIDGET_REGISTRY[type] as DashboardWidgetDefinition<DashboardWidgetType>;
      return { instanceId: `${type}-${index + 1}`, type, position: { ...definition.defaultPosition }, configuration: { ...definition.defaultConfiguration } } as DashboardWidget;
    }),
  };
}

function withoutSourceReferences(value: unknown): JsonValue {
  if (Array.isArray(value)) return value.map(withoutSourceReferences);
  if (isObject(value)) {
    const clean: JsonObject = {};
    for (const [key, child] of Object.entries(value)) {
      if (/(?:space|resource|note|document|task|event|calendar|workspace|goal).*id|path/i.test(key)) continue;
      if (isJsonValue(child)) clean[key] = withoutSourceReferences(child);
    }
    return clean;
  }
  return isJsonValue(value) ? value : null;
}

export function copyDashboardLayout(source: DashboardLayout, targetScope: "global" | "space"): DashboardLayout {
  const widgets = source.widgets
    .filter((widget) => isDashboardWidgetType(widget.type) && (targetScope !== "space" || widget.type !== "spaces"))
    .map((widget, index) => ({
      ...widget,
      instanceId: `copied-${index + 1}-${widget.type}`,
      configuration: withoutSourceReferences(widget.configuration) as JsonObject,
    }));
  return validateDashboardLayout({ schemaVersion: DASHBOARD_LAYOUT_VERSION, widgets }, targetScope);
}

export function snapGridDelta(pixelDelta: number, cellPitch: number): number {
  if (!Number.isFinite(pixelDelta) || !Number.isFinite(cellPitch) || cellPitch <= 0) return 0;
  return Math.round(pixelDelta / cellPitch);
}

export function dashboardWidgetsCollide(first: GridPosition, second: GridPosition): boolean {
  return first.x < second.x + second.width && first.x + first.width > second.x
    && first.y < second.y + second.height && first.y + first.height > second.y;
}

export function canPlaceDashboardWidget(widgets: DashboardWidget[], instanceId: string, position: GridPosition): boolean {
  const moving = widgets.find((widget) => widget.instanceId === instanceId);
  if (!moving) return false;
  const limits = isDashboardWidgetType(moving.type)
    ? DASHBOARD_WIDGET_REGISTRY[moving.type].sizeLimits
    : { minWidth: 1, maxWidth: DASHBOARD_GRID_COLUMNS, minHeight: 1, maxHeight: 24 };
  if (![position.x, position.y, position.width, position.height].every(Number.isInteger)
    || position.x < 0 || position.x >= DASHBOARD_GRID_COLUMNS || position.y < 0 || position.y > DASHBOARD_GRID_MAX_START_ROW
    || position.width < limits.minWidth || position.width > limits.maxWidth || position.x + position.width > DASHBOARD_GRID_COLUMNS
    || position.height < limits.minHeight || position.height > limits.maxHeight) return false;
  return !widgets.some((widget) => widget.instanceId !== instanceId && dashboardWidgetsCollide(widget.position, position));
}

export function constrainWidgetResize(widget: DashboardWidget, width: number, height: number): GridPosition {
  const limits = isDashboardWidgetType(widget.type)
    ? DASHBOARD_WIDGET_REGISTRY[widget.type].sizeLimits
    : { minWidth: 1, maxWidth: DASHBOARD_GRID_COLUMNS, minHeight: 1, maxHeight: 24 };
  const maxWidth = Math.min(limits.maxWidth, DASHBOARD_GRID_COLUMNS - widget.position.x);
  const maxHeight = limits.maxHeight;
  const nextWidth = Math.max(Math.min(limits.minWidth, maxWidth), Math.min(maxWidth, Math.round(width)));
  const nextHeight = Math.max(Math.min(limits.minHeight, maxHeight), Math.min(maxHeight, Math.round(height)));
  return { ...widget.position, width: nextWidth, height: nextHeight };
}

export function validateDashboardLayout(value: unknown, scope: "global" | "space" = "global"): DashboardLayout {
  if (!isObject(value) || value.schemaVersion !== DASHBOARD_LAYOUT_VERSION || !Array.isArray(value.widgets)) return defaultDashboardLayout(scope);
  const usedIds = new Set<string>();
  const widgets: DashboardWidget[] = [];
  value.widgets.forEach((candidate, index) => {
    if (!isObject(candidate) || typeof candidate.type !== "string") return;
    const rawPosition = candidate.position;
    if (!isObject(rawPosition)) return;
    const { x, y, width, height } = rawPosition;
    if (![x, y, width, height].every((part) => typeof part === "number" && Number.isInteger(part))) return;
    if ((x as number) < 0 || (x as number) >= DASHBOARD_GRID_COLUMNS || (y as number) < 0 || (y as number) > DASHBOARD_GRID_MAX_START_ROW || (width as number) < 1 || (width as number) > DASHBOARD_GRID_COLUMNS || (height as number) < 1 || (height as number) > 24 || (x as number) + (width as number) > DASHBOARD_GRID_COLUMNS) return;
    const position: GridPosition = { x: x as number, y: y as number, width: width as number, height: height as number };
    if (isDashboardWidgetType(candidate.type)) {
      const { minWidth, maxWidth, minHeight, maxHeight } = DASHBOARD_WIDGET_REGISTRY[candidate.type].sizeLimits;
      if (position.width < minWidth || position.width > maxWidth || position.height < minHeight || position.height > maxHeight) return;
    }
    if (widgets.some((widget) => dashboardWidgetsCollide(widget.position, position))) return;
    let instanceId = typeof candidate.instanceId === "string" && candidate.instanceId.trim() ? candidate.instanceId.trim().slice(0, 128) : `widget-${index + 1}`;
    if (usedIds.has(instanceId)) {
      const base = `widget-${index + 1}`;
      instanceId = base;
      let suffix = 2;
      while (usedIds.has(instanceId)) instanceId = `${base}-${suffix++}`;
    }
    usedIds.add(instanceId);
    const rawConfiguration = candidate.configuration;
    if (isDashboardWidgetType(candidate.type)) {
      const definition = DASHBOARD_WIDGET_REGISTRY[candidate.type] as DashboardWidgetDefinition<DashboardWidgetType>;
      const configuration = definition.validateConfiguration(rawConfiguration) ? rawConfiguration : definition.defaultConfiguration;
      widgets.push({ instanceId, type: candidate.type, position, configuration } as DashboardWidget);
    } else {
      const configuration = isObject(rawConfiguration) && isJsonValue(rawConfiguration) ? rawConfiguration as JsonObject : {};
      widgets.push({ instanceId, type: candidate.type, position, configuration });
    }
  });
  return { schemaVersion: DASHBOARD_LAYOUT_VERSION, widgets };
}

export function serializeDashboardLayout(layout: DashboardLayout): string {
  return JSON.stringify(validateDashboardLayout(layout));
}

export function parseDashboardLayout(serialized: string | null, scope: "global" | "space" = "global"): DashboardLayout {
  if (!serialized) return defaultDashboardLayout(scope);
  try { return validateDashboardLayout(JSON.parse(serialized), scope); } catch { return defaultDashboardLayout(scope); }
}
