import { CASH_GROUPS } from "./cashflow";
import { deriveTenants, isRentIncome } from "../tenants";

// ─── NOTES ────────────────────────────────────────────────────────────────────
// Notes are events with type "note" (own tab, never on the Timeline):
//   {id, type:"note", kind, title, body, fields:{...}, tags:[], recordIds:[],
//    images:[], createdAt, updatedAt}
// They link to each other with [[Title]] in the body -- links are resolved by
// title, so a link to a note that doesn't exist yet is fine (opening it
// starts that note) -- and to other LifeDeck records by id (recordIds).
// Backlinks are worked out here, never stored.

// The systems a place's Things group into on the map. Claude picks one on
// import; an older thing without one is placed by its title.
export const THING_SYSTEMS = [
  { name: "Water", icon: "💧", re: /\b(well|pump|pressure tank|softener|water heater|septic|sump|filter(ation)? system|plumbing)\b/i },
  { name: "Heating & cooling", icon: "🌡", re: /\b(furnace|boiler|mini-?split|heat pump|a\/?c|air condition|hvac|thermostat|wood ?stove|fireplace|dehumidifier|humidifier)\b/i },
  { name: "Electrical", icon: "🔋", re: /\b(panel|breaker|generator|solar|inverter|battery|ev charger|outlet|wiring)\b/i },
  { name: "Appliances", icon: "🧺", re: /\b(fridge|refrigerator|freezer|washer|dryer|dishwasher|range|oven|stove|microwave|cooktop|disposal)\b/i },
  { name: "Structure & outside", icon: "🏚", re: /\b(roof|gutter|siding|window|door|deck|foundation|chimney|driveway|fence|shed|garage door)\b/i },
  { name: "Garage & yard", icon: "🌿", re: /\b(mower|snow ?blower|trimmer|chainsaw|tractor|blower|grill|kayak|canoe|bike|ladder)\b/i },
  { name: "Vehicles", icon: "🚙", re: /\b(truck|pickup|van|minivan|car|suv|boat|camper|trailer|atv|motorcycle)\b/i },
  { name: "Network & smart home", icon: "📶", re: /\b(router|mesh|access point|wi-?fi|modem|nvr|camera|cam|hub|printer|apple ?tv|tv|smart plug|plug)\b/i },
  { name: "Other", icon: "📦", re: /$^/ },
];
// A Thing that's part of its building (roof, furnace, mesh node) vs one
// kept there (truck, mower) -- set on the Thing, else by its system.
const PART_SYSTEMS = new Set(["Water", "Heating & cooling", "Electrical", "Structure & outside"]);
export const isPartOf = n => n?.fields?.is ? n.fields.is.startsWith("Part") : n?.kind === "access" || PART_SYSTEMS.has(systemOf(n).name);
export const systemOf = n => THING_SYSTEMS.find(s => s.name === n?.fields?.system)
  || THING_SYSTEMS.find(s => s.re.test(`${n?.title || ""} ${n?.fields?.model || ""}`)) || THING_SYSTEMS[THING_SYSTEMS.length - 1];

