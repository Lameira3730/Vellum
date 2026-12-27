import test from "node:test";
import assert from "node:assert/strict";
import {
  DASHBOARD_WIDGET_REGISTRY,
  DASHBOARD_GRID_MAX_START_ROW,
  canPlaceDashboardWidget,
  copyDashboardLayout,
  constrainWidgetResize,
  dashboardPreferenceKey,
  dashboardWidgetsCollide,
  defaultDashboardLayout,
  parseDashboardLayout,
  snapGridDelta,
  serializeDashboardLayout,
  validateDashboardLayout,
} from "../src/dashboard/model.ts";
import { dashboardSessionRequestKey, dashboardStatisticsRequestKey, formatRelativeUpdate, planDashboardActivity } from "../src/dashboard/activity.ts";

test("relative update dates convert persisted Unix seconds before comparing to the browser clock", () => {
  const now = Date.UTC(2026, 11, 21, 12);
  assert.equal(formatRelativeUpdate(now / 1000, now), "Today");
  assert.equal(formatRelativeUpdate(now / 1000 - 86_400, now), "Yesterday");
  assert.equal(formatRelativeUpdate(now / 1000 - 3 * 86_400, now), "3d ago");
});

const STAT_WIDGET_TYPES = ["studyTime", "studyStreak", "studyGoalProgress", "studyActivityChart", "activityHeatmap", "recentStudySessions"] as const;

test("statistics widgets are registered, validate defaults, and support independent configurations", () => {
  for (const type of STAT_WIDGET_TYPES) {
    const definition = DASHBOARD_WIDGET_REGISTRY[type];
    assert.equal(definition.type, type);
    assert.ok(definition.validateConfiguration(definition.defaultConfiguration));
  }
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [
    { instanceId: "time-a", type: "studyTime", position: { x: 0, y: 0, width: 3, height: 1 }, configuration: { period: "today", showComparison: false } },
    { instanceId: "time-b", type: "studyTime", position: { x: 3, y: 0, width: 3, height: 1 }, configuration: { period: "allTime", showComparison: true } },
    { instanceId: "chart-bad", type: "studyActivityChart", position: { x: 6, y: 0, width: 6, height: 3 }, configuration: { period: "quarter", aggregation: "daily" } },
  ] });
  assert.equal(layout.widgets.length, 3);
  assert.deepEqual(layout.widgets[0]?.configuration, { period: "today", showComparison: false });
  assert.deepEqual(layout.widgets[1]?.configuration, { period: "allTime", showComparison: true });
  assert.deepEqual(layout.widgets[2]?.configuration, DASHBOARD_WIDGET_REGISTRY.studyActivityChart.defaultConfiguration);
});

test("activity planning deduplicates statistics, scopes Space dashboards, and shares the largest session limit", () => {
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [
    { instanceId: "time", type: "studyTime", position: { x: 0, y: 0, width: 3, height: 1 }, configuration: { period: "thisWeek", showComparison: true } },
    { instanceId: "chart", type: "studyActivityChart", position: { x: 3, y: 0, width: 6, height: 3 }, configuration: { period: "thisWeek", aggregation: "daily" } },
    { instanceId: "goal", type: "studyGoalProgress", position: { x: 0, y: 3, width: 4, height: 2 }, configuration: { limit: 3 } },
    { instanceId: "sessions-small", type: "recentStudySessions", position: { x: 4, y: 3, width: 4, height: 2 }, configuration: { limit: 3 } },
    { instanceId: "sessions-large", type: "recentStudySessions", position: { x: 8, y: 3, width: 4, height: 2 }, configuration: { limit: 12 } },
  ] });
  const plan = planDashboardActivity(layout, { kind: "space", spaceId: "space-a" }, new Set(["space-a"]));
  assert.equal(plan.statistics.length, 1);
  assert.equal(plan.statistics[0]?.spaceId, "space-a");
  assert.equal(plan.statistics[0]?.key, dashboardStatisticsRequestKey("thisWeek", "space-a"));
  assert.equal(plan.sessions[0]?.limit, 12);
  assert.equal(plan.sessions[0]?.key, dashboardSessionRequestKey("space-a"));
  assert.equal(plan.needsGoals, true);
});

