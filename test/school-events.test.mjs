import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDesiredGoogleEvents,
  isPastGoogleEvent
} from "../src/google-calendar-sync.mjs";
import { normalizeSchoolEvents } from "../src/school-events.mjs";

const holiday = {
  id: 1,
  summary: "Example holidays",
  categoryId: -1,
  start: "2026-10-12T00:00:00.000Z",
  end: "2026-10-25T00:00:00.000Z",
  allDay: true
};

test("all-day school events keep the last day and become transparent all-day Google events", () => {
  const events = normalizeSchoolEvents({ events: [holiday] });
  assert.equal(events[0].date, "2026-10-12");
  assert.equal(events[0].endDate, "2026-10-24");

  const [google] = buildDesiredGoogleEvents(events).values();
  assert.equal(google.summary, "🏖️ Example holidays");
  assert.deepEqual(google.start, { date: "2026-10-12" });
  assert.deepEqual(google.end, { date: "2026-10-25" });
  assert.equal(google.transparency, "transparent");
});

test("timed school events use the local timezone and may end on another day", () => {
  const events = normalizeSchoolEvents({
    events: [
      {
        id: 2,
        summary: "Example trip",
        categoryId: 7,
        start: "2026-07-01T20:30:00.000Z",
        end: "2026-07-02T10:00:00.000Z",
        allDay: false
      }
    ]
  });
  const [google] = buildDesiredGoogleEvents(events).values();
  assert.equal(google.summary, "🏫 Example trip");
  assert.equal(google.start.dateTime, "2026-07-01T22:30:00+02:00");
  assert.equal(google.end.dateTime, "2026-07-02T12:00:00+02:00");
});

test("invalid school events are skipped", () => {
  assert.deepEqual(normalizeSchoolEvents({ events: [{ id: 3, start: "invalid" }] }), []);
});

test("a multi-day all-day event is past only after its last day", () => {
  const event = { start: { date: "2026-10-12" }, end: { date: "2026-10-25" } };
  const isPast = (today) => isPastGoogleEvent(event, { today: new Date(today) });
  assert.equal(isPast("2026-10-24T12:00:00Z"), false);
  assert.equal(isPast("2026-10-25T12:00:00Z"), true);
});
