import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowRight, CalendarDays, ChartNoAxesColumnIncreasing, CheckSquare2, Clock, Copy, FileText, Flame, FolderOpen, Grip, History, Layers, PanelsTopLeft, Plus, RotateCcw, Settings2, StickyNote, Target, X, BriefcaseBusiness, ListTodo, CalendarRange, Files, Zap, Check, Star } from "lucide-react";
import { dashboardRepository } from "./data/dashboard";
import { calendarRepository, type CalendarEvent } from "./data/calendar";
import { documentsRepository, type ManagedDocument } from "./data/documents";
import { notesRepository, type Note } from "./data/notes";
import type { PersistentSpace } from "./data/spaces";
import { tasksRepository, type Task } from "./data/tasks";
import { workspaceRepository, type WorkspaceRecord } from "./data/workspace";
import { statisticsService, type StudyStatistics } from "./data/statistics";
import { calculateStudyGoalProgress, studyGoalsRepository, type StudyGoal } from "./data/studyGoals";
import { studySessionsRepository, type StudySession } from "./data/studySessions";
import { tagsRepository, type Favorite } from "./data/tags";
import { canPlaceDashboardWidget, constrainWidgetResize, copyDashboardLayout, DASHBOARD_GRID_COLUMNS, DASHBOARD_GRID_MAX_START_ROW, DASHBOARD_WIDGET_REGISTRY, defaultDashboardLayout, snapGridDelta, type DashboardLayout, type DashboardScope, type DashboardStudyPeriod, type DashboardWidget, type DashboardWidgetType, type GridPosition } from "./dashboard/model";
import { dashboardSessionRequestKey, dashboardStatisticsRequestKey, formatRelativeUpdate, planDashboardActivity } from "./dashboard/activity";

type RecentWorkspace = { space: PersistentSpace; workspace: WorkspaceRecord };
type DashboardActivityData = { statisticsByKey: Record<string, StudyStatistics>; sessionsByKey: Record<string, StudySession[]>; goals: StudyGoal[]; goalsLoaded: boolean; loading: boolean; sessionLoading: boolean; error: string | null; missingSpaceIds: ReadonlySet<string> };
type GridInteraction = { instanceId: string; mode: "move" | "x" | "y" | "both"; pointerId: number; captureTarget: HTMLButtonElement; startX: number; startY: number; origin: GridPosition; preview: GridPosition; moved: boolean; valid: boolean };
type DashboardViewProps = {
  scope: DashboardScope;
  spaces: PersistentSpace[];
  openSpace: (id: string) => void;
  openWorkspace: (space: PersistentSpace, id: string) => void;
  openNote: (note: Note) => void;
  openDocument: (document: ManagedDocument) => void;
  openTasks: () => void;
  openCalendar: () => void;
  createSpace: () => void;
  createTask: () => void;
  createEvent: () => void;
  trackingEnabled?: boolean;
};
type ActivityLoadResult<T> = { key: string; value: T } | { key: string; error: string };