test("global activity planning supports optional Space filters and marks deleted references", () => {
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [
    { instanceId: "filtered", type: "studyTime", position: { x: 0, y: 0, width: 3, height: 1 }, configuration: { period: "today", showComparison: true, spaceId: "space-a" } },
    { instanceId: "missing", type: "studyStreak", position: { x: 3, y: 0, width: 3, height: 1 }, configuration: { metric: "current", spaceId: "deleted-space" } },
    { instanceId: "global", type: "activityHeatmap", position: { x: 6, y: 0, width: 6, height: 3 }, configuration: { months: 12 } },
  ] });
  const plan = planDashboardActivity(layout, { kind: "global" }, new Set(["space-a"]));
  assert.deepEqual(plan.missingSpaceIds, ["deleted-space"]);
  assert.deepEqual(plan.statistics.map((request) => request.spaceId).sort(), [null, "space-a"]);
  assert.equal(plan.statistics.some((request) => request.period === "thisWeek"), true);
});

test("default global and Space dashboards use independent layouts and unique widget IDs", () => {
  const global = defaultDashboardLayout("global");
  const space = defaultDashboardLayout("space");
  assert.equal(global.schemaVersion, 1);
  assert.equal(global.widgets.length, 7);
  assert.equal(space.widgets.length, 6);
  assert.ok(global.widgets.some((widget) => widget.type === "spaces"));
  assert.ok(!space.widgets.some((widget) => widget.type === "spaces"));
  assert.equal(new Set(global.widgets.map((widget) => widget.instanceId)).size, global.widgets.length);
});

test("layout validation repairs duplicate IDs and invalid known widget configuration", () => {
  const validConfig = DASHBOARD_WIDGET_REGISTRY.upcomingTasks.defaultConfiguration;
  const layout = validateDashboardLayout({
    schemaVersion: 1,
    widgets: [
      { instanceId: "same", type: "upcomingTasks", position: { x: 0, y: 0, width: 6, height: 2 }, configuration: { limit: 500, includeDeadlines: true } },
      { instanceId: "same", type: "agenda", position: { x: 6, y: 0, width: 6, height: 2 }, configuration: { days: 7, includeTasks: true } },
      { instanceId: "bad-position", type: "spaces", position: { x: 11, y: 0, width: 2, height: 1 }, configuration: {} },
    ],
  });
  assert.equal(layout.widgets.length, 2);
  assert.notEqual(layout.widgets[0]?.instanceId, layout.widgets[1]?.instanceId);
  assert.deepEqual(layout.widgets[0]?.configuration, validConfig);
});

test("same-type widget instances retain independent configurations", () => {
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [
    { instanceId: "tasks-a", type: "upcomingTasks", position: { x: 0, y: 0, width: 4, height: 2 }, configuration: { limit: 3, includeDeadlines: true, title: "Today" } },
    { instanceId: "tasks-b", type: "upcomingTasks", position: { x: 4, y: 0, width: 4, height: 2 }, configuration: { limit: 8, includeDeadlines: false, title: "Later" } },
  ] });
  assert.equal(layout.widgets.length, 2);
  assert.deepEqual(layout.widgets.map((widget) => widget.configuration.title), ["Today", "Later"]);
  assert.deepEqual(layout.widgets.map((widget) => widget.configuration.limit), [3, 8]);
});

test("unknown widget types survive validation for forward-compatible loading", () => {
  const unknown = { instanceId: "future-1", type: "studyStatistics", position: { x: 0, y: 10, width: 4, height: 2 }, configuration: { metric: "weeklyMinutes", nested: { enabled: true } } };
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [unknown] }, "space");
  assert.deepEqual(layout.widgets[0], unknown);
});

test("invalid layout versions and corrupt preference JSON fall back to scope defaults", () => {
  assert.equal(validateDashboardLayout({ schemaVersion: 900, widgets: [] }, "space").widgets.length, 6);
  assert.equal(parseDashboardLayout("{broken").widgets.length, 7);
  assert.equal(parseDashboardLayout(null, "space").widgets.length, 6);
});

test("dashboard preference serialization round-trips the validated versioned model", () => {
  const layout = defaultDashboardLayout("global");
  const serialized = serializeDashboardLayout(layout);
  const restored = parseDashboardLayout(serialized);
  assert.deepEqual(restored, layout);
  assert.equal(JSON.parse(serialized).schemaVersion, 1);
});

test("grid snapping rounds pointer movement to the nearest grid unit", () => {
  assert.equal(snapGridDelta(36, 72), 1);
  assert.equal(snapGridDelta(107, 72), 1);
  assert.equal(snapGridDelta(-110, 72), -2);
  assert.equal(snapGridDelta(10, 0), 0);
});

