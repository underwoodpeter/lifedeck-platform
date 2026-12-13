// ─── VIEWS: OVERVIEW · PEOPLE · PERSONAS ──────────────────────────────────────
// Overview is the layer across everything. People are who you are (each
// traveler: their timeline, documents; Me also health and the watch list).
// Personas are roles -- each is plain metadata (name, color, tabs, how much
// its items weigh in the Brief), so settings.personas can rename, recolor,
// re-tab or hide one, and a new persona needs no new code beyond a matcher.

export const OVERVIEW = { id: "overview", label: "Overview", color: "#0f2744", tint: "#eaeff5", tabs: ["brief", "dashboard", "inbox", "notes", "watches"] };

// weight: how high its items rank in the Brief's "Needs you" (higher first).
export const PERSONAS = [
  { id: "homeowner", label: "Homeowner", color: "#2e6b34", tint: "#ebf4ec", weight: 1, tabs: ["dashboard", "heat", "inventory", "utilities"] },
  { id: "traveler",  label: "Traveler",  color: "#1a5fb4", tint: "#e8f0fa", weight: 2, tabs: ["dashboard", "cruisecalendar", "loyalty", "metrics", "history"] },
  { id: "landlord",  label: "Landlord",  color: "#9a4a22", tint: "#f8eee8", weight: 3, tabs: ["dashboard", "inventory", "utilities"] },
  { id: "investor",  label: "Investor",  color: "#76590a", tint: "#f7f1e1", weight: 2, tabs: ["dashboard", "utilities", "metrics"] },
  { id: "planner",   label: "Planner",   color: "#6a3cad", tint: "#f1ecf9", weight: 0, tabs: ["dashboard", "cruisecalendar", "wishlist"] },
  { id: "developer", label: "Developer", color: "#3d4f66", tint: "#edf0f4", weight: 1, tabs: ["aws", "dashboard", "utilities"] },
];

// People colors, in traveler order.
const PERSON_COLORS = [["#0b6363", "#e6f3f2"], ["#8b3a7a", "#f6ebf3"], ["#7a4b12", "#f6efe6"], ["#2d5a8a", "#e9f0f7"]];

export const TAB_LABELS = {
  brief: "Brief", dashboard: "Timeline", inbox: "📥 Inbox", notes: "📝 Notes", watches: "👁 Watches",
  cruisecalendar: "🚢 Cruise Calendar", loyalty: "🎫 Loyalty", metrics: "📊 Metrics", history: "🕘 History",
  wishlist: "📍 Wishlist", inventory: "📦 Inventory", heat: "🏠 Home", utilities: "💵 Cash Flow", aws: "🖥 Systems",
  labs: "🧪 Labs", medhistory: "🏥 Medical", watchlist: "🎬 Watch List", documents: "🪪 Documents",
  items: "🧰 Items",
};

// The views, with settings.personas overrides ({id, label, color, tint,
// tabs, weight, hidden}) laid over the defaults.
export function buildViews(travelers = [], settings = {}) {
  const over = Object.fromEntries((settings?.personas || []).map(p => [p.id, p]));
  const selfId = settings?.selfTravelerId;
  const people = [...travelers].sort((a, b) => (b.id === selfId) - (a.id === selfId)).map((t, i) => {
    const [color, tint] = PERSON_COLORS[i % PERSON_COLORS.length];
    const self = t.id === selfId;
    return { id: "p:" + t.id, kind: "person", travelerId: t.id, self, label: self ? "Me" : t.name.split(" ")[0], color, tint,
      tabs: self ? ["dashboard", "documents", "labs", "medhistory", "watchlist"] : ["dashboard", "documents"] };
  });
  const personas = PERSONAS.map(p => ({ ...p, kind: "persona", ...over[p.id] })).filter(p => !p.hidden);
  return { overview: { ...OVERVIEW, kind: "overview" }, people, personas, all: [{ ...OVERVIEW, kind: "overview" }, ...people, ...personas] };
}

// ─── WHICH VIEW AN EVENT BELONGS TO ───────────────────────────────────────────
const TRAVEL = new Set(["flight", "hotel", "short_term_rental", "car_rental", "train", "ferry", "cruise", "bus", "port_call"]);
const textOf = e => [e.venueName, e.title, e.notes, e.withWhom, e.provider, e.body].filter(Boolean).join(" ");
const RULES = {
  investor:  /\b(rmd|ira|roth|401k|brokerage|fidelity|vanguard|schwab|dividend|social security|annuity|irs|tax return|timeshare|claims? portal)\b/i,
  landlord:  /\b(renter|tenant|lease|landlord|rental property|rent (is |was )?(due|late|paid))\b/i,
  homeowner: /furnace|boiler|plumb|roof|hvac|septic|chimney|gutter|heating|oil delivery|propane|well pump|generator|security system|alarm system|lawn|snow removal|appliance/i,
  developer: /\b(aws|github|deploy|domain renewal|ec2|lambda|cloudfront)\b/i,
};
const HEALTH = /health|medical|\blab\b|eye|dental|doctor|vision|clinic|dermat|cardio|physical therapy|pharmacy|\brx\b/i;
export const whoOf = e => new Set([e.travelerId, ...(e.travelerIds || []), ...(e.travelerPassports || []).map(x => x.travelerId)].filter(Boolean));

// Persona ids an event belongs to. An explicit e.persona wins.
export function personasOf(e) {
  if (e.persona) return [e.persona];
  if (e.draft) return ["planner"];
  const out = [];
  if (TRAVEL.has(e.type) || (e.type === "policy" && /travel/i.test(e.policyCategory || ""))) out.push("traveler");
  if (["task", "call", "note", "document", "policy", "utility_account"].includes(e.type)) {
    const t = textOf(e);
    for (const [id, re] of Object.entries(RULES)) if (re.test(t)) out.push(id);
  }
  return out;
}

// Does this event belong in a view's Timeline?
export function inView(view, e) {
  if (!view || view.kind === "overview") return true;
  if (view.kind === "person") {
    const who = whoOf(e);
    if (who.has(view.travelerId)) return true;
    // Unassigned things that are about you: shows, health visits.
    return view.self && !who.size && (e.type === "movie" || (e.type === "call" && HEALTH.test(textOf(e))));
  }
  return personasOf(e).includes(view.id);
}

// The view whose color tags an event in the Brief: its first persona, else
// the person it's for, else Overview.
export function tagOf(e, views) {
  const p = personasOf(e)[0];
  const persona = p && views.personas.find(v => v.id === p);
  if (persona) return persona;
  const who = whoOf(e);
  return views.people.find(v => who.has(v.travelerId)) || (e.type === "movie" || (e.type === "call" && HEALTH.test(textOf(e))) ? views.people.find(v => v.self) : null) || views.overview;
}
