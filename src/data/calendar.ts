import { invoke } from "./persistenceInvoke.ts";
import type { Task } from "./tasks";

export type CalendarEvent = {
  id: string;
  spaceId: string | null;
  title: string;
  description: string;
  startAt: number;
  endAt: number;
  allDay: boolean;
  recurrence?: RecurrenceRule | null;
  createdAt: number;
  updatedAt: number;
};

export type RecurrenceRule = { frequency: "daily" | "weekly" | "monthly" | "yearly"; interval: number; weekdays: number[]; endDate: string | null; excludedDates?: string[]; overrides?: Record<string, { title?: string; description?: string; startAt?: number; endAt?: number; allDay?: boolean }> };

export type CreateCalendarEventInput = {
  spaceId?: string | null;
  title: string;
  description?: string;
  startAt: number;
  endAt: number;
  allDay?: boolean;
  recurrence?: RecurrenceRule | null;
};

export type UpdateCalendarEventInput = {
  spaceId?: string | null;
  title?: string;
  description?: string;
  startAt?: number;
  endAt?: number;
  allDay?: boolean;
  recurrence?: RecurrenceRule | null;
};

export type CalendarFeed = {
  events: CalendarEvent[];
  scheduledTasks: Task[];
  dueTasks: Task[];
};

export const calendarRepository = {
  listEvents: (options: { spaceId?: string | null; rangeStart?: number | null; rangeEnd?: number | null } = {}) =>
    invoke<CalendarEvent[]>("list_calendar_events", {
      spaceId: options.spaceId ?? null,
      rangeStart: options.rangeStart ?? null,
      rangeEnd: options.rangeEnd ?? null,
    }),
  getEvent: (id: string) => invoke<CalendarEvent | null>("get_calendar_event", { id }),
  createEvent: (input: CreateCalendarEventInput) =>
    invoke<CalendarEvent>("create_calendar_event", { input }),
  updateEvent: (id: string, input: UpdateCalendarEventInput) =>
    invoke<CalendarEvent>("update_calendar_event", { id, input }),
  splitSeries: (id: string, endDate: string, input: CreateCalendarEventInput) => invoke<CalendarEvent>("split_calendar_event_series", { id, endDate, input }),
  removeEvent: (id: string) => invoke<void>("delete_calendar_event", { id }),
  getFeed: (options: {
    spaceId?: string | null;
    rangeStart: number;
    rangeEnd: number;
    dueDateStart?: string | null;
    dueDateEnd?: string | null;
  }) =>
    invoke<CalendarFeed>("list_calendar_feed", {
      spaceId: options.spaceId ?? null,
      rangeStart: options.rangeStart,
      rangeEnd: options.rangeEnd,
      dueDateStart: options.dueDateStart ?? null,
      dueDateEnd: options.dueDateEnd ?? null,
    }),
};
