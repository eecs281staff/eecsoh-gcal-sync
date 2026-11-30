// Calendar -> queue schedule logic, ported from ../sync.py. No chrome.* APIs here,
// so this module can also be run (and tested) under Node.
import ICAL from "./lib/ical.js";

export const API_URL = (id) => `https://eecsoh.eecs.umich.edu/api/queues/${id}/schedule/`;
export const TZ = "America/Detroit";
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Empty defaults; everything is set on the settings page. A queue whose ID is
// left blank is not synced. Proffice is recognized below but intentionally never synced.
export const DEFAULT_CONFIG = {
  source: "ics", // "ics" (public iCal URL) or "api" (Google Calendar API key)
  calendarUrl: "",
  calendarId: "",
  apiKey: "",
  queueIds: {
    virtual: "",
    bbb: "",
    ugli: "",
    leinweber: "",
  },
};
export const SYNCABLE_QUEUES = Object.keys(DEFAULT_CONFIG.queueIds);
export const GCAL_API = "https://www.googleapis.com/calendar/v3";
export const QUEUE_ID_PATTERN = /^[a-zA-Z0-9]{27}$/; // the server's route pattern

// Case-insensitive title/location terms for each queue.
export const QUEUE_TERMS = {
  virtual: ["virtual", "online", "zoom"],
  proffice: ["proffice"],
  bbb: ["bbb"],
  ugli: ["ugli"],
  leinweber: ["lcsib", "leinweber", "lein", "2421"],
};

const OPEN = "o";
const CLOSED = "c";
const HALF_HOUR = 30 * 60 * 1000;

export class SyncError extends Error {}

export function classify(text) {
  text = text.toLowerCase();
  const matches = new Set(
    Object.entries(QUEUE_TERMS)
      .filter(([, terms]) => terms.some((t) => text.includes(t)))
      .map(([q]) => q),
  );
  if (matches.has("proffice")) matches.delete("virtual");
  if (matches.size > 1) {
    throw new SyncError(`"${text}" matches multiple queues: ${[...matches].sort().join(", ")}`);
  }
  return matches.size ? [...matches][0] : null;
}

// ---- America/Detroit time helpers -------------------------------------------

const partsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, hourCycle: "h23", weekday: "short",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
});

/** Wall-clock fields of a UTC instant (ms) in Detroit. */
export function detroitParts(ms) {
  const p = Object.fromEntries(partsFmt.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
  return {
    year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: DAYS.indexOf(p.weekday), // Sunday = 0
  };
}

/** UTC instant (ms) for a Detroit wall-clock time. */
export function detroitToUtc(year, month, day, hour = 0, minute = 0, second = 0) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const p = detroitParts(guess);
    const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
    guess = wall - offset;
  }
  return guess;
}

function toInstant(time) {
  // Floating times (and unknown TZIDs) are interpreted in Detroit, like sync.py.
  const zone = time.zone;
  if (!zone || zone === ICAL.Timezone.localTimezone || zone.tzid === "floating") {
    return detroitToUtc(time.year, time.month, time.day, time.hour, time.minute, time.second);
  }
  return time.toUnixTime() * 1000;
}

// ---- Calendar expansion ------------------------------------------------------

/** Yield {item, start, end} occurrences (ICAL.Time) overlapping [startMs, endMs). */
function* occurrences(vcalendar, startMs, endMs) {
  for (const vtz of vcalendar.getAllSubcomponents("vtimezone")) {
    try { ICAL.TimezoneService.register(vtz); } catch { /* ignore bad zones */ }
  }

  // Group overrides (RECURRENCE-ID) by UID and pass them explicitly: by default
  // ical.js attaches *every* sibling override in the calendar to each event,
  // regardless of UID, letting one TA's override replace another's occurrence.
  const vevents = vcalendar.getAllSubcomponents("vevent");
  const overridesByUid = new Map();
  for (const vevent of vevents) {
    if (!vevent.hasProperty("recurrence-id")) continue;
    const uid = vevent.getFirstPropertyValue("uid");
    overridesByUid.set(uid, [...(overridesByUid.get(uid) ?? []), vevent]);
  }
  const masters = new Map();
  for (const vevent of vevents) {
    if (vevent.hasProperty("recurrence-id")) continue;
    const uid = vevent.getFirstPropertyValue("uid");
    masters.set(uid, new ICAL.Event(vevent, { strictExceptions: true, exceptions: overridesByUid.get(uid) ?? [] }));
  }
  // Overrides whose series isn't in the feed are just one-off events.
  const standalone = [...overridesByUid]
    .filter(([uid]) => !masters.has(uid))
    .flatMap(([, list]) => list.map((vevent) => new ICAL.Event(vevent)));

  // Exceptions may move an occurrence; look a little past the window for those.
  const iterLimit = endMs + 31 * 24 * 3600 * 1000;
  for (const event of [...masters.values(), ...standalone]) {
    try { // like skip_bad_series=True
      if (!event.isRecurring()) {
        if (!event.startDate) continue;
        yield* overlapping(event, event.startDate, event.endDate);
        continue;
      }
      const it = event.iterator();
      for (let next = it.next(); next; next = it.next()) {
        if (toInstant(next) >= iterLimit) break;
        const d = event.getOccurrenceDetails(next);
        yield* overlapping(d.item, d.startDate, d.endDate);
      }
    } catch (e) {
      console.warn("Skipping bad calendar series", event.summary, e);
    }
  }

  function* overlapping(item, start, end) {
    const s = toInstant(start);
    const e = end ? toInstant(end) : s;
    if (s < endMs && (e > startMs || (e === s && s >= startMs))) yield { item, start, end, s, e };
  }
}

