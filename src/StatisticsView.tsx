import { useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Pencil, Plus, Settings2, Trash2, X } from "lucide-react";
import { statisticsService, type ActivityDay, type ActivityGroup, type StatisticsPeriod, type StudyStatistics } from "./data/statistics";
import { studySessionsRepository, type StudySession } from "./data/studySessions";
import { calculateStudyGoalProgress, studyGoalsRepository, type StudyGoal, type StudyGoalInput, type StudyGoalPeriod, type StudyGoalProgress } from "./data/studyGoals";

type SpaceOption = { id: string; name: string };
type Props = { spaces: SpaceOption[]; trackingEnabled: boolean; openTrackingSettings: () => void };
type Aggregation = "daily" | "weekly" | "monthly";
const periods: { value: StatisticsPeriod; label: string }[] = [
  { value: "today", label: "Today" }, { value: "thisWeek", label: "This week" },
  { value: "thisMonth", label: "This month" }, { value: "thisYear", label: "This year" },
  { value: "allTime", label: "All time" }, { value: "custom", label: "Custom range" },
];
const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const formatDuration = (seconds: number) => {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  const hours = Math.floor(minutes / 60); const remainder = minutes % 60;
  if (hours === 0) return `${remainder} min`;
  if (remainder === 0) return `${hours} hr`;
  return `${hours} hr ${remainder} min`;
};
const formatDate = (seconds: number) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(seconds * 1000));
const zeroStats: StudyStatistics = { totalActiveDuration: 0, unallocatedActiveDuration: 0, dailyAverage: 0, sessionCount: 0, averageSessionDuration: 0, longestSession: 0, currentStreak: 0, longestStreak: 0, mostProductiveDay: null, daily: [], dailyBySpace: [], weekly: [], monthly: [], bySpace: [], heatmap: [], comparison: null };