export default function DashboardView(props: DashboardViewProps) {
  const [layout, setLayout] = useState<DashboardLayout | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [documents, setDocuments] = useState<ManagedDocument[]>([]);
  const [recentWorkspaces, setRecentWorkspaces] = useState<RecentWorkspace[]>([]);
  const [allWorkspaces, setAllWorkspaces] = useState<RecentWorkspace[]>([]);
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [configuredWidget, setConfiguredWidget] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copySource, setCopySource] = useState("");
  const [interaction, setInteraction] = useState<GridInteraction | null>(null);
  const [activityVersion, setActivityVersion] = useState(0);
  const [resourceVersion, setResourceVersion] = useState(0);
  const [sessionVersion, setSessionVersion] = useState(0);
  const [statisticsByKey, setStatisticsByKey] = useState<Record<string, StudyStatistics>>({});
  const [sessionHistoryByKey, setSessionHistoryByKey] = useState<Record<string, StudySession[]>>({});
  const [sessionHistoryLoading, setSessionHistoryLoading] = useState(false);
  const [studyGoals, setStudyGoals] = useState<StudyGoal[]>([]);
  const [activityGoalsLoaded, setActivityGoalsLoaded] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const interactionRef = useRef<GridInteraction | null>(null);
  const pendingSaves = useRef(0);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const layoutRevision = useRef(0);
  const scopeKey = props.scope.kind === "global" ? "global" : props.scope.spaceId;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const spaceNameById = useMemo(() => new Map(props.spaces.map((space) => [space.id, space.name])), [props.spaces]);
  const validSpaceIds = useMemo(() => new Set(props.spaces.map((space) => space.id)), [props.spaces]);
  const activityPlan = useMemo(() => planDashboardActivity(layout, props.scope, validSpaceIds), [layout, scopeKey, validSpaceIds]);
  const activityPlanKey = JSON.stringify(activityPlan);

  const commitLayout = (next: DashboardLayout, restoreOnFailure = false) => {
    const previous = layout;
    const revision = ++layoutRevision.current;
    setLayout(next);
    pendingSaves.current += 1;
    setSaving(true);
    saveQueue.current = saveQueue.current.catch(() => undefined).then(async () => {
      await dashboardRepository.saveLayout(props.scope, next);
    }).catch((reason) => {
      setError(reason instanceof Error ? reason.message : String(reason));
      if (restoreOnFailure && previous && revision === layoutRevision.current) setLayout(previous);
    }).finally(() => {
      pendingSaves.current -= 1;
      if (pendingSaves.current === 0) setSaving(false);
    });
  };
  const addWidget = (type: DashboardWidgetType) => {
    if (!layout) return;
    const definition = DASHBOARD_WIDGET_REGISTRY[type];
    const position = findAvailablePosition(layout.widgets, definition.defaultPosition);
    if (!position) { setError("There is no available grid position for this widget."); return; }
    const instanceId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    commitLayout({ ...layout, widgets: [...layout.widgets, { instanceId, type, position, configuration: { ...definition.defaultConfiguration } }] });
  };
  const removeWidget = (instanceId: string) => {
    if (layout) commitLayout({ ...layout, widgets: layout.widgets.filter((widget) => widget.instanceId !== instanceId) });
    setConfiguredWidget(null);
  };
  const updateWidget = (instanceId: string, patch: Record<string, unknown>) => {
    if (!layout) return;
    commitLayout({ ...layout, widgets: layout.widgets.map((widget) => widget.instanceId === instanceId ? { ...widget, configuration: { ...widget.configuration, ...patch } } as DashboardWidget : widget) });
  };
  const resetLayout = () => {
    if (!window.confirm("Reset your dashboard to its default layout? This removes added widgets and restores default settings.")) return;
    cancelInteraction();
    commitLayout(defaultDashboardLayout(props.scope.kind));
    setConfiguredWidget(null);
  };
  const copyFromSpace = async (sourceSpaceId: string) => {
    if (!sourceSpaceId || props.scope.kind !== "space") return;
    const targetKey = props.scope.spaceId;
    const sourceSpace = props.spaces.find((space) => space.id === sourceSpaceId);
    if (!sourceSpace || !window.confirm(`Copy the dashboard layout from “${sourceSpace.name}”? Widget settings are copied without Space or resource references.`)) return;
    try {
      const source = await dashboardRepository.getLayout({ kind: "space", spaceId: sourceSpaceId });
      if (scopeKeyRef.current !== targetKey) return;
      cancelInteraction();
      commitLayout(copyDashboardLayout(source, "space"));
      setCopySource("");
    } catch (reason) {
      if (scopeKeyRef.current === targetKey) setError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const startInteraction = (event: React.PointerEvent<HTMLButtonElement>, widget: DashboardWidget, mode: GridInteraction["mode"]) => {
    if (!customizing || !layout || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const next: GridInteraction = { instanceId: widget.instanceId, mode, pointerId: event.pointerId, captureTarget: event.currentTarget, startX: event.clientX, startY: event.clientY, origin: { ...widget.position }, preview: { ...widget.position }, moved: false, valid: true };
    interactionRef.current = next;
    setInteraction(next);
    setConfiguredWidget(null);
  };
  const moveInteraction = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = interactionRef.current;
    if (!current || current.pointerId !== event.pointerId || !layout) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    const moved = current.moved || Math.hypot(dx, dy) >= 5;
    if (!moved) return;
    const grid = event.currentTarget.getBoundingClientRect();
    const computedGrid = window.getComputedStyle(event.currentTarget);
    const columnGap = Number.parseFloat(computedGrid.columnGap) || 0;
    const rowGap = Number.parseFloat(computedGrid.rowGap) || 0;
    const rowHeight = Number.parseFloat(computedGrid.gridAutoRows) || 62;
    const colPitch = (grid.width - (DASHBOARD_GRID_COLUMNS - 1) * columnGap) / DASHBOARD_GRID_COLUMNS + columnGap;
    const rowPitch = rowHeight + rowGap;
    const cols = snapGridDelta(dx, colPitch);
    const rows = snapGridDelta(dy, rowPitch);
    let preview: GridPosition;
    if (current.mode === "move") {
      preview = { ...current.origin, x: Math.max(0, Math.min(DASHBOARD_GRID_COLUMNS - current.origin.width, current.origin.x + cols)), y: Math.max(0, Math.min(DASHBOARD_GRID_MAX_START_ROW, current.origin.y + rows)) };
    } else {
      const width = current.origin.width + (current.mode === "x" || current.mode === "both" ? cols : 0);
      const height = current.origin.height + (current.mode === "y" || current.mode === "both" ? rows : 0);
      const widget = layout.widgets.find((item) => item.instanceId === current.instanceId);
      preview = widget ? constrainWidgetResize({ ...widget, position: current.origin }, width, height) : current.origin;
    }
    const valid = canPlaceDashboardWidget(layout.widgets, current.instanceId, preview);
    const next = { ...current, moved, preview, valid };
    interactionRef.current = next;
    setInteraction(next);
  };
  const cancelInteraction = () => {
    const current = interactionRef.current;
    interactionRef.current = null;
    setInteraction(null);
    if (current?.captureTarget.hasPointerCapture(current.pointerId)) {
      try { current.captureTarget.releasePointerCapture(current.pointerId); } catch { /* the browser may already have released it */ }
    }
  };
  const finishInteraction = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = interactionRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (current.moved && current.valid && layout && canPlaceDashboardWidget(layout.widgets, current.instanceId, current.preview)) {
      commitLayout({ ...layout, widgets: layout.widgets.map((widget) => widget.instanceId === current.instanceId ? { ...widget, position: current.preview } : widget) }, true);
    }
    cancelInteraction();
  };
  const handleInteractionKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && interactionRef.current) { event.preventDefault(); cancelInteraction(); }
  };

  useEffect(() => () => {
    if (scopeKeyRef.current === scopeKey) scopeKeyRef.current = `disposed:${scopeKey}`;
  }, [scopeKey]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const now = Math.floor(Date.now() / 1000);
    const dataSpaceId = props.scope.kind === "space" ? props.scope.spaceId : null;
    const contentSpaces = dataSpaceId ? props.spaces.filter((space) => space.id === dataSpaceId) : props.spaces;
    void Promise.allSettled([
      dashboardRepository.getLayout(props.scope),
      tasksRepository.list({ spaceId: dataSpaceId, includeCompleted: false }),
      calendarRepository.listEvents({ spaceId: dataSpaceId, rangeStart: now, rangeEnd: now + 31 * 86_400 }),
      Promise.all(contentSpaces.map((space) => notesRepository.list(space.id))).then((rows) => rows.flat()),
      Promise.all(contentSpaces.map((space) => documentsRepository.list(space.id))).then((rows) => rows.flat()),
      Promise.all(contentSpaces.map(async (space) => ({ space, workspace: await workspaceRepository.getLastOpenedWorkspace(space.id) }))),
      Promise.all(contentSpaces.map(async (space) => ({ space, workspaces: await workspaceRepository.listWorkspaces(space.id) }))),
      tagsRepository.favorites(),
    ]).then((results) => {
      if (!active) return;
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failures.length) setError(failures[0].reason instanceof Error ? failures[0].reason.message : String(failures[0].reason));
      const value = <T,>(index: number, fallback: T): T => results[index]?.status === "fulfilled" ? results[index].value as T : fallback;
      setLayout(value<DashboardLayout>(0, defaultDashboardLayout(props.scope.kind)));
      setTasks(value(1, []));
      setEvents(value(2, []));
      setNotes(value(3, []).sort((a: Note, b: Note) => b.updatedAt - a.updatedAt));
      setDocuments(value(4, []).sort((a: ManagedDocument, b: ManagedDocument) => b.updatedAt - a.updatedAt));
      const workspaces = value(5, [] as { space: PersistentSpace; workspace: WorkspaceRecord | null }[])
        .flatMap(({ space, workspace }) => workspace ? [{ space, workspace }] : [])
        .sort((a, b) => b.workspace.lastOpenedAt - a.workspace.lastOpenedAt);
      setRecentWorkspaces(workspaces);
      setAllWorkspaces(value(6, [] as { space: PersistentSpace; workspaces: WorkspaceRecord[] }[]).flatMap(({ space, workspaces }) => workspaces.map((workspace) => ({ space, workspace }))));
      setFavorites(value(7, []));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [props.spaces, scopeKey, resourceVersion]);

  useEffect(() => { const changed = () => setResourceVersion((value) => value + 1); window.addEventListener("vellum:resource-deleted", changed); return () => window.removeEventListener("vellum:resource-deleted", changed); }, []);

  useEffect(() => {
    const changed = () => { void tagsRepository.favorites().then(setFavorites).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason))); };
    window.addEventListener("vellum:favorites-changed", changed);
    return () => window.removeEventListener("vellum:favorites-changed", changed);
  }, []);

  useEffect(() => {
    const refreshStatistics = () => setActivityVersion((version) => version + 1);
    const refreshSessions = () => setSessionVersion((version) => version + 1);
    window.addEventListener("vellum:study-activity-updated", refreshStatistics);
    window.addEventListener("vellum:study-session-list-updated", refreshSessions);
    return () => { window.removeEventListener("vellum:study-activity-updated", refreshStatistics); window.removeEventListener("vellum:study-session-list-updated", refreshSessions); };
  }, []);

  useEffect(() => {
    let active = true;
    if (!activityPlan.needsGoals) { setStudyGoals([]); setActivityGoalsLoaded(false); return () => { active = false; }; }
    setActivityGoalsLoaded(false);
    void studyGoalsRepository.list().then((items) => {
      if (active) { setStudyGoals(items); setActivityGoalsLoaded(true); }
    }).catch((reason: unknown) => {
      if (active) setActivityError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; };
  }, [activityPlan.needsGoals]);

  useEffect(() => {
    let active = true;
    if (!activityPlan.statistics.length && !activityPlan.needsGoals) {
      setStatisticsByKey({}); setActivityError(null); setActivityLoading(false);
      return () => { active = false; };
    }
    setActivityLoading(true);
    setActivityError(null);
    const loadStatistics: Promise<ActivityLoadResult<StudyStatistics>[]> = Promise.all(activityPlan.statistics.map(async (request): Promise<ActivityLoadResult<StudyStatistics>> => {
      try { return { key: request.key, value: await statisticsService.get({ period: request.period, spaceId: request.spaceId }) }; }
      catch (reason) { return { key: request.key, error: reason instanceof Error ? reason.message : String(reason) }; }
    }));
    void loadStatistics.then((statistics) => {
      if (!active) return;
      setStatisticsByKey((previous) => {
        const next: Record<string, StudyStatistics> = {};
        for (const result of statistics) if ("value" in result) next[result.key] = result.value; else if (previous[result.key]) next[result.key] = previous[result.key];
        return next;
      });
      const failures = statistics.filter((result): result is { key: string; error: string } => "error" in result);
      if (failures.length) setActivityError(failures[0]?.error ?? null);
    }).finally(() => { if (active) setActivityLoading(false); });
    return () => { active = false; };
  }, [activityPlanKey, activityVersion]);

  const sessionPlanKey = JSON.stringify(activityPlan.sessions);
  useEffect(() => {
    let active = true;
    if (!activityPlan.sessions.length) { setSessionHistoryByKey({}); setSessionHistoryLoading(false); return () => { active = false; }; }
    setSessionHistoryLoading(true);
    const loadSessions: Promise<ActivityLoadResult<StudySession[]>[]> = Promise.all(activityPlan.sessions.map(async (request): Promise<ActivityLoadResult<StudySession[]>> => {
      try { return { key: request.key, value: await studySessionsRepository.recent(request.limit, request.spaceId ?? undefined) }; }
      catch (reason) { return { key: request.key, error: reason instanceof Error ? reason.message : String(reason) }; }
    }));
    void loadSessions.then((results) => {
      if (!active) return;
      setSessionHistoryByKey((previous) => {
        const next: Record<string, StudySession[]> = {};
        for (const result of results) if ("value" in result) next[result.key] = result.value; else if (previous[result.key]) next[result.key] = previous[result.key];
        return next;
      });
      const failures = results.filter((result): result is { key: string; error: string } => "error" in result);
      if (failures.length) setActivityError(failures[0]?.error ?? null);
    }).finally(() => { if (active) setSessionHistoryLoading(false); });
    return () => { active = false; };
  }, [sessionPlanKey, sessionVersion]);

  const currentSpaceId = props.scope.kind === "space" ? props.scope.spaceId : null;

  return (
    <div className="dashboard-view">
      <header className="page-header dashboard-header"><h1>{props.scope.kind === "global" ? "Home" : "Overview"}</h1><div className="dashboard-toolbar">{saving && <span className="dashboard-saving">Saving…</span>}{customizing && currentSpaceId && props.spaces.some((space) => space.id !== currentSpaceId) && <label className="dashboard-copy-control"><Copy size={13} /><select aria-label="Copy dashboard from another Space" value={copySource} onChange={(event) => void copyFromSpace(event.currentTarget.value)}><option value="">Copy from Space…</option>{props.spaces.filter((space) => space.id !== currentSpaceId).map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select></label>}{customizing ? <><button className="dashboard-toolbar-button" onClick={resetLayout}><RotateCcw size={14} />Reset</button><button className="dashboard-toolbar-button" onClick={() => { cancelInteraction(); setCustomizing(false); setConfiguredWidget(null); }}><Check size={14} />Done</button></> : <button className="dashboard-toolbar-button" onClick={() => setCustomizing(true)}><Settings2 size={14} />Customize</button>}</div></header>
      {error && <p className="dashboard-error" role="status">Some dashboard content could not be loaded: {error}</p>}
      {customizing && <section className="dashboard-gallery" aria-label="Dashboard widget gallery"><div className="dashboard-gallery-heading"><div><h2>Add widgets</h2><p>Choose a widget to add another instance.</p></div><button className="icon-button" aria-label="Close widget gallery" onClick={() => { cancelInteraction(); setCustomizing(false); }}><X size={15} /></button></div><div className="dashboard-gallery-grid">{(Object.keys(DASHBOARD_WIDGET_REGISTRY) as DashboardWidgetType[]).filter((type) => props.scope.kind === "global" || type !== "spaces").map((type) => { const definition = DASHBOARD_WIDGET_REGISTRY[type]; const Icon = widgetIcon(type); return <button className="dashboard-gallery-item" key={type} onClick={() => addWidget(type)}><Icon size={16} /><span><strong>{definition.label}</strong><small>{definition.description}</small></span><Plus size={14} /></button>; })}</div></section>}
      {loading && !layout ? <p className="dashboard-loading">Loading dashboard…</p> : layout && (layout.widgets.length ?
        <div className={`dashboard-grid${customizing ? " is-customizing" : ""}`} data-dashboard-grid="true" data-dashboard-customizing={customizing} onPointerMove={moveInteraction} onPointerUp={finishInteraction} onPointerCancel={cancelInteraction} onLostPointerCapture={(event) => { if (interactionRef.current?.pointerId === event.pointerId) cancelInteraction(); }} onKeyDown={handleInteractionKey}>
          {layout.widgets.map((widget) => <DashboardWidgetView
            key={widget.instanceId}
            widget={widget}
            spaceNameById={spaceNameById}
            tasks={tasks}
            events={events}
            notes={notes}
            documents={documents}
            recentWorkspaces={recentWorkspaces}
            allWorkspaces={allWorkspaces}
            favorites={favorites}
            loading={loading}
            customizing={customizing}
            configuredWidget={configuredWidget}
            onConfigure={() => setConfiguredWidget((current) => current === widget.instanceId ? null : widget.instanceId)}
            onRemove={() => removeWidget(widget.instanceId)}
            onUpdate={(patch) => updateWidget(widget.instanceId, patch)}
            onStartInteraction={(event, mode) => startInteraction(event, widget, mode)}
            interaction={interaction?.instanceId === widget.instanceId ? interaction : null}
            activity={{ statisticsByKey, sessionsByKey: sessionHistoryByKey, goals: studyGoals, goalsLoaded: activityGoalsLoaded, loading: activityLoading, sessionLoading: sessionHistoryLoading, error: activityError, missingSpaceIds: new Set(activityPlan.missingSpaceIds) }}
            {...props}
          />)}
          {interaction?.moved && <div className={`dashboard-drop-preview${interaction.valid ? "" : " is-invalid"}`} style={{ gridColumn: `${interaction.preview.x + 1} / span ${interaction.preview.width}`, gridRow: `${interaction.preview.y + 1} / span ${interaction.preview.height}` }} aria-hidden="true"><span>{interaction.valid ? "Drop widget" : "Space occupied"}</span></div>}
        </div> : <div className="dashboard-empty"><PanelsTopLeft size={18} /><p>Your dashboard is empty.</p><span>Add widgets to bring your study activity together.</span>{!customizing && <button className="dashboard-toolbar-button" onClick={() => setCustomizing(true)}><Plus size={14} />Customize dashboard</button>}</div>
      )}
    </div>
  );
}

type WidgetProps = DashboardViewProps & {
  widget: DashboardWidget;
  spaceNameById: Map<string, string>;
  tasks: Task[];
  events: CalendarEvent[];
  notes: Note[];
  documents: ManagedDocument[];
  recentWorkspaces: RecentWorkspace[];
  allWorkspaces: RecentWorkspace[];
  favorites: Favorite[];
  loading: boolean;
  customizing: boolean;
  configuredWidget: string | null;
  onConfigure: () => void;
  onRemove: () => void;
  onUpdate: (patch: Record<string, unknown>) => void;
  onStartInteraction: (event: React.PointerEvent<HTMLButtonElement>, mode: GridInteraction["mode"]) => void;
  interaction: GridInteraction | null;
  activity: DashboardActivityData;
  widgetTitle?: string;
};

function DashboardWidgetView(props: WidgetProps) {
  const { widget } = props;
  const gridStyle = {
    gridColumn: `${widget.position.x + 1} / span ${widget.position.width}`,
    gridRow: `${widget.position.y + 1} / span ${widget.position.height}`,
  };
  const childStyle: React.CSSProperties = { height: "100%" };
  let content: React.ReactNode;
  if (!(widget.type in DASHBOARD_WIDGET_REGISTRY)) {
    content = <section className="dashboard-widget" style={childStyle}><WidgetHeader title="Unavailable widget" {...widgetHeaderControls(props)} /><p className="dashboard-widget-empty">This widget type is not available in this version.</p></section>;
  } else {
    const definition = DASHBOARD_WIDGET_REGISTRY[widget.type as DashboardWidgetType];
    const config = widget.configuration as Record<string, unknown>;
    const widgetSpaceId = props.scope.kind === "global" && typeof config.spaceId === "string" ? config.spaceId : undefined;
    const scopedProps = widgetSpaceId ? {
      ...props,
      widgetTitle: typeof config.title === "string" && config.title.trim() ? config.title : definition.label,
      tasks: props.tasks.filter((item) => item.spaceId === widgetSpaceId),
      events: props.events.filter((item) => item.spaceId === widgetSpaceId),
      notes: props.notes.filter((item) => item.spaceId === widgetSpaceId),
      documents: props.documents.filter((item) => item.spaceId === widgetSpaceId),
      recentWorkspaces: props.recentWorkspaces.filter((item) => item.space.id === widgetSpaceId),
      allWorkspaces: props.allWorkspaces.filter((item) => item.space.id === widgetSpaceId),
    } : { ...props, widgetTitle: typeof config.title === "string" && config.title.trim() ? config.title : definition.label };
    const configured = props.configuredWidget === widget.instanceId;
  switch (widget.type) {
      case "continueWorking": content = <ContinueWorkingWidget {...scopedProps} style={childStyle} configured={configured} />; break;
      case "upcomingTasks": content = <UpcomingTasksWidget {...scopedProps} style={childStyle} configured={configured} limit={numberConfig(config.limit, 5)} includeDeadlines={config.includeDeadlines !== false} />; break;
      case "agenda": content = <AgendaWidget {...scopedProps} style={childStyle} configured={configured} days={numberConfig(config.days, 7)} includeTasks={config.includeTasks !== false} />; break;
      case "recentNotes": content = <RecentNotesWidget {...scopedProps} style={childStyle} configured={configured} limit={numberConfig(config.limit, 5)} />; break;
      case "recentDocuments": content = <RecentDocumentsWidget {...scopedProps} style={childStyle} configured={configured} limit={numberConfig(config.limit, 5)} />; break;
      case "favorites": content = <FavoritesWidget {...scopedProps} style={childStyle} configured={configured} limit={numberConfig(config.limit, 6)} />; break;
      case "spaces": content = <SpacesWidget {...scopedProps} style={childStyle} configured={configured} limit={numberConfig(config.limit, 8)} includeArchived={config.includeArchived === true} />; break;
      case "quickActions": content = <QuickActionsWidget {...scopedProps} style={childStyle} configured={configured} showCreateTask={config.showCreateTask !== false} showCreateEvent={config.showCreateEvent !== false} />; break;
      case "studyTime": content = <StudyTimeWidget {...scopedProps} style={childStyle} configured={configured} period={config.period as DashboardStudyPeriod} showComparison={config.showComparison !== false} />; break;
      case "studyStreak": content = <StudyStreakWidget {...scopedProps} style={childStyle} configured={configured} metric={config.metric === "longest" ? "longest" : "current"} />; break;
      case "studyGoalProgress": content = <StudyGoalProgressWidget {...scopedProps} style={childStyle} configured={configured} goalId={typeof config.goalId === "string" ? config.goalId : undefined} limit={numberConfig(config.limit, 3)} />; break;
      case "studyActivityChart": content = <StudyActivityChartWidget {...scopedProps} style={childStyle} configured={configured} period={config.period as DashboardStudyPeriod} aggregation={config.aggregation === "weekly" || config.aggregation === "monthly" ? config.aggregation : "daily"} />; break;
      case "activityHeatmap": content = <ActivityHeatmapWidget {...scopedProps} style={childStyle} configured={configured} months={config.months === 3 || config.months === 6 ? config.months : 12} />; break;
      case "recentStudySessions": content = <RecentStudySessionsWidget {...scopedProps} style={childStyle} configured={configured} limit={numberConfig(config.limit, 5)} />; break;
      default: content = null;
    }
  }
  return <div className={`dashboard-grid-item${props.interaction?.moved ? " is-interacting" : ""}`} style={gridStyle} data-dashboard-widget="true" data-widget-type={widget.type} data-widget-height={widget.position.height} data-dashboard-interaction={props.interaction?.mode ?? undefined}>
    {content}
    {props.customizing && <><button className="dashboard-drag-handle" aria-label={`Move ${widget.type} widget`} title="Drag to move" onPointerDown={(event) => props.onStartInteraction(event, "move")}><Grip size={16} /></button><button className="dashboard-resize-handle resize-x" aria-label="Resize widget width" title="Drag to change width" onPointerDown={(event) => props.onStartInteraction(event, "x")}><span>↔</span></button><button className="dashboard-resize-handle resize-y" aria-label="Resize widget height" title="Drag to change height" onPointerDown={(event) => props.onStartInteraction(event, "y")}><span>↕</span></button><button className="dashboard-resize-handle resize-both" aria-label="Resize widget width and height" title="Drag to resize" onPointerDown={(event) => props.onStartInteraction(event, "both")}><span>↘</span></button></>}
  </div>;
}

function widgetHeaderControls(props: WidgetProps) {
  return { customizing: props.customizing, configured: props.configuredWidget === props.widget.instanceId, spaces: props.spaces, onConfigure: props.onConfigure, onRemove: props.onRemove, onUpdate: props.onUpdate };
}

function ContinueWorkingWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean }) {
  const { recentWorkspaces, openWorkspace, loading, style, widgetTitle } = props;
  const recent = recentWorkspaces.slice(0, 4);
  return <section className="dashboard-widget" style={style}><WidgetHeader title={widgetTitle ?? "Continue working"} action="Continue" onAction={() => recent[0] && openWorkspace(recent[0].space, recent[0].workspace.id)} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{loading ? <WidgetLoading /> : recent.length ? <ul>{recent.map(({ space, workspace }) => <li key={workspace.id}><button className="dashboard-row" onClick={() => openWorkspace(space, workspace.id)}><FolderOpen size={14} /><span>{workspace.name}</span><small>{space.name}</small></button></li>)}</ul> : <WidgetEmpty text="No workspace opened recently." />}</section>;
}