// kind -> label, icon and the extra fields its editor shows. A note with no
// kind ("") is a plain note; kinds only add fields.
// Field types: text (default), date, url, money, long (textarea), mono
// (monospace, copyable), select (options).
export const NOTE_KINDS = {
  "":       { label: "Note",           icon: "📝", fields: [] },
  thing:    { label: "Thing",          icon: "📦", fields: [
    { key: "where", label: "Where", placeholder: "Elm St · Garage · loft" },
    { key: "is", label: "Is", type: "select", options: ["Part of the building", "Kept there"] },
    { key: "spot", label: "Spot", placeholder: "20 ft off the back corner, cap under the lilac" },
    // What it supplies: water, power, network ("[[Water heater]], [[Washer]]").
    { key: "feeds", label: "Feeds", placeholder: "[[Water heater]], [[Washer]]" },
    { key: "system", label: "System", type: "select", options: THING_SYSTEMS.map(s => s.name) },
    { key: "brand", label: "Brand" }, { key: "model", label: "Model", type: "mono" },
    { key: "serial", label: "Serial", type: "mono" },
    { key: "purchased", label: "Purchased", type: "date" }, { key: "price", label: "Price", type: "money" },
    { key: "warrantyEnd", label: "Warranty ends", type: "date" },
    { key: "manual", label: "Manual", type: "url" },
    { key: "specs", label: "Sizes & parts", type: "long", placeholder: "Filter 16×25×1 · bulb A19 LED · paint SW 7006" },
  ] },
  // A lock, alarm, keypad or network: what it is and which Apple Passwords
  // entry holds its code -- never the code.
  access:   { label: "Access",         icon: "🔐", fields: [
    { key: "where", label: "Where", placeholder: "Elm St · side door" },
    { key: "device", label: "Lock / device" },
    { key: "passwords", label: "In Passwords as", placeholder: "Elm St side door" },
  ] },
  // A building or outdoor area at a property (Garage, Yard): its Things say
  // "Elm St · Garage" and hang off it.
  building: { label: "Building / area", icon: "🏡", fields: [
    { key: "where", label: "Property", placeholder: "Elm St" }, { key: "built", label: "Built" },
  ] },
  // A room in a building (Kitchen in the Main house): a Thing whose Where
  // names it ("Elm St · Main house · Kitchen") hangs off it. Side splits a
  // duplex: the landlord's rooms, the renter's, and the ones both use.
  room:     { label: "Room",           icon: "🚪", fields: [
    { key: "where", label: "Building", placeholder: "Elm St · Main house" },
    { key: "side", label: "Side", type: "select", options: ["Landlord", "Renter", "Shared"] },
    { key: "floor", label: "Floor", placeholder: "1st" },
  ] },
  property: { label: "Property",       icon: "🏠", fields: [
    { key: "address", label: "Address" },
    { key: "relation", label: "Is", type: "select", options: ["own", "rent out", "family", "rent", "other"] },
  ] },
  person:   { label: "Person",         icon: "👤", fields: [
    { key: "metAt", label: "Met at" }, { key: "metOn", label: "Met on", type: "date" },
    { key: "metThrough", label: "Through" }, { key: "birthday", label: "Birthday", type: "date" },
    { key: "details", label: "Details", type: "long", placeholder: "Kids, likes, sizes…" },
  ] },
  // A health condition: whose ([[Sam]]), since when, who treats it, meds.
  condition: { label: "Condition",     icon: "🩺", fields: [
    { key: "for", label: "For", placeholder: "[[Sam]]" }, { key: "since", label: "Since", type: "date" },
    { key: "treatedBy", label: "Treated by" }, { key: "meds", label: "Meds", type: "long", placeholder: "Name · dose · how often" },
  ] },
  family:   { label: "Family history", icon: "🌳", fields: [
    { key: "relation", label: "Relation" }, { key: "born", label: "Born" }, { key: "died", label: "Died" },
  ] },
  // A place you've been or want to go: tips about it, and where it sits on the
  // graph (its status puts it under Visited or Want to go).
  place:    { label: "Place",          icon: "📍", fields: [
    { key: "status", label: "Status", type: "select", options: ["Want to go", "Visited"] }, { key: "location", label: "Where" },
  ] },
  journey:  { label: "Journey",        icon: "🧭", fields: [
    { key: "regions", label: "Regions" }, { key: "season", label: "Best season" }, { key: "cost", label: "Rough cost" },
  ] },
  idea:     { label: "Idea",           icon: "💡", fields: [{ key: "status", label: "Status", type: "select", options: ["idea", "doing", "done"] }] },
  diy:      { label: "DIY",            icon: "🔧", fields: [
    { key: "status", label: "Status", type: "select", options: ["idea", "doing", "done"] }, { key: "where", label: "Where" },
    { key: "worksOn", label: "Works on", placeholder: "[[Garage roof]], [[Main roof]]" },
  ] },
  song:     { label: "Song",           icon: "🎵", fields: [{ key: "artist", label: "Artist" }, { key: "heardAt", label: "Heard at" }] },
  command:  { label: "Command",        icon: "⌨️", fields: [{ key: "command", label: "Command", type: "mono" }, { key: "platform", label: "Platform" }] },
  quote:    { label: "Quote",          icon: "❝",  fields: [{ key: "author", label: "Author" }, { key: "source", label: "Source" }] },
  gift:     { label: "Gift",           icon: "🎁", fields: [
    { key: "forWhom", label: "For" }, { key: "status", label: "Status", type: "select", options: ["idea", "bought", "given"] }, { key: "occasion", label: "Occasion" },
  ] },
  tried:    { label: "Tried",          icon: "⭐", fields: [
    { key: "what", label: "Type", type: "select", options: ["book", "podcast", "restaurant", "wine", "other"] }, { key: "rating", label: "Rating (1-5)" },
  ] },
  decision: { label: "Decision",       icon: "⚖️", fields: [{ key: "decidedOn", label: "Decided", type: "date" }] },
  question: { label: "Ask later",      icon: "❓", fields: [{ key: "askWhom", label: "Ask" }] },
  story:    { label: "Story",          icon: "📖", fields: [{ key: "when", label: "When" }] },
  clip:     { label: "Clipping",       icon: "📎", fields: [{ key: "url", label: "Source", type: "url" }] },
  llm:      { label: "LLM answer",     icon: "✦",  fields: [{ key: "question", label: "Question", type: "long" }, { key: "model", label: "Model" }] },
};
export const kindOf = n => NOTE_KINDS[n?.kind] || NOTE_KINDS[""];