export default function StatisticsView({ spaces, trackingEnabled, openTrackingSettings }: Props) {
  const today = new Date();
  const [period, setPeriod] = useState<StatisticsPeriod>("thisWeek");
  const [spaceId, setSpaceId] = useState("");
  const [customStart, setCustomStart] = useState(() => { const date = new Date(today.getFullYear(), today.getMonth(), today.getDate()); date.setDate(date.getDate() - 6); return dateKey(date); });
  const [customEnd, setCustomEnd] = useState(dateKey(today));
  const [aggregation, setAggregation] = useState<Aggregation>("daily");
  const [statistics, setStatistics] = useState<StudyStatistics>(zeroStats);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [goals, setGoals] = useState<StudyGoal[]>([]);
  const [goalsLoaded, setGoalsLoaded] = useState(false);
  const [goalProgress, setGoalProgress] = useState<Record<string, StudyGoalProgress>>({});
  const [goalEditor, setGoalEditor] = useState<StudyGoal | "new" | null>(null);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [goalSaving, setGoalSaving] = useState(false);
  const [goalVersion, setGoalVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    const refreshStatistics = () => setRefreshVersion((value) => value + 1);
    const refreshSessions = () => { void studySessionsRepository.recent(20, spaceId || null).then(setSessions).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))); };
    window.addEventListener("vellum:study-activity-updated", refreshStatistics);
    window.addEventListener("vellum:study-session-list-updated", refreshSessions);
    return () => { window.removeEventListener("vellum:study-activity-updated", refreshStatistics); window.removeEventListener("vellum:study-session-list-updated", refreshSessions); };
  }, [spaceId]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const scheduleNextLocalDay = () => {
      const current = new Date();
      const next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1).getTime() + 250;
      timer = setTimeout(() => {
        setRefreshVersion((value) => value + 1);
        scheduleNextLocalDay();
      }, Math.max(0, next - Date.now()));
    };
    scheduleNextLocalDay();
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    let active = true;
    setGoalsLoaded(false);
    void studyGoalsRepository.list().then((items) => { if (active) setGoals(items); }).catch((reason: unknown) => { if (active) setGoalError(reason instanceof Error ? reason.message : String(reason)); }).finally(() => { if (active) setGoalsLoaded(true); });
    return () => { active = false; };
  }, [goalVersion]);

  useEffect(() => {
    let active = true;
    const enabled = goals.filter((goal) => goal.enabled);
    if (!enabled.length) { setGoalProgress({}); return () => { active = false; }; }
    if (loading) return () => { active = false; };
    const source = period === "thisWeek" && !spaceId && !loading
      ? Promise.resolve(statistics)
      : statisticsService.get({ period: "thisWeek" });
    void source.then((weekly) => {
      if (!active) return;
      const todayDate = dateKey(new Date());
      const next: Record<string, StudyGoalProgress> = {};
      for (const goal of enabled) {
        const activeDuration = goal.period === "daily"
          ? goal.spaceId === null
            ? weekly.daily.find((day) => day.date === todayDate)?.activeDuration ?? 0
            : weekly.dailyBySpace.find((day) => day.date === todayDate && day.spaceId === goal.spaceId)?.activeDuration ?? 0
          : goal.spaceId === null
            ? weekly.totalActiveDuration
            : weekly.bySpace.find((space) => space.spaceId === goal.spaceId)?.activeDuration ?? 0;
        next[goal.id] = calculateStudyGoalProgress(activeDuration, goal.targetDuration);
      }
      setGoalProgress(next);
    }).catch((reason: unknown) => { if (active) setGoalError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [goals, period, spaceId, loading, statistics, refreshVersion]);

  useEffect(() => {
    let active = true;
    if (period === "custom" && (!customStart || !customEnd)) { setLoading(false); return; }
    if (period === "custom" && customStart > customEnd) { setError("The end date must be on or after the start date."); setLoading(false); return; }
    setError(null);
    void statisticsService.get({ period, spaceId: spaceId || null, ...(period === "custom" ? { customStart: new Date(`${customStart}T12:00:00`), customEnd: new Date(`${customEnd}T12:00:00`) } : {}) })
      .then((nextStatistics) => { if (active) setStatistics(nextStatistics); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [period, spaceId, customStart, customEnd, refreshVersion]);

  useEffect(() => {
    let active = true;
    void studySessionsRepository.recent(20, spaceId || null)
      .then((nextSessions) => { if (active) setSessions(nextSessions); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [spaceId]);

  const chartData = aggregation === "daily" ? statistics.daily : aggregation === "weekly" ? statistics.weekly : statistics.monthly;
  const heatmap = useMemo(() => makeHeatmap(statistics.heatmap), [statistics.heatmap]);
  const noActivity = statistics.totalActiveDuration === 0 && statistics.sessionCount === 0;
  const saveGoal = async (input: StudyGoalInput, id?: string) => {
    setGoalSaving(true); setGoalError(null);
    try { if (id) await studyGoalsRepository.update(id, input); else await studyGoalsRepository.create(input); setGoalEditor(null); setGoalVersion((version) => version + 1); }
    catch (reason) { setGoalError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setGoalSaving(false); }
  };
  const toggleGoal = async (goal: StudyGoal) => {
    setGoalError(null);
    try { await studyGoalsRepository.setEnabled(goal.id, !goal.enabled); setGoalVersion((version) => version + 1); }
    catch (reason) { setGoalError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const deleteGoal = async (goal: StudyGoal) => {
    setGoalError(null);
    try { await studyGoalsRepository.remove(goal.id); setGoalVersion((version) => version + 1); }
    catch (reason) { setGoalError(reason instanceof Error ? reason.message : String(reason)); }
  };
  return <section className="page statistics-page" data-statistics-period={period} data-statistics-aggregation={aggregation}>
    <header className="page-header statistics-page-header"><div><h1>Statistics</h1><p>Study activity recorded locally in Vellum.</p></div>
      <div className="statistics-filters">
        <label><span>Period</span><select aria-label="Statistics period" value={period} onChange={(event) => setPeriod(event.target.value as StatisticsPeriod)}>{periods.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label><span>Space</span><select aria-label="Filter statistics by Space" value={spaceId} onChange={(event) => setSpaceId(event.target.value)}><option value="">All Spaces</option>{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select></label>
      </div>
    </header>
    {period === "custom" && <div className="statistics-custom-range"><label>From<input type="date" value={customStart} onChange={(event) => setCustomStart(event.target.value)} /></label><span aria-hidden="true">to</span><label>Through<input type="date" value={customEnd} onChange={(event) => setCustomEnd(event.target.value)} /></label></div>}
    {!trackingEnabled && <aside className="statistics-tracking-notice" data-statistics-state="tracking-disabled"><div><strong>Automatic tracking is off</strong><span>Statistics include saved sessions. Turn on tracking to record future study time.</span></div><button className="text-action" onClick={openTrackingSettings}><Settings2 size={14} />Tracking settings</button></aside>}
    <StudyGoalsSection goals={goals} goalsLoaded={goalsLoaded} progress={goalProgress} spaces={spaces} editor={goalEditor} saving={goalSaving} error={goalError} onAdd={() => { setGoalError(null); setGoalEditor("new"); }} onEdit={(goal) => { setGoalError(null); setGoalEditor(goal); }} onClose={() => setGoalEditor(null)} onSave={saveGoal} onToggle={toggleGoal} onDelete={deleteGoal} />
    {error && <p className="statistics-state statistics-error" role="alert">Could not load study statistics: {error}</p>}
    {loading && <p className="statistics-state" role="status">Loading study activity…</p>}
    {!loading && !error && noActivity && <><p className="statistics-state statistics-empty" data-statistics-state="empty">No study activity in this period yet.</p><RecentSessions sessions={sessions} /></>}
    {!loading && !error && !noActivity && <>
      <section className="statistics-metrics" aria-label="Study summary">
        <article className="statistics-metric statistics-primary-metric"><span>Total study time</span><strong>{formatDuration(statistics.totalActiveDuration)}</strong>{statistics.comparison && <small className={statistics.comparison.changeDuration > 0 ? "is-up" : statistics.comparison.changeDuration < 0 ? "is-down" : ""}>{statistics.comparison.changeDuration > 0 ? <ArrowUpRight size={13} /> : statistics.comparison.changeDuration < 0 ? <ArrowDownRight size={13} /> : null}{statistics.comparison.changeDuration === 0 ? "No change" : `${formatDuration(Math.abs(statistics.comparison.changeDuration))} ${statistics.comparison.changeDuration > 0 ? "more" : "less"}`} vs previous period{statistics.comparison.changePercent !== null ? ` (${statistics.comparison.changePercent > 0 ? "+" : ""}${statistics.comparison.changePercent.toFixed(0)}%)` : ""}</small>}</article>
        <Metric label="Daily average" value={formatDuration(statistics.dailyAverage)} />
        <Metric label="Sessions" value={String(statistics.sessionCount)} />
        <Metric label="Average session" value={formatDuration(statistics.averageSessionDuration)} />
        <Metric label="Longest session" value={formatDuration(statistics.longestSession)} />
        <Metric label="Current streak" value={`${statistics.currentStreak} ${statistics.currentStreak === 1 ? "day" : "days"}`} />
        <Metric label="Longest streak" value={`${statistics.longestStreak} ${statistics.longestStreak === 1 ? "day" : "days"}`} />
      </section>
      {statistics.unallocatedActiveDuration > 0 && <p className="statistics-unallocated" data-statistics-state="unallocated">{formatDuration(statistics.unallocatedActiveDuration)} of historical study time cannot be assigned to individual dates because older sessions did not save active-time segments.</p>}
      <section className="statistics-section statistics-activity" aria-label="Study activity">
        <div className="statistics-section-heading"><div><h2>Study activity</h2>{statistics.mostProductiveDay && <p>Most productive day: {formatDayLabel(statistics.mostProductiveDay)}</p>}</div><div className="statistics-aggregation" role="group" aria-label="Activity chart aggregation">{(["daily", "weekly", "monthly"] as const).map((value) => <button key={value} className={aggregation === value ? "is-active" : ""} aria-pressed={aggregation === value} onClick={() => setAggregation(value)}>{value[0].toUpperCase() + value.slice(1)}</button>)}</div></div>
        <ActivityChart data={chartData} label={`${aggregation} study time`} />
      </section>
      <section className="statistics-section statistics-heatmap-section"><div className="statistics-section-heading"><div><h2>Activity over the last year</h2><p>Each square represents one local calendar day.</p></div></div><Heatmap weeks={heatmap} /></section>
      <div className="statistics-lower-grid">
        <section className="statistics-section statistics-space-section"><div className="statistics-section-heading"><div><h2>Study time by Space</h2></div></div>{statistics.bySpace.length === 0 ? <p className="statistics-muted">No Space activity in this period.</p> : <ul className="statistics-space-list">{[...statistics.bySpace].sort((a, b) => b.activeDuration - a.activeDuration).map((space) => <li key={space.spaceId ?? "global"}><div><span>{space.spaceName ?? "General"}</span><strong>{formatDuration(space.activeDuration)}</strong></div><span className="statistics-space-track"><i style={{ width: `${statistics.totalActiveDuration ? Math.max(1, space.activeDuration / statistics.totalActiveDuration * 100) : 0}%` }} /></span></li>)}</ul>}</section>
        <RecentSessions sessions={sessions} />
      </div>
    </>}
  </section>;
}

function Metric({ label, value }: { label: string; value: string }) { return <article className="statistics-metric"><span>{label}</span><strong>{value}</strong></article>; }
function StudyGoalsSection({ goals, goalsLoaded, progress, spaces, editor, saving, error, onAdd, onEdit, onClose, onSave, onToggle, onDelete }: {
  goals: StudyGoal[]; goalsLoaded: boolean; progress: Record<string, StudyGoalProgress>; spaces: SpaceOption[]; editor: StudyGoal | "new" | null; saving: boolean; error: string | null;
  onAdd: () => void; onEdit: (goal: StudyGoal) => void; onClose: () => void; onSave: (input: StudyGoalInput, id?: string) => Promise<void>;
  onToggle: (goal: StudyGoal) => void; onDelete: (goal: StudyGoal) => void;
}) {
  return <section className="statistics-goals" data-statistics-section="goals" aria-labelledby="statistics-goals-heading">
    <header className="statistics-goals-heading"><div><h2 id="statistics-goals-heading">Study goals</h2><p>Optional targets based on active study time.</p></div><button className="statistics-goal-add" aria-haspopup="dialog" aria-expanded={editor !== null} onClick={onAdd}><Plus size={14} />Add goal</button></header>
    {!goalsLoaded ? <p className="statistics-goals-empty" role="status">Loading goals…</p> : goals.length === 0 ? <p className="statistics-goals-empty">No goals set. Add an optional daily or weekly target.</p> : <ul className="statistics-goal-list">{goals.map((goal) => { const value = progress[goal.id]; return <li key={goal.id} data-goal-enabled={goal.enabled} data-goal-period={goal.period} data-goal-complete={value?.complete ?? false}><div className="statistics-goal-main"><label className="statistics-goal-toggle"><input type="checkbox" checked={goal.enabled} onChange={() => onToggle(goal)} aria-label={`${goal.enabled ? "Disable" : "Enable"} ${goal.name}`} /><span className="statistics-goal-check" aria-hidden="true" /></label><div className="statistics-goal-info"><div className="statistics-goal-name-row"><strong>{goal.name}</strong><span>{goal.period === "daily" ? "Daily" : "Weekly"} · {goal.spaceName ?? "All Spaces"}</span></div>{goal.enabled && value ? <><div className="statistics-goal-progress-copy"><span>{formatDuration(value.activeDuration)} of {formatDuration(goal.targetDuration)}</span><span>{value.percent}%</span></div><div className="statistics-goal-progress" role="progressbar" aria-label={`${goal.name} progress`} aria-valuemin={0} aria-valuemax={goal.targetDuration} aria-valuenow={Math.min(goal.targetDuration, value.activeDuration)} aria-valuetext={`${formatDuration(value.activeDuration)} of ${formatDuration(goal.targetDuration)}`}><i style={{ width: `${value.percent}%` }} /></div></> : !goal.enabled ? <small className="statistics-goal-disabled-label">Paused · target {formatDuration(goal.targetDuration)}</small> : <small className="statistics-goal-disabled-label">Calculating progress…</small>}</div></div><div className="statistics-goal-actions"><button className="icon-button" aria-label={`Edit ${goal.name}`} title="Edit goal" aria-haspopup="dialog" onClick={() => onEdit(goal)}><Pencil size={13} /></button><button className="icon-button" aria-label={`Delete ${goal.name}`} title="Delete goal" onClick={() => onDelete(goal)}><Trash2 size={13} /></button></div></li>; })}</ul>}
    {error && <p className="statistics-goal-error" role="alert">{error}</p>}
    {editor && <GoalEditor key={editor === "new" ? "new" : editor.id} goal={editor === "new" ? null : editor} spaces={spaces} saving={saving} onCancel={onClose} onSave={onSave} />}
  </section>;
}
function GoalEditor({ goal, spaces, saving, onCancel, onSave }: { goal: StudyGoal | null; spaces: SpaceOption[]; saving: boolean; onCancel: () => void; onSave: (input: StudyGoalInput, id?: string) => Promise<void> }) {
  const [name, setName] = useState(goal?.name ?? ""); const [spaceId, setSpaceId] = useState(goal?.spaceId ?? ""); const [period, setPeriod] = useState<StudyGoalPeriod>(goal?.period ?? "daily"); const [minutes, setMinutes] = useState(String(Math.max(1, Math.round((goal?.targetDuration ?? 3600) / 60))));
  const maxMinutes = period === "daily" ? 1440 : 10080;
  const submit = (event: React.FormEvent) => { event.preventDefault(); const targetDuration = Math.round(Number(minutes) * 60); if (!Number.isSafeInteger(targetDuration) || targetDuration <= 0 || targetDuration > maxMinutes * 60) return; void onSave({ name: name.trim(), spaceId: spaceId || null, period, targetDuration }, goal?.id); };
  return <form className="statistics-goal-popover" role="dialog" aria-modal="false" aria-label={goal ? "Edit study goal" : "Create study goal"} onKeyDown={(event) => { if (event.key === "Escape") onCancel(); }} onSubmit={submit}><header><strong>{goal ? "Edit goal" : "New goal"}</strong><button type="button" className="icon-button" aria-label="Close goal editor" onClick={onCancel}><X size={14} /></button></header><label>Name<input autoFocus maxLength={120} required value={name} onChange={(event) => setName(event.target.value)} placeholder="Focused study" /></label><div className="statistics-goal-form-row"><label>Period<select value={period} onChange={(event) => setPeriod(event.target.value as StudyGoalPeriod)}><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label><label>Space<select value={spaceId} onChange={(event) => setSpaceId(event.target.value)}><option value="">All Spaces</option>{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select></label></div><label>Target <span className="statistics-goal-target-control"><input type="number" min="1" max={maxMinutes} step="1" required value={minutes} onChange={(event) => setMinutes(event.target.value)} /><small>minutes per {period === "daily" ? "day" : "week"}</small></span></label><footer><button type="button" className="text-action" onClick={onCancel}>Cancel</button><button type="submit" className="button" disabled={saving || !name.trim() || Number(minutes) < 1 || Number(minutes) > maxMinutes}>{saving ? "Saving…" : goal ? "Save goal" : "Add goal"}</button></footer></form>;
}
function RecentSessions({ sessions }: { sessions: StudySession[] }) { return <section className="statistics-section statistics-history-section"><div className="statistics-section-heading"><div><h2>Recent sessions</h2></div></div>{sessions.length === 0 ? <p className="statistics-muted">No saved sessions yet.</p> : <ol className="statistics-session-list">{sessions.map((session) => <li key={session.id}><div className="statistics-session-main"><strong>{session.spaceName ?? "General"}</strong><time dateTime={new Date(session.startedAt * 1000).toISOString()}>{formatDate(session.startedAt)}</time></div><span className="statistics-session-duration">{session.endedAt === null && session.source === "automatic" ? "In progress · " : ""}{formatDuration(session.activeDuration)}</span></li>)}</ol>}</section>; }
function ActivityChart({ data, label }: { data: (ActivityDay | ActivityGroup)[]; label: string }) {
  const width = Math.max(620, data.length * (data.length > 32 ? 10 : 24)); const height = 190; const left = 4; const right = width - 4; const top = 14; const bottom = 158;
  const max = Math.max(1, ...data.map((point) => point.activeDuration)); const gap = data.length > 48 ? 3 : data.length > 20 ? 5 : 10; const barWidth = data.length ? Math.max(2, (right - left - gap * (data.length - 1)) / data.length) : 0;
  const first = data[0]; const last = data[data.length - 1];
  const firstLabel = first ? ("date" in first ? first.date : first.periodStart) : "";
  const lastLabel = last ? ("date" in last ? last.date : last.periodStart) : "";
  return <div className="statistics-chart-scroll"><svg className="statistics-chart" viewBox={`0 0 ${width} ${height}`} role="group" aria-label={label} preserveAspectRatio="none"><line className="statistics-chart-baseline" x1={left} x2={right} y1={bottom} y2={bottom} />{data.map((item, index) => { const x = left + index * (barWidth + gap); const barHeight = item.activeDuration ? Math.max(2, (item.activeDuration / max) * (bottom - top)) : 0; const title = `${"date" in item ? item.date : item.periodStart}: ${formatDuration(item.activeDuration)}, ${item.sessionCount} ${item.sessionCount === 1 ? "session" : "sessions"}`; return <g key={"date" in item ? item.date : item.periodStart} tabIndex={0} role="img" aria-label={title}><title>{title}</title><rect className="statistics-chart-bar" x={x} y={bottom - barHeight} width={barWidth} height={barHeight} rx="2" /><rect className="statistics-chart-hit" x={x} y={top} width={barWidth} height={bottom - top} /></g>; })}</svg><div className="statistics-chart-labels" aria-hidden="true">{first && last && <><span>{firstLabel}</span><span>{lastLabel}</span></>}</div></div>;
}
function makeHeatmap(days: ActivityDay[]) {
  const today = new Date(); const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()); start.setFullYear(start.getFullYear() - 1); start.setDate(start.getDate() + 1);
  const first = new Date(start.getFullYear(), start.getMonth(), start.getDate() - start.getDay());
  const final = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6 - today.getDay());
  const dayMap = new Map(days.map((day) => [day.date, day.activeDuration])); const all: { date: string; duration: number }[] = [];
  for (const date = new Date(first); date <= final; date.setDate(date.getDate() + 1)) all.push({ date: dateKey(date), duration: dayMap.get(dateKey(date)) ?? 0 });
  const max = Math.max(1, ...all.map((day) => day.duration)); const weeks: { date: string; duration: number }[][] = [];
  for (let index = 0; index < all.length; index += 7) weeks.push(all.slice(index, index + 7));
  const months = weeks.map((week) => { const date = week[0]?.date; return date ? new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: "short" }) : ""; });
  return { weeks, max, months, start: dateKey(start), today: dateKey(today) };
}
function Heatmap({ weeks }: { weeks: ReturnType<typeof makeHeatmap> }) {
  return <div className="statistics-heatmap-scroll"><div className="statistics-heatmap" role="group" aria-label="Study activity heatmap for the last twelve months"><div className="statistics-month-labels" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${weeks.weeks.length}, var(--statistics-cell-size))` }}>{weeks.months.map((month, index) => <span key={index}>{index === 0 || month !== weeks.months[index - 1] ? month : ""}</span>)}</div><div className="statistics-weekday-labels" aria-hidden="true"><span>Mon</span><span>Wed</span><span>Fri</span></div><div className="statistics-heatmap-grid">{weeks.weeks.map((week, index) => <div className="statistics-heatmap-week" key={index}>{week.map((day) => { const level = day.duration === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(day.duration / weeks.max * 4))); const tooltip = `${day.date}: ${day.duration ? formatDuration(day.duration) : "No study time"}`; return <span key={day.date} role="img" tabIndex={0} className="statistics-heatmap-day" data-activity-level={level} data-statistics-date={day.date} title={tooltip} aria-label={tooltip} />; })}</div>)}</div></div><div className="statistics-heatmap-legend"><span>Less</span>{[0, 1, 2, 3, 4].map((level) => <i key={level} data-activity-level={level} />)}<span>More</span></div></div>;
}
function formatDayLabel(date: string) { return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "full" }); }