function UpcomingTasksWidget(props: WidgetProps & { style: React.CSSProperties; limit: number; includeDeadlines: boolean; configured: boolean }) {
  const { tasks, spaceNameById, createTask, openTasks, loading, style, limit, includeDeadlines, widgetTitle } = props;
  const now = Date.now();
  const upcoming = tasks.filter((task) => (includeDeadlines && task.dueDate && task.dueDate >= localTodayKey()) || (task.scheduledStart !== null && task.scheduledStart * 1000 >= now))
    .sort((a, b) => taskSortTime(a) - taskSortTime(b)).slice(0, limit);
  return <section className="dashboard-widget" style={style}><WidgetHeader title={widgetTitle ?? "Upcoming tasks"} summary={`${tasks.length} pending`} action="New task" onAction={createTask} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{loading ? <WidgetLoading /> : upcoming.length ? <ul>{upcoming.map((task) => <li key={task.id}><button className="dashboard-row" onClick={openTasks}><CheckSquare2 size={14} /><span>{task.title}</span><small>{task.dueDate ? `Due ${formatDate(task.dueDate)}` : `Scheduled ${formatTimestamp(task.scheduledStart!)}`}{task.spaceId && spaceNameById.get(task.spaceId) ? ` · ${spaceNameById.get(task.spaceId)}` : ""}</small></button></li>)}</ul> : <WidgetEmpty text="No upcoming tasks or deadlines." />}</section>;
}