export const isNote = e => e?.type === "note";
export const notesOf = events => (events || []).filter(isNote);

const norm = s => String(s || "").trim().toLowerCase();

// [[Title]] or [[Title|shown text]] -> [{title, text}]
const LINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
export function linksIn(body) {
  return [...String(body || "").matchAll(LINK)].map(m => ({ title: m[1].trim(), text: (m[2] || m[1]).trim() }));
}
export function noteByTitle(notes, title) {
  const t = norm(title);
  return notes.find(n => norm(n.title) === t) || null;
}
// A note's "where" names a place by its first part ("Elm St · basement").
export const placeOf = n => (n?.fields?.where || "").split("·")[0].trim();
export const whereParts = n => (n?.fields?.where || "").split("·").map(s => s.trim()).filter(Boolean);
// A Thing moved (the mower to the Garage): the old Where is kept with the day
// it ended, so the graph's "As of" still shows where it was.
export function trackMove(prev, next, day = new Date().toISOString().slice(0, 10)) {
  const was = prev?.fields?.where, now = next?.fields?.where;
  if (!was || was === now || !["thing", "access"].includes(next.kind)) return next;
  return { ...next, fields: { ...next.fields, whereHistory: [...(prev.fields.whereHistory || []), { where: was, until: day }] } };
}
// Notes that link to this one: [[Title]] in their body, or a "where" naming
// it (everything at a Property). Records don't link to notes; a note's
// recordIds are its own outgoing links.
export function backlinks(notes, note) {
  const t = norm(note.title);
  if (!t) return [];
  return notes.filter(n => n.id !== note.id && (linksIn(n.body).some(l => norm(l.title) === t) || norm(placeOf(n)) === t));
}
// Notes that point at a LifeDeck record (for a record's own view).
export const notesAbout = (notes, recordId) => notes.filter(n => (n.recordIds || []).includes(recordId));

