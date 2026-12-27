import type { CalendarEvent, CalendarFeed } from "./data/calendar";
import type { Task, TaskPriority } from "./data/tasks";

export type CalendarViewMode = "month" | "week" | "day";
export type CalendarNavigationDirection = "previous" | "next" | "today";
export type CalendarItemKind = "event" | "task_deadline" | "task_scheduled";

export type CalendarRange = {
  mode: CalendarViewMode;
  anchorKey: string;
  startKey: string;
  endKey: string;
  monthStartKey: string;
  monthEndKey: string;
  rangeStart: number;
  rangeEnd: number;
  dayKeys: string[];
};

export type CalendarItem = {
  id: string;
  kind: CalendarItemKind;
  sourceId: string;
  spaceId: string | null;
  title: string;
  description: string;
  startAt: number;
  endAt: number;
  allDay: boolean;
  multiDay: boolean;
  startDateKey: string;
  endDateKey: string;
  completed?: boolean;
  priority?: TaskPriority;
  dueDate?: string | null;
  occurrenceDateKey?: string;
};

export type CalendarItemLayout = {
  item: CalendarItem;
  column: number;
  totalColumns: number;
};

export type CalendarResizeEdge = "start" | "end";
export const CALENDAR_SNAP_MINUTES = 15;

export function snapCalendarMinute(minutes: number): number {
  return Math.max(0, Math.min(24 * 60, Math.round(minutes / CALENDAR_SNAP_MINUTES) * CALENDAR_SNAP_MINUTES));
}

export function moveCalendarItem(
  item: CalendarItem,
  destinationDateKey: string,
  destinationMinute?: number,
  originDateKey: string = item.startDateKey,
): CalendarItem {
  if (item.kind === "task_deadline") {
    return { ...item, dueDate: destinationDateKey, startDateKey: destinationDateKey, endDateKey: destinationDateKey, startAt: localDayStartEpoch(destinationDateKey), endAt: localDayEndEpoch(destinationDateKey) };
  }
  const deltaDays = localDateOrdinal(destinationDateKey) - localDateOrdinal(originDateKey);
  const startDateKey = addLocalDays(item.startDateKey, deltaDays);
  if (item.allDay) {
    const endDateKey = addLocalDays(item.endDateKey, deltaDays);
    return { ...item, startDateKey, endDateKey, startAt: localDayStartEpoch(startDateKey), endAt: localDayStartEpoch(endDateKey), multiDay: endDateKey > startDateKey };
  }
  const currentDate = new Date(item.startAt * 1000);
  const minute = destinationMinute === undefined ? currentDate.getHours() * 60 + currentDate.getMinutes() : snapCalendarMinute(destinationMinute);
  const startAt = localDateMinuteEpoch(destinationDateKey, minute);
  const duration = Math.max(CALENDAR_SNAP_MINUTES * 60, item.endAt - item.startAt);
  const endAt = startAt + duration;
  const endDateKey = epochToLocalDateKey(endAt - 1);
  return { ...item, startAt, endAt, startDateKey: destinationDateKey, endDateKey, multiDay: endDateKey > destinationDateKey };
}

export function moveCalendarItemToLocalMinute(item: CalendarItem, destinationDateKey: string, destinationMinute: number): CalendarItem {
  return moveCalendarItem(item, destinationDateKey, Math.min(24 * 60 - CALENDAR_SNAP_MINUTES, snapCalendarMinute(destinationMinute)));
}

export function resizeCalendarItem(item: CalendarItem, edge: CalendarResizeEdge, destinationDateKey: string, destinationMinute: number): CalendarItem {
  if (item.allDay || item.kind === "task_deadline") return item;
  const target = localDateMinuteEpoch(destinationDateKey, snapCalendarMinute(destinationMinute));
  const minimum = CALENDAR_SNAP_MINUTES * 60;
  const startAt = edge === "start" ? Math.min(target, item.endAt - minimum) : item.startAt;
  const endAt = edge === "end" ? Math.max(target, item.startAt + minimum) : item.endAt;
  const endDateKey = epochToLocalDateKey(endAt - 1);
  return { ...item, startAt, endAt, startDateKey: epochToLocalDateKey(startAt), endDateKey, multiDay: endDateKey > epochToLocalDateKey(startAt) };
}