function AgendaWidget(props: WidgetProps & { style: React.CSSProperties; days: number; includeTasks: boolean; configured: boolean }) {
  const { events, tasks, createEvent, openCalendar, openTasks, loading, style, days, includeTasks, widgetTitle } = props;
  const end = Date.now() + days * 86_400_000;
  const entries: { id: string; title: string; at: number; kind: "event" | "task" }[] = events.filter((event) => event.endAt * 1000 >= Date.now() && event.startAt * 1000 <= end).map((event) => ({ id: `event:${event.id}`, title: event.title, at: event.startAt, kind: "event" }));
  if (includeTasks) for (const task of tasks) {
    if (task.scheduledStart !== null && task.scheduledStart * 1000 >= Date.now() && task.scheduledStart * 1000 <= end) entries.push({ id: `scheduled:${task.id}`, title: task.title, at: task.scheduledStart, kind: "task" as const });
    if (task.dueDate && task.dueDate >= localTodayKey() && Date.parse(`${task.dueDate}T00:00:00`) <= end) entries.push({ id: `deadline:${task.id}`, title: task.title, at: Math.floor(Date.parse(`${task.dueDate}T00:00:00`) / 1000), kind: "task" as const });
  }
  const upcoming = entries.sort((a, b) => a.at - b.at).slice(0, 6);
  return <section className="dashboard-widget" style={style}><WidgetHeader title={widgetTitle ?? "Agenda"} action="New event" onAction={createEvent} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{loading ? <WidgetLoading /> : upcoming.length ? <ul>{upcoming.map((entry) => <li key={entry.id}><button className="dashboard-row" onClick={entry.kind === "event" ? openCalendar : openTasks}>{entry.kind === "event" ? <CalendarDays size={14} /> : <CheckSquare2 size={14} />}<span>{entry.title}</span><small>{formatTimestamp(entry.at)}{entry.kind === "task" ? " · Task" : ""}</small></button></li>)}</ul> : <WidgetEmpty text="Nothing on the agenda." />}</section>;
}

