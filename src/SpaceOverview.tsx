import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarDays, CheckSquare2, Plus } from "lucide-react";
import { calendarRepository, type CalendarEvent } from "./data/calendar";
import { tasksRepository, type Task } from "./data/tasks";
import type { PersistentSpace } from "./data/spaces";

type SpaceOverviewProps = {
  space: PersistentSpace;
  openWorkspace: () => void;
  openTasks: (create?: boolean) => void;
  openCalendar: () => void;
};

export default function SpaceOverview({ space, openWorkspace, openTasks, openCalendar }: SpaceOverviewProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setTasks([]);
    setEvents([]);
    setLoading(true);
    setError(null);
    const now = Math.floor(Date.now() / 1000);
    void Promise.all([
      tasksRepository.list({ spaceId: space.id, includeCompleted: false }),
      calendarRepository.listEvents({ spaceId: space.id, rangeStart: now, rangeEnd: now + 30 * 24 * 60 * 60 }),
    ]).then(([nextTasks, nextEvents]) => {
      if (!active) return;
      setTasks(nextTasks);
      setEvents(nextEvents);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [space.id]);

  const todayKey = useMemo(() => localDateKey(new Date()), []);
  const upcomingTasks = useMemo(() => tasks
    .filter((task) => (task.dueDate && task.dueDate >= todayKey) || (task.scheduledStart !== null && task.scheduledStart * 1000 >= Date.now()))
    .sort((a, b) => taskTime(a) - taskTime(b)).slice(0, 5), [tasks, todayKey]);
  const upcomingEvents = useMemo(() => events.filter((event) => event.endAt >= Math.floor(Date.now() / 1000)).slice(0, 5), [events]);

  return (
    <div className="space-overview-sections">
      <section className="space-overview-section">
        <header><h2>Tasks</h2><span className="space-overview-count">{tasks.length} pending</span><div className="space-overview-actions"><button type="button" className="text-action" onClick={() => openTasks(true)}><Plus size={13} />New task</button><button type="button" className="text-action" onClick={() => openTasks()}>All tasks <ArrowRight size={13} /></button></div></header>
        {loading ? <p className="space-overview-empty">Loading…</p> : upcomingTasks.length ? <ul>{upcomingTasks.map((task) => <li key={task.id}><button type="button" onClick={() => openTasks()}><CheckSquare2 size={14} aria-hidden="true" /><span>{task.title}</span><small>{task.dueDate ? `Due ${formatDate(task.dueDate)}` : `Scheduled ${formatTimestamp(task.scheduledStart!)}`}</small></button></li>)}</ul> : <p className="space-overview-empty">No upcoming tasks or deadlines.</p>}
      </section>
      <section className="space-overview-section">
        <header><h2>Calendar</h2><div className="space-overview-actions"><button type="button" className="text-action" onClick={openCalendar}>Open calendar <ArrowRight size={13} /></button></div></header>
        {loading ? <p className="space-overview-empty">Loading…</p> : upcomingEvents.length ? <ul>{upcomingEvents.map((event) => <li key={event.id}><button type="button" onClick={openCalendar}><CalendarDays size={14} aria-hidden="true" /><span>{event.title}</span><small>{formatTimestamp(event.startAt)}</small></button></li>)}</ul> : <p className="space-overview-empty">No upcoming calendar events.</p>}
      </section>
      {error && <p className="space-overview-error" role="alert">{error}</p>}
      <section className="space-overview-section space-overview-workspace"><header><h2>Workspace</h2></header><button type="button" className="space-overview-workspace-link" onClick={openWorkspace}><span>Open a focused workspace for this Space</span><ArrowRight size={14} /></button></section>
    </div>
  );
}

function taskTime(task: Task): number { return task.dueDate ? Date.parse(`${task.dueDate}T00:00:00`) : (task.scheduledStart ?? Number.MAX_SAFE_INTEGER) * 1000; }
function localDateKey(date: Date): string { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function formatDate(value: string): string { const [year, month, day] = value.split("-").map(Number); return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(year, month - 1, day)); }
function formatTimestamp(seconds: number): string { return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(seconds * 1000)); }