export function resizeCalendarItemDate(item: CalendarItem, edge: CalendarResizeEdge, destinationDateKey: string): CalendarItem {
  if (item.allDay || item.kind === "task_deadline") return item;
  const edgeTimestamp = edge === "start" ? item.startAt : item.endAt;
  const edgeDate = new Date(edgeTimestamp * 1000);
  const endAtMidnightBoundary = edge === "end" && edgeDate.getHours() === 0 && edgeDate.getMinutes() === 0 && epochToLocalDateKey(edgeTimestamp) > item.endDateKey;
  const targetDateKey = endAtMidnightBoundary ? addLocalDays(destinationDateKey, 1) : destinationDateKey;
  const target = localDateMinuteEpoch(targetDateKey, edgeDate.getHours() * 60 + edgeDate.getMinutes());
  const minimum = CALENDAR_SNAP_MINUTES * 60;
  const startAt = edge === "start" ? Math.min(target, item.endAt - minimum) : item.startAt;
  const endAt = edge === "end" ? Math.max(target, item.startAt + minimum) : item.endAt;
  const startDateKey = epochToLocalDateKey(startAt);
  const endDateKey = epochToLocalDateKey(endAt - 1);
  return { ...item, startAt, endAt, startDateKey, endDateKey, multiDay: endDateKey > startDateKey };
}

function localDateMinuteEpoch(dateKey: string, minutes: number): number {
  const { year, month, day } = parseLocalDateKey(dateKey);
  return Math.floor(new Date(year, month - 1, day, 0, minutes, 0, 0).getTime() / 1000);
}

