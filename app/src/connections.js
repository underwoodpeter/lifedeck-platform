// Connections: the missing "how do I get from A to B" between two bookings
// (home -> C&J bus terminal, LHR -> THE PIG in Southampton, hotel -> cruise
// port), plus timing warnings on the same pair (8h before check-in, same-day
// cruise embarkation, tight changes).
//
// Computed on every render, never stored -- only the user's answer is saved,
// on the event the gap leads into: event.connections[gapKey] =
// {mode, note, handled, suggestion, suggestedAt}. Nothing is created unless
// the user taps something.

// Inside a trip, a gap longer than this means "went home / plans unknown",
// not "needs a transfer". 4 days, not 2: a 3-day gap in a rail trip
// (Regensburg Sep 14 -> Pension Gisela Sep 17) is a missing booking, not a
// trip home.
const MAX_GAP_HOURS = 96;
const TRANSPORT = ["flight", "train", "bus", "ferry"];

// "flight" is for a leg that's really a missing booking (cruise ends in
// Miami -> home): its task is the reminder to book it, and once the flight
// is on file this gap turns into the short port -> airport transfer.
export const TRANSFER_MODES = [
  { id: "flight",  icon: "✈️", label: "Fly", task: "Book flight" },
  { id: "walk",    icon: "🚶", label: "Walk" },
  { id: "taxi",    icon: "🚕", label: "Taxi/Uber", task: "Book taxi/Uber" },
  { id: "friend",  icon: "🙋", label: "Friend" },
  { id: "drive",   icon: "🚗", label: "Drive/park" },
  { id: "train",   icon: "🚆", label: "Train", task: "Buy train tickets" },
  { id: "coach",   icon: "🚌", label: "Bus/coach", task: "Buy bus/coach tickets" },
  { id: "carhire", icon: "🔑", label: "Car hire", task: "Book car hire" },
  { id: "shuttle", icon: "🚐", label: "Shuttle", task: "Book shuttle" },
];
export const modeById = id => TRANSFER_MODES.find(m => m.id === id);

// "Home" = the address on the driver's license of the traveler picked as
// "This is me" in Settings (settings.selfTravelerId), so it follows a move.
//   full: "100 MAIN ST, ANYTOWN, NH 03000" -- Maps directions, on-device
//   area: "ANYTOWN, NH 03000" -- what /ai/transfer-help gets; enough to pick
//         the airport (BOS/MHT/PSM), and the street never goes to the search API.
export function homeFrom(events, selfTravelerId) {
  if (!selfTravelerId) return null;
  const license = events.find(e => e.type === "document" && e.docType === "Driver's License" &&
    e.travelerId === selfTravelerId && e.venueAddress);
  if (!license) return null;
  const parts = license.venueAddress.split(",").map(p => p.trim()).filter(Boolean);
  return { full: license.venueAddress, area: parts.length > 1 ? parts.slice(1).join(", ") : null };
}

// Apple Maps directions for a gap, in the chosen mode (same Maps app the
// event cards' 📍 button opens). "Home" resolves to the license address.
const DIRFLG = { walk: "w", train: "r", coach: "r", shuttle: "d" };
export function directionsUrl(gap, home, modeId) {
  const q = (place, address) => place === "Home" ? home?.full : [place, address].filter(Boolean).join(", ");
  const from = q(gap.fromPlace, gap.fromAddress), to = q(gap.toPlace, gap.toAddress);
  if (!from || !to || modeId === "flight") return null;
  return `https://maps.apple.com/?saddr=${encodeURIComponent(from)}&daddr=${encodeURIComponent(to)}&dirflg=${DIRFLG[modeId] || "d"}`;
}

