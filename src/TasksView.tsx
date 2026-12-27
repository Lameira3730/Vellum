import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Calendar, Check, Clock3, Flag, Layers, Plus, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import type { PersistentSpace } from "./data/spaces";
import { recordRecentSearchResource } from "./data/globalSearch";
import { ReminderControls } from "./ReminderControls";
import { remindersRepository, defaultNotificationPreferences, notificationPreferencesKey, type NotificationPreferences } from "./data/reminders";
import {
  tasksRepository,
  type Task,
  type TaskPriority,
  type TaskStatus,
} from "./data/tasks";
import {
  DEFAULT_TASK_VIEW_PREFERENCES,
  mergeViewPreferences,
  viewPreferencesRepository,
  type ViewPreferences,
} from "./data/viewPreferences";

type TaskFilter = "all" | "today" | "upcoming" | "completed";
type TaskGroupId = "overdue" | "today" | "upcoming" | "none";

const FILTERS: { id: TaskFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "completed", label: "Completed" },
];

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
};

const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Completed",
};

type TasksViewProps = {
  spaceId?: string | null;
  spaces: PersistentSpace[];
  showHeader?: boolean;
  composerRequest?: number;
  onComposerRequestHandled?: () => void;
  focusTaskId?: string | null;
  onFocusTaskHandled?: () => void;
};

