import { inView, tagOf } from "./personas";
import { findRipples } from "./ripples";
import { heatSystem, hm, usd, zoneLine } from "./heatsystem";

// ─── ASK LIFEDECK: WHAT THE AI SEES ───────────────────────────────────────────
// One AI, scoped to the view it's asked from: the view's records as one
// compact line each (no confirmation numbers, account numbers or
// passwords), the ripples of the next long times away, and who's who. The
// nearest records go first when the view holds more than fits.
const BUDGET = 40000, UNDATED_BUDGET = 8000;
const cut = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const days = (a, b) => Math.round((new Date(a + "T12:00:00") - new Date(b + "T12:00:00")) / 864e5);

function titleOf(e) {
  if (e.type === "flight") return [e.airline, e.flightNumber, e.fromCity && e.toCity ? `${e.fromCity} → ${e.toCity}` : ""].filter(Boolean).join(" ") || "Flight";
  if (e.type === "cruise") return [e.ship || e.cruiseLine || "Cruise", e.fromCity && `from ${e.fromCity}`].filter(Boolean).join(" ");
  if (["train", "bus", "ferry"].includes(e.type)) return [e.operator, e.fromCity && e.toCity ? `${e.fromCity} → ${e.toCity}` : ""].filter(Boolean).join(" ") || e.type;
  if (e.type === "movie") return e.movieTitle || e.title || "Show";
  if (e.type === "port_call") return e.port || e.venueName || "Port day";
  return e.venueName || e.title || e.provider || e.agency || e.type;
}

function details(e, today) {
  const end = e.returnDate || e.checkOutDate || e.coverageEnd;
  const open = (e.actions || []).filter(a => !a.done).map(a => a.text).slice(0, 3);
  const bills = e.type === "utility_account" ? [...(e.billHistory || [])].filter(b => b.statementDate && b.totalAmount != null)
    .sort((a, b) => b.statementDate.localeCompare(a.statementDate)) : [];
  const year = bills.filter(b => days(today, b.statementDate) <= 365);
  return [
    end && end !== e.date && `until ${end}`,
    e.draft && `draft${e.draftPlan ? ` (${e.draftPlan})` : ""}`,
    e.type === "task" && (e.done ? "done" : "open"),
    e.docType, e.policyCategory, e.utilityType,
    e.withWhom && `with ${e.withWhom}`,
    e.cost && `cost ${e.cost}`,
    bills[0] && `last bill ${bills[0].totalAmount} on ${bills[0].statementDate}`,
    year.length > 1 && `${year.length} bills in the last year, total ${Math.round(year.reduce((s, b) => s + Number(b.totalAmount || 0), 0))}`,
    year.length > 1 && `bills: ${year.slice(0, 12).map(b => `${b.statementDate} ${b.totalAmount}${b.usageAmount != null ? ` for ${b.usageAmount} ${b.usageUnit || ""}`.trimEnd() : ""}`).join(", ")}`,
    open.length && `to do: ${open.join("; ")}`,
    e.notes && cut(e.notes, 160),
  ].filter(Boolean).join(" · ");
}

