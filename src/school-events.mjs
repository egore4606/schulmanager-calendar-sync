import { addDays, isoDateInTimeZone } from "./date-range.mjs";
import { collapseWhitespace, compareEvents } from "./schedule-events.mjs";

// Schulmanager reports holidays through the same endpoint under this
// synthetic category.
const HOLIDAY_CATEGORY_ID = -1;

export function normalizeSchoolEvents({ events, timezone = "Europe/Berlin" }) {
  return events
    .map((event) => schoolEventToEvent({ event, timezone }))
    .filter(Boolean)
    .sort(compareEvents);
}

function schoolEventToEvent({ event, timezone }) {
  const start = new Date(event.start);
  const end = new Date(event.end || event.start);
  if (!event.id || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return null;
  }

  return {
    uid: `schulmanager-event-${event.id}`,
    ...(event.allDay ? allDaySpan(start, end) : timedSpan(start, end, timezone)),
    allDay: Boolean(event.allDay),
    timezone,
    summary: collapseWhitespace(event.summary || "School event"),
    description: "",
    location: "",
    status: "CONFIRMED",
    sourceType: "schoolEvent",
    holiday: event.categoryId === HOLIDAY_CATEGORY_ID,
    cancelled: false,
    changed: false,
    special: false
  };
}

// All-day events are UTC midnights with an exclusive end. endDate is the last
// day of the event.
function allDaySpan(start, end) {
  const date = start.toISOString().slice(0, 10);
  const lastDay = addDays(end.toISOString().slice(0, 10), -1);
  return {
    date,
    endDate: lastDay < date ? date : lastDay,
    startTime: "",
    endTime: ""
  };
}

function timedSpan(start, end, timezone) {
  return {
    date: isoDateInTimeZone(start, timezone),
    endDate: isoDateInTimeZone(end, timezone),
    startTime: localTime(start, timezone),
    endTime: localTime(end, timezone)
  };
}

function localTime(date, timeZone) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(date);
}
