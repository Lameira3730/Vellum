import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Clock, Plus, SlidersHorizontal, X } from "lucide-react";
import {
  epochToLocalDateKey,
  getCalendarRange,
  itemsForDate,
  layoutOverlappingItems,
  loadCalendarData,
  localDayStartEpoch,
  localTodayKey,
  moveCalendarItem,
  moveCalendarItemToLocalMinute,
  navigateCalendarDate,
  parseLocalDateKey,
  resizeCalendarItem,
  resizeCalendarItemDate,
  snapCalendarMinute,
  weekdayMondayIndex,
  type CalendarResizeEdge,
  addLocalDays,
  type CalendarItem,
  type CalendarRange,
  type CalendarViewMode,
} from "./calendarEngine";
import { calendarRepository, type CalendarEvent } from "./data/calendar";
import type { PersistentSpace } from "./data/spaces";
import { recordRecentSearchResource } from "./data/globalSearch";
import { tasksRepository, type Task, type TaskPriority, type TaskStatus } from "./data/tasks";
import { TaskEditDialog } from "./TasksView";
import { ReminderControls } from "./ReminderControls";
import { remindersRepository, defaultNotificationPreferences, notificationPreferencesKey, type NotificationPreferences } from "./data/reminders";
import {
  DEFAULT_CALENDAR_VIEW_PREFERENCES,
  mergeCalendarViewPreferences,
  viewPreferencesRepository,
  type CalendarViewPreferences,
} from "./data/viewPreferences";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VIEW_MODES: { id: CalendarViewMode; label: string }[] = [
  { id: "month", label: "Month" },
  { id: "week", label: "Week" },
  { id: "day", label: "Day" },
];
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const HOUR_HEIGHT = 48;

type EventDialogState =
  | { mode: "create"; startDate: string; endDate: string; startTime: string; endTime: string; allDay: boolean }
  | { mode: "edit"; event: CalendarEvent; occurrence?: CalendarItem };

type CalendarGestureMode = "move" | CalendarResizeEdge;
type CalendarGesture = {
  pointerId: number;
  item: CalendarItem;
  mode: CalendarGestureMode;
  sourceDateKey: string;
  startX: number;
  startY: number;
  grabOffsetMinutes: number;
  moved: boolean;
  preview: CalendarItem | null;
};
type CalendarPreview = { item: CalendarItem; x: number; y: number; mode: CalendarGestureMode };

type CalendarViewProps = {
  spaceId?: string | null;
  spaces: PersistentSpace[];
  showHeader?: boolean;
  createRequest?: number;
  onCreateRequestHandled?: () => void;
  focusEventId?: string | null;
  onFocusEventHandled?: () => void;
};