// Renaming a note rewrites [[Old]] links everywhere -> the notes that changed.
export function renameLinks(notes, oldTitle, newTitle) {
  const o = norm(oldTitle);
  if (!o || !newTitle || o === norm(newTitle)) return [];
  const out = [];
  for (const n of notes) {
    let hit = false;
    const body = String(n.body || "").replace(LINK, (all, title, text) => {
      if (norm(title) !== o) return all;
      hit = true;
      return text ? `[[${newTitle}|${text}]]` : `[[${newTitle}]]`;
    });
    if (hit) out.push({ ...n, body });
  }
  return out;
}

// Places you have: Property notes, plus any property still only in Cash
// Flow (see propertyCandidates), plus where your Things already are.
export function placesOf(events) {
  const notes = notesOf(events);
  return [...new Set([
    ...notes.filter(n => n.kind === "property").map(n => n.title),
    ...propertyCandidates(events).map(c => c.title),
    ...notes.filter(n => ["thing", "access", "building", "room"].includes(n.kind)).map(placeOf),
  ].filter(Boolean))].sort();
}

// Properties Cash Flow knows about that have no Property note yet: a
// custom Cash Flow group (all its accounts) or an "Other Properties" account
// named "<Place> Maintenance" -> [{title, recordIds}].
export function propertyCandidates(events) {
  const stock = new Set(CASH_GROUPS);
  const accounts = (events || []).filter(e => e.type === "utility_account");
  const have = new Set(notesOf(events).filter(n => n.kind === "property").map(n => norm(n.title)));
  const by = new Map();
  const add = (title, id) => { if (!title || have.has(norm(title))) return; const k = norm(title); if (!by.has(k)) by.set(k, { title, recordIds: [] }); by.get(k).recordIds.push(id); };
  for (const a of accounts) {
    if (a.cashGroup && !stock.has(a.cashGroup)) add(a.cashGroup, a.id);
    else if (a.cashGroup === "Other Properties") add((a.provider || "").replace(/\s+(maintenance|repairs?|upkeep)$/i, "").trim(), a.id);
  }
  return [...by.values()].sort((a, b) => a.title.localeCompare(b.title));
}

// What a note can link to outside Notes, as {id, label, icon}: real-world
// things -- people, trips, wishlist places. Cash Flow accounts aren't in the
// graph; a property's page shows its own (accountsFor).
export function linkableRecords(events, travelers) {
  const label = e => {
    switch (e.type) {
      case "wishlist": return e.venueName || "Wishlist";
      case "cruise": return `${e.ship || e.cruiseLine || "Cruise"}${e.date ? ` · ${e.date.slice(0, 7)}` : ""}`;
      case "hotel": case "short_term_rental": return `${e.venueName || "Stay"}${e.date ? ` · ${e.date.slice(0, 7)}` : ""}`;
      default: return null;
    }
  };
  const icon = { wishlist: "🧗", cruise: "🚢", hotel: "🏨", short_term_rental: "🏠" };
  return [
    ...(travelers || []).map(t => ({ id: t.id, label: t.name, icon: "👤", traveler: true })),
    ...(events || []).filter(e => icon[e.type] && label(e)).map(e => ({ id: e.id, label: label(e), icon: icon[e.type] })),
  ];
}

export function noteSearchBlob(n) {
  return [n.title, kindOf(n).label, n.body, ...(n.tags || []), ...Object.values(n.fields || {})].filter(Boolean).join(" ").toLowerCase();
}
// Every word must match; a title match ranks first (search a property's name
// and its page leads, then everything at it).
export function searchNotes(notes, query) {
  const q = norm(query), words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return notes;
  const rank = n => { const t = norm(n.title); return t === q ? 0 : t.startsWith(q) ? 1 : words.every(w => t.includes(w)) ? 2 : 3; };
  return notes.filter(n => { const b = noteSearchBlob(n); return words.every(w => b.includes(w)); })
    .map(n => [rank(n), n]).sort((a, b) => a[0] - b[0]).map(([, n]) => n);
}