export default function TasksView({ spaceId = null, spaces, showHeader = false, composerRequest = 0, onComposerRequestHandled, focusTaskId, onFocusTaskHandled }: TasksViewProps) {
  const isGlobal = spaceId === null;
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [query, setQuery] = useState("");
  const [composerOpen, setComposerOpen] = useState(composerRequest > 0);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickDescription, setQuickDescription] = useState("");
  const [quickDueDate, setQuickDueDate] = useState("");
  const [quickScheduledStart, setQuickScheduledStart] = useState("");
  const [quickScheduledEnd, setQuickScheduledEnd] = useState("");
  const [quickPriority, setQuickPriority] = useState<TaskPriority>("none");
  const [quickReminderSeconds, setQuickReminderSeconds] = useState<number | null>(3600);
  const [quickSpaceId, setQuickSpaceId] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const openTask = (task: Task) => { setEditingTask(task); recordRecentSearchResource("task", task.id, task.spaceId); };
  const [viewOptionsOpen, setViewOptionsOpen] = useState(false);
  const [viewPreferences, setViewPreferences] = useState<ViewPreferences>(DEFAULT_TASK_VIEW_PREFERENCES);
  const [viewPreferencesLoaded, setViewPreferencesLoaded] = useState(false);
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const loadVersionRef = useRef(0);
  const lastComposerRequestRef = useRef(0);

  useEffect(() => {
    const el = descriptionRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [quickDescription, composerOpen]);

  const spaceNameById = useMemo(
    () => new Map(spaces.map((space) => [space.id, space.name])),
    [spaces],
  );
  const today = useMemo(() => localTodayIso(), []);
  const viewPreferenceKey = spaceId ? `view.tasks.space.${spaceId}` : "view.tasks.global";

  useEffect(() => {
    let active = true;
    setViewPreferencesLoaded(false);
    void viewPreferencesRepository.get(viewPreferenceKey).then((stored) => {
      if (active) setViewPreferences(mergeViewPreferences(stored));
    }).catch((reason) => {
      if (active) setError(errorMessage(reason));
    }).finally(() => { if (active) setViewPreferencesLoaded(true); });
    return () => { active = false; };
  }, [viewPreferenceKey]);

  useEffect(() => {
    if (!viewPreferencesLoaded) return;
    const timer = window.setTimeout(() => {
      void viewPreferencesRepository.save(viewPreferenceKey, viewPreferences).catch((reason) => setError(errorMessage(reason)));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [viewPreferenceKey, viewPreferences, viewPreferencesLoaded]);

  const loadTasks = useCallback(async () => {
    const request = ++loadVersionRef.current;
    setTasks([]);
    setLoading(true);
    setError(null);
    try {
      const items = await tasksRepository.list({
        spaceId,
        includeCompleted: true,
      });
      if (request === loadVersionRef.current) setTasks(items);
    } catch (reason) {
      if (request === loadVersionRef.current) setError(errorMessage(reason));
    } finally {
      if (request === loadVersionRef.current) setLoading(false);
    }
  }, [spaceId]);

  useEffect(() => {
    let active = true;
    void viewPreferencesRepository.get<Partial<NotificationPreferences>>(notificationPreferencesKey).then((value) => {
      if (active && value) setQuickReminderSeconds(value.taskDefaultSeconds ?? null);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    if (!focusTaskId) return;
    let active = true;
    void tasksRepository.get(focusTaskId).then((task) => {
      if (!active) return;
      if (task && (spaceId === null || task.spaceId === spaceId)) setEditingTask(task);
      else setError("Task is no longer available.");
    }).catch((reason) => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) onFocusTaskHandled?.(); });
    return () => { active = false; };
  }, [focusTaskId, onFocusTaskHandled, spaceId]);

  useEffect(() => {
    setQuickSpaceId("");
    setComposerOpen(false);
  }, [spaceId]);

  useEffect(() => {
    if (composerRequest <= 0 || composerRequest === lastComposerRequestRef.current) return;
    lastComposerRequestRef.current = composerRequest;
    setComposerOpen(true);
    onComposerRequestHandled?.();
  }, [composerRequest, onComposerRequestHandled]);

  useEffect(() => {
    if (!composerOpen) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !composerRef.current?.contains(event.target)) setComposerOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [composerOpen]);

  const resetComposer = () => {
    setQuickTitle("");
    setQuickDescription("");
    setQuickDueDate("");
    setQuickScheduledStart("");
    setQuickScheduledEnd("");
    setQuickPriority("none");
    setQuickSpaceId("");
    setComposerOpen(false);
  };

  const handleQuickCreate = async (event: FormEvent) => {
    event.preventDefault();
    const title = quickTitle.trim();
    if (!title || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await tasksRepository.create({
        spaceId: isGlobal ? quickSpaceId || null : spaceId,
        title,
        description: quickDescription.trim() || undefined,
        dueDate: quickDueDate || null,
        scheduledStart: quickScheduledStart ? new Date(quickScheduledStart).getTime() : null,
        scheduledEnd: quickScheduledEnd ? new Date(quickScheduledEnd).getTime() : null,
        priority: quickPriority,
      });
      try {
        const prefs = { ...defaultNotificationPreferences, ...(await viewPreferencesRepository.get<Partial<NotificationPreferences>>(notificationPreferencesKey)) };
        const anchor = created.scheduledStart ?? (created.dueDate ? Math.floor(new Date(`${created.dueDate}T09:00`).getTime() / 1000) : null);
        if (prefs.enabled && anchor !== null && quickReminderSeconds !== null) await remindersRepository.replace("task", created.id, [{ triggerAt: anchor + quickReminderSeconds, offsetSeconds: quickReminderSeconds }]);
      } catch { /* The task remains saved if its optional default reminder cannot be written. */ }
      setTasks((current) => [created, ...current]);
      resetComposer();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setCreating(false);
    }
  };

  const toggleComplete = async (task: Task) => {
    const nextStatus: TaskStatus = task.status === "completed" ? "pending" : "completed";
    setError(null);
    try {
      const updated = await tasksRepository.update(task.id, { status: nextStatus });
      setTasks((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      if (editingTask?.id === updated.id) setEditingTask(updated);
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
    setError(null);
    const previous = editingTask?.id === id ? editingTask : null;
    const updated = await tasksRepository.update(id, patch);
    if (previous && (previous.dueDate !== updated.dueDate || previous.scheduledStart !== updated.scheduledStart)) {
      const localDueAnchor = updated.dueDate ? Math.floor(new Date(`${updated.dueDate}T09:00`).getTime() / 1000) : null;
      try { await remindersRepository.rescheduleTask(id, updated.scheduledStart ?? localDueAnchor); } catch { setError("Task saved, but its relative reminders could not be rescheduled."); }
    }
    setTasks((current) => {
      if (!isGlobal && updated.spaceId !== spaceId) {
        return current.filter((item) => item.id !== updated.id);
      }
      return current.map((item) => (item.id === updated.id ? updated : item));
    });
    setEditingTask(null);
  };

  const deleteTask = async (id: string) => {
    setError(null);
    try {
      await tasksRepository.remove(id);
      setTasks((current) => current.filter((item) => item.id !== id));
      if (editingTask?.id === id) setEditingTask(null);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const searchedTasks = useMemo(
    () =>
      normalizedQuery
        ? tasks.filter((task) => task.title.toLocaleLowerCase().includes(normalizedQuery))
        : tasks,
    [tasks, normalizedQuery],
  );

  const pendingCounts = useMemo(() => {
    let all = 0;
    let todayCount = 0;
    let upcoming = 0;
    let completed = 0;
    for (const task of tasks) {
      if (task.status === "completed") {
        completed += 1;
        continue;
      }
      all += 1;
      if (task.dueDate && task.dueDate <= today) todayCount += 1;
      if (task.dueDate && task.dueDate > today) upcoming += 1;
    }
    return { all, today: todayCount, upcoming, completed };
  }, [tasks, today]);

  const completedTasks = useMemo(
    () =>
      searchedTasks
        .filter((task) => task.status === "completed")
        .sort((a, b) => compareTasks(a, b, viewPreferences)),
    [searchedTasks, viewPreferences],
  );

  const groupedPending = useMemo(() => {
    const groups = new Map<string, Task[]>();
    for (const task of searchedTasks) {
      if (task.status === "completed") continue;
      const dueGroup = classifyTaskGroup(task, today);
      if (filter === "today" && dueGroup !== "overdue" && dueGroup !== "today") continue;
      if (filter === "upcoming" && dueGroup !== "upcoming") continue;
      const group = taskGroup(task, viewPreferences.groupBy, today);
      groups.set(group.id, [...(groups.get(group.id) ?? []), task]);
    }
    return [...groups.entries()]
      .map(([id, items]) => ({ id, label: taskGroupLabel(id, items[0], viewPreferences.groupBy, spaceNameById), items: sortTasks(items, viewPreferences) }))
      .sort((a, b) => groupOrder(a.id, b.id, viewPreferences.groupBy, spaceNameById));
  }, [searchedTasks, filter, today, viewPreferences, spaceNameById]);

  const hasVisibleTasks = filter === "completed" ? completedTasks.length > 0 : groupedPending.length > 0 || (filter === "all" && viewPreferences.showCompleted && completedTasks.length > 0);

  return (
    <div className="tasks-view">
      {showHeader && (
        <header className="page-header tasks-page-header">
          <h1>Tasks</h1>
        </header>
      )}

      <div className="tasks-toolbar">
        <div className="tasks-filters" role="tablist" aria-label="Task filters">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              className={`tasks-filter-button ${filter === item.id ? "is-active" : ""}`}
              onClick={() => setFilter(item.id)}
            >
              <span>{item.label}</span>
              <span className="tasks-filter-count">{pendingCounts[item.id]}</span>
            </button>
          ))}
        </div>
        <label className="tasks-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tasks"
            aria-label="Search tasks by title"
          />
        </label>
        {filter !== "completed" && (
          <div className="task-composer-anchor" ref={composerRef}>
            <button
              type="button"
              className="task-composer-trigger"
              aria-expanded={composerOpen}
              aria-haspopup="dialog"
              onClick={() => setComposerOpen((open) => !open)}
            >
              <Plus size={14} aria-hidden="true" />
              <span>New task</span>
            </button>
            {composerOpen && (
              <form
                className="task-composer"
                role="dialog"
                aria-label="Create task"
                onSubmit={(event) => void handleQuickCreate(event)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    setComposerOpen(false);
                  }
                }}
              >
                <input
                  type="text"
                  className="task-composer-title"
                  autoFocus
                  value={quickTitle}
                  onChange={(event) => setQuickTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void handleQuickCreate(event);
                    }
                  }}
                  placeholder="Task title"
                  aria-label="Task title"
                  disabled={creating}
                />
                <textarea
                  ref={descriptionRef}
                  className="task-composer-description"
                  rows={1}
                  value={quickDescription}
                  onChange={(event) => setQuickDescription(event.target.value)}
                  placeholder="Add a note…"
                  aria-label="Description (optional)"
                  disabled={creating}
                />
                <TaskPropertyRows
                  dueDate={quickDueDate}
                  scheduledStart={quickScheduledStart}
                  scheduledEnd={quickScheduledEnd}
                  priority={quickPriority}
                  spaceId={isGlobal ? quickSpaceId : spaceId ?? ""}
                  showSpace={isGlobal && spaces.length > 0}
                  spaces={spaces}
                  today={today}
                  disabled={creating}
                  onDueDate={setQuickDueDate}
                  onScheduledStart={setQuickScheduledStart}
                  onScheduledEnd={setQuickScheduledEnd}
                  onPriority={setQuickPriority}
                  onSpace={setQuickSpaceId}
                />
                <label className="task-composer-reminder">Reminder<select aria-label="Default reminder" value={quickReminderSeconds ?? "none"} onChange={(event) => setQuickReminderSeconds(event.target.value === "none" ? null : Number(event.target.value))}><option value="none">None</option><option value="0">At due time</option><option value="600">10 min before</option><option value="3600">1 hour before</option><option value="86400">1 day before</option></select></label>
                <div className="task-composer-actions">
                  <kbd className="task-composer-hint">↵ to add</kbd>
                  <button type="submit" className="task-quick-submit" disabled={!quickTitle.trim() || creating}>
                    {creating ? "Adding…" : "Add task"}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
        <div className="task-view-options-anchor">
          <button
            type="button"
            className="task-view-options-button"
            aria-label="View options"
            aria-expanded={viewOptionsOpen}
            aria-haspopup="dialog"
            onClick={() => setViewOptionsOpen((open) => !open)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>View</span>
          </button>
          {viewOptionsOpen && (
            <ViewOptionsPopover
              value={viewPreferences}
              onChange={setViewPreferences}
              onClose={() => setViewOptionsOpen(false)}
            />
          )}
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

      {loading ? (
        <p className="tasks-empty">Loading tasks…</p>
      ) : !hasVisibleTasks ? (
        <div className="tasks-empty">
          <p>{emptyCopy(filter, Boolean(normalizedQuery))}</p>
        </div>
      ) : filter === "completed" ? (
        <div className="tasks-groups">
          <section className="tasks-group">
            <h2 className="tasks-group-title">Completed</h2>
            <ul className="tasks-list">
              {completedTasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  today={today}
                  spaceName={task.spaceId ? spaceNameById.get(task.spaceId) : spaceId ? spaceNameById.get(spaceId) : undefined}
                  preferences={viewPreferences}
                  onToggle={() => void toggleComplete(task)}
                  onEdit={() => openTask(task)}
                  onDelete={() => void deleteTask(task.id)}
                />
              ))}
            </ul>
          </section>
        </div>
      ) : (
        <div className="tasks-groups">
          {groupedPending.map((group) => (
            <section key={group.id} className="tasks-group">
              <h2 className={`tasks-group-title ${group.id === "overdue" ? "is-overdue" : ""}`}>
                <span>{group.label}</span>
                <span className="tasks-group-count">{group.items.length}</span>
              </h2>
              <ul className="tasks-list">
                {group.items.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    today={today}
                    spaceName={task.spaceId ? spaceNameById.get(task.spaceId) : spaceId ? spaceNameById.get(spaceId) : undefined}
                    preferences={viewPreferences}
                    onToggle={() => void toggleComplete(task)}
                    onEdit={() => openTask(task)}
                    onDelete={() => void deleteTask(task.id)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {filter === "all" && viewPreferences.showCompleted && completedTasks.length > 0 && (
        <section className="tasks-group">
          <h2 className="tasks-group-title">Completed <span className="tasks-group-count">{completedTasks.length}</span></h2>
          <ul className="tasks-list">
            {completedTasks.map((task) => (
              <TaskRow key={task.id} task={task} today={today} spaceName={task.spaceId ? spaceNameById.get(task.spaceId) : spaceId ? spaceNameById.get(spaceId) : undefined} preferences={viewPreferences} onToggle={() => void toggleComplete(task)} onEdit={() => openTask(task)} onDelete={() => void deleteTask(task.id)} />
            ))}
          </ul>
        </section>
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
    </div>
  );
}

function TaskRow({
  task,
  today,
  spaceName,
  preferences,
  onToggle,
  onEdit,
  onDelete,
}: {
  task: Task;
  today: string;
  spaceName?: string;
  preferences: ViewPreferences;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const completed = task.status === "completed";
  const overdue = !completed && Boolean(task.dueDate && task.dueDate < today);
  const dueLabel = task.dueDate ? formatDueDate(task.dueDate, today) : null;

  return (
    <li className={`task-row ${completed ? "is-completed" : ""} is-${preferences.density}`}>
      <button
        type="button"
        className={`task-check ${completed ? "is-checked" : ""} ${task.priority !== "none" ? `is-priority-${task.priority}` : ""}`}
        aria-label={completed ? `Reopen ${task.title}` : `Complete ${task.title}`}
        aria-pressed={completed}
        onClick={onToggle}
      >
        {completed && <Check size={11} strokeWidth={2.5} aria-hidden="true" />}
      </button>
      <button type="button" className="task-row-main" onClick={onEdit}>
        <span className="task-row-title">{task.title}</span>
        {(preferences.visible.description && task.description || preferences.visible.dueDate && dueLabel || preferences.visible.priority && task.priority !== "none" || preferences.visible.space && spaceName || task.status === "in_progress") && (
          <span className="task-row-meta">
            {preferences.visible.description && task.description && <span className="task-row-description">{task.description}</span>}
            {preferences.visible.dueDate && dueLabel && (
              <span className={`task-meta-item ${overdue ? "is-overdue" : ""}`}>
                <Calendar size={11} aria-hidden="true" />
                <span>{dueLabel}</span>
              </span>
            )}
            {task.status === "in_progress" && (
              <span className="task-meta-item">{STATUS_LABELS.in_progress}</span>
            )}
            {preferences.visible.priority && task.priority !== "none" && (
              <span className="task-meta-item">{PRIORITY_LABELS[task.priority]}</span>
            )}
            {preferences.visible.space && spaceName && <span className="task-meta-item">{spaceName}</span>}
          </span>
        )}
      </button>
      <button
        type="button"
        className="icon-button task-row-delete"
        aria-label={`Delete ${task.title}`}
        onClick={onDelete}
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </li>
  );
}

export function TaskEditDialog({
  task,
  spaces,
  isGlobal,
  onClose,
  onSave,
  onDelete,
}: {
  task: Task;
  spaces: PersistentSpace[];
  isGlobal: boolean;
  onClose: () => void;
  onSave: (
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
  ) => Promise<void>;
  onDelete: (id: string) => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [priority, setPriority] = useState<TaskPriority>(task.priority);
  const [dueDate, setDueDate] = useState(task.dueDate ?? "");
  const [scheduledStart, setScheduledStart] = useState(taskDateTimeValue(task.scheduledStart));
  const [scheduledEnd, setScheduledEnd] = useState(taskDateTimeValue(task.scheduledEnd));
  const [spaceId, setSpaceId] = useState(task.spaceId ?? "");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setFormError("Task title cannot be empty.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await onSave(task.id, {
        title: trimmed,
        description,
        status,
        priority,
        dueDate: dueDate || null,
        scheduledStart: scheduledStart ? new Date(scheduledStart).getTime() : null,
        scheduledEnd: scheduledEnd ? new Date(scheduledEnd).getTime() : null,
        spaceId: isGlobal ? spaceId || null : task.spaceId,
      });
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
      <section className="dialog task-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="task-edit-title">
        <header>
          <h2 id="task-edit-title">Edit task</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </header>
        <form className="compact-form task-edit-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="task-edit-name">Title</label>
          <input
            id="task-edit-name"
            type="text"
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />

          <label htmlFor="task-edit-description">Description</label>
          <textarea
            id="task-edit-description"
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Optional notes"
          />

          <div className="task-edit-grid">
            <div className="task-edit-field">
              <label htmlFor="task-edit-status">Status</label>
              <select
                id="task-edit-status"
                value={status}
                onChange={(event) => setStatus(event.target.value as TaskStatus)}
              >
                {(Object.keys(STATUS_LABELS) as TaskStatus[]).map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABELS[value]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <TaskPropertyRows
            dueDate={dueDate}
            scheduledStart={scheduledStart}
            scheduledEnd={scheduledEnd}
            priority={priority}
            spaceId={isGlobal ? spaceId : task.spaceId ?? ""}
            showSpace={isGlobal && spaces.length > 0}
            spaces={spaces}
            today={localTodayIso()}
            onDueDate={setDueDate}
            onScheduledStart={setScheduledStart}
            onScheduledEnd={setScheduledEnd}
            onPriority={setPriority}
            onSpace={setSpaceId}
          />
          <ReminderControls itemKind="task" itemId={task.id} anchorAt={task.scheduledStart ?? (task.dueDate ? Math.floor(new Date(`${task.dueDate}T09:00`).getTime() / 1000) : null)} />

          {formError && <p className="status-message">{formError}</p>}

          <div className="task-edit-actions">
            <button
              type="button"
              className="text-action task-delete-action"
              onClick={() => onDelete(task.id)}
            >
              Delete
            </button>
            <div className="dialog-actions">
              <button type="button" className="button quiet" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="button" disabled={saving}>
                Save
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

function TaskPropertyRows({
  dueDate,
  scheduledStart,
  scheduledEnd,
  priority,
  spaceId,
  showSpace,
  spaces,
  today,
  disabled = false,
  onDueDate,
  onScheduledStart,
  onScheduledEnd,
  onPriority,
  onSpace,
}: {
  dueDate: string;
  scheduledStart: string;
  scheduledEnd: string;
  priority: TaskPriority;
  spaceId: string;
  showSpace: boolean;
  spaces: PersistentSpace[];
  today: string;
  disabled?: boolean;
  onDueDate: (value: string) => void;
  onScheduledStart: (value: string) => void;
  onScheduledEnd: (value: string) => void;
  onPriority: (value: TaskPriority) => void;
  onSpace: (value: string) => void;
}) {
  return (
    <div className="task-property-rows">
      <label className="task-property-row">
        <Calendar size={14} aria-hidden="true" />
        <span>Due date</span>
        <input type="date" value={dueDate} onChange={(event) => onDueDate(event.target.value)} disabled={disabled} aria-label="Due date" />
        <span className="task-property-value" aria-hidden="true">{dueDate ? formatDueDate(dueDate, today) : "None"}</span>
      </label>
      <label className="task-property-row">
        <Clock3 size={14} aria-hidden="true" />
        <span>Schedule</span>
        <input type="datetime-local" value={scheduledStart} onChange={(event) => onScheduledStart(event.target.value)} disabled={disabled} aria-label="Scheduled start" />
        <span className="task-property-value" aria-hidden="true">{scheduledStart ? new Date(scheduledStart).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Not scheduled"}</span>
      </label>
      {scheduledStart && (
        <label className="task-property-row task-property-row-detail">
          <span className="task-property-spacer" />
          <span>Until</span>
          <input type="datetime-local" value={scheduledEnd} onChange={(event) => onScheduledEnd(event.target.value)} disabled={disabled} aria-label="Scheduled end" />
          <span className="task-property-value" aria-hidden="true">{scheduledEnd ? new Date(scheduledEnd).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Optional"}</span>
        </label>
      )}
      <label className="task-property-row">
        <Flag size={14} aria-hidden="true" />
        <span>Priority</span>
        <select value={priority} onChange={(event) => onPriority(event.target.value as TaskPriority)} disabled={disabled} aria-label="Priority">
          {(Object.keys(PRIORITY_LABELS) as TaskPriority[]).map((value) => <option key={value} value={value}>{PRIORITY_LABELS[value]}</option>)}
        </select>
        <span className="task-property-value" aria-hidden="true">{PRIORITY_LABELS[priority]}</span>
      </label>
      {showSpace && (
        <label className="task-property-row">
          <Layers size={14} aria-hidden="true" />
          <span>Space</span>
          <select value={spaceId} onChange={(event) => onSpace(event.target.value)} disabled={disabled} aria-label="Space">
            <option value="">No Space</option>
            {spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
          </select>
          <span className="task-property-value" aria-hidden="true">{spaces.find((space) => space.id === spaceId)?.name ?? "No Space"}</span>
        </label>
      )}
    </div>
  );
}

function ViewOptionsPopover({ value, onChange, onClose }: { value: ViewPreferences; onChange: (value: ViewPreferences) => void; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);
  const update = <K extends keyof ViewPreferences>(key: K, next: ViewPreferences[K]) => onChange({ ...value, [key]: next });
  return (
    <div className="task-view-popover" ref={rootRef} role="dialog" aria-label="Task view options" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <label className="task-view-choice"><span>Group by</span><select value={value.groupBy} onChange={(event) => update("groupBy", event.target.value as ViewPreferences["groupBy"])}><option value="none">None</option><option value="dueDate">Due date</option><option value="space">Space</option><option value="priority">Priority</option><option value="status">Status</option></select></label>
      <label className="task-view-choice"><span>Sort by</span><select value={value.sortBy} onChange={(event) => update("sortBy", event.target.value as ViewPreferences["sortBy"])}><option value="dueDate">Due date</option><option value="priority">Priority</option><option value="title">Title</option><option value="createdAt">Creation date</option></select></label>
      <div className="task-view-choice"><span>Order</span><div className="task-view-segment" role="group" aria-label="Sort direction"><button type="button" aria-pressed={value.sortDirection === "ascending"} onClick={() => update("sortDirection", "ascending")}>Ascending</button><button type="button" aria-pressed={value.sortDirection === "descending"} onClick={() => update("sortDirection", "descending")}>Descending</button></div></div>
      <div className="task-view-choice"><span>Density</span><div className="task-view-segment" role="group" aria-label="Task density"><button type="button" aria-pressed={value.density === "compact"} onClick={() => update("density", "compact")}>Compact</button><button type="button" aria-pressed={value.density === "comfortable"} onClick={() => update("density", "comfortable")}>Comfortable</button></div></div>
      <div className="task-view-divider" />
      <fieldset className="task-view-visible"><legend>Show properties</legend>
        {([ ["dueDate", "Due date"], ["priority", "Priority"], ["space", "Space"], ["description", "Description"] ] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={value.visible[key]} onChange={(event) => update("visible", { ...value.visible, [key]: event.target.checked })} /><span>{label}</span></label>)}
      </fieldset>
      <label className="task-view-toggle"><input type="checkbox" checked={value.showCompleted} onChange={(event) => update("showCompleted", event.target.checked)} /><span>Show completed tasks</span></label>
      <div className="task-view-divider" />
      <button type="button" className="task-view-reset" onClick={() => onChange(DEFAULT_TASK_VIEW_PREFERENCES)}>Reset to defaults</button>
    </div>
  );
}

function compareTasks(a: Task, b: Task, preferences: ViewPreferences): number {
  let result = 0;
  if (preferences.sortBy === "dueDate") result = (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999");
  else if (preferences.sortBy === "priority") result = priorityRank(a.priority) - priorityRank(b.priority);
  else if (preferences.sortBy === "title") result = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  else result = a.createdAt - b.createdAt;
  return preferences.sortDirection === "descending" ? -result : result;
}

function sortTasks(items: Task[], preferences: ViewPreferences): Task[] {
  return [...items].sort((a, b) => compareTasks(a, b, preferences));
}

function taskGroup(task: Task, by: ViewPreferences["groupBy"], today: string): { id: string } {
  if (by === "none") return { id: "all" };
  if (by === "dueDate") return { id: classifyTaskGroup(task, today) };
  if (by === "space") return { id: task.spaceId ?? "space:none" };
  if (by === "priority") return { id: `priority:${task.priority}` };
  return { id: `status:${task.status}` };
}

function taskGroupLabel(id: string, task: Task, by: ViewPreferences["groupBy"], names: Map<string, string>): string {
  if (by === "none") return "Tasks";
  if (by === "dueDate") return ({ overdue: "Overdue", today: "Today", upcoming: "Upcoming", none: "No due date" } as Record<string, string>)[id] ?? id;
  if (by === "space") return id === "space:none" ? "No Space" : names.get(id) ?? "Space";
  if (by === "priority") return `Priority: ${PRIORITY_LABELS[task.priority]}`;
  return `Status: ${STATUS_LABELS[task.status]}`;
}

function groupOrder(a: string, b: string, by: ViewPreferences["groupBy"], names: Map<string, string>): number {
  if (by === "dueDate") {
    const order = ["overdue", "today", "upcoming", "none"];
    return order.indexOf(a) - order.indexOf(b);
  }
  if (by === "priority") return ["priority:high", "priority:medium", "priority:low", "priority:none"].indexOf(a) - ["priority:high", "priority:medium", "priority:low", "priority:none"].indexOf(b);
  if (by === "status") return ["status:in_progress", "status:pending", "status:completed"].indexOf(a) - ["status:in_progress", "status:pending", "status:completed"].indexOf(b);
  if (by === "space") return (names.get(a) ?? "￿").localeCompare(names.get(b) ?? "￿");
  return 0;
}

function taskDateTimeValue(timestamp: number | null): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function classifyTaskGroup(task: Task, today: string): TaskGroupId {
  if (!task.dueDate) return "none";
  if (task.dueDate < today) return "overdue";
  if (task.dueDate === today) return "today";
  return "upcoming";
}

function priorityRank(priority: TaskPriority): number {
  switch (priority) {
    case "high":
      return 0;
    case "medium":
      return 1;
    case "low":
      return 2;
    case "none":
      return 3;
  }
}

function localTodayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDueDate(isoDate: string, today: string): string {
  if (isoDate === today) return "Today";
  const [year, month, day] = isoDate.split("-").map(Number);
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const todayDate = new Date(todayYear, todayMonth - 1, todayDay);
  const diffDays = Math.round((date.getTime() - todayDate.getTime()) / 86_400_000);
  if (diffDays === 1) return "Tomorrow";
  if (diffDays === -1) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(year !== todayYear ? { year: "numeric" } : {}),
  }).format(date);
}

function emptyCopy(filter: TaskFilter, hasQuery: boolean): string {
  if (hasQuery) return "No matching tasks.";
  switch (filter) {
    case "today":
      return "Nothing due today.";
    case "upcoming":
      return "No upcoming tasks.";
    case "completed":
      return "No completed tasks yet.";
    case "all":
      return "No tasks yet.";
  }
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