function RecentNotesWidget(props: WidgetProps & { style: React.CSSProperties; limit: number; configured: boolean }) {
  const { notes, openNote, loading, style, limit, widgetTitle } = props;
  const recent = notes.slice(0, limit);
  return <section className="dashboard-widget" style={style}><WidgetHeader title={widgetTitle ?? "Recent notes"} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{loading ? <WidgetLoading /> : recent.length ? <ul>{recent.map((note) => <li key={note.id}><button className="dashboard-row" onClick={() => openNote(note)}><FileText size={14} /><span>{note.title}</span><small>{formatRelative(note.updatedAt)}</small></button></li>)}</ul> : <WidgetEmpty text="No notes yet." />}</section>;
}

function RecentDocumentsWidget(props: WidgetProps & { style: React.CSSProperties; limit: number; configured: boolean }) {
  const { documents, openDocument, loading, style, limit, widgetTitle } = props;
  const recent = documents.slice(0, limit);
  return <section className="dashboard-widget" style={style}><WidgetHeader title={widgetTitle ?? "Recent documents"} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{loading ? <WidgetLoading /> : recent.length ? <ul>{recent.map((document) => <li key={document.id}><button className="dashboard-row" onClick={() => openDocument(document)}><FileText size={14} /><span>{document.title}</span><small>{formatRelative(document.updatedAt)}</small></button></li>)}</ul> : <WidgetEmpty text="No documents yet." />}</section>;
}

function FavoritesWidget(props: WidgetProps & { style: React.CSSProperties; limit: number; configured: boolean }) {
  const favoriteKeys = new Set(props.favorites.map((favorite) => `${favorite.resourceKind}:${favorite.resourceId}`));
  const notes = props.notes.filter((item) => favoriteKeys.has(`note:${item.id}`)).map((item) => ({ kind: "note" as const, id: item.id, title: item.title, updatedAt: item.updatedAt, open: () => props.openNote(item) }));
  const documents = props.documents.filter((item) => favoriteKeys.has(`document:${item.id}`)).map((item) => ({ kind: "document" as const, id: item.id, title: item.title, updatedAt: item.updatedAt, open: () => props.openDocument(item) }));
  const workspaces = props.allWorkspaces.filter(({ workspace }) => favoriteKeys.has(`workspace:${workspace.id}`)).map(({ space, workspace }) => ({ kind: "workspace" as const, id: workspace.id, title: workspace.name, updatedAt: workspace.updatedAt, open: () => props.openWorkspace(space, workspace.id) }));
  const items = [...notes, ...documents, ...workspaces].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, props.limit);
  return <section className="dashboard-widget" style={props.style}><WidgetHeader title={props.widgetTitle ?? "Favorites"} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{props.loading ? <WidgetLoading /> : items.length ? <ul>{items.map((item) => <li key={`${item.kind}:${item.id}`}><button className="dashboard-row" onClick={item.open}><Star size={14} fill="currentColor" /><span>{item.title}</span><small>{item.kind}</small></button></li>)}</ul> : <WidgetEmpty text="Favorite notes, documents, or workspaces for quick access." />}</section>;
}

function SpacesWidget(props: WidgetProps & { style: React.CSSProperties; limit: number; includeArchived: boolean; configured: boolean }) {
  const { spaces, openSpace, loading, style, limit, includeArchived, widgetTitle } = props;
  const visible = spaces.filter((space) => includeArchived || !space.archived).slice(0, limit);
  return <section className="dashboard-widget" style={style}><WidgetHeader title={widgetTitle ?? "Spaces"} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}{loading ? <WidgetLoading /> : visible.length ? <ul>{visible.map((space) => <li key={space.id}><button className="dashboard-row" onClick={() => openSpace(space.id)}><Layers size={14} /><span>{space.name}</span><ArrowRight size={13} /></button></li>)}</ul> : <WidgetEmpty text="Create a Space to begin." />}</section>;
}