function localDateOrdinal(dateKey: string): number {
  const { year, month, day } = parseLocalDateKey(dateKey);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function parseLocalDateKey(dateKey: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) {
    throw new Error(`Invalid date key: ${dateKey}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const maxDay = daysInMonth(year, month);
  if (month < 1 || month > 12 || day < 1 || day > maxDay) {
    throw new Error(`Date key out of range: ${dateKey}`);
  }
  return { year, month, day };
}

export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localTodayKey(now: Date = new Date()): string {
  return formatLocalDateKey(now);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function addLocalDays(dateKey: string, deltaDays: number): string {
  const { year, month, day } = parseLocalDateKey(dateKey);
  return formatLocalDateKey(new Date(year, month - 1, day + deltaDays));
}

export function addLocalMonths(dateKey: string, deltaMonths: number): string {
  const { year, month, day } = parseLocalDateKey(dateKey);
  const targetIndex = (month - 1) + deltaMonths;
  const targetYear = year + Math.floor(targetIndex / 12);
  const targetMonth = ((targetIndex % 12) + 12) % 12 + 1;
  const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return formatLocalDateKey(new Date(targetYear, targetMonth - 1, clampedDay));
}

/** Returns 0 for Monday through 6 for Sunday. */
export function weekdayMondayIndex(dateKey: string): number {
  const { year, month, day } = parseLocalDateKey(dateKey);
  const jsDay = new Date(year, month - 1, day).getDay(); // 0 = Sun, 1 = Mon, ...
  return (jsDay + 6) % 7;
}

export function startOfLocalWeek(dateKey: string): string {
  return addLocalDays(dateKey, -weekdayMondayIndex(dateKey));
}

export function endOfLocalWeek(dateKey: string): string {
  return addLocalDays(startOfLocalWeek(dateKey), 6);
}

export function localDayStartEpoch(dateKey: string): number {
  const { year, month, day } = parseLocalDateKey(dateKey);
  return Math.floor(new Date(year, month - 1, day, 0, 0, 0, 0).getTime() / 1000);
}

export function localDayEndEpoch(dateKey: string): number {
  return localDayStartEpoch(addLocalDays(dateKey, 1)) - 1;
}

export function epochToLocalDateKey(epochSeconds: number): string {
  return formatLocalDateKey(new Date(epochSeconds * 1000));
}

export function getCalendarRange(anchorKey: string, mode: CalendarViewMode): CalendarRange {
  const { year, month } = parseLocalDateKey(anchorKey);
  const monthStartKey = formatLocalDateKey(new Date(year, month - 1, 1));
  const monthEndKey = formatLocalDateKey(new Date(year, month - 1, daysInMonth(year, month)));

  let startKey: string;
  let endKey: string;
  if (mode === "day") {
    startKey = anchorKey;
    endKey = anchorKey;
  } else if (mode === "week") {
    startKey = startOfLocalWeek(anchorKey);
    endKey = addLocalDays(startKey, 6);
  } else {
    startKey = startOfLocalWeek(monthStartKey);
    endKey = endOfLocalWeek(monthEndKey);
  }

  const dayKeys: string[] = [];
  let cursor = startKey;
  while (cursor <= endKey) {
    dayKeys.push(cursor);
    cursor = addLocalDays(cursor, 1);
  }

  return {
    mode,
    anchorKey,
    startKey,
    endKey,
    monthStartKey,
    monthEndKey,
    rangeStart: localDayStartEpoch(startKey),
    rangeEnd: localDayEndEpoch(endKey),
    dayKeys,
  };
}

export function navigateCalendarDate(
  anchorKey: string,
  mode: CalendarViewMode,
  direction: CalendarNavigationDirection,
  todayKey: string = localTodayKey(),
): string {
  if (direction === "today") return todayKey;
  const step = direction === "next" ? 1 : -1;
  if (mode === "day") return addLocalDays(anchorKey, step);
  if (mode === "week") return addLocalDays(anchorKey, step * 7);
  return addLocalMonths(anchorKey, step);
}

export function eventToCalendarItem(event: CalendarEvent): CalendarItem {
  const startDateKey = epochToLocalDateKey(event.startAt);
  const endDateKey = event.allDay
    ? epochToLocalDateKey(event.endAt)
    : epochToLocalDateKey(Math.max(event.startAt, event.endAt - 1));
  return {
    id: `event:${event.id}`,
    kind: "event",
    sourceId: event.id,
    spaceId: event.spaceId,
    title: event.title,
    description: event.description,
    startAt: event.startAt,
    endAt: event.endAt,
    allDay: event.allDay,
    multiDay: endDateKey > startDateKey,
    startDateKey,
    endDateKey,
  };
}

export function scheduledTaskToCalendarItem(task: Task): CalendarItem | null {
  if (task.scheduledStart === null || task.scheduledEnd === null) return null;
  const startDateKey = epochToLocalDateKey(task.scheduledStart);
  const endDateKey = epochToLocalDateKey(Math.max(task.scheduledStart, task.scheduledEnd - 1));
  return {
    id: `scheduled:${task.id}`,
    kind: "task_scheduled",
    sourceId: task.id,
    spaceId: task.spaceId,
    title: task.title,
    description: task.description,
    startAt: task.scheduledStart,
    endAt: task.scheduledEnd,
    allDay: false,
    multiDay: endDateKey > startDateKey,
    startDateKey,
    endDateKey,
    completed: task.status === "completed",
    priority: task.priority,
    dueDate: task.dueDate,
  };
}

export function taskDeadlineToCalendarItem(task: Task): CalendarItem | null {
  if (!task.dueDate) return null;
  return {
    id: `deadline:${task.id}`,
    kind: "task_deadline",
    sourceId: task.id,
    spaceId: task.spaceId,
    title: task.title,
    description: task.description,
    startAt: localDayStartEpoch(task.dueDate),
    endAt: localDayEndEpoch(task.dueDate),
    allDay: true,
    multiDay: false,
    startDateKey: task.dueDate,
    endDateKey: task.dueDate,
    completed: task.status === "completed",
    priority: task.priority,
    dueDate: task.dueDate,
  };
}

export function buildCalendarItems(feed: CalendarFeed, spaceId: string | null = null, range?: CalendarRange): CalendarItem[] {
  const matchesSpace = (itemSpaceId: string | null) => spaceId === null || itemSpaceId === spaceId;
  const items: CalendarItem[] = [];

  for (const event of feed.events) {
    if (!matchesSpace(event.spaceId)) continue;
    const rule = event.recurrence;
    if (!rule || !range) { items.push(eventToCalendarItem(event)); continue; }
    const originalKey = epochToLocalDateKey(event.startAt);
    const originalDate = new Date(event.startAt * 1000);
    const duration = event.endAt - event.startAt;
    const daySpan = event.allDay ? Math.max(0, localDateOrdinal(epochToLocalDateKey(event.endAt)) - localDateOrdinal(originalKey)) : 0;
    for (let key = range.startKey; key <= range.endKey; key = addLocalDays(key, 1)) {
      if (key < originalKey || (rule.endDate && key > rule.endDate)) continue;
      const { year, month, day } = parseLocalDateKey(key);
      const current = new Date(year, month - 1, day);
      const original = parseLocalDateKey(originalKey);
      const days = localDateOrdinal(key) - localDateOrdinal(originalKey);
      const valid = rule.frequency === "daily" ? days % rule.interval === 0
        : rule.frequency === "weekly" ? Math.floor((localDateOrdinal(key) - localDateOrdinal(addLocalDays(originalKey, -new Date(original.year, original.month - 1, original.day).getDay()))) / 7) % rule.interval === 0 && (rule.weekdays.length ? rule.weekdays.includes(current.getDay()) : current.getDay() === originalDate.getDay())
          && days >= 0
        : rule.frequency === "monthly" ? (year * 12 + month - (original.year * 12 + original.month)) % rule.interval === 0 && day === Math.min(original.day, daysInMonth(year, month))
          : year >= original.year && (year - original.year) % rule.interval === 0 && month === original.month && day === Math.min(original.day, daysInMonth(year, month));
      if (!valid) continue;
      if (rule.excludedDates?.includes(key)) continue;
      const override = rule.overrides?.[key];
      const startAt = override?.startAt ?? Math.floor(new Date(year, month - 1, day, originalDate.getHours(), originalDate.getMinutes(), originalDate.getSeconds()).getTime() / 1000);
      const endAt = override?.endAt ?? (event.allDay ? localDayStartEpoch(addLocalDays(key, daySpan)) : startAt + duration);
      const item = eventToCalendarItem({ ...event, title: override?.title ?? event.title, description: override?.description ?? event.description, allDay: override?.allDay ?? event.allDay, startAt, endAt });
      items.push({ ...item, id: `event:${event.id}@${key}`, occurrenceDateKey: key });
    }
  }
  for (const task of feed.scheduledTasks) {
    if (!matchesSpace(task.spaceId)) continue;
    const item = scheduledTaskToCalendarItem(task);
    if (item) items.push(item);
  }
  for (const task of feed.dueTasks) {
    if (!matchesSpace(task.spaceId)) continue;
    const item = taskDeadlineToCalendarItem(task);
    if (item) items.push(item);
  }

  return items.sort(compareCalendarItems);
}

export function compareCalendarItems(a: CalendarItem, b: CalendarItem): number {
  if (a.startAt !== b.startAt) return a.startAt - b.startAt;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  if (a.endAt !== b.endAt) return b.endAt - a.endAt;
  return a.title.localeCompare(b.title);
}

export function itemsForDate(items: CalendarItem[], dateKey: string): CalendarItem[] {
  return items.filter((item) => item.startDateKey <= dateKey && dateKey <= item.endDateKey);
}

export function itemsInRange(items: CalendarItem[], range: CalendarRange): CalendarItem[] {
  return items.filter((item) => item.startDateKey <= range.endKey && item.endDateKey >= range.startKey);
}

export function doItemsOverlap(a: CalendarItem, b: CalendarItem): boolean {
  if (a.allDay || b.allDay) return false;
  return a.startAt < b.endAt && b.startAt < a.endAt;
}

export function layoutOverlappingItems(items: CalendarItem[]): CalendarItemLayout[] {
  const timed = items
    .filter((item) => !item.allDay)
    .sort((a, b) => (a.startAt !== b.startAt ? a.startAt - b.startAt : a.endAt - b.endAt));

  const results: CalendarItemLayout[] = [];
  let cluster: CalendarItem[] = [];
  let clusterEnd = -Infinity;

  const flushCluster = () => {
    if (!cluster.length) return;
    const columnEnds: number[] = [];
    const assigned: { item: CalendarItem; column: number }[] = [];
    for (const item of cluster) {
      let column = columnEnds.findIndex((end) => end <= item.startAt);
      if (column < 0) {
        column = columnEnds.length;
        columnEnds.push(item.endAt);
      } else {
        columnEnds[column] = item.endAt;
      }
      assigned.push({ item, column });
    }
    const totalColumns = columnEnds.length;
    for (const entry of assigned) {
      results.push({ item: entry.item, column: entry.column, totalColumns });
    }
    cluster = [];
    clusterEnd = -Infinity;
  };

  for (const item of timed) {
    if (cluster.length && item.startAt >= clusterEnd) {
      flushCluster();
    }
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endAt);
  }
  flushCluster();

  return results;
}

export async function loadCalendarData(
  fetcher: (options: {
    spaceId: string | null;
    rangeStart: number;
    rangeEnd: number;
    dueDateStart: string;
    dueDateEnd: string;
  }) => Promise<CalendarFeed>,
  options: { spaceId?: string | null; anchorKey: string; mode: CalendarViewMode },
): Promise<{ range: CalendarRange; items: CalendarItem[] }> {
  const spaceId = options.spaceId ?? null;
  const range = getCalendarRange(options.anchorKey, options.mode);
  const feed = await fetcher({
    spaceId,
    rangeStart: range.rangeStart,
    rangeEnd: range.rangeEnd,
    dueDateStart: range.startKey,
    dueDateEnd: range.endKey,
  });
  return { range, items: buildCalendarItems(feed, spaceId, range) };
}