export function buildAskContext(view, data, views, settings, today) {
  const events = (data?.events || []).filter(e => inView(view, e) && !["loyalty_account", "port_call"].includes(e.type));
  const line = e => [e.date || "undated", tagOf(e, views).label, (e.type || "").replace(/_/g, " "), cut(titleOf(e), 80), details(e, today)].filter(Boolean).join(" · ");

  // Dated: the past 18 months and everything ahead, nearest first until the
  // budget's spent, then back in date order.
  const dated = events.filter(e => e.date && days(today, e.date) <= 548)
    .map(e => ({ e, d: Math.abs(days(e.date, today)) * (e.date < today ? 2 : 1) })).sort((a, b) => a.d - b.d);
  let used = 0;
  const kept = [];
  for (const { e } of dated) { const l = line(e); if (used + l.length > BUDGET) break; used += l.length + 1; kept.push({ date: e.date, l }); }
  kept.sort((a, b) => a.date.localeCompare(b.date));
  let undatedUsed = 0;
  const undated = events.filter(e => !e.date).map(line).filter(l => (undatedUsed += l.length + 1) <= UNDATED_BUDGET);

  const people = (data?.travelers || []).map(t => `${t.name}${t.id === settings?.selfTravelerId ? " (me)" : ""}${t.dob ? `, born ${t.dob.slice(0, 4)}` : ""}`);
  const ripples = findRipples(data?.events || [], data?.travelers || [], settings, today).slice(0, 2)
    .map(r => `Away ${r.start} – ${r.end} (${r.days} days): ` + r.items.map(it => `${it.text} [by ${it.due}]`).join("; "));
  return [
    `People: ${people.join("; ") || "—"}`,
    ripples.length ? `Long times away and what they touch:\n${ripples.join("\n")}` : "",
    kept.length ? `Dated records (${kept.length}${kept.length < dated.length ? ` of ${dated.length}, nearest first` : ""}):\n${kept.map(k => k.l).join("\n")}` : "No dated records.",
    undated.length ? `Undated records:\n${undated.join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}

// The heating system from /home/heat (owner only), as lib/heatsystem sees
// it: the boiler's running time, which thermostat called in each zone, the
// mini-splits' kWh, each zone now vs its setpoint, rooms and the weather.
export function heatContext(heat, hours = 48, oil = null) {
  if (!heat?.zones?.length) return "";
  const sys = heatSystem(heat, hours);
  const zone = z => [
    `${z.kind === "electric" ? "electric mini-split (heat pump)" : z.hasBoard ? `oil boiler zone ${z.boiler ?? ""}`.trim() : `oil boiler zone ${z.boiler ?? ""} (no LifeDeck board; its own thermostat)`.trim()}: ${z.label}`,
    z.nowF != null && `now ${z.nowF}°F${z.setF != null ? `, board set ${z.setF}°F` : ""}${z.action ? `, ${z.action}` : ""}`,
    z.avgF != null && `avg ${z.avgF}°F`,
    zoneLine(z),
    oil && z.kind === "oil" && z.boardMin + z.otherMin > 0 && `≈${usd((z.boardMin + z.otherMin) * oil.perMin)} of oil`,
    z.pipePeakF != null && `baseboard pipe peaked ${z.pipePeakF}°F`,
    z.backupRuns && "the board never called but the pipe kept warming: the mechanical backup thermostat is set above the board and is running this zone",
  ].filter(Boolean).join(" · ");
  const o = sys.outdoor;
  return [
    `Heating system, last ${hours} h (one boiler, oil, not metered: its running time is every zone's calls joined up, from each zone's board relay and baseboard pipe probe; a pipe warm-up the board didn't cause is the zone's other thermostat):`,
    `Boiler ran ${sys.boiler.runs} times, ${hm(sys.boiler.minutes)} in all${oil ? ` (≈${usd(sys.boiler.minutes * oil.perMin)} of oil)` : ""}${sys.kwh > 0 ? `; mini-splits used ${sys.kwh} kWh` : ""}`,
    oil && `Oil: ${usd(oil.price)}/gal at the last delivery (${oil.lastFill.date}, ${oil.lastFill.gallons} gal, fill-to-full auto delivery); burner ${oil.gph} gal/h ${oil.measured ? `measured from deliveries ${oil.from.a} → ${oil.from.b}` : "assumed (typical burner) until two deliveries bracket the readings"}${oil.since ? `; since the last fill the boiler ran ${hm(oil.since.minutes)} ≈ ${oil.since.gallons} gal ≈ ${usd(oil.since.cost)}${oil.since.estimated ? " (days before a zone's probe went in are estimated)" : ""}` : ""}`,
    ...sys.zones.map(zone),
    sys.rooms.length && `Other rooms: ${sys.rooms.map(r => `${r.label} ${r.f}°F`).join(", ")}`,
    o?.tempF != null && `Outside now ${o.tempF}°F${o.lowF != null ? `, today ${o.lowF}–${o.highF}°F` : ""}`,
  ].filter(Boolean).join("\n");
}

// Starter questions per view.
export const ASK_STARTERS = {
  overview: ["What needs my attention this week?", "What do I need to take care of before the next long trip?"],
  traveler: ["What's missing from my next trip?", "Which bookings still need transfers?"],
  planner: ["Which draft plans overlap or leave gaps?", "What would it take to book the next draft?"],
  homeowner: ["How are the heat zones running?", "What house jobs are coming up?", "What did the utilities cost this year?"],
  landlord: ["What's open with the rental?", "What does the renter need before I'm away?"],
  investor: ["When is the next RMD due?", "Which bills fall due while I'm away?"],
  developer: ["What renewals are coming up?"],
  person: ["What's coming up for me?", "Which documents expire in the next year?"],
};