// "18:38", "6:38 PM", "2026-10-14T18:38:00" -> minutes after midnight, or null.
function minutesOf(t) {
  if (!t) return null;
  const s = String(t);
  const iso = s.match(/T(\d{2}):(\d{2})/);
  if (iso) return +iso[1] * 60 + +iso[2];
  const m = s.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return null;
  let h = +m[1];
  const ap = (m[3] || "").toUpperCase();
  if (ap === "PM" && h !== 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  return h * 60 + +m[2];
}

// Local wall-clock instant (ms). Every comparison here is between two points
// at the same place, so mixing time zones across a flight doesn't matter.
function at(date, time, fallback) {
  if (!date) return null;
  const mins = minutesOf(time) ?? minutesOf(fallback);
  const d = new Date(`${date}T00:00:00Z`).getTime();
  return { ms: d + (mins ?? 12 * 60) * 60000, timeKnown: minutesOf(time) != null };
}

const hotelName = e => e.hotelName || e.venueName || "";

// Each travel event becomes 1-2 points. role: where it leaves you --
//   "start": you must BE here (departure, check-in, embarkation, car pickup)
//   "end":   you are now here (arrival, debarkation, car return, checkout)
// plus "stay": the hotel span, so a train mid-stay starts from the hotel.
function pointsFor(e) {
  const pts = [];
  if (!e.date) return pts;
  if (TRANSPORT.includes(e.type)) {
    const dep = at(e.date, e.departureTime || e.boardingTime);
    let arrDate = e.arrivalDate || e.returnDate || e.date;
    const dm = minutesOf(e.departureTime), am = minutesOf(e.arrivalTime);
    // Overnight with no arrival date on file (red-eye BOS->LHR).
    if (!e.arrivalDate && !e.returnDate && dm != null && am != null && am < dm) {
      const d = new Date(`${e.date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1);
      arrDate = d.toISOString().slice(0, 10);
    }
    const arr = at(arrDate, e.arrivalTime);
    const from = e.fromCity || (e.type === "bus" ? e.venueName : "") || "";
    if (dep && from) pts.push({ e, role: "start", kind: "depart", place: from, ...dep });
    // Same-day round trip: you end up back where you started, after the
    // return leg -- not at the destination.
    const back = e.roundTrip && e.returnDepartureTime ? at(e.date, e.returnArrivalTime || e.returnDepartureTime) : null;
    if (back && from) pts.push({ e, role: "end", kind: "arrive", place: from, ...back });
    else if (arr && e.toCity) pts.push({ e, role: "end", kind: "arrive", place: e.toCity, ...arr });
  } else if (e.type === "hotel" || e.type === "short_term_rental") {
    const name = hotelName(e);
    // Early check-in / bag drop is when you first get there.
    const ci = at(e.date, e.bagDropTime || e.checkInTime, "15:00");
    const co = at(e.checkOutDate || e.returnDate, e.checkOutTime, "11:00");
    if (ci && name) pts.push({ e, role: "start", kind: "checkin", place: name, address: e.venueAddress, ...ci });
    if (co && name) pts.push({ e, role: "end", kind: "checkout", place: name, address: e.venueAddress, ...co });
  } else if (e.type === "cruise") {
    // venueName on a cruise is the ship, not where you board it.
    const port = e.fromCity || e.venueAddress || e.venueName || "";
    const emb = at(e.date, e.boardingTime || e.departureTime, "12:00");
    if (emb && port) pts.push({ e, role: "start", kind: "embark", place: port, address: e.venueAddress, ...emb });
    const debPort = e.debarkationTerminal || e.returnCity || e.fromCity || "";
    const deb = at(e.returnDate, e.debarkTime, "08:00");
    if (deb && debPort) pts.push({ e, role: "end", kind: "debark", place: debPort, address: e.debarkationAddress, ...deb });
  } else if (e.type === "car_rental") {
    const pu = at(e.date, e.pickupTime || e.departureTime);
    const ret = at(e.returnDate, e.dropOffTime || e.arrivalTime);
    const puPlace = e.venueName || e.city || e.fromCity || "";
    if (pu && puPlace) pts.push({ e, role: "start", kind: "pickup", place: puPlace, address: e.venueAddress, ...pu });
    if (ret) pts.push({ e, role: "end", kind: "return", place: e.debarkationAddress || puPlace, ...ret });
  }
  return pts;
}

// A booked ride (Uber/Lyft/taxi) comes to you -- unlike a rental car there's
// no getting to its pickup. Filed as car_rental; a same-day drop-off at a
// different address is the giveaway when the agency isn't a known name.
export const isRide = e => e?.type === "car_rental" &&
  (/\b(uber|lyft|taxi|cab|bolt|grab|via|curb|limo|car service)\b/i.test(e.agency || "") ||
   (!!e.debarkationAddress && (!e.returnDate || e.returnDate === e.date)));

// "Book taxi/Uber" tasks a booked ride already takes care of: the ride
// drops off where (and before) the trip leg the task was for starts.
// Returns [{event, actionId}].
export function ridesCoveringTasks(events) {
  const rides = events.filter(isRide).map(r => pointsFor(r).find(p => p.kind === "return")).filter(Boolean);
  if (!rides.length) return [];
  const out = [];
  for (const e of events) {
    for (const a of e.actions || []) {
      if (a.done || !String(a.id).startsWith("conn_") || !/^Book taxi\/Uber/.test(a.text || "")) continue;
      const to = String(a.id).slice(5).split(">")[1] || "";
      const [, kind] = to.split(":");
      const target = pointsFor(e).find(p => p.kind === kind && p.role === "start");
      if (!target) continue;
      if (rides.some(r => (r.ms <= target.ms && target.ms - r.ms <= 6 * H && samePlace(r.place, target.place)) || rideToDeparture(r, target)))
        out.push({ event: e, actionId: a.id });
    }
  }
  return out;
}

// "London (LHR)" vs "LHR", "Boston (BOS)" vs "Boston Logan (BOS)".
// Bus lines give an airport stop their own code: C&J's "Boston (LOG)" is the
// Logan terminal curb, so a flight into BOS and a bus from LOG need no transfer.
const STOP_AT_AIRPORT = { LOG: "BOS" };
function airportCode(s) {
  const m = String(s).match(/\(([A-Z]{3})\)|^([A-Z]{3})$/);
  const c = m ? (m[1] || m[2]) : null;
  return STOP_AT_AIRPORT[c] || c;
}
// NFD + strip marks: "Děčín hl.n." and "Decin hl.n." are the same station.
const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function samePlace(a, b) {
  const ca = airportCode(a), cb = airportCode(b);
  if (ca && cb) return ca === cb;
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

const H = 3600000;
const fmtH = ms => {
  const h = ms / H;
  return h >= 1 ? `${Math.round(h * 2) / 2}h` : `${Math.round(ms / 60000)}m`;
};
const hhmm = ms => new Date(ms).toISOString().slice(11, 16);
const dayOf = ms => new Date(ms).toISOString().slice(0, 10);

// Timing checks on a (from, to) pair. from may be null (coming from home).
function warningsFor(from, to) {
  const out = [];
  if (!from) return out;
  const wait = to.ms - from.ms;
  if (from.kind === "arrive" && to.kind === "checkin" && wait >= 4 * H && wait < 24 * H) {
    out.push(`⏳ ${fmtH(wait)} before check-in${to.timeKnown ? ` (${hhmm(to.ms)})` : ""} — ask about early check-in or a bag drop`);
  }
  if (from.kind === "checkout" && to.kind === "depart" && wait >= 5 * H) {
    out.push(`🧳 ${fmtH(wait)} between checkout and departure — luggage storage?`);
  }
  if (from.kind === "arrive" && to.kind === "embark" && dayOf(from.ms) === dayOf(to.ms)) {
    out.push("⚠️ Arriving the same day the ship sails — one delay and you miss it");
  }
  if (from.kind === "arrive" && to.kind === "depart" && wait > 0) {
    // Minutes: same-airport flight connection / same-station change /
    // getting across town (longer after a flight: bags, customs).
    const tight = samePlace(from.place, to.place)
      ? (from.e.type === "flight" && to.e.type === "flight" ? 60 : 15)
      : (from.e.type === "flight" ? 90 : 60);
    if (wait < tight * 60000) out.push(`⚠️ Only ${fmtH(wait)} to make the ${to.e.type}`);
  }
  // A check-in time is when the room opens, not an appointment -- arriving
  // after it is normal.
  if (wait < 0 && from.timeKnown && to.timeKnown && to.kind !== "checkin") {
    out.push(`⚠️ Times overlap — ${to.e.type} starts before you get here`);
  }
  return out;
}

const pointKey = p => `${p.e.id}:${p.kind}`;
export const gapKey = (from, to) => `${from ? pointKey(from) : "home"}>${to ? pointKey(to) : "home"}`;

// All gaps whose start is on/after `sinceDate` (YYYY-MM-DD). Each:
//   {key, date, fromPlace, toPlace, fromEvent, toEvent, ownerEvent,
//    warnings, needsTransfer, answer}
// ownerEvent is where the answer is saved (the event the gap leads into, or
// the arrival event for a final leg home).
// A booked ride that drops you in the town your bus/train/flight leaves
// from, shortly before it does, took you to the station: an Uber to
// "100 Station Rd, Springfield, MA" at 08:05, then a bus from "Springfield,
// MA (SFY)" at 08:30. The drop-off is a street address and the leg a town
// and stop code, so samePlace can't see they're one place.
const cityOf = s => norm(String(s || "").replace(/\([A-Z]{3}\)/g, ""));
function rideToDeparture(from, to) {
  if (!from || !to || from.kind !== "return" || !isRide(from.e) || to.kind !== "depart") return false;
  if (to.ms < from.ms || to.ms - from.ms > 2 * H) return false;
  const city = cityOf(to.place);
  return !!city && norm(from.place).includes(city);
}

export function findGaps(events, sinceDate, untilDate = "9999-12-31") {
  // Two copies of one booking (same kind, place and minute) count once.
  const seen = new Set();
  // Same minute, two bookings: you're dropped off (car returned at 16:00)
  // before you check in (16:00). One booking's own points keep their order
  // (an untimed flight departs and lands at the same default noon).
  const endFirst = (a, b) => a.e === b.e ? 0 : (a.role === "end" ? 0 : 1) - (b.role === "end" ? 0 : 1);
  const pts = events.flatMap(pointsFor).sort((a, b) => a.ms - b.ms || endFirst(a, b)).filter(p => {
    const k = `${p.kind}|${norm(p.place)}|${p.ms}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
  const cars = events.filter(e => e.type === "car_rental").map(pointsFor)
    .map(p => ({ from: p[0]?.ms, to: p[p.length - 1]?.ms })).filter(c => c.from && c.to);
  // You still have the car after b -- returning it at b means getting on
  // from the return desk (Hertz Miami -> the hotel) is a gap.
  const carCovers = (a, b) => cars.some(c => c.from <= a && c.to > b);
  const stayAt = (ms, except) => events.find(e => e !== except && (e.type === "hotel" || e.type === "short_term_rental") && e.date &&
    (() => { const p = pointsFor(e); return p.length === 2 && p[0].ms <= ms && p[1].ms >= ms; })());

  const gaps = [];
  const add = (from, to, fromPlace, toPlace) => {
    const ownerEvent = to ? to.e : from.e;
    const key = gapKey(from, to);
    // Shown when you actually make the move: right after an arrival, or
    // just before leaving wherever you're staying.
    const anchor = from && ["arrive", "debark", "return"].includes(from.kind) ? from : (to || from);
    const date = dayOf(anchor.ms);
    if (date < sinceDate || date > untilDate) return;
    const needsTransfer = !samePlace(fromPlace, toPlace);
    const warnings = to ? warningsFor(from, to) : [];
    if (!needsTransfer && !warnings.length) return;
    gaps.push({
      // Just after the arrival it follows, or just before the departure it
      // leads into, so it sits between them on the timeline.
      key, date, sortTime: anchor === from ? `${hhmm(anchor.ms)}~` : hhmm(anchor.ms - 60000),
      fromPlace, toPlace, fromEvent: from?.e || null, toEvent: to?.e || null,
      fromAddress: from?.address || null, toAddress: to?.address || null,
      ownerEvent, warnings, needsTransfer,
      answer: ownerEvent.connections?.[key] || null,
    });
  };

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.role === "start") {
      // Where are you just before this? The latest end/check-in before it.
      let prev = null;
      for (let j = i - 1; j >= 0; j--) {
        const q = pts[j];
        if (q.e === p.e) continue;
        if (q.role === "end" || q.kind === "checkin") { prev = q; break; }
        if (q.role === "start") {
          // Still on that train/flight when this starts (overnight train
          // arriving after the hotel's check-in time) -> you come from
          // where it arrives. Otherwise overlapping bookings: don't guess.
          const arr = q.kind === "depart" && pts.find(r => r.e === q.e && r.kind === "arrive");
          if (arr && arr.ms > p.ms) prev = arr;
          break;
        }
      }
      // Leaving the hotel you're checked into mid-stay -> from the hotel.
      // Only when that's the latest thing we know -- an arrival after the
      // check-in (e.g. overlapping hotel bookings) is more current.
      const stay = stayAt(p.ms, p.e);
      if (stay) {
        const sp = pointsFor(stay)[0];
        if (!prev || (prev.ms <= sp.ms && prev.kind !== "arrive")) prev = sp;
        else if (prev.ms <= sp.ms) prev = sp;
      }
      if (prev && p.ms - prev.ms > MAX_GAP_HOURS * H && !stay) prev = null;
      if (prev && carCovers(prev.ms, p.ms)) continue;
      if (p.kind === "pickup" && prev && samePlace(prev.place, p.place)) continue;
      if (p.kind === "pickup" && isRide(p.e)) continue;
      if (rideToDeparture(prev, p)) continue;
      add(prev, p, prev ? prev.place : "Home", p.place);
    } else if (p.kind === "arrive" || p.kind === "debark" || p.kind === "return") {
      // Back from a same-day round trip that left after you got to the
      // hotel (bag drop -> day trip) -> back to the hotel; nothing else
      // leads there, since its check-in already happened.
      const staying = p.kind === "arrive" && p.e.roundTrip && stayAt(p.ms, p.e);
      if (staying) {
        const hp = pointsFor(staying)[0];
        const dep = pts.find(r => r.e === p.e && r.role === "start");
        if (dep && hp.ms <= dep.ms && !samePlace(p.place, hp.place) && !samePlace(p.place, hp.address)) {
          add(p, { ...hp, kind: "back", ms: p.ms + 60000 }, p.place, hp.place);
        }
        continue;
      }
      // Final leg home: nothing else starts within 48h and you're not staying anywhere.
      const next = pts.slice(i + 1).find(q => q.e !== p.e && (q.role === "start"));
      if (next && next.ms - p.ms <= MAX_GAP_HOURS * H) continue;
      if (stayAt(p.ms + H, p.e)) continue;
      if (p.kind === "return") continue; // dropped the car where you live -- nothing to plan
      add(p, null, p.place, "Home");
    }
  }
  return gaps;
}

// The task an answer creates on its ownerEvent (event.actions), so it shows
// on the timeline the day before like any other reminder.
export function transferTask(gap, modeId) {
  const mode = modeById(modeId);
  if (!mode?.task) return null;
  return {
    id: `conn_${gap.key}`,
    text: `${mode.task}: ${gap.fromPlace} → ${gap.toPlace}`,
    daysBefore: -1,
    anchorTo: "event",
    done: false,
  };
}

// Trips: bookings chained together with no break longer than MAX_GAP_HOURS
// (the same 4-day rule gaps use) -- the unit for once-per-trip checks like
// medical/evacuation cover. Each: {start, end, events, first}.
const TRIP_TYPES = [...TRANSPORT, "cruise", "hotel", "short_term_rental", "car_rental"];
export function findTrips(events) {
  const spans = events.filter(e => TRIP_TYPES.includes(e.type) && e.date)
    .map(e => ({ e, start: e.date, end: [e.checkOutDate, e.returnDate, e.arrivalDate, e.date].filter(Boolean).sort().pop() }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const trips = [];
  for (const s of spans) {
    const last = trips[trips.length - 1];
    const gapH = last ? (new Date(s.start) - new Date(last.end)) / H : Infinity;
    if (last && gapH <= MAX_GAP_HOURS) {
      last.events.push(s.e);
      if (s.end > last.end) last.end = s.end;
    } else {
      trips.push({ start: s.start, end: s.end, events: [s.e], first: s.e });
    }
  }
  return trips;
}
