// ical.js — hand-rolled RFC 5545 iCalendar feed builder.
// No AWS SDK imports — pure string logic, unit-testable in isolation.

const CALENDAR_URL = process.env.APP_URL || ""; // the site (cdk/config.json appUrl)

// Direct port of the client-side version in app/src/App.jsx (~1662-1679).
function computeActionTriggerDate(event, action) {
  const expiryDate = event.checkOutDate || event.coverageEnd;
  const issueDate = event.date;
  const isDocOrPolicy = event.type === "document" || event.type === "policy";
  const anchor = action.anchorTo || (isDocOrPolicy && expiryDate ? "expiry" : "event");
  const anchorDate = anchor === "expiry" ? (expiryDate || issueDate) : issueDate;
  if (!anchorDate) return null;
  const d = new Date(anchorDate + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + (action.daysBefore || 0));
  return d.toISOString().slice(0, 10);
}

// Fixed abbreviation->UTC-offset lookup (not full IANA/DST-aware) -- direct
// port of TZ_OFFSETS in app/src/App.jsx:358, same table the app already
// uses to interpret a "call" event's refTz. Movies reuse this rather than
// inventing a second timezone concept.
const TZ_OFFSETS = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, GMT: 0, BST: 1, CET: 1, CEST: 2, JST: 9, AEST: 10, AEDT: 11, IST: 5.5, SGT: 8, HKT: 8 };

function parseTimeToMinutes(timeStr) {
  const match = (timeStr || "").match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!match) return null;
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = (match[3] || "").toUpperCase();
  if (ampm === "PM" && h !== 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return h * 60 + m;
}

// event.date ("YYYY-MM-DD") + event.callTime ("7:30 PM") + event.refTz
// ("EDT") -> a real UTC Date for the event's actual start instant, or null
// if callTime doesn't parse. This is what makes a genuine minutes-before
// alarm possible at all -- every other alarm in this feed is day-granularity.
function eventStartTimeUtc(event) {
  const mins = parseTimeToMinutes(event.callTime);
  if (mins === null || !event.date) return null;
  const offset = TZ_OFFSETS[event.refTz || "EDT"] ?? -4;
  const d = new Date(event.date + "T00:00:00Z");
  d.setUTCMinutes(d.getUTCMinutes() + mins - offset * 60);
  return d;
}

function foldLine(line) {
  // RFC 5545 §3.1: lines longer than 75 octets must be folded with CRLF + a
  // single leading space on the continuation.
  const bytes = Buffer.byteLength(line, "utf8");
  if (bytes <= 75) return line;
  let out = "";
  let rest = line;
  let first = true;
  while (Buffer.byteLength(rest, "utf8") > (first ? 75 : 74)) {
    let cut = first ? 75 : 74;
    // Back off until we land on a safe (non-surrogate, single-byte-boundary) cut point
    while (Buffer.byteLength(rest.slice(0, cut), "utf8") > (first ? 75 : 74)) cut--;
    out += (first ? "" : " ") + rest.slice(0, cut) + "\r\n";
    rest = rest.slice(cut);
    first = false;
  }
  out += " " + rest;
  return out;
}

