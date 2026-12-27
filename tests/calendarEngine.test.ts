import test from "node:test";
import assert from "node:assert/strict";
import {
  addLocalDays,
  buildCalendarItems,
  doItemsOverlap,
  eventToCalendarItem,
  getCalendarRange,
  itemsForDate,
  layoutOverlappingItems,
  localDayEndEpoch,
  localDayStartEpoch,
  moveCalendarItem,
  moveCalendarItemToLocalMinute,
  navigateCalendarDate,
  resizeCalendarItem,
  resizeCalendarItemDate,
  snapCalendarMinute,
  weekdayMondayIndex,
  type CalendarItem,
} from "../src/calendarEngine.ts";
import type { CalendarFeed } from "../src/data/calendar.ts";

test("weekly range starts on Monday and ends on Sunday", () => {
  // 2026-12-20 is a Sunday
  assert.equal(weekdayMondayIndex("2026-12-20"), 6);
  const week = getCalendarRange("2026-12-20", "week");
  assert.equal(week.startKey, "2026-12-14");
  assert.equal(week.endKey, "2026-12-20");
  assert.equal(week.dayKeys.length, 7);
  assert.equal(week.dayKeys[0], "2026-12-14");
  assert.equal(week.dayKeys[6], "2026-12-20");
});

test("recurring events expand only in range, honor exclusions and occurrence edits", () => {
  const start = new Date(2026, 0, 5, 9).getTime() / 1000;
  const end = start + 3600;
  const range = getCalendarRange("2026-01-07", "week");
  const items = buildCalendarItems({ events: [{ id: "series", spaceId: null, title: "Study", description: "", startAt: start, endAt: end, allDay: false, createdAt: 0, updatedAt: 0, recurrence: { frequency: "daily", interval: 1, weekdays: [], endDate: null, excludedDates: ["2026-01-07"], overrides: { "2026-01-08": { title: "Review", startAt: start + 86400 * 3 + 7200 } } } }], scheduledTasks: [], dueTasks: [] }, null, range);
  assert.equal(items.length, 6);
  assert.equal(items.some((item) => item.occurrenceDateKey === "2026-01-07"), false);
  assert.equal(items.find((item) => item.occurrenceDateKey === "2026-01-08")?.title, "Review");
});

test("monthly range spans full Monday-to-Sunday weeks across month boundaries", () => {
  const month = getCalendarRange("2026-12-10", "month");
  assert.equal(month.monthStartKey, "2026-12-01");
  assert.equal(month.monthEndKey, "2026-12-31");
  assert.equal(weekdayMondayIndex(month.startKey), 0);
  assert.equal(weekdayMondayIndex(month.endKey), 6);
  assert.equal(month.dayKeys.length % 7, 0);
  assert.equal(month.startKey, "2026-11-30");
  assert.equal(month.endKey, "2027-01-03");
});

test("daily range covers exactly one local day", () => {
  const day = getCalendarRange("2026-12-20", "day");
  assert.deepEqual(day.dayKeys, ["2026-12-20"]);
  assert.equal(day.rangeStart, localDayStartEpoch("2026-12-20"));
  assert.equal(day.rangeEnd, localDayEndEpoch("2026-12-20"));
  assert.equal(day.rangeEnd + 1, localDayStartEpoch("2026-12-21"));
});

test("navigation handles previous, next, today, month-end clamping, and leap years", () => {
  assert.equal(navigateCalendarDate("2026-01-31", "month", "next"), "2026-02-28");
  assert.equal(navigateCalendarDate("2024-01-31", "month", "next"), "2024-02-29");
  assert.equal(navigateCalendarDate("2026-01-15", "month", "previous"), "2025-12-15");
  assert.equal(navigateCalendarDate("2026-12-20", "week", "next"), "2026-12-27");
  assert.equal(navigateCalendarDate("2026-12-20", "day", "previous"), "2026-12-19");
  assert.equal(navigateCalendarDate("2026-01-01", "month", "today", "2026-12-20"), "2026-12-20");
});

test("local date stepping does not skip or duplicate days across DST transition dates", () => {
  // Stepping across typical spring/autumn DST months yields strictly increasing unique dates.
  const springDates = Array.from({ length: 40 }, (_, i) => addLocalDays("2026-03-01", i));
  assert.equal(new Set(springDates).size, 40);
  assert.equal(springDates[0], "2026-03-01");
  assert.equal(springDates[39], "2026-04-09");

  const autumnDates = Array.from({ length: 40 }, (_, i) => addLocalDays("2026-10-15", i));
  assert.equal(new Set(autumnDates).size, 40);
  assert.equal(autumnDates[0], "2026-10-15");
  assert.equal(autumnDates[39], "2026-11-23");
});