/** [startMs, endMs): the seven days starting at midnight today (Detroit). */
export function syncWindow(now = Date.now()) {
  const today = detroitParts(now);
  const startMs = detroitToUtc(today.year, today.month, today.day);
  const endDate = new Date(Date.UTC(today.year, today.month - 1, today.day + 7));
  const endMs = detroitToUtc(endDate.getUTCFullYear(), endDate.getUTCMonth() + 1, endDate.getUTCDate());
  return { startMs, endMs };
}

/** Yield {title, location, cancelled, allDay, s, e} for each ICS occurrence in the window. */
function* icsEvents(icsText, startMs, endMs) {
  const vcalendar = new ICAL.Component(ICAL.parse(icsText));
  for (const { item, start, s, e } of occurrences(vcalendar, startMs, endMs)) {
    yield {
      title: item.summary ?? "",
      location: String(item.location ?? ""),
      cancelled: String(item.component.getFirstPropertyValue("status") ?? "").toLowerCase() === "cancelled",
      allDay: start.isDate,
      s, e,
    };
  }
}

/**
 * Same shape as icsEvents, from Google Calendar API v3 event resources
 * (fetched with singleEvents=true, so recurring events are already expanded).
 */
function* apiEvents(items, startMs, endMs) {
  for (const item of items) {
    const allDay = !item.start?.dateTime;
    const s = Date.parse(item.start?.dateTime ?? item.start?.date);
    const e = item.end ? Date.parse(item.end.dateTime ?? item.end.date) : s;
    if (Number.isNaN(s)) continue;
    if (!(s < endMs && (e > startMs || (e === s && s >= startMs)))) continue;
    yield {
      title: item.summary ?? "",
      location: item.location ?? "",
      cancelled: item.status === "cancelled",
      allDay,
      s, e,
    };
  }
}

/**
 * Build {queue: 7 Sunday-first strings of 48 half-hour 'o'/'c' slots} for the
 * seven days starting at midnight today (Detroit), for each queue in `queues`.
 * Unmatched timed events are returned rather than prompted for; the caller decides.
 */
export function buildSchedules(icsText, queues = SYNCABLE_QUEUES, now = Date.now()) {
  const { startMs, endMs } = syncWindow(now);
  return schedulesFromEvents(icsEvents(icsText, startMs, endMs), queues, startMs, endMs);
}

/** buildSchedules for the `items` of Google Calendar API events.list responses. */
export function buildSchedulesFromApi(items, queues = SYNCABLE_QUEUES, now = Date.now()) {
  const { startMs, endMs } = syncWindow(now);
  return schedulesFromEvents(apiEvents(items, startMs, endMs), queues, startMs, endMs);
}

function schedulesFromEvents(events, queues, startMs, endMs) {
  const slots = Object.fromEntries(
    queues.map((q) => [q, Array.from({ length: 7 }, () => Array(48).fill(CLOSED))]),
  );
  const unmatched = [];

  for (const { title, location, cancelled, allDay, s, e } of events) {
    if (cancelled || allDay) continue; // skip cancelled and all-day events

    const queue = classify(title) ?? classify(location);
    if (queue === null) {
      const p = detroitParts(s);
      const when = `${DAYS[p.weekday]} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
      unmatched.push({ title, when });
      continue;
    }
    if (!(queue in slots)) continue; // proffice, or a queue with no ID configured

    // Round outward to half-hour boundaries (Detroit offsets are whole hours).
    const evEnd = Math.min(e, endMs);
    for (let cursor = Math.floor(Math.max(s, startMs) / HALF_HOUR) * HALF_HOUR; cursor < evEnd; cursor += HALF_HOUR) {
      const p = detroitParts(cursor);
      slots[queue][p.weekday][p.hour * 2 + Math.floor(p.minute / 30)] = OPEN;
    }
  }

  const schedules = Object.fromEntries(Object.entries(slots).map(([q, week]) => [q, week.map((d) => d.join(""))]));
  return { schedules, unmatched };
}

function fmtSlot(slot) {
  return `${String(Math.floor(slot / 2)).padStart(2, "0")}:${String((slot % 2) * 30).padStart(2, "0")}`;
}

/** Return '+ Mon 09:00-10:30' / '- ...' lines for opened/closed ranges. */
export function describeChanges(current, desired) {
  const lines = [];
  for (const [sign, state] of [["+", OPEN], ["-", CLOSED]]) {
    for (let day = 0; day < 7; day++) {
      const cur = current[day], next = desired[day];
      let runStart = null;
      for (let slot = 0; slot <= 48; slot++) {
        const flag = slot < 48 && next[slot] === state && cur[slot] !== state;
        if (flag && runStart === null) runStart = slot;
        else if (!flag && runStart !== null) {
          lines.push(`${sign} ${DAYS[day]} ${fmtSlot(runStart)}-${fmtSlot(slot)}`);
          runStart = null;
        }
      }
    }
  }
  return lines;
}

/**
 * Compare dotted version strings ("1.2.0", "v1.10"): negative if a < b, 0 if
 * equal, positive if a > b. A leading "v" and any "-suffix" are ignored.
 */
export function compareVersions(a, b) {
  const parts = (v) => String(v).trim().replace(/^v/i, "").split("-")[0].split(".").map((n) => parseInt(n, 10) || 0);
  const pa = parts(a), pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