function QuickActionsWidget(props: WidgetProps & { style: React.CSSProperties; showCreateTask: boolean; showCreateEvent: boolean; configured: boolean }) {
  const { createSpace, createTask, createEvent, style, showCreateTask, showCreateEvent, widgetTitle } = props;
  return <section className="dashboard-widget dashboard-quick-actions" style={style}><WidgetHeader title={widgetTitle ?? "Quick actions"} {...widgetHeaderControls(props)} />{props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}<div className="dashboard-action-list">{props.scope.kind === "global" && <button onClick={createSpace}><Plus size={14} />New Space</button>}{showCreateTask && <button onClick={createTask}><CheckSquare2 size={14} />New task</button>}{showCreateEvent && <button onClick={createEvent}><CalendarDays size={14} />New event</button>}</div></section>;
}

function WidgetHeader({ title, summary, action, onAction, customizing, configured, onConfigure, onRemove }: { title: string; summary?: string; action?: string; onAction?: () => void; customizing?: boolean; configured?: boolean; onConfigure?: () => void; onRemove?: () => void }) {
  return <header className="dashboard-widget-header"><h2>{title}</h2>{summary && <span className="dashboard-widget-summary">{summary}</span>}<div className="dashboard-widget-header-actions">{action && onAction && !customizing && <button className="dashboard-widget-action" onClick={onAction}>{action}<ArrowRight size={12} /></button>}{customizing && <><button className="dashboard-widget-control" aria-label={`Configure ${title}`} aria-expanded={configured} onClick={onConfigure}><Settings2 size={14} /></button><button className="dashboard-widget-control" aria-label={`Remove ${title}`} onClick={onRemove}><X size={14} /></button></>}</div></header>;
}
function WidgetConfigurationEditor({ widget, spaces, scope, onUpdate, onClose, goals = [] }: { widget: DashboardWidget; spaces: PersistentSpace[]; scope: DashboardScope; onUpdate: (patch: Record<string, unknown>) => void; onClose: () => void; goals?: StudyGoal[] }) {
  const definition = DASHBOARD_WIDGET_REGISTRY[widget.type as DashboardWidgetType];
  if (!definition) return null;
  const config = widget.configuration as Record<string, unknown>;
  const supportsLimit = "limit" in definition.defaultConfiguration;
  const supportsSpace = scope.kind === "global" && widget.type !== "spaces" && widget.type !== "quickActions";
  const supportsPeriod = widget.type === "studyTime" || widget.type === "studyActivityChart";
  const configSpaceId = typeof config.spaceId === "string" ? config.spaceId : "";
  const configGoalId = typeof config.goalId === "string" ? config.goalId : "";
  const selectableGoals = goals.filter((goal) => scope.kind === "space" ? goal.spaceId === scope.spaceId : configSpaceId ? goal.spaceId === configSpaceId : true);
  return <div className="dashboard-config-popover" role="group" aria-label={`Configure ${definition.label}`}>
    <label className="dashboard-config-field"><span>Widget title</span><input aria-label="Widget title" maxLength={80} value={typeof config.title === "string" ? config.title : ""} placeholder={definition.label} onChange={(event) => onUpdate({ title: event.currentTarget.value || undefined })} /></label>
    {supportsLimit && <label className="dashboard-config-field"><span>Items</span><select aria-label="Item limit" value={numberConfig(config.limit, 5)} onChange={(event) => onUpdate({ limit: Number(event.currentTarget.value) })}>{[3, 5, 8, 12, 20].map((limit) => <option key={limit} value={limit}>{limit}</option>)}</select></label>}
    {supportsSpace && <label className="dashboard-config-field"><span>Space</span><select aria-label="Filter by Space" value={configSpaceId} onChange={(event) => onUpdate({ spaceId: event.currentTarget.value || undefined })}><option value="">All Spaces</option>{configSpaceId && !spaces.some((space) => space.id === configSpaceId) && <option value={configSpaceId}>Unavailable Space</option>}{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select></label>}
    {supportsPeriod && <label className="dashboard-config-field"><span>Period</span><select aria-label="Statistics period" value={config.period as string} onChange={(event) => onUpdate({ period: event.currentTarget.value })}>{[["today", "Today"], ["thisWeek", "This week"], ["thisMonth", "This month"], ["thisYear", "This year"], ["allTime", "All time"]].map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>}
    {widget.type === "studyTime" && <label className="dashboard-config-check"><input type="checkbox" checked={config.showComparison !== false} onChange={(event) => onUpdate({ showComparison: event.currentTarget.checked })} /><span>Show previous period</span></label>}
    {widget.type === "studyActivityChart" && <label className="dashboard-config-field"><span>Aggregation</span><select aria-label="Chart aggregation" value={String(config.aggregation)} onChange={(event) => onUpdate({ aggregation: event.currentTarget.value })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>}
    {widget.type === "studyStreak" && <label className="dashboard-config-field"><span>Streak</span><select aria-label="Streak metric" value={String(config.metric)} onChange={(event) => onUpdate({ metric: event.currentTarget.value })}><option value="current">Current streak</option><option value="longest">Longest streak</option></select></label>}
    {widget.type === "activityHeatmap" && <label className="dashboard-config-field"><span>Months</span><select aria-label="Heatmap period" value={numberConfig(config.months, 12)} onChange={(event) => onUpdate({ months: Number(event.currentTarget.value) })}>{[3, 6, 12].map((months) => <option key={months} value={months}>{months} months</option>)}</select></label>}
    {widget.type === "studyGoalProgress" && <label className="dashboard-config-field"><span>Goal</span><select aria-label="Goal to show" value={configGoalId} onChange={(event) => onUpdate({ goalId: event.currentTarget.value || undefined })}><option value="">Show matching goals</option>{configGoalId && !selectableGoals.some((goal) => goal.id === configGoalId) && <option value={configGoalId}>Unavailable goal</option>}{selectableGoals.map((goal) => <option key={goal.id} value={goal.id}>{goal.name} · {goal.period}</option>)}</select></label>}
    <button className="dashboard-config-done" onClick={onClose}>Done</button>
  </div>;
}

function StudyTimeWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean; period: DashboardStudyPeriod; showComparison: boolean }) {
  const { spaceId, missingSpace } = widgetStatsScope(props);
  const statistics = dashboardStatistics(props, props.period, spaceId);
  const periodLabel = dashboardPeriodLabel(props.period);
  return <section className="dashboard-widget dashboard-stat-widget dashboard-study-time-widget" style={props.style}>
    <WidgetHeader title={props.widgetTitle ?? "Study time"} summary={periodLabel} {...widgetHeaderControls(props)} />
    {props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}
    {missingSpace ? <WidgetEmpty text="The selected Space is no longer available." /> : !statistics ? <StatisticsUnavailable activity={props.activity} /> : <div className="dashboard-stat-content"><strong className="dashboard-stat-value">{formatStudyDuration(statistics.totalActiveDuration)}</strong>{props.showComparison && statistics.comparison && <small className="dashboard-stat-detail">{formatStudyDuration(Math.abs(statistics.comparison.changeDuration))} {statistics.comparison.changeDuration > 0 ? "more" : statistics.comparison.changeDuration < 0 ? "less" : "unchanged"} than the previous period</small>}{props.trackingEnabled === false && <small className="dashboard-stat-state">Tracking is off</small>}</div>}
  </section>;
}

function StudyStreakWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean; metric: "current" | "longest" }) {
  const { spaceId, missingSpace } = widgetStatsScope(props);
  const statistics = dashboardStatistics(props, "thisWeek", spaceId);
  const days = statistics ? (props.metric === "current" ? statistics.currentStreak : statistics.longestStreak) : 0;
  const label = props.metric === "current" ? "Current streak" : "Longest streak";
  return <section className="dashboard-widget dashboard-stat-widget dashboard-study-streak-widget" style={props.style}>
    <WidgetHeader title={props.widgetTitle ?? "Study streak"} {...widgetHeaderControls(props)} />
    {props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}
    {missingSpace ? <WidgetEmpty text="The selected Space is no longer available." /> : !statistics ? <StatisticsUnavailable activity={props.activity} /> : <div className="dashboard-stat-content"><strong className="dashboard-stat-value">{days} <small>{days === 1 ? "day" : "days"}</small></strong><span className="dashboard-stat-detail">{label}</span>{props.trackingEnabled === false && <small className="dashboard-stat-state">Tracking is off</small>}</div>}
  </section>;
}

function StudyGoalProgressWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean; goalId?: string; limit: number }) {
  const { spaceId, missingSpace } = widgetStatsScope(props);
  const statistics = dashboardStatistics(props, "thisWeek", spaceId);
  const goals = props.activity.goals.filter((goal) => {
    if (props.scope.kind === "space") return goal.spaceId === props.scope.spaceId;
    if (spaceId) return goal.spaceId === spaceId;
    return true;
  });
  const selected = props.goalId ? goals.filter((goal) => goal.id === props.goalId) : goals.filter((goal) => goal.enabled);
  const capacity = Math.min(props.limit, props.widget.position.height >= 5 ? 5 : props.widget.position.height >= 4 ? 4 : props.widget.position.height >= 3 ? 2 : 1);
  return <section className="dashboard-widget dashboard-stat-widget dashboard-study-goals-widget" style={props.style}>
    <WidgetHeader title={props.widgetTitle ?? "Study goal progress"} summary={selected.length ? `${selected.length} ${selected.length === 1 ? "goal" : "goals"}` : undefined} {...widgetHeaderControls(props)} />
    {props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} goals={props.activity.goals} />}
    {missingSpace ? <WidgetEmpty text="The selected Space is no longer available." /> : !statistics ? <StatisticsUnavailable activity={props.activity} /> : !props.activity.goalsLoaded ? <WidgetLoading /> : props.goalId && !selected.length ? <WidgetEmpty text="This goal is no longer available." /> : selected.length ? <ul className="dashboard-goal-progress-list">{selected.slice(0, capacity).map((goal) => <DashboardGoalProgress key={goal.id} goal={goal} statistics={statistics} filteredSpaceId={spaceId} />)}</ul> : <WidgetEmpty text={goals.length ? "No enabled goals match this scope." : "No study goals yet."} />}
    {props.trackingEnabled === false && <small className="dashboard-stat-state">Tracking is off; saved activity is still counted.</small>}
  </section>;
}

function DashboardGoalProgress({ goal, statistics, filteredSpaceId }: { goal: StudyGoal; statistics: StudyStatistics; filteredSpaceId: string | null }) {
  if (!goal.enabled) return <li data-goal-enabled="false"><strong>{goal.name}</strong><small>Goal is paused</small></li>;
  const today = localDateKey(new Date());
  const active = goal.period === "daily"
    ? filteredSpaceId ? statistics.daily.find((day) => day.date === today)?.activeDuration ?? 0
      : goal.spaceId ? statistics.dailyBySpace.find((day) => day.date === today && day.spaceId === goal.spaceId)?.activeDuration ?? 0
        : statistics.daily.find((day) => day.date === today)?.activeDuration ?? 0
    : filteredSpaceId ? statistics.totalActiveDuration
      : goal.spaceId ? statistics.bySpace.find((space) => space.spaceId === goal.spaceId)?.activeDuration ?? 0
        : statistics.totalActiveDuration;
  const progress = calculateStudyGoalProgress(active, goal.targetDuration);
  return <li data-goal-period={goal.period} data-goal-complete={progress.complete}><div><strong>{goal.name}</strong><small>{goal.period === "daily" ? "Today" : "This week"} · {progress.percent}%</small></div><div className="dashboard-goal-progress-track" role="progressbar" aria-label={`${goal.name} progress`} aria-valuemin={0} aria-valuemax={goal.targetDuration} aria-valuenow={Math.min(goal.targetDuration, active)} aria-valuetext={`${formatStudyDuration(active)} of ${formatStudyDuration(goal.targetDuration)}`}><i style={{ width: `${progress.percent}%` }} /></div><small>{formatStudyDuration(active)} of {formatStudyDuration(goal.targetDuration)}</small></li>;
}

function StudyActivityChartWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean; period: DashboardStudyPeriod; aggregation: "daily" | "weekly" | "monthly" }) {
  const { spaceId, missingSpace } = widgetStatsScope(props);
  const statistics = dashboardStatistics(props, props.period, spaceId);
  const data = statistics ? props.aggregation === "daily" ? statistics.daily : props.aggregation === "weekly" ? statistics.weekly : statistics.monthly : [];
  const visible = data.length > 18 ? data.slice(-18) : data;
  return <section className="dashboard-widget dashboard-stat-widget dashboard-activity-chart-widget" style={props.style}>
    <WidgetHeader title={props.widgetTitle ?? "Study activity"} summary={`${dashboardPeriodLabel(props.period)} · ${props.aggregation}`} {...widgetHeaderControls(props)} />
    {props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}
    {missingSpace ? <WidgetEmpty text="The selected Space is no longer available." /> : !statistics ? <StatisticsUnavailable activity={props.activity} /> : visible.every((item) => item.activeDuration === 0) ? <WidgetEmpty text="No activity in this period." /> : <DashboardActivityChart data={visible} />}
    {props.trackingEnabled === false && <small className="dashboard-stat-state">Tracking is off</small>}
  </section>;
}

function DashboardActivityChart({ data }: { data: Array<{ date?: string; periodStart?: string; activeDuration: number; sessionCount: number }> }) {
  const width = 560; const height = 88; const max = Math.max(1, ...data.map((item) => item.activeDuration)); const barWidth = Math.max(3, (width - Math.max(0, data.length - 1) * 5) / Math.max(data.length, 1));
  return <svg className="dashboard-stat-chart" viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Study activity chart">{data.map((item, index) => { const x = index * (barWidth + 5); const barHeight = item.activeDuration ? Math.max(2, item.activeDuration / max * 64) : 0; const label = `${item.date ?? item.periodStart}: ${formatStudyDuration(item.activeDuration)}, ${item.sessionCount} ${item.sessionCount === 1 ? "session" : "sessions"}`; return <g key={item.date ?? item.periodStart} tabIndex={0} role="img" aria-label={label}><title>{label}</title><rect className="dashboard-stat-chart-bar" x={x} y={72 - barHeight} width={barWidth} height={barHeight} rx="2" /><rect className="dashboard-stat-chart-hit" x={x} y="2" width={barWidth} height="70" /></g>; })}</svg>;
}

function ActivityHeatmapWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean; months: 3 | 6 | 12 }) {
  const { spaceId, missingSpace } = widgetStatsScope(props);
  const statistics = dashboardStatistics(props, "thisWeek", spaceId);
  const heatmap = statistics ? makeDashboardHeatmap(statistics.heatmap, props.months) : [];
  return <section className="dashboard-widget dashboard-stat-widget dashboard-activity-heatmap-widget" style={props.style}>
    <WidgetHeader title={props.widgetTitle ?? "Activity heatmap"} summary={`${props.months} months`} {...widgetHeaderControls(props)} />
    {props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}
    {missingSpace ? <WidgetEmpty text="The selected Space is no longer available." /> : !statistics ? <StatisticsUnavailable activity={props.activity} /> : heatmap.every((day) => day.duration === 0) ? <WidgetEmpty text="No study activity yet." /> : <DashboardHeatmap days={heatmap} />}
    {props.trackingEnabled === false && <small className="dashboard-stat-state">Tracking is off</small>}
  </section>;
}