test("buildCalendarItems unifies events, deadlines, and scheduled tasks with Space filtering", () => {
  const feed: CalendarFeed = {
    events: [
      {
        id: "ev-1",
        spaceId: "sp-1",
        title: "Lecture",
        description: "Room 101",
        startAt: localDayStartEpoch("2026-12-20") + 9 * 3600,
        endAt: localDayStartEpoch("2026-12-20") + 10 * 3600,
        allDay: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "ev-2",
        spaceId: "sp-2",
        title: "Other Space",
        description: "",
        startAt: localDayStartEpoch("2026-12-20"),
        endAt: localDayStartEpoch("2026-12-22"),
        allDay: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    scheduledTasks: [
      {
        id: "task-1",
        spaceId: "sp-1",
        title: "Write essay",
        description: "Draft",
        status: "in_progress",
        priority: "high",
        dueDate: "2026-12-21",
        scheduledStart: localDayStartEpoch("2026-12-20") + 14 * 3600,
        scheduledEnd: localDayStartEpoch("2026-12-20") + 16 * 3600,
        createdAt: 1,
        updatedAt: 1,
        completedAt: null,
      },
    ],
    dueTasks: [
      {
        id: "task-1",
        spaceId: "sp-1",
        title: "Write essay",
        description: "Draft",
        status: "in_progress",
        priority: "high",
        dueDate: "2026-12-21",
        scheduledStart: localDayStartEpoch("2026-12-20") + 14 * 3600,
        scheduledEnd: localDayStartEpoch("2026-12-20") + 16 * 3600,
        createdAt: 1,
        updatedAt: 1,
        completedAt: null,
      },
    ],
  };

  const globalItems = buildCalendarItems(feed, null);
  assert.equal(globalItems.length, 4);

  const spaceItems = buildCalendarItems(feed, "sp-1");
  assert.equal(spaceItems.length, 3);
  const scheduled = spaceItems.find((item) => item.kind === "task_scheduled")!;
  const deadline = spaceItems.find((item) => item.kind === "task_deadline")!;
  assert.equal(scheduled.sourceId, "task-1");
  assert.equal(deadline.sourceId, "task-1");
  assert.equal(deadline.allDay, true);
  assert.equal(deadline.startDateKey, "2026-12-21");

  const multiDay = globalItems.find((item) => item.sourceId === "ev-2")!;
  assert.equal(multiDay.multiDay, true);
  assert.equal(itemsForDate(globalItems, "2026-12-21").some((item) => item.sourceId === "ev-2"), true);
});

test("timed event ending at exact midnight does not spill into the next day", () => {
  const item = eventToCalendarItem({
    id: "ev-midnight",
    spaceId: null,
    title: "Late session",
    description: "",
    startAt: localDayStartEpoch("2026-12-20") + 22 * 3600,
    endAt: localDayStartEpoch("2026-12-21"),
    allDay: false,
    createdAt: 1,
    updatedAt: 1,
  });
  assert.equal(item.startDateKey, "2026-12-20");
  assert.equal(item.endDateKey, "2026-12-20");
  assert.equal(item.multiDay, false);
});

test("overlapping event detection and column layout handle clusters and back-to-back events", () => {
  const base = localDayStartEpoch("2026-12-20");
  const a = eventToCalendarItem({ id: "a", spaceId: null, title: "A", description: "", startAt: base + 9 * 3600, endAt: base + 11 * 3600, allDay: false, createdAt: 1, updatedAt: 1 });
  const b = eventToCalendarItem({ id: "b", spaceId: null, title: "B", description: "", startAt: base + 10 * 3600, endAt: base + 12 * 3600, allDay: false, createdAt: 1, updatedAt: 1 });
  const c = eventToCalendarItem({ id: "c", spaceId: null, title: "C", description: "", startAt: base + 12 * 3600, endAt: base + 13 * 3600, allDay: false, createdAt: 1, updatedAt: 1 });

  assert.equal(doItemsOverlap(a, b), true);
  assert.equal(doItemsOverlap(b, c), false);

  const layout = layoutOverlappingItems([a, b, c]);
  assert.equal(layout.length, 3);
  const layA = layout.find((entry) => entry.item.sourceId === "a")!;
  const layB = layout.find((entry) => entry.item.sourceId === "b")!;
  const layC = layout.find((entry) => entry.item.sourceId === "c")!;
  assert.equal(layA.totalColumns, 2);
  assert.equal(layB.totalColumns, 2);
  assert.notEqual(layA.column, layB.column);
  assert.equal(layC.totalColumns, 1);
  assert.equal(layC.column, 0);
});

test("moving timed events snaps to 15 minutes and preserves elapsed duration", () => {
  const start = localDayStartEpoch("2026-03-28") + 9 * 3600 + 7 * 60;
  const item: CalendarItem = { id: "event:e", kind: "event", sourceId: "e", spaceId: "sp", title: "Session", description: "", startAt: start, endAt: start + 75 * 60, allDay: false, multiDay: false, startDateKey: "2026-03-28", endDateKey: "2026-03-28" };
  const moved = moveCalendarItemToLocalMinute(item, "2026-03-29", 10 * 60 + 8);
  assert.equal(snapCalendarMinute(10 * 60 + 8), 10 * 60 + 15);
  assert.equal(moved.startDateKey, "2026-03-29");
  const movedDate = new Date(moved.startAt * 1000);
  assert.equal(movedDate.getHours(), 10);
  assert.equal(movedDate.getMinutes(), 15);
  assert.equal(moved.endAt - moved.startAt, 75 * 60);
  assert.equal(moved.spaceId, "sp");
});

test("all-day event moves preserve inclusive date span and deadline moves only its date", () => {
  const allDay: CalendarItem = { id: "event:multi", kind: "event", sourceId: "multi", spaceId: "sp", title: "Conference", description: "", startAt: localDayStartEpoch("2026-12-20"), endAt: localDayStartEpoch("2026-12-22"), allDay: true, multiDay: true, startDateKey: "2026-12-20", endDateKey: "2026-12-22" };
  const movedAllDay = moveCalendarItem(allDay, "2026-12-23");
  assert.equal(movedAllDay.startDateKey, "2026-12-23");
  assert.equal(movedAllDay.endDateKey, "2026-12-25");
  assert.equal(movedAllDay.allDay, true);

  const deadline: CalendarItem = { ...allDay, id: "deadline:t", kind: "task_deadline", sourceId: "t", dueDate: "2026-12-20", allDay: true, multiDay: false, endDateKey: "2026-12-20" };
  const movedDeadline = moveCalendarItem(deadline, "2026-12-24");
  assert.equal(movedDeadline.dueDate, "2026-12-24");
  assert.equal(movedDeadline.startDateKey, "2026-12-24");
  assert.equal(movedDeadline.spaceId, "sp");
});

test("resizing snaps to quarter hours, enforces minimum duration, and crosses midnight", () => {
  const start = localDayStartEpoch("2026-12-20") + 23 * 3600;
  const item: CalendarItem = { id: "event:e", kind: "event", sourceId: "e", spaceId: null, title: "Late", description: "", startAt: start, endAt: start + 3600, allDay: false, multiDay: false, startDateKey: "2026-12-20", endDateKey: "2026-12-20" };
  const extended = resizeCalendarItem(item, "end", "2026-12-21", 30);
  assert.equal(extended.endAt, localDayStartEpoch("2026-12-21") + 30 * 60);
  assert.equal(extended.endDateKey, "2026-12-21");

  const minimum = resizeCalendarItem(item, "end", "2026-12-20", 23 * 60 + 2);
  assert.equal(minimum.endAt - minimum.startAt, 15 * 60);
  assert.equal(snapCalendarMinute(23 * 60 + 59), 24 * 60);
});

test("date-edge resizing keeps a multi-day timed event's local clock time", () => {
  const start = localDayStartEpoch("2026-12-20") + 10 * 3600;
  const item: CalendarItem = { id: "event:e", kind: "event", sourceId: "e", spaceId: null, title: "Workshop", description: "", startAt: start, endAt: localDayStartEpoch("2026-12-22") + 11 * 3600, allDay: false, multiDay: true, startDateKey: "2026-12-20", endDateKey: "2026-12-22" };
  const resized = resizeCalendarItemDate(item, "start", "2026-12-21");
  const date = new Date(resized.startAt * 1000);
  assert.equal(resized.startDateKey, "2026-12-21");
  assert.equal(date.getHours(), 10);
  assert.equal(date.getMinutes(), 0);
  assert.equal(resized.endAt, item.endAt);
});