test("collision checks allow intentional gaps and reject intersecting destinations", () => {
  const layout = defaultDashboardLayout("global");
  const widgets = layout.widgets;
  const moving = widgets[0]!;
  assert.equal(dashboardWidgetsCollide({ x: 0, y: 0, width: 2, height: 2 }, { x: 2, y: 0, width: 2, height: 2 }), false);
  assert.equal(canPlaceDashboardWidget(widgets, moving.instanceId, { x: 0, y: 0, width: 6, height: 2 }), true);
  assert.equal(canPlaceDashboardWidget(widgets, moving.instanceId, { x: 6, y: 0, width: 6, height: 2 }), false);
  assert.equal(canPlaceDashboardWidget(widgets, moving.instanceId, { x: 0, y: DASHBOARD_GRID_MAX_START_ROW + 1, width: 6, height: 2 }), false);
});

test("resize dimensions snap to and respect each widget type's constraints", () => {
  const widget = defaultDashboardLayout("global").widgets.find((item) => item.type === "quickActions")!;
  assert.deepEqual(constrainWidgetResize(widget, 1, 0), { ...widget.position, width: 4, height: 1 });
  assert.deepEqual(constrainWidgetResize(widget, 40, 20), { ...widget.position, width: 12, height: 2 });
  const tasks = defaultDashboardLayout("global").widgets.find((item) => item.type === "upcomingTasks")!;
  assert.deepEqual(constrainWidgetResize(tasks, 7, 1), { ...tasks.position, width: 6, height: 2 });
});

test("layout validation discards later colliding widgets while retaining gaps", () => {
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [
    { instanceId: "first", type: "agenda", position: { x: 0, y: 0, width: 4, height: 3 }, configuration: { days: 7, includeTasks: true } },
    { instanceId: "gap", type: "spaces", position: { x: 8, y: 0, width: 3, height: 2 }, configuration: { limit: 8, includeArchived: false } },
    { instanceId: "overlap", type: "recentNotes", position: { x: 3, y: 2, width: 4, height: 2 }, configuration: { limit: 5 } },
  ] });
  assert.deepEqual(layout.widgets.map((widget) => widget.instanceId), ["first", "gap"]);
});

test("layout validation rejects geometry beyond the supported grid bounds", () => {
  const layout = validateDashboardLayout({ schemaVersion: 1, widgets: [
    { instanceId: "edge", type: "quickActions", position: { x: 0, y: DASHBOARD_GRID_MAX_START_ROW + 1, width: 4, height: 2 }, configuration: { showCreateTask: true, showCreateEvent: true } },
  ] });
  assert.equal(layout.widgets.length, 0);
});

test("global and per-Space dashboard preference keys remain isolated", () => {
  assert.equal(dashboardPreferenceKey({ kind: "global" }), "dashboard.global");
  assert.equal(dashboardPreferenceKey({ kind: "space", spaceId: "space-a" }), "dashboard.space.space-a");
  assert.notEqual(dashboardPreferenceKey({ kind: "space", spaceId: "space-a" }), dashboardPreferenceKey({ kind: "space", spaceId: "space-b" }));
  assert.notDeepEqual(defaultDashboardLayout("space"), defaultDashboardLayout("global"));
});

test("copying a Space layout retains configuration but strips source references and content", () => {
  const source = defaultDashboardLayout("space");
  const tasks = source.widgets.find((widget) => widget.type === "upcomingTasks")!;
  tasks.configuration = { ...tasks.configuration, title: "My task list", spaceId: "source-space" };
  source.widgets.push({
    instanceId: "future-source",
    type: "futureWidget",
    position: { x: 0, y: 10, width: 4, height: 2 },
    configuration: { title: "Study list", spaceId: "source-space", noteId: "note-private", filePath: "/Users/example/notes.md", limit: 6 },
  });
  const copied = copyDashboardLayout(source, "space");
  assert.ok(!copied.widgets.some((widget) => widget.type === "spaces"));
  assert.ok(!copied.widgets.some((widget) => widget.type === "futureWidget"));
  const copiedTasks = copied.widgets.find((widget) => widget.type === "upcomingTasks");
  assert.equal(copiedTasks?.configuration.title, "My task list");
  assert.equal(copiedTasks?.configuration.spaceId, undefined);
  assert.ok(copied.widgets.every((widget, index) => widget.instanceId === `copied-${index + 1}-${widget.type}`));
});

test("copied goal widgets do not retain deleted Space or goal references", () => {
  const source = defaultDashboardLayout("space");
  source.widgets.push({ instanceId: "goal-source", type: "studyGoalProgress", position: { x: 0, y: 10, width: 4, height: 2 }, configuration: { goalId: "deleted-goal", spaceId: "deleted-space", limit: 8 } });
  const copied = copyDashboardLayout(source, "global");
  const goal = copied.widgets.find((widget) => widget.type === "studyGoalProgress");
  assert.equal(goal?.configuration.goalId, undefined);
  assert.equal(goal?.configuration.spaceId, undefined);
  assert.equal(goal?.configuration.limit, 8);
});