// A property's Cash Flow accounts: its own group ("Elm St"), or an account
// named for it ("Elm St Maintenance").
export function accountsFor(title, events) {
  const t = norm(title);
  if (!t) return [];
  return (events || []).filter(e => e.type === "utility_account" && (norm(e.cashGroup) === t || norm(e.provider).startsWith(t + " ")));
}

// Things grouped by where they are ("" last).
// A Thing on the renter's side: in a room whose Side is Renter, or named
// for the renter ("Renter washer", stored in the shared basement).
export function isRentalThing(n, notes) {
  if (n.kind !== "thing") return false;
  if (/^renter\b/i.test(n.title || "")) return true;
  const parts = (n.fields?.where || "").split("·").map(x => x.trim()).filter(Boolean);
  if (parts.length < 3) return false;
  const room = parts[parts.length - 1].toLowerCase(), building = parts.slice(0, -1).join(" · ").toLowerCase();
  return notes.some(r => r.kind === "room" && r.fields?.side === "Renter" && (r.title || "").trim().toLowerCase() === room
    && (r.fields?.where || "").split("·").map(x => x.trim()).join(" · ").toLowerCase() === building);
}

export function thingsByPlace(notes) {
  const by = new Map();
  for (const n of notes.filter(n => n.kind === "thing")) {
    const k = (n.fields?.where || "").split("·")[0].trim();
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(n);
  }
  return [...by.entries()].sort(([a], [b]) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b))
    .map(([place, items]) => ({ place, items: items.sort((a, b) => a.title.localeCompare(b.title)) }));
}

// A place's Cash Flow side, for its page and its bubble: utilities (an
// account with several numbered meters is one line per meter; vendor lines
// on a Maintenance account stay one), tax & insurance, and its rent
// accounts with their tenants.
export function placeAccounts(title, events, year = new Date().getFullYear().toString()) {
  const accounts = accountsFor(title, events);
  const rent = accounts.filter(isRentIncome);
  const isTaxIns = a => /tax|insurance/i.test(`${a.provider || ""} ${a.utilityType || ""}`);
  const lines = a => {
    const bills = a.billHistory || [];
    const segs = [...new Set(bills.filter(b => String(b.statementDate || "") >= `${Number(year) - 1}`).map(b => (b.accountNumber || "").trim()))].filter(Boolean);
    return segs.length > 1 && segs.every(sg => /\d{3}/.test(sg)) ? segs.map(sg => ({ account: a, label: sg, bills: bills.filter(b => (b.accountNumber || "").trim() === sg) })) : [{ account: a, label: "", bills }];
  };
  const tenants = rent.flatMap(a => deriveTenants(a).map(t => ({ ...t, account: a })));
  return {
    utilities: accounts.filter(a => !isRentIncome(a) && !isTaxIns(a)).flatMap(lines),
    taxIns: accounts.filter(a => !isRentIncome(a) && isTaxIns(a)).map(a => ({ account: a, label: "", bills: a.billHistory || [] })),
    rent, current: tenants.filter(t => t.current), past: tenants.filter(t => !t.current),
  };
}
// Latest bill and this year's total for one account line.
export function lineTotals(line, year = new Date().getFullYear().toString()) {
  const last = [...line.bills].sort((a, b) => String(b.statementDate || "").localeCompare(String(a.statementDate || "")))[0] || null;
  const ytd = line.bills.filter(b => String(b.statementDate || "").startsWith(year)).reduce((s, b) => s + (Number(b.totalAmount) || 0), 0);
  return { last, ytd };
}

export const newNote = (fields = {}) => {
  const now = new Date().toISOString();
  return { id: "n_" + Math.random().toString(36).slice(2, 10), type: "note", kind: "", title: "", body: "", fields: {}, tags: [], recordIds: [], images: [], createdAt: now, updatedAt: now, ...fields };
};