export default function CalendarView({ spaceId = null, spaces, createRequest = 0, onCreateRequestHandled, focusEventId, onFocusEventHandled }: CalendarViewProps) {
  const isGlobal = spaceId === null;
  const [mode, setMode] = useState<CalendarViewMode>(DEFAULT_CALENDAR_VIEW_PREFERENCES.defaultView);
  const [preferences, setPreferences] = useState<CalendarViewPreferences>(DEFAULT_CALENDAR_VIEW_PREFERENCES);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [todayKey, setTodayKey] = useState(() => localTodayKey());
  const [anchorKey, setAnchorKey] = useState(() => localTodayKey());
  const [range, setRange] = useState<CalendarRange>(() => getCalendarRange(localTodayKey(), DEFAULT_CALENDAR_VIEW_PREFERENCES.defaultView));
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMinutes, setNowMinutes] = useState(() => currentMinutesOfDay());
  const [eventDialog, setEventDialog] = useState<EventDialogState | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [calendarPreview, setCalendarPreview] = useState<CalendarPreview | null>(null);
  const timeGridRef = useRef<HTMLDivElement | null>(null);
  const loadVersionRef = useRef(0);
  const gestureRef = useRef<CalendarGesture | null>(null);
  const suppressClickUntilRef = useRef(0);
  const handledCreateRequestRef = useRef(0);
  const preferenceKey = spaceId ? `view.calendar.space.${spaceId}` : "view.calendar.global";

  useEffect(() => {
    if (!focusEventId) return;
    let active = true;
    void calendarRepository.getEvent(focusEventId).then((event) => {
      if (!active) return;
      if (event && (spaceId === null || event.spaceId === spaceId)) {
        setAnchorKey(epochToLocalDateKey(event.startAt));
        setEventDialog({ mode: "edit", event });
      } else setError("Event is no longer available.");
    }).catch((reason) => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) onFocusEventHandled?.(); });
    return () => { active = false; };
  }, [focusEventId, onFocusEventHandled, spaceId]);

  useEffect(() => {
    let active = true;
    setPreferencesLoaded(false);
    void viewPreferencesRepository.get<CalendarViewPreferences>(preferenceKey).then((stored) => {
      if (!active) return;
      const next = mergeCalendarViewPreferences(stored);
      setPreferences(next);
      setMode(next.defaultView);
      if (!focusEventId) setAnchorKey(localTodayKey());
    }).catch((reason) => {
      if (active) setError(errorMessage(reason));
    }).finally(() => { if (active) setPreferencesLoaded(true); });
    return () => { active = false; };
  }, [preferenceKey]);

  useEffect(() => {
    if (!preferencesLoaded) return;
    const timer = window.setTimeout(() => {
      void viewPreferencesRepository.save(preferenceKey, preferences).catch((reason) => setError(errorMessage(reason)));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [preferenceKey, preferences, preferencesLoaded]);

  const spaceNameById = useMemo(
    () => new Map(spaces.map((space) => [space.id, space.name])),
    [spaces],
  );

  const refresh = useCallback(async () => {
    const request = ++loadVersionRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await loadCalendarData(calendarRepository.getFeed, {
        spaceId,
        anchorKey,
        mode,
      });
      if (request === loadVersionRef.current) {
        setRange(next.range);
        setItems(next.items);
      }
    } catch (reason) {
      if (request === loadVersionRef.current) setError(errorMessage(reason));
    } finally {
      if (request === loadVersionRef.current) setLoading(false);
    }
  }, [spaceId, anchorKey, mode]);

  const beginGesture = (item: CalendarItem, gestureMode: CalendarGestureMode, event: React.PointerEvent<HTMLElement>, sourceDateKey: string, grabOffsetMinutes = 0) => {
    if (event.button !== 0 || gestureRef.current) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The global listeners still handle the pointer. */ }
    gestureRef.current = {
      pointerId: event.pointerId,
      item,
      mode: gestureMode,
      sourceDateKey,
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetMinutes,
      moved: false,
      preview: null,
    };
  };

  const persistGesture = useCallback(async (next: CalendarItem) => {
    setError(null);
    try {
      if (next.kind === "event") {
        const event = await calendarRepository.getEvent(next.sourceId);
        if (event?.recurrence && next.occurrenceDateKey) {
          const current = event.recurrence.overrides?.[next.occurrenceDateKey] ?? {};
          await calendarRepository.updateEvent(next.sourceId, { recurrence: { ...event.recurrence, overrides: { ...(event.recurrence.overrides ?? {}), [next.occurrenceDateKey]: { ...current, startAt: next.startAt, endAt: next.endAt, allDay: next.allDay } } } });
        } else await calendarRepository.updateEvent(next.sourceId, { startAt: next.startAt, endAt: next.endAt, allDay: next.allDay });
      } else if (next.kind === "task_deadline") {
        await tasksRepository.update(next.sourceId, { dueDate: next.dueDate ?? next.startDateKey });
      } else {
        await tasksRepository.update(next.sourceId, { scheduledStart: next.startAt, scheduledEnd: next.endAt });
      }
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setCalendarPreview(null);
    }
  }, [refresh]);

  useEffect(() => {
    const pointerMove = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      if (!gesture.moved && Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) < 5) return;
      gesture.moved = true;
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const dayTarget = element?.closest<HTMLElement>("[data-calendar-date]");
      const destinationDateKey = dayTarget?.dataset.calendarDate;
      if (!destinationDateKey) return;
      let next: CalendarItem;
      if (mode === "month") {
        next = moveCalendarItem(gesture.item, destinationDateKey, undefined, gesture.sourceDateKey);
      } else {
        const allDayTarget = element?.closest<HTMLElement>(".calendar-allday-cell");
        if (allDayTarget) {
          next = gesture.mode === "move"
            ? moveCalendarItem(gesture.item, destinationDateKey, undefined, gesture.sourceDateKey)
            : resizeCalendarItemDate(gesture.item, gesture.mode, destinationDateKey);
          gesture.preview = next;
          setCalendarPreview({ item: next, x: event.clientX, y: event.clientY, mode: gesture.mode });
          return;
        }
        const column = element?.closest<HTMLElement>(".calendar-day-column");
        if (!column) return;
        const bounds = column.getBoundingClientRect();
        const scrollOffset = timeGridRef.current?.scrollTop ?? 0;
        const pointerMinute = Math.max(0, Math.min(24 * 60, ((event.clientY - bounds.top + scrollOffset) / HOUR_HEIGHT) * 60));
        const targetMinute = snapCalendarMinute(gesture.mode === "move" ? pointerMinute - gesture.grabOffsetMinutes : pointerMinute);
        next = gesture.mode === "move"
          ? moveCalendarItemToLocalMinute(gesture.item, destinationDateKey, targetMinute)
          : resizeCalendarItem(gesture.item, gesture.mode, destinationDateKey, targetMinute);
      }
      gesture.preview = next;
      setCalendarPreview({ item: next, x: event.clientX, y: event.clientY, mode: gesture.mode });
    };
    const pointerUp = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      gestureRef.current = null;
      if (gesture.moved && gesture.preview) {
        suppressClickUntilRef.current = Date.now() + 250;
        void persistGesture(gesture.preview);
      } else {
        setCalendarPreview(null);
      }
    };
    const cancel = (event?: PointerEvent) => {
      if (event && gestureRef.current?.pointerId !== event.pointerId) return;
      gestureRef.current = null;
      setCalendarPreview(null);
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && gestureRef.current) {
        event.preventDefault();
        cancel();
      }
    };
    window.addEventListener("pointermove", pointerMove);
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", keyDown);
    return () => {
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", keyDown);
    };
  }, [mode, persistGesture]);

  useEffect(() => {
    loadVersionRef.current += 1;
    setItems([]);
    setLoading(true);
  }, [spaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const tick = () => {
      setTodayKey(localTodayKey());
      setNowMinutes(currentMinutesOfDay());
    };
    const interval = window.setInterval(tick, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (mode === "month") return;
    const scroller = timeGridRef.current;
    if (!scroller) return;
    const targetHour = preferences.startHour;
    scroller.scrollTop = targetHour * HOUR_HEIGHT;
  }, [mode, spaceId, preferences.startHour]);

  const navigate = (direction: "previous" | "next" | "today") => {
    setAnchorKey((current) => navigateCalendarDate(current, mode, direction, todayKey));
  };

  const changeMode = (next: CalendarViewMode) => {
    setMode(next);
    setPreferences((current) => ({ ...current, defaultView: next }));
  };

  const visibleItems = useMemo(() => items.filter((item) => {
    if (item.kind === "event" && !preferences.showEvents) return false;
    if (item.kind === "task_deadline" && !preferences.showTaskDeadlines) return false;
    if (item.kind === "task_scheduled" && !preferences.showScheduledTasks) return false;
    if (isGlobal && preferences.spaceFilter !== "all" && item.spaceId !== (preferences.spaceFilter === "none" ? null : preferences.spaceFilter)) return false;
    return true;
  }), [items, preferences, isGlobal]);

  const visibleRange = useMemo(() => preferences.showWeekends ? range : { ...range, dayKeys: range.dayKeys.filter((date) => weekdayMondayIndex(date) < 5) }, [range, preferences.showWeekends]);

  const openCreateAtDate = (dateKey: string, startHour = 9, allDay = false) => {
    const clampedStart = Math.max(0, Math.min(22, startHour));
    const clampedEnd = Math.min(23, clampedStart + 1);
    setEventDialog({
      mode: "create",
      startDate: dateKey,
      endDate: dateKey,
      startTime: formatHourInput(clampedStart),
      endTime: formatHourInput(clampedEnd),
      allDay,
    });
  };

  useEffect(() => {
    if (createRequest <= 0 || handledCreateRequestRef.current === createRequest) return;
    handledCreateRequestRef.current = createRequest;
    openCreateAtDate(anchorKey);
    onCreateRequestHandled?.();
  }, [createRequest, anchorKey, onCreateRequestHandled]);

  const handleItemClick = async (item: CalendarItem) => {
    if (Date.now() < suppressClickUntilRef.current) return;
    setError(null);
    try {
      if (item.kind === "event") {
        const event = await calendarRepository.getEvent(item.sourceId);
        if (event) { setEventDialog({ mode: "edit", event, occurrence: item.occurrenceDateKey ? item : undefined }); recordRecentSearchResource("event", event.id, event.spaceId); }
      } else {
        const task = await tasksRepository.get(item.sourceId);
        if (task) { setEditingTask(task); recordRecentSearchResource("task", task.id, task.spaceId); }
      }
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const saveTaskEdit = async (
    id: string,
    patch: {
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      dueDate: string | null;
      scheduledStart: number | null;
      scheduledEnd: number | null;
      spaceId: string | null;
    },
  ) => {
    await tasksRepository.update(id, patch);
    setEditingTask(null);
    await refresh();
  };

  const deleteTask = async (id: string) => {
    setError(null);
    try {
      await tasksRepository.remove(id);
      setEditingTask(null);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const title = useMemo(() => formatRangeTitle(range), [range]);

  return (
    <div className={`calendar-view is-${preferences.density}`}>
      <div className="calendar-toolbar">
        <div className="calendar-nav-group">
          <h1 className="calendar-range-title">{title}</h1>
          <div className="calendar-nav-controls">
            <button type="button" className="icon-button" onClick={() => navigate("previous")} aria-label="Previous">
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="calendar-today-button" onClick={() => navigate("today")}>
              Today
            </button>
            <button type="button" className="icon-button" onClick={() => navigate("next")} aria-label="Next">
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        <div className="calendar-toolbar-right">
          <div className="calendar-mode-switch" role="tablist" aria-label="Calendar view">
            {VIEW_MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={mode === item.id}
                className={`calendar-mode-button ${mode === item.id ? "is-active" : ""}`}
                onClick={() => changeMode(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="calendar-view-options-anchor">
            <button type="button" className="calendar-view-options-button" aria-label="Calendar view options" aria-expanded={optionsOpen} aria-haspopup="dialog" onClick={() => setOptionsOpen((open) => !open)}>
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>View</span>
            </button>
            {optionsOpen && <CalendarViewOptions value={preferences} spaces={spaces} isGlobal={isGlobal} onChange={(next) => { setPreferences(next); if (next.defaultView !== mode) setMode(next.defaultView); }} onClose={() => setOptionsOpen(false)} />}
          </div>
          <button
            type="button"
            className="calendar-new-button"
            onClick={() => openCreateAtDate(anchorKey)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Event</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="tasks-error" role="alert">
          <span>{error}</span>
          <button type="button" className="text-action" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {loading && items.length === 0 ? (
        <p className="tasks-empty">Loading calendar…</p>
      ) : mode === "month" ? (
        <MonthGrid
          range={range}
          items={visibleItems}
          todayKey={todayKey}
          isGlobal={isGlobal}
          spaceNameById={spaceNameById}
          onCreateAtDate={(dateKey) => openCreateAtDate(dateKey)}
          onItemClick={(item) => void handleItemClick(item)}
          onOpenDay={(dateKey) => {
            setAnchorKey(dateKey);
            changeMode("day");
          }}
          showWeekends={preferences.showWeekends}
          showWeekNumbers={preferences.showWeekNumbers}
          timeFormat={preferences.timeFormat}
          density={preferences.density}
          onStartInteraction={beginGesture}
        />
      ) : (
        <TimeGridView
          range={visibleRange}
          items={visibleItems}
          todayKey={todayKey}
          nowMinutes={nowMinutes}
          scrollerRef={timeGridRef}
          onCreateAtSlot={(dateKey, hour) => openCreateAtDate(dateKey, hour)}
          onItemClick={(item) => void handleItemClick(item)}
          startHour={preferences.startHour}
          endHour={preferences.endHour}
          showWeekNumbers={preferences.showWeekNumbers}
          timeFormat={preferences.timeFormat}
          density={preferences.density}
          onStartInteraction={beginGesture}
        />
      )}

      {eventDialog && (
        <EventDialog
          state={eventDialog}
          spaces={spaces}
          isGlobal={isGlobal}
          activeSpaceId={spaceId}
          onClose={() => setEventDialog(null)}
          onSaved={() => {
            setEventDialog(null);
            void refresh();
          }}
          onDeleted={() => {
            setEventDialog(null);
            void refresh();
          }}
        />
      )}

      {editingTask && (
        <TaskEditDialog
          task={editingTask}
          spaces={spaces}
          isGlobal={isGlobal}
          onClose={() => setEditingTask(null)}
          onSave={saveTaskEdit}
          onDelete={(id) => void deleteTask(id)}
        />
      )}

      {calendarPreview && <div className="calendar-drag-preview" style={{ left: `${calendarPreview.x + 14}px`, top: `${calendarPreview.y + 14}px` }} role="status" aria-live="polite">
        <strong>{calendarPreview.mode === "move" ? "Move to" : calendarPreview.mode === "start" ? "Start" : "End"}</strong>
        <span>{formatFullDate(calendarPreview.mode === "end" ? calendarPreview.item.endDateKey : calendarPreview.item.startDateKey)}</span>
        {!calendarPreview.item.allDay && calendarPreview.item.kind !== "task_deadline" && <span>{calendarPreview.mode === "end" ? formatShortTime(calendarPreview.item.endAt, preferences.timeFormat) : calendarPreview.mode === "start" ? formatShortTime(calendarPreview.item.startAt, preferences.timeFormat) : `${formatShortTime(calendarPreview.item.startAt, preferences.timeFormat)} – ${formatShortTime(calendarPreview.item.endAt, preferences.timeFormat)}`}</span>}
        {calendarPreview.mode === "move" && calendarPreview.item.multiDay && <span>Through {formatFullDate(calendarPreview.item.endDateKey)}</span>}
      </div>}
    </div>
  );
}

function MonthGrid({
  range,
  items,
  todayKey,
  isGlobal,
  spaceNameById,
  onCreateAtDate,
  onItemClick,
  onOpenDay,
  showWeekends,
  showWeekNumbers,
  timeFormat,
  density,
  onStartInteraction,
}: {
  range: CalendarRange;
  items: CalendarItem[];
  todayKey: string;
  isGlobal: boolean;
  spaceNameById: Map<string, string>;
  onCreateAtDate: (dateKey: string) => void;
  onItemClick: (item: CalendarItem) => void;
  onOpenDay: (dateKey: string) => void;
  showWeekends: boolean;
  showWeekNumbers: boolean;
  timeFormat: CalendarViewPreferences["timeFormat"];
  density: CalendarViewPreferences["density"];
  onStartInteraction: (item: CalendarItem, mode: CalendarGestureMode, event: React.PointerEvent<HTMLElement>, dateKey: string, grabOffsetMinutes?: number) => void;
}) {
  const dayKeys = range.dayKeys.filter((dateKey) => showWeekends || weekdayMondayIndex(dateKey) < 5);
  const columns = (showWeekends ? 7 : 5) + (showWeekNumbers ? 1 : 0);
  return (
    <div className={`calendar-month is-${density}`} role="grid" aria-label="Monthly calendar">
      <div className="calendar-weekdays" role="row">
        {showWeekNumbers && <div className="calendar-weekday calendar-week-number-heading">Wk</div>}
        {WEEKDAYS.slice(0, showWeekends ? 7 : 5).map((day, index) => (
          <div key={day} className={`calendar-weekday ${index >= 5 ? "is-weekend" : ""}`} role="columnheader">
            {day}
          </div>
        ))}
      </div>
      <div className="calendar-month-body" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {dayKeys.flatMap((dateKey) => {
          const inMonth = dateKey >= range.monthStartKey && dateKey <= range.monthEndKey;
          const isToday = dateKey === todayKey;
          const isWeekend = weekdayMondayIndex(dateKey) >= 5;
          const dayItems = itemsForDate(items, dateKey);
          const visible = dayItems.slice(0, 3);
          const hiddenCount = dayItems.length - visible.length;
          const { day } = parseLocalDateKey(dateKey);

          const cells = [];
          if (weekdayMondayIndex(dateKey) === 0 && showWeekNumbers) cells.push(
            <div key={`week:${dateKey}`} className="calendar-week-number" aria-label={`Week ${isoWeekNumber(dateKey)}`}>{isoWeekNumber(dateKey)}</div>,
          );
          cells.push(<div
              key={dateKey}
              data-calendar-date={dateKey}
              role="gridcell"
              className={`calendar-day-cell ${!inMonth ? "is-outside" : ""} ${isWeekend ? "is-weekend" : ""} ${isToday ? "is-today" : ""}`}
              onClick={(event) => {
                if (event.target === event.currentTarget || (event.target as HTMLElement).classList.contains("calendar-day-items")) {
                  onCreateAtDate(dateKey);
                }
              }}
            >
              <button
                type="button"
                className={`calendar-day-number ${isToday ? "is-today" : ""}`}
                onClick={() => onOpenDay(dateKey)}
                aria-label={formatFullDate(dateKey)}
              >
                {day}
              </button>
              <div className="calendar-day-items">
                {visible.map((item) => {
                  const spaceLabel = isGlobal && item.spaceId ? spaceNameById.get(item.spaceId) : undefined;
                  return (
                    <button
                      key={`${dateKey}:${item.id}`}
                      type="button"
                      className={`calendar-pill is-${item.kind} ${item.completed ? "is-completed" : ""} ${item.multiDay ? "is-multiday" : ""}`}
                      onPointerDown={(event) => onStartInteraction(item, "move", event, dateKey)}
                      onClick={(event) => {
                        event.stopPropagation();
                        onItemClick(item);
                      }}
                      title={spaceLabel ? `${item.title} · ${spaceLabel}` : item.title}
                    >
                      {item.kind === "task_deadline" && (
                        <span className="calendar-pill-check" aria-hidden="true">
                          {item.completed && <Check size={9} strokeWidth={2.5} />}
                        </span>
                      )}
                      {item.kind === "task_scheduled" && (
                        <Clock size={10} className="calendar-pill-icon" aria-hidden="true" />
                      )}
                      {!item.allDay && item.startDateKey === dateKey && (
                        <span className="calendar-pill-time">{formatShortTime(item.startAt, timeFormat)}</span>
                      )}
                      <span className="calendar-pill-title">{item.title}</span>
                    </button>
                  );
                })}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className="calendar-more-button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenDay(dateKey);
                    }}
                  >
                    +{hiddenCount} more
                  </button>
                )}
              </div>
            </div>);
          return cells;
        })}
      </div>
    </div>
  );
}

function TimeGridView({
  range,
  items,
  todayKey,
  nowMinutes,
  scrollerRef,
  onCreateAtSlot,
  onItemClick,
  startHour,
  endHour,
  showWeekNumbers,
  timeFormat,
  density,
  onStartInteraction,
}: {
  range: CalendarRange;
  items: CalendarItem[];
  todayKey: string;
  nowMinutes: number;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  onCreateAtSlot: (dateKey: string, hour: number) => void;
  onItemClick: (item: CalendarItem) => void;
  startHour: number;
  endHour: number;
  showWeekNumbers: boolean;
  timeFormat: CalendarViewPreferences["timeFormat"];
  density: CalendarViewPreferences["density"];
  onStartInteraction: (item: CalendarItem, mode: CalendarGestureMode, event: React.PointerEvent<HTMLElement>, dateKey: string, grabOffsetMinutes?: number) => void;
}) {
  const columnCount = range.dayKeys.length;
  const gridTemplateColumns = `52px repeat(${columnCount}, minmax(0, 1fr))`;

  return (
    <div className={`calendar-time-view is-${density}`}>
      <div className="calendar-time-header" style={{ gridTemplateColumns }}>
        <div className="calendar-time-gutter">{showWeekNumbers ? `W${isoWeekNumber(range.startKey)}` : ""}</div>
        {range.dayKeys.map((dateKey) => {
          const { day } = parseLocalDateKey(dateKey);
          const isToday = dateKey === todayKey;
          return (
            <div key={dateKey} className={`calendar-time-day-header ${isToday ? "is-today" : ""}`}>
              <span className="calendar-time-weekday">{formatWeekdayShort(dateKey)}</span>
              <span className={`calendar-time-day-num ${isToday ? "is-today" : ""}`}>{day}</span>
            </div>
          );
        })}
      </div>

      <div className="calendar-allday-row" style={{ gridTemplateColumns }}>
        <div className="calendar-allday-label">All day</div>
        {range.dayKeys.map((dateKey) => {
          const allDayItems = itemsForDate(items, dateKey).filter((item) => item.allDay || item.multiDay);
          return (
            <div
              key={dateKey}
              data-calendar-date={dateKey}
              className="calendar-allday-cell"
              onClick={(event) => {
                if (event.target === event.currentTarget) onCreateAtSlot(dateKey, 9);
              }}
            >
              {allDayItems.map((item) => (
                <button
                  key={`${dateKey}:all:${item.id}`}
                  type="button"
                  className={`calendar-pill is-${item.kind} ${item.completed ? "is-completed" : ""}`}
                  onPointerDown={(event) => onStartInteraction(item, "move", event, dateKey)}
                  onClick={() => onItemClick(item)}
                >
                  {item.kind === "task_deadline" && (
                    <span className="calendar-pill-check" aria-hidden="true">
                      {item.completed && <Check size={9} strokeWidth={2.5} />}
                    </span>
                  )}
                  {!item.allDay && item.kind !== "task_deadline" && item.startDateKey === dateKey && <span className="calendar-resize-handle is-start" aria-hidden="true" onPointerDown={(event) => { event.stopPropagation(); onStartInteraction(item, "start", event, dateKey); }} />}
                  <span className="calendar-pill-title">{item.title}</span>
                  {!item.allDay && item.kind !== "task_deadline" && item.endDateKey === dateKey && <span className="calendar-resize-handle is-end" aria-hidden="true" onPointerDown={(event) => { event.stopPropagation(); onStartInteraction(item, "end", event, dateKey); }} />}
                </button>
              ))}
            </div>
          );
        })}
      </div>

        <div ref={scrollerRef} className="calendar-time-scroller" style={{ maxHeight: `min(calc(100vh - 220px), ${(endHour - startHour) * HOUR_HEIGHT}px)` }}>
      <div className="calendar-time-grid" style={{ gridTemplateColumns, height: `${HOURS.length * HOUR_HEIGHT}px` }}>
          <div className="calendar-hour-labels">
            {HOURS.map((hour) => (
              <div key={hour} className="calendar-hour-label" style={{ height: `${HOUR_HEIGHT}px` }}>
                {hour === 0 ? "" : formatHourLabel(hour, timeFormat)}
              </div>
            ))}
          </div>

          {range.dayKeys.map((dateKey) => {
            const isToday = dateKey === todayKey;
            const isWeekend = weekdayMondayIndex(dateKey) >= 5;
            const dayEnd = localDayStartEpoch(addLocalDays(dateKey, 1));
            const timedItems = itemsForDate(items, dateKey).filter((item) => !item.allDay && !item.multiDay);
            const laidOut = layoutOverlappingItems(timedItems);

            return (
              <div key={dateKey} data-calendar-date={dateKey} className={`calendar-day-column ${isWeekend ? "is-weekend" : ""} ${isToday ? "is-today" : ""}`}>
                {HOURS.map((hour) => (
                  <button
                    key={hour}
                    type="button"
                    className="calendar-hour-slot"
                    style={{ height: `${HOUR_HEIGHT}px` }}
                    aria-label={`Create event on ${formatFullDate(dateKey)} at ${formatHourInput(hour)}`}
                    onClick={() => onCreateAtSlot(dateKey, hour)}
                  />
                ))}

                {isToday && (
                  <div
                    className="calendar-now-line"
                    style={{ top: `${(nowMinutes / 60) * HOUR_HEIGHT}px` }}
                    aria-hidden="true"
                  />
                )}

                {laidOut.map(({ item, column, totalColumns }) => {
                  const startDate = new Date(item.startAt * 1000);
                  const endDate = new Date(item.endAt * 1000);
                  const startMinute = startDate.getHours() * 60 + startDate.getMinutes();
                  let endMinute = item.endAt >= dayEnd ? 24 * 60 : endDate.getHours() * 60 + endDate.getMinutes();
                  const elapsedMinutes = (item.endAt - item.startAt) / 60;
                  endMinute = Math.max(endMinute, startMinute + elapsedMinutes);
                  const top = (startMinute / 60) * HOUR_HEIGHT;
                  const height = Math.max(20, ((endMinute - startMinute) / 60) * HOUR_HEIGHT - 2);
                  const widthPercent = 100 / totalColumns;
                  const leftPercent = column * widthPercent;

                  return (
                    <button
                      key={`${dateKey}:timed:${item.id}`}
                      type="button"
                      className={`calendar-event-block is-${item.kind} ${item.completed ? "is-completed" : ""}`}
                      onPointerDown={(event) => {
                        if ((event.target as HTMLElement).closest(".calendar-resize-handle")) return;
                        const bounds = event.currentTarget.getBoundingClientRect();
                        const offset = ((event.clientY - bounds.top) / HOUR_HEIGHT) * 60;
                        onStartInteraction(item, "move", event, dateKey, offset);
                      }}
                      style={{
                        top: `${top}px`,
                        height: `${height}px`,
                        left: `calc(${leftPercent}% + 2px)`,
                        width: `calc(${widthPercent}% - 4px)`,
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        onItemClick(item);
                      }}
                    >
                      {item.kind !== "task_deadline" && <span className="calendar-resize-handle is-start" aria-hidden="true" onPointerDown={(event) => { event.stopPropagation(); onStartInteraction(item, "start", event, dateKey); }} />}
                      <span className="calendar-block-title">{item.title}</span>
                      {height >= 34 && (
                        <span className="calendar-block-time">
                          {formatShortTime(item.startAt, timeFormat)} – {formatShortTime(item.endAt, timeFormat)}
                        </span>
                      )}
                      {item.kind !== "task_deadline" && <span className="calendar-resize-handle is-end" aria-hidden="true" onPointerDown={(event) => { event.stopPropagation(); onStartInteraction(item, "end", event, dateKey); }} />}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function CalendarViewOptions({
  value,
  spaces,
  isGlobal,
  onChange,
  onClose,
}: {
  value: CalendarViewPreferences;
  spaces: PersistentSpace[];
  isGlobal: boolean;
  onChange: (value: CalendarViewPreferences) => void;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rangeError, setRangeError] = useState("");
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);
  const update = <K extends keyof CalendarViewPreferences>(key: K, next: CalendarViewPreferences[K]) => onChange({ ...value, [key]: next });
  const setHour = (key: "startHour" | "endHour", raw: string) => {
    const next = Number(raw);
    if (!Number.isInteger(next) || next < 0 || next > (key === "startHour" ? 23 : 24)) return;
    const start = key === "startHour" ? next : value.startHour;
    const end = key === "endHour" ? next : value.endHour;
    if (start >= end) {
      setRangeError("End hour must be later than start hour.");
      return;
    }
    setRangeError("");
    update(key, next);
  };
  return (
    <div className="calendar-view-popover" ref={rootRef} role="dialog" aria-label="Calendar view options" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <label className="calendar-view-choice"><span>Default view</span><select value={value.defaultView} onChange={(event) => update("defaultView", event.target.value as CalendarViewPreferences["defaultView"])}><option value="month">Month</option><option value="week">Week</option><option value="day">Day</option></select></label>
      <label className="calendar-view-choice"><span>Density</span><select value={value.density} onChange={(event) => update("density", event.target.value as CalendarViewPreferences["density"])}><option value="compact">Compact</option><option value="comfortable">Comfortable</option></select></label>
      <div className="calendar-view-checks">
        <label><input type="checkbox" checked={value.showWeekends} onChange={(event) => update("showWeekends", event.target.checked)} /><span>Show weekends</span></label>
        <label><input type="checkbox" checked={value.showWeekNumbers} onChange={(event) => update("showWeekNumbers", event.target.checked)} /><span>Show ISO week numbers</span></label>
      </div>
      <div className="calendar-view-choice"><span>Visible hours</span><div className="calendar-hour-range"><label><span className="sr-only">Start hour</span><input type="number" min="0" max="23" value={value.startHour} onChange={(event) => setHour("startHour", event.target.value)} aria-label="Visible start hour" /></label><span>to</span><label><span className="sr-only">End hour</span><input type="number" min="1" max="24" value={value.endHour} onChange={(event) => setHour("endHour", event.target.value)} aria-label="Visible end hour" /></label></div></div>
      {rangeError && <p className="calendar-view-error" role="alert">{rangeError}</p>}
      <label className="calendar-view-choice"><span>Time format</span><select value={value.timeFormat} onChange={(event) => update("timeFormat", event.target.value as CalendarViewPreferences["timeFormat"])}><option value="system">System default</option><option value="12-hour">12-hour</option><option value="24-hour">24-hour</option></select></label>
      <div className="calendar-view-divider" />
      <div className="calendar-view-checks">
        <label><input type="checkbox" checked={value.showEvents} onChange={(event) => update("showEvents", event.target.checked)} /><span>Calendar events</span></label>
        <label><input type="checkbox" checked={value.showTaskDeadlines} onChange={(event) => update("showTaskDeadlines", event.target.checked)} /><span>Task deadlines</span></label>
        <label><input type="checkbox" checked={value.showScheduledTasks} onChange={(event) => update("showScheduledTasks", event.target.checked)} /><span>Scheduled tasks</span></label>
      </div>
      {isGlobal && <label className="calendar-view-choice"><span>Space</span><select value={value.spaceFilter} onChange={(event) => update("spaceFilter", event.target.value)}><option value="all">All Spaces</option><option value="none">No Space</option>{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select></label>}
      <div className="calendar-view-divider" />
      <button type="button" className="calendar-view-reset" onClick={() => { onChange(DEFAULT_CALENDAR_VIEW_PREFERENCES); setRangeError(""); }}>Reset to defaults</button>
    </div>
  );
}

function EventDialog({
  state,
  spaces,
  isGlobal,
  activeSpaceId,
  onClose,
  onSaved,
  onDeleted,
}: {
  state: EventDialogState;
  spaces: PersistentSpace[];
  isGlobal: boolean;
  activeSpaceId: string | null;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const isEdit = state.mode === "edit";
  const occurrence = isEdit ? state.occurrence : undefined;
  const initialStart = occurrence?.startDateKey ?? (isEdit ? epochToLocalDateKey(state.event.startAt) : state.startDate);
  const initialEnd = occurrence?.endDateKey ?? (isEdit ? epochToLocalDateKey(state.event.endAt) : state.endDate);
  const [title, setTitle] = useState(occurrence?.title ?? (isEdit ? state.event.title : ""));
  const [description, setDescription] = useState(occurrence?.description ?? (isEdit ? state.event.description : ""));
  const [allDay, setAllDay] = useState(occurrence?.allDay ?? (isEdit ? state.event.allDay : state.allDay));
  const [startDate, setStartDate] = useState(initialStart);
  const [endDate, setEndDate] = useState(initialEnd);
  const [startTime, setStartTime] = useState(isEdit ? epochToTimeInput(occurrence?.startAt ?? state.event.startAt) : state.startTime);
  const [endTime, setEndTime] = useState(isEdit ? epochToTimeInput(occurrence?.endAt ?? state.event.endAt) : state.endTime);
  const [spaceId, setSpaceId] = useState(isEdit ? state.event.spaceId ?? "" : activeSpaceId ?? "");
  const [recurrenceFrequency, setRecurrenceFrequency] = useState(isEdit ? state.event.recurrence?.frequency ?? "none" : "none");
  const [recurrenceInterval, setRecurrenceInterval] = useState(isEdit ? state.event.recurrence?.interval ?? 1 : 1);
  const [recurrenceEnd, setRecurrenceEnd] = useState(isEdit ? state.event.recurrence?.endDate ?? "" : "");
  const [recurrenceWeekdays, setRecurrenceWeekdays] = useState<number[]>(isEdit ? state.event.recurrence?.weekdays ?? [] : []);
  const [editScope, setEditScope] = useState<"occurrence" | "future" | "series">(occurrence ? "occurrence" : "series");
  const [newEventReminderSeconds, setNewEventReminderSeconds] = useState<number | null>(900);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (isEdit) return;
    let active = true;
    void viewPreferencesRepository.get<Partial<NotificationPreferences>>(notificationPreferencesKey).then((value) => {
      if (active && value) setNewEventReminderSeconds(value.eventDefaultSeconds ?? null);
    });
    return () => { active = false; };
  }, [isEdit]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setFormError("Event title cannot be empty.");
      return;
    }
    const startAt = allDay
      ? localDayStartEpoch(startDate)
      : localDateTimeToEpoch(startDate, startTime);
    const endAt = allDay
      ? localDayStartEpoch(endDate)
      : localDateTimeToEpoch(endDate, endTime);
    if (allDay ? endAt < startAt : endAt <= startAt) {
      setFormError(allDay ? "End date must not be before start date." : "End time must be after start time.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const targetSpaceId = isGlobal ? spaceId || null : activeSpaceId;
      const currentRule = isEdit ? state.event.recurrence : null;
      const recurrence = recurrenceFrequency === "none" ? null : { frequency: recurrenceFrequency as "daily" | "weekly" | "monthly" | "yearly", interval: recurrenceInterval, weekdays: recurrenceFrequency === "weekly" ? (recurrenceWeekdays.length ? recurrenceWeekdays : [new Date(startAt * 1000).getDay()]) : [], endDate: recurrenceEnd || null, excludedDates: currentRule?.excludedDates ?? [], overrides: currentRule?.overrides ?? {} };
      if (isEdit) {
        const fields = {
          title: trimmed,
          description,
          startAt,
          endAt,
          allDay,
          spaceId: targetSpaceId,
          recurrence,
        };
        if (occurrence && currentRule && editScope === "occurrence") {
          const key = occurrence.occurrenceDateKey!;
          const overrides = { ...(currentRule.overrides ?? {}), [key]: { title: trimmed, description, startAt, endAt, allDay } };
          await calendarRepository.updateEvent(state.event.id, { recurrence: { ...currentRule, overrides } });
        } else if (occurrence && currentRule && editScope === "future") {
          await calendarRepository.splitSeries(state.event.id, addLocalDays(occurrence.occurrenceDateKey!, -1), { title: trimmed, description, startAt, endAt, allDay, spaceId: targetSpaceId, recurrence });
        } else await calendarRepository.updateEvent(state.event.id, fields);
      } else {
        const created = await calendarRepository.createEvent({
          title: trimmed,
          description,
          startAt,
          endAt,
          allDay,
          spaceId: targetSpaceId,
          recurrence,
        });
        try {
          const prefs = { ...defaultNotificationPreferences, ...(await viewPreferencesRepository.get<Partial<NotificationPreferences>>(notificationPreferencesKey)) };
          if (prefs.enabled && newEventReminderSeconds !== null) await remindersRepository.replace("event", created.id, [{ triggerAt: created.startAt + newEventReminderSeconds, offsetSeconds: newEventReminderSeconds }]);
        } catch { /* The event remains saved if its optional default reminder cannot be written. */ }
      }
      onSaved();
    } catch (reason) {
      setFormError(errorMessage(reason));
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!isEdit) return;
    setSaving(true);
    setFormError(null);
    try {
      if (state.occurrence && state.event.recurrence && editScope === "occurrence") {
        const key = state.occurrence.occurrenceDateKey!;
        await calendarRepository.updateEvent(state.event.id, { recurrence: { ...state.event.recurrence, excludedDates: [...new Set([...(state.event.recurrence.excludedDates ?? []), key])] } });
      } else if (state.occurrence && state.event.recurrence && editScope === "future") {
        await calendarRepository.updateEvent(state.event.id, { recurrence: { ...state.event.recurrence, endDate: addLocalDays(state.occurrence.occurrenceDateKey!, -1) } });
      } else await calendarRepository.removeEvent(state.event.id);
      onDeleted();
    } catch (reason) {
      setFormError(errorMessage(reason));
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="dialog task-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="event-dialog-title">
        <header>
          <h2 id="event-dialog-title">{isEdit ? "Edit event" : "New event"}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </header>
        <form className="compact-form task-edit-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="event-title">Title</label>
          <input
            id="event-title"
            type="text"
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Event title"
          />

          <label className="calendar-checkbox-row">
            <input
              type="checkbox"
              checked={allDay}
              onChange={(event) => setAllDay(event.target.checked)}
            />
            <span>All-day event</span>
          </label>

          <div className="task-edit-grid">
            <div className="task-edit-field">
              <label htmlFor="event-start-date">Start date</label>
              <input
                id="event-start-date"
                type="date"
                value={startDate}
                onChange={(event) => {
                  const next = event.target.value;
                  setStartDate(next);
                  if (endDate < next) setEndDate(next);
                }}
              />
            </div>
            {!allDay && (
              <div className="task-edit-field">
                <label htmlFor="event-start-time">Start time</label>
                <input
                  id="event-start-time"
                  type="time"
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                />
              </div>
            )}
          </div>

          <details className="event-advanced-options"><summary>Repeat and reminders</summary>
            {occurrence && <label>Apply changes to<select value={editScope} onChange={(event) => setEditScope(event.target.value as "occurrence" | "future" | "series")}><option value="occurrence">This occurrence</option><option value="future">This and following</option><option value="series">Entire series</option></select></label>}
            {!isEdit && <label>Reminder<select value={newEventReminderSeconds ?? "none"} onChange={(event) => setNewEventReminderSeconds(event.target.value === "none" ? null : Number(event.target.value))}><option value="none">None</option><option value="0">At event time</option><option value="600">10 min before</option><option value="900">15 min before</option><option value="3600">1 hour before</option><option value="86400">1 day before</option></select></label>}
            <label htmlFor="event-recurrence">Repeat</label>
            <select id="event-recurrence" value={recurrenceFrequency} onChange={(event) => setRecurrenceFrequency(event.target.value)}>
              <option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option>
            </select>
            {recurrenceFrequency !== "none" && <div className="task-edit-grid"><label>Every <input type="number" min="1" max="366" value={recurrenceInterval} onChange={(event) => setRecurrenceInterval(Math.max(1, Number(event.target.value)))} /></label><label>Until (optional)<input type="date" value={recurrenceEnd} onChange={(event) => setRecurrenceEnd(event.target.value)} /></label></div>}
            {recurrenceFrequency === "weekly" && <fieldset className="recurrence-weekdays"><legend>On weekdays</legend>{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day, index) => <label key={day}><input type="checkbox" checked={recurrenceWeekdays.includes(index)} onChange={(event) => setRecurrenceWeekdays((current) => event.target.checked ? [...current, index].sort() : current.filter((value) => value !== index))} />{day}</label>)}</fieldset>}
            {isEdit && <ReminderControls itemKind="event" itemId={state.event.id} anchorAt={state.event.startAt} />}
          </details>

          <div className="task-edit-grid">
            <div className="task-edit-field">
              <label htmlFor="event-end-date">End date</label>
              <input
                id="event-end-date"
                type="date"
                value={endDate}
                onChange={(event) => setEndDate(event.target.value)}
              />
            </div>
            {!allDay && (
              <div className="task-edit-field">
                <label htmlFor="event-end-time">End time</label>
                <input
                  id="event-end-time"
                  type="time"
                  value={endTime}
                  onChange={(event) => setEndTime(event.target.value)}
                />
              </div>
            )}
          </div>

          {isGlobal && (
            <div className="task-edit-field">
              <label htmlFor="event-space">Space</label>
              <select
                id="event-space"
                value={spaceId}
                onChange={(event) => setSpaceId(event.target.value)}
              >
                <option value="">No Space</option>
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label htmlFor="event-description">Description</label>
          <textarea
            id="event-description"
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Optional notes"
          />

          {formError && <p className="status-message">{formError}</p>}

          <div className="task-edit-actions">
            {isEdit ? (
              <button
                type="button"
                className="text-action task-delete-action"
                onClick={() => void handleDelete()}
                disabled={saving}
              >
                Delete
              </button>
            ) : (
              <span />
            )}
            <div className="dialog-actions">
              <button type="button" className="button quiet" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="button" disabled={saving}>
                {isEdit ? "Save" : "Create"}
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

function currentMinutesOfDay(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

function formatHourInput(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function formatHourLabel(hour: number, format: CalendarViewPreferences["timeFormat"]): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: format === "12-hour" ? true : format === "24-hour" ? false : undefined }).format(new Date(2020, 0, 1, hour));
}

function formatShortTime(epochSeconds: number, format: CalendarViewPreferences["timeFormat"] = "system"): string {
  const date = new Date(epochSeconds * 1000);
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: format === "12-hour" ? true : format === "24-hour" ? false : undefined }).format(date);
}

function epochToTimeInput(epochSeconds: number): string {
  return formatShortTime(epochSeconds);
}

function localDateTimeToEpoch(dateKey: string, timeValue: string): number {
  const { year, month, day } = parseLocalDateKey(dateKey);
  const [hours, minutes] = timeValue.split(":").map(Number);
  return Math.floor(new Date(year, month - 1, day, hours || 0, minutes || 0, 0, 0).getTime() / 1000);
}

function formatWeekdayShort(dateKey: string): string {
  const { year, month, day } = parseLocalDateKey(dateKey);
  return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(new Date(year, month - 1, day));
}

function isoWeekNumber(dateKey: string): number {
  const { year, month, day } = parseLocalDateKey(dateKey);
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
}

function formatFullDate(dateKey: string): string {
  const { year, month, day } = parseLocalDateKey(dateKey);
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(year, month - 1, day));
}

function formatRangeTitle(range: CalendarRange): string {
  if (range.mode === "month") {
    const { year, month, day } = parseLocalDateKey(range.monthStartKey);
    return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(
      new Date(year, month - 1, day),
    );
  }
  if (range.mode === "day") {
    return formatFullDate(range.anchorKey);
  }
  const start = parseLocalDateKey(range.startKey);
  const end = parseLocalDateKey(range.endKey);
  const startDate = new Date(start.year, start.month - 1, start.day);
  const endDate = new Date(end.year, end.month - 1, end.day);
  const startFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(startDate);
  const endFmt = new Intl.DateTimeFormat(undefined, {
    month: start.month !== end.month ? "short" : undefined,
    day: "numeric",
    year: "numeric",
  }).format(endDate);
  return `${startFmt} – ${endFmt}`;
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