function escapeText(str) {
  return String(str || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

function toIcsDateTime(isoDateOrDateTime) {
  // Accepts "YYYY-MM-DD" and returns a UTC DATE-TIME stamp at noon.
  const d = new Date(isoDateOrDateTime.length === 10 ? isoDateOrDateTime + "T12:00:00Z" : isoDateOrDateTime);
  return d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
}

function toIcsDate(isoDate) {
  return isoDate.replace(/-/g, "");
}

function buildVevent({ uid, dateStr, startDateTime, summary, description, alarms }) {
  const now = toIcsDateTime(new Date().toISOString());
  // startDateTime (a real instant, e.g. a movie's showtime) gets a genuine
  // DATE-TIME DTSTART instead of the usual all-day VALUE=DATE -- otherwise
  // an alarm anchored to that instant would fire relative to an event that
  // visually shows as all-day, which reads as a bug in most calendar apps.
  const dtstart = startDateTime
    ? `DTSTART:${toIcsDateTime(startDateTime)}`
    : `DTSTART;VALUE=DATE:${toIcsDate(dateStr)}`;
  const lines = [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${now}`,
    dtstart,
    `SUMMARY:${escapeText(summary)}`,
    "TRANSP:TRANSPARENT",
  ];
  if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
  for (const alarm of alarms || []) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeText(alarm.description)}`,
      `TRIGGER;VALUE=DATE-TIME:${toIcsDateTime(alarm.triggerDate)}`,
      "END:VALARM"
    );
  }
  lines.push("END:VEVENT");
  return lines;
}

function placeName(event) {
  return event.venueName || event.ship || event.hotelName || event.title ||
    [event.fromCity, event.toCity].filter(Boolean).join(" → ") || event.type || "Event";
}

const TYPE_LABEL = {
  flight: "Flight", hotel: "Hotel", short_term_rental: "Short-Term Rental", cruise: "Cruise", car_rental: "Car rental",
  train: "Train", ferry: "Ferry", bus: "Bus", call: "Appointment", hike: "Hike",
  document: "Document", policy: "Policy", movie: "Movie",
};

// Minutes before a movie's showtime to fire an alarm.
const MOVIE_ALARM_MINUTES_BEFORE = 30;

// Main "this is happening" entry for an event — mirrors buildTimeline()'s
// {kind:"event"} card in app/src/App.jsx (~1624-1638): shown on event.date
// for every type, no time-window restriction (unlike the app's own mobile
// timeline, which trims old/irrelevant entries for scroll performance).
function mainEventSummary(event) {
  const label = TYPE_LABEL[event.type] || event.type || "Event";
  if (event.type === "call") return `${event.category || "Appointment"}: ${event.withWhom || placeName(event)}`;
  if (event.type === "movie") return `🎬 ${event.movieTitle || "Movie"} · ${placeName(event)}`;
  if (event.type === "flight") return `${label} · ${[event.fromCity, event.toCity].filter(Boolean).join(" → ") || placeName(event)}${event.layoverCity ? ` via ${event.layoverCity}` : ""}`;
  return `${label} · ${placeName(event)}`;
}

function eventLabelForKind(event, kind) {
  const label = TYPE_LABEL[event.type] || event.type || "Event";
  if (kind === "checkout") return `${label} checkout · ${placeName(event)}`;
  if (kind === "debark") return `Debarkation · ${placeName(event)}`;
  if (kind === "expiry") return `Expires: ${event.docType || event.policyCategory || placeName(event)}`;
  return mainEventSummary(event);
}

// Builds the full ICS feed string for one user.
// events: raw LifeDeck events (with .actions[])
// watches: raw WATCH# items (fired within the last 30 days included as synthetic entries)
// pendingItems: raw pending-approval items from the pending table
function buildIcsFeed({ events = [], watches = [], pendingItems = [] }) {
  const nowMs = Date.now();
  const thirtyDaysAgoMs = nowMs - 30 * 864e5;

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//LifeDeck//Calendar Feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:LifeDeck",
  ];

  // Cruise day-by-day port stops (type "port_call") only appear in the feed
  // when their parent cruise has showItineraryDays on — the same toggle that
  // controls whether they show in the app's own timeline (App.jsx).
  const cruiseShowItinerary = new Map();
  for (const e of events) if (e.type === "cruise") cruiseShowItinerary.set(e.id, !!e.showItineraryDays);

  for (const event of events) {
    // Draft cruises (being considered, not booked) never reach the phone's
    // calendar -- see the app's Cruise Calendar plans.
    if (event.draft) continue;
    if (event.type === "port_call") {
      if (!event.date || !cruiseShowItinerary.get(event.parentEventId)) continue;
      const times = [event.arrivalTime && `Arrive ${event.arrivalTime}`, event.departureTime && `Depart ${event.departureTime}`].filter(Boolean).join(" · ");
      lines.push(...buildVevent({
        uid: `evt-${event.id}@lifedeck.app`,
        dateStr: event.date,
        summary: event.venueName || "At Sea",
        description: times,
      }));
      continue;
    }

    // Due-action reminders — attached to whichever entry below ends up on
    // the anchor date; if there's no matching entry, they still get their
    // own VEVENT so the alarm isn't silently dropped.
    const alarms = [];
    for (const action of (event.actions || [])) {
      if (action.done) continue;
      const triggerDate = computeActionTriggerDate(event, action);
      if (!triggerDate) continue;
      alarms.push({ description: action.text || "Reminder", triggerDate });
    }

    // Movies get an automatic showtime alarm -- every other alarm in this
    // feed comes from a user-created action (day-granularity); this is the
    // one type-driven, minute-precision alarm, since a showtime is a real
    // instant, not a day.
    let startDateTime = null;
    if (event.type === "movie") {
      const startUtc = eventStartTimeUtc(event);
      if (startUtc) {
        startDateTime = startUtc.toISOString();
        const triggerUtc = new Date(startUtc.getTime() - MOVIE_ALARM_MINUTES_BEFORE * 60 * 1000);
        alarms.push({
          description: `Showtime in ${MOVIE_ALARM_MINUTES_BEFORE} minutes · ${placeName(event)}`,
          triggerDate: triggerUtc.toISOString(),
        });
      }
    }

    let alarmsUsed = false;

    if (event.date) {
      lines.push(...buildVevent({
        uid: `evt-${event.id}@lifedeck.app`,
        dateStr: event.date,
        startDateTime,
        summary: eventLabelForKind(event, "event"),
        alarms,
      }));
      alarmsUsed = true;
    }

    if ((event.type === "hotel" || event.type === "short_term_rental") && event.checkOutDate) {
      lines.push(...buildVevent({
        uid: `evt-${event.id}-checkout@lifedeck.app`,
        dateStr: event.checkOutDate,
        summary: eventLabelForKind(event, "checkout"),
      }));
    }

    if (event.type === "cruise" && event.returnDate) {
      lines.push(...buildVevent({
        uid: `evt-${event.id}-debark@lifedeck.app`,
        dateStr: event.returnDate,
        summary: eventLabelForKind(event, "debark"),
      }));
    }

    const expiryDate = event.checkOutDate || event.coverageEnd;
    if ((event.type === "document" || event.type === "policy") && expiryDate) {
      lines.push(...buildVevent({
        uid: `evt-${event.id}-expiry@lifedeck.app`,
        dateStr: expiryDate,
        summary: eventLabelForKind(event, "expiry"),
        alarms: alarmsUsed ? [] : alarms,
      }));
      alarmsUsed = true;
    }

    if (!alarmsUsed && alarms.length) {
      // No dated entry existed to hang these alarms on (e.g. an action with
      // no event.date at all) — anchor a bare reminder on the first trigger date.
      lines.push(...buildVevent({
        uid: `evt-${event.id}-reminders@lifedeck.app`,
        dateStr: alarms[0].triggerDate,
        summary: `Reminder · ${placeName(event)}`,
        alarms,
      }));
    }
  }

  for (const watch of watches) {
    if (!watch.fired || !watch.firedAt) continue;
    if (new Date(watch.firedAt).getTime() < thirtyDaysAgoMs) continue;
    lines.push(...buildVevent({
      uid: `watchfire-${watch.id}@lifedeck.app`,
      dateStr: watch.firedAt.slice(0, 10),
      summary: `Watch fired: ${watch.name}`,
      description: watch.firedEvidence || "",
    }));
  }

  for (const item of pendingItems) {
    if (item.status !== "pending_approval") continue;
    const dateStr = (item.extracted_at || item.created_at || new Date().toISOString()).slice(0, 10);
    lines.push(...buildVevent({
      uid: `pending-${item.id}@lifedeck.app`,
      dateStr,
      summary: `Review needed: ${item.title || "New item"}`,
      description: `Open LifeDeck to approve or reject: ${CALENDAR_URL}`,
    }));
  }

  lines.push("END:VCALENDAR");

  return lines.map(foldLine).join("\r\n") + "\r\n";
}

module.exports = { computeActionTriggerDate, buildIcsFeed };
