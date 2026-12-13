import { findTrips } from "../connections";
import { whoOf } from "./personas";

// ─── RIPPLES ──────────────────────────────────────────────────────────────────
// One fact, every dashboard: a long time away touches the house, the
// rentals, money, meds and documents, not just the trip. A rule is a
// trigger (minDays away) plus items, each for a persona (or "me") with a
// lead time before leaving. Text takes {weeks} {months} {start} {end}.
// settings.ripples replaces DEFAULT_RIPPLES when set.
export const DEFAULT_RIPPLES = [
  { id: "away", label: "Long time away", minDays: 28, items: [
    { id: "cash",     persona: "investor",  lead: 90, text: "Cash for {months} months away, plus the bills at home", sub: "Refill the cash bucket if it's short" },
    { id: "rmd",      persona: "investor",  lead: 60, check: "rmd" },
    { id: "passport", persona: "me",        lead: 120, check: "passport" },
    { id: "meds",     persona: "me",        lead: 56, text: "Meds for {weeks} weeks plus 2 spare; appointments before you go", sub: "Refills, prescriptions abroad, check-ups" },
    { id: "renter",   persona: "landlord",  lead: 42, text: "Who the renter calls while you're away; rent and repairs", sub: "A local contact, how rent gets paid" },
    { id: "house",    persona: "homeowner", lead: 28, text: "House checks, heating and mail for {weeks} weeks", sub: "Who looks in and how often; hold or forward mail" },
    { id: "bills",    persona: "investor",  lead: 21, text: "Bills due {start} – {end} on autopay", sub: "Nothing left to pay by hand" },
  ] },
];

const day = d => new Date(d + "T12:00:00");
const addDays = (d, n) => { const x = day(d); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const nice = d => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}`;

// Computed items: null = nothing to say for this trip.
const CHECKS = {
  // Required minimum distributions start the year you turn 73 (born
  // 1951–59); the first is due Apr 1 the year after, the rest Dec 31.
  rmd(trip, ctx) {
    const dob = ctx.self?.dob; if (!dob) return null;
    const firstYear = +dob.slice(0, 4) + 73;
    const deadlines = [`${firstYear + 1}-04-01`];
    for (let y = firstYear + 1; y <= +trip.end.slice(0, 4) + 1; y++) deadlines.push(`${y}-12-31`);
    const hit = deadlines.find(d => d >= trip.start && d <= addDays(trip.end, 60));
    if (!hit) return null;
    const year = hit.endsWith("04-01") ? firstYear : +hit.slice(0, 4);
    return { text: `RMD for ${year} is due ${nice(hit)}${hit <= trip.end ? ", while you're away" : ", soon after you're back"}`, sub: "Take it before you leave" };
  },
  // Most countries want 6 months left on the passport past your return.
  passport(trip, ctx) {
    const need = addDays(trip.end, 182);
    // On the traveler, or a Passport document (expiry = checkOutDate).
    const pps = ctx.people.flatMap(t => [...(t.passports || []).filter(pp => pp.expiry),
      ...ctx.events.filter(e => e.type === "document" && e.docType === "Passport" && e.travelerId === t.id && e.checkOutDate).map(e => ({ expiry: e.checkOutDate }))]
      .sort((a, b) => b.expiry.localeCompare(a.expiry)).slice(0, 1).map(pp => ({ t, pp })));
    if (pps.length < ctx.people.length) return { text: "Passport: no expiry on file", sub: `Needs to run past ${nice(need)}` };
    const short = pps.filter(x => x.pp.expiry < need);
    if (!short.length) return { text: `Passports good past ${nice(need)}`, sub: "6 months past your return", ok: true };
    return { text: `Renew ${short.map(x => x.t.name.split(" ")[0]).join(" & ")}'s passport`, sub: `Expires ${short[0].pp.expiry ? nice(short[0].pp.expiry) : "?"}; needs to run past ${nice(need)}` };
  },
};

// Trips (drafts count: planning ahead is the point) long enough to set off
// a rule, each with its items and the date each is due.
export function findRipples(events, travelers = [], settings = {}, todayStr) {
  const rules = settings?.ripples || DEFAULT_RIPPLES;
  const self = travelers.find(t => t.id === settings?.selfTravelerId);
  return findTrips(events).filter(t => t.end >= todayStr).flatMap(trip => {
    const days = Math.round((day(trip.end) - day(trip.start)) / 864e5);
    const who = new Set(trip.events.flatMap(e => [...whoOf(e)]));
    const people = travelers.filter(t => who.has(t.id)).length ? travelers.filter(t => who.has(t.id)) : self ? [self] : [];
    const ctx = { self, people, events };
    const fill = s => s.replace("{weeks}", Math.ceil(days / 7)).replace("{months}", Math.max(1, Math.round(days / 30)))
      .replace("{start}", nice(trip.start)).replace("{end}", nice(trip.end));
    return rules.filter(r => days >= r.minDays).map(r => ({
      key: `${r.id}:${trip.start}`, rule: r, trip, start: trip.start, end: trip.end, days,
      drafts: trip.events.some(e => e.draft),
      items: r.items.map(it => {
        const c = it.check ? CHECKS[it.check]?.(trip, ctx) : { text: fill(it.text), sub: it.sub ? fill(it.sub) : "" };
        return c && { id: it.id, persona: it.persona, due: addDays(trip.start, -(it.lead || 0)), ...c };
      }).filter(Boolean),
    }));
  });
}