function RecentStudySessionsWidget(props: WidgetProps & { style: React.CSSProperties; configured: boolean; limit: number }) {
  const { spaceId, missingSpace } = widgetStatsScope(props); const key = dashboardSessionRequestKey(spaceId); const sessions = props.activity.sessionsByKey[key] ?? [];
  const capacity = Math.min(props.limit, props.widget.position.height >= 5 ? 8 : props.widget.position.height >= 4 ? 5 : props.widget.position.height >= 3 ? 3 : 2);
  return <section className="dashboard-widget dashboard-stat-widget dashboard-recent-study-sessions-widget" style={props.style}>
    <WidgetHeader title={props.widgetTitle ?? "Recent study sessions"} {...widgetHeaderControls(props)} />
    {props.configured && <WidgetConfigurationEditor widget={props.widget} spaces={props.spaces} scope={props.scope} onUpdate={props.onUpdate} onClose={props.onConfigure} />}
    {missingSpace ? <WidgetEmpty text="The selected Space is no longer available." /> : props.activity.sessionLoading && !props.activity.sessionsByKey[key] ? <WidgetLoading /> : props.activity.error && !props.activity.sessionsByKey[key] ? <WidgetError text={props.activity.error} /> : sessions.length ? <ul className="dashboard-recent-session-list">{sessions.slice(0, capacity).map((session) => <li key={session.id}><span>{session.spaceName ?? "General"}</span><small>{compactSessionDate(session.startedAt)}</small><strong>{session.endedAt === null && session.source === "automatic" ? "Active · " : ""}{formatStudyDuration(session.activeDuration)}</strong></li>)}</ul> : <WidgetEmpty text="No study sessions yet." />}
    {props.trackingEnabled === false && <small className="dashboard-stat-state">Tracking is off</small>}
  </section>;
}

function StatisticsUnavailable({ activity }: { activity: DashboardActivityData }) { return activity.loading ? <WidgetLoading /> : activity.error ? <WidgetError text={activity.error} /> : <WidgetEmpty text="No study activity yet." />; }
function WidgetError({ text }: { text: string }) { return <p className="dashboard-widget-empty dashboard-widget-error" role="status">Could not load activity: {text}</p>; }
function widgetStatsScope(props: WidgetProps): { spaceId: string | null; missingSpace: boolean } {
  const config = props.widget.configuration as Record<string, unknown>;
  const spaceId = props.scope.kind === "space" ? props.scope.spaceId : typeof config.spaceId === "string" && config.spaceId ? config.spaceId : null;
  return { spaceId, missingSpace: Boolean(spaceId && !props.spaces.some((space) => space.id === spaceId)) };
}
function dashboardStatistics(props: WidgetProps, period: DashboardStudyPeriod, spaceId: string | null): StudyStatistics | undefined {
  return props.activity.statisticsByKey[dashboardStatisticsRequestKey(period, spaceId)];
}
function dashboardPeriodLabel(period: DashboardStudyPeriod) { return ({ today: "Today", thisWeek: "This week", thisMonth: "This month", thisYear: "This year", allTime: "All time" })[period]; }
function formatStudyDuration(seconds: number) { const minutes = Math.floor(Math.max(0, seconds) / 60); const hours = Math.floor(minutes / 60); const rest = minutes % 60; return hours ? `${hours}h${rest ? ` ${rest}m` : ""}` : `${rest}m`; }
function localDateKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function compactSessionDate(timestamp: number) { return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(timestamp * 1000)); }
function makeDashboardHeatmap(days: StudyStatistics["heatmap"], months: number) {
  const today = new Date(); const start = new Date(today.getFullYear(), today.getMonth() - months + 1, 1); const first = new Date(start.getFullYear(), start.getMonth(), start.getDate() - start.getDay());
  const values = new Map(days.map((day) => [day.date, day.activeDuration])); const result: { date: string; duration: number }[] = [];
  for (const date = new Date(first); date <= today; date.setDate(date.getDate() + 1)) result.push({ date: localDateKey(date), duration: values.get(localDateKey(date)) ?? 0 });
  return result;
}
function DashboardHeatmap({ days }: { days: { date: string; duration: number }[] }) {
  const weeks: { date: string; duration: number }[][] = []; for (let index = 0; index < days.length; index += 7) weeks.push(days.slice(index, index + 7));
  const max = Math.max(1, ...days.map((day) => day.duration));
  return <div className="dashboard-stat-heatmap" role="group" aria-label="Study activity heatmap">{weeks.map((week, index) => <div key={index} className="dashboard-stat-heatmap-week">{week.map((day) => { const level = day.duration ? Math.min(4, Math.max(1, Math.ceil(day.duration / max * 4))) : 0; return <span key={day.date} role="img" tabIndex={0} data-activity-level={level} title={`${day.date}: ${day.duration ? formatStudyDuration(day.duration) : "No activity"}`} aria-label={`${day.date}: ${day.duration ? formatStudyDuration(day.duration) : "No activity"}`} />; })}</div>)}</div>;
}

function widgetIcon(type: DashboardWidgetType) {
  switch (type) {
    case "continueWorking": return BriefcaseBusiness;
    case "upcomingTasks": return ListTodo;
    case "agenda": return CalendarRange;
    case "recentNotes": return StickyNote;
    case "recentDocuments": return Files;
    case "favorites": return Star;
    case "spaces": return Layers;
    case "quickActions": return Zap;
    case "studyTime": return Clock;
    case "studyStreak": return Flame;
    case "studyGoalProgress": return Target;
    case "studyActivityChart": return ChartNoAxesColumnIncreasing;
    case "activityHeatmap": return Activity;
    case "recentStudySessions": return History;
  }
}
function findAvailablePosition(widgets: DashboardWidget[], requested: GridPosition): GridPosition | null {
  const overlaps = (x: number, y: number) => widgets.some((widget) => x < widget.position.x + widget.position.width && x + requested.width > widget.position.x && y < widget.position.y + widget.position.height && y + requested.height > widget.position.y);
  for (let y = 0; y <= DASHBOARD_GRID_MAX_START_ROW; y += 1) {
    for (let x = 0; x <= 12 - requested.width; x += 1) {
      if (!overlaps(x, y)) return { ...requested, x, y };
    }
  }
  return null;
}
function WidgetEmpty({ text }: { text: string }) { return <p className="dashboard-widget-empty">{text}</p>; }
function WidgetLoading() { return <p className="dashboard-widget-empty">Loading…</p>; }
function numberConfig(value: unknown, fallback: number): number { return Number.isInteger(value) && typeof value === "number" && value > 0 ? Math.min(value, 20) : fallback; }
function taskSortTime(task: Task): number { return task.dueDate ? Date.parse(`${task.dueDate}T00:00:00`) : (task.scheduledStart ?? Number.MAX_SAFE_INTEGER) * 1000; }
function localTodayKey(): string { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; }
function formatDate(value: string): string { const [year, month, day] = value.split("-").map(Number); return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(year, month - 1, day)); }
function formatTimestamp(seconds: number): string { return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(seconds * 1000)); }
function formatRelative(timestamp: number): string { return formatRelativeUpdate(timestamp); }
