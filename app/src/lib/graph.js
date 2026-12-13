import { notesOf, kindOf, placesOf, placeOf, whereParts, isPartOf, systemOf, placeAccounts, linksIn } from "./notes";
import { canonCountry } from "./trips";
import { ICONS, UTILITY_TYPE_ICONS } from "./theme";
import { US_STATE_ABBR } from "./travel";
import { findTrips } from "../connections";

// ─── CONNECTIONS GRAPH ────────────────────────────────────────────────────────
// Everything in LifeDeck as nodes and connections, worked out from the data on
// every load -- nothing here is stored except your edits to it
// (settings.connections: hidden, confirmed, notes on a connection, ones you
// added). A connection reads as a sentence: subj verb obj ("Furnace is in Elm
// St"), knows which end is the parent (drawn above), when it held (from/to),
// and why LifeDeck thinks so (kind):
//   field  -- a field says so (a Thing's where, a meter's property)
//   link   -- a [[link]] or a record a note is about
//   dates  -- a booking inside a trip's dates
//   name   -- names match: a guess, shown until you confirm it
//   list   -- a starting point's members (Homes, Visited, Want to go, Trips)
//   auto   -- worked out from other connections (a city's region, a trip's stops)
//   manual -- you added it

// Node types: label, icon, hue index, and how a run of them is drawn --
// "series" strings out newest-first; anything else fans out.
export const NODE_TYPES = {
  hub: ["Starting points", "🧭", 0], home: ["Homes", "🏠", 0], building: ["Buildings & areas", "🏡", 0], room: ["Rooms", "🚪", 0], thing: ["Things", "📦", 2], access: ["Access", "🔐", 1],
  utility: ["Utilities & accounts", "🔌", 3], rent: ["Rent", "💵", 6], tenant: ["Tenants", "🧑", 5, "series"], tax: ["Tax & insurance", "🧾", 2],
  person: ["People", "👤", 5], health: ["Health", "🩺", 5], doc: ["IDs & documents", "🪪", 1], note: ["Notes", "📝", 6], visit: ["Visits", "🧭", 4, "series"], trip: ["Trips", "🗓", 4, "series"],
  flight: ["Flights", "✈", 3], train: ["Trains", "🚆", 3], bus: ["Buses", "🚌", 3], ferry: ["Ferries", "⛴", 3], hotel: ["Stays", "🏨", 1],
  cruise: ["Cruises", "🚢", 3], port: ["Port days", "⚓", 3], car: ["Cars", "🚗", 1], policy: ["Travel insurance", "🛡", 2],
  loyalty: ["Loyalty", "🎫", 4], place: ["Places", "📍", 0], wish: ["Want to go", "🧗", 0],
};
export const HUES = ["#1d9a86", "#e0664f", "#c99419", "#3b78d6", "#8a5cd0", "#cc4f86", "#579a37"];
export const hueOf = type => HUES[(NODE_TYPES[type] || NODE_TYPES.note)[2]];

// ─── DATES ────────────────────────────────────────────────────────────────────
// "YYYY", "YYYY-MM" or "YYYY-MM-DD". "As of" is a day: a month-only start
// counts from the 1st, a month-only end through the month's end.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dkey = d => !d ? "" : d.length === 4 ? d + "-01-01" : d.length === 7 ? d + "-01" : d.slice(0, 10);
const dend = d => d.length === 4 ? d + "-12-31" : d.length === 7 ? d + "-31" : d.slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d.slice(0, 10) + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export const fmtDate = d => !d ? "" : d.length === 4 ? d : `${MON[+d.slice(5, 7) - 1]} ${d.length > 7 ? +d.slice(8, 10) + ", " : ""}${d.slice(0, 4)}`;
export const fmtMonth = d => !d ? "" : d.length === 4 ? d : `${MON[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
export const spanText = (f, t) => f && t ? `${fmtDate(f)} – ${fmtDate(t)}` : f ? `since ${fmtDate(f)}` : t ? `until ${fmtDate(t)}` : "";
// What a connection was on a day: not yet (left out), now, or ended (faded).
export const stateOf = (e, asOf) => e.from && dkey(e.from) > asOf ? "future" : e.to && dend(e.to) < asOf ? "past" : "now";
export const tense = (e, st, asOf) => e.verb[st === "past" || (e.visit && e.from && dkey(e.from) < asOf) ? 1 : 0];

// ─── PLACES ───────────────────────────────────────────────────────────────────
// A booking's city and region (a US state, else the country) from the free
// text it has: "Boston (BOS)", "Miami, Florida, USA", "Paris, France",
// "Cruise Terminal 10, Galveston, TX 77550".
const STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "Washington DC" };
const STATE_NAMES = Object.fromEntries(Object.values(STATES).map(n => [n.toLowerCase(), n]));
const AIRPORT_STATE = { BOS: "MA", LOG: "MA", MHT: "NH", PSM: "NH", PWM: "ME", PVD: "RI", BDL: "CT", ALB: "NY", BTV: "VT", JFK: "NY", LGA: "NY", EWR: "NJ", PHL: "PA", BWI: "MD", DCA: "VA", IAD: "VA", CLT: "NC", RDU: "NC", ATL: "GA", MCO: "FL", TPA: "FL", FLL: "FL", MIA: "FL", PBI: "FL", RSW: "FL", JAX: "FL", MSY: "LA", IAH: "TX", HOU: "TX", DFW: "TX", AUS: "TX", SAT: "TX", ORD: "IL", MDW: "IL", DTW: "MI", MSP: "MN", STL: "MO", BNA: "TN", DEN: "CO", PHX: "AZ", LAS: "NV", SLC: "UT", SEA: "WA", PDX: "OR", SFO: "CA", OAK: "CA", SJC: "CA", LAX: "CA", SAN: "CA", SNA: "CA", HNL: "HI", OGG: "HI", KOA: "HI", LIH: "HI", ANC: "AK" };
// US cities a booking often names with no state.
const CITY_STATE = { boston: "MA", miami: "FL", "fort lauderdale": "FL", "ft lauderdale": "FL", tampa: "FL", orlando: "FL", "port canaveral": "FL", "key west": "FL", galveston: "TX", houston: "TX", seattle: "WA", honolulu: "HI", "los angeles": "CA", "san francisco": "CA", "new york": "NY", "cape liberty": "NJ", phoenix: "AZ", "new orleans": "LA", baltimore: "MD" };
// Your own towns, from the private build configuration (app/.env:
// VITE_CITY_STATES="springfield:IL,salem:OR"); never in code, blank in the demo.
for (const pair of String(import.meta.env?.VITE_CITY_STATES || "").split(",")) {
  const [c, st] = pair.split(":").map(x => x?.trim());
  if (c && /^[A-Z]{2}$/.test(st || "")) CITY_STATE[c.toLowerCase()] = st;
}
const CITY_ALIAS = { "ft lauderdale": "Fort Lauderdale", "ft. lauderdale": "Fort Lauderdale", "seattle tacoma": "Seattle", praha: "Prague", "shin-yokohama": "Yokohama" };
// "Regensburg Hbf", "Decin hl.n.", "Interlaken Ost": the town, not the station.
const STATION = /\s+(hbf|hl\.?\s?n\.?|hlavni nadrazi|hlavní nádraží|ost|west|nord|sud|centraal|central|main station|station)$/i;
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const STREETY = /\d|\b(airport|terminal|station|drive|road|rd|street|st|ave|avenue|highway|hwy|byp|circle|place|pl|quay|parade|harbour|freeway|lane|way|building|district|centre|center)\b/i;
const regionOfToken = t => {
  const k = t.replace(/[\d-]+/g, "").trim();
  if (US_STATE_ABBR.includes(k.split(" ")[0]) && k.split(" ")[0].length === 2 && k.length <= 3) return { region: STATES[k.split(" ")[0]], state: true };
  if (STATE_NAMES[k.toLowerCase()]) return { region: STATE_NAMES[k.toLowerCase()], state: true };
  const c = canonCountry(k);
  return c ? { region: c, state: false } : null;
};
export function parsePlace(raw) {
  let s = String(raw || "").trim();
  if (!s || /^(at sea|international date line|onward|cruising)/i.test(s) || /\bTBD\b/.test(s)) return null;
  const code = (s.match(/\(([A-Z]{3})\)|^([A-Z]{3})$/) || []).slice(1).find(Boolean);
  if (code && /^[A-Z]{3}$/.test(s)) s = "";
  s = s.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const parts = s.split(",").map(p => p.trim()).filter(Boolean);
  let region = null, us = false;
  while (parts.length) {
    const r = regionOfToken(parts[parts.length - 1]);
    if (!r) break;
    parts.pop();
    if (r.region === "United States") { us = true; continue; }
    region = r.region; break;
  }
  let city = parts.map(p => p.replace(/\b(logan|international|intl|airport)\b/gi, "").replace(/\s+/g, " ").trim()).find(p => p && !STREETY.test(p)) || null;
  if (city) { city = city.normalize("NFC").replace(STATION, "").trim(); city = CITY_ALIAS[norm(city)] || city.replace(/^\w/, c => c.toUpperCase()); }
  if (!region && code && AIRPORT_STATE[code]) region = STATES[AIRPORT_STATE[code]];
  if (!region && city && CITY_STATE[norm(city)]) region = STATES[CITY_STATE[norm(city)]];
  if (city && !region && regionOfToken(city)) { region = regionOfToken(city).region; city = null; }
  if (region === "United States") region = null;
  if (city && region && norm(city) === norm(region)) city = null;
  if (!city && !region && us) return null;
  return city || region ? { city, region } : null;
}

// A person's records that are about their health, not ID or paperwork.
const HEALTH_DOC = /medic|eob|vaccin|eyeglass|\brx\b|\blab\b|prescription|dental|vision/i;
const HEALTH_CALL = /health|medical|\blab\b|eye|dental|doctor|vision/i;
const VISIT = { flight: ["flies into", "flew into"], train: ["takes the train to", "took the train to"], bus: ["takes the bus to", "took the bus to"], ferry: ["takes the ferry to", "took the ferry to"],
  hotel: ["stays in", "stayed in"], cruise: ["sails from", "sailed from"], port: ["docks at", "docked at"], car: ["rents a car in", "rented a car in"] };
const TRAVEL = { flight: "flight", train: "train", bus: "bus", ferry: "ferry", hotel: "hotel", short_term_rental: "hotel", cruise: "cruise", port_call: "port", car_rental: "car", policy: "policy" };
const TRANSPORT = new Set(["flight", "train", "bus", "ferry"]);
const endOf = e => [e.checkOutDate, e.returnDate, e.coverageEnd].find(d => d && e.date && d > e.date) || undefined;
const code = s => (String(s || "").match(/\(([A-Z]{3})\)|^([A-Z]{3})$/) || []).slice(1).find(Boolean) || String(s || "").split(/[,(]/)[0].trim();
function recordTitle(e) {
  switch (e.type) {
    case "flight": return [e.airline, e.flightNumber].filter(Boolean).join(" ") + (e.fromCity || e.toCity ? ` ${code(e.fromCity)}→${code(e.toCity)}` : "") || "Flight";
    case "train": case "bus": case "ferry": return [e.operator, [code(e.fromCity), code(e.toCity)].filter(Boolean).join("→")].filter(Boolean).join(" ") || e.type;
    case "cruise": return e.ship || e.cruiseLine || "Cruise";
    case "car_rental": return e.agency || String(e.venueName || "Car").split(",")[0];
    case "policy": return e.provider || "Travel insurance";
    case "utility_account": case "loyalty_account": return e.provider || e.type;
    default: return String(e.venueName || e.type).slice(0, 60);
  }
}

// ─── BUILD ────────────────────────────────────────────────────────────────────
// -> {nodes: Map id->node, edges: [edge], byNode: Map id->[edge]}.
// Node: {id, type, name, icon, sub, from, to, flag, series (bills, newest
// first), noteId | recordId | virtual, fields [[label, value]], body, search}.
// Ids are stable across loads (record/note ids, "home:<name>", "place:<name>",
// "trip:<first booking id>", "acct:<id>[:<meter>]", "tenant:<account>:<name>"),
// which is what lets an edit to a connection stick.
export function buildGraph(events, { travelers = [], overrides = {}, today = new Date().toISOString().slice(0, 10), homeArea = "" } = {}) {
  const nodes = new Map(), edges = new Map(), pairs = new Set();
  const node = (id, n) => { if (!nodes.has(id)) nodes.set(id, { id, ...n }); return nodes.get(id); };
  const add = (s, o, kind, why, verb, x = {}) => {
    if (!s || !o || s === o || !nodes.has(s) || !nodes.has(o)) return;
    const pair = [s, o].sort().join("|");
    // A status note already says it; a property page listing an account its
    // Cash Flow side already connects is the same connection.
    if ((kind === "list" || kind === "link") && pairs.has(pair)) return;
    const id = `${kind}:${pair}`;
    if (!edges.has(id)) { edges.set(id, { id, a: s, b: o, subj: s, obj: o, kind, why, verb, ...x }); pairs.add(pair); }
  };
  const live = (events || []).filter(e => !e.draft);
  const notes = notesOf(live);
  const year = today.slice(0, 4), soon = addDays(today, 60);
  const titleTo = new Map();   // a name -> the node a [[link]] to it means

  node("hub:homes", { type: "hub", name: "Homes", icon: "🏠" });
  node("hub:visited", { type: "hub", name: "Visited", icon: "✅" });
  node("hub:want", { type: "hub", name: "Want to go", icon: "📍" });
  node("hub:trips", { type: "hub", name: "Trips", icon: "🗓" });

  const noteBits = n => {
    const k = kindOf(n), w = n.fields?.warrantyEnd;
    return { name: n.title || "Untitled", icon: n.kind === "thing" ? systemOf(n).icon : k.icon, noteId: n.id, kindLabel: k.label,
      fields: k.fields.filter(f => n.fields?.[f.key]).map(f => [f.label, n.fields[f.key]]), body: n.body || "",
      from: /^\d{4}-\d{2}-\d{2}$/.test(n.fields?.purchased || "") ? n.fields.purchased : undefined,
      flag: w && w >= today && w <= soon ? `Warranty ends ${fmtDate(w)}` : "" };
  };

  // Homes, each with its Cash Flow side.
  const homeId = t => `home:${norm(t)}`;
  for (const t of placesOf(live)) {
    const page = notes.find(n => n.kind === "property" && norm(n.title) === norm(t));
    const id = homeId(t);
    node(id, page ? { ...noteBits(page), type: "home", icon: "🏠" } : { type: "home", name: t, icon: "🏠", virtual: "home", fields: [], body: "" });
    titleTo.set(norm(t), id);
    add(id, "hub:homes", "list", "One of your homes", ["is one of your", "was one of your"], { parent: "hub:homes" });
    const pa = placeAccounts(t, live, year);
    const acct = (l, type, icon, why, verb) => {
      const a = l.account, aid = `acct:${a.id}${l.label ? ":" + l.label : ""}`;
      const series = l.bills.filter(b => b.statementDate).map(b => ({ d: String(b.statementDate).slice(0, 10), amt: Number(b.totalAmount) || 0 })).sort((x, y) => y.d.localeCompare(x.d));
      // Closed once it's gone quiet for a year and well past its longest gap
      // (an oil account is quiet all summer; a tax bill comes twice a year).
      const gaps = series.slice(1).map((b, i) => (Date.parse(series[i].d) - Date.parse(b.d)) / 864e5);
      const from = series[series.length - 1]?.d, last = series[0]?.d;
      const to = last && (Date.parse(today) - Date.parse(last)) / 864e5 > Math.max(365, 1.5 * Math.max(0, ...gaps)) ? last : undefined;
      node(aid, { type, name: `${a.provider}${l.label ? ` · ${l.label}` : ""}`, icon, recordId: a.id, series, from, to, fields: [], body: "" });
      add(aid, id, "field", why, verb, { parent: id, from, to });
    };
    pa.utilities.forEach(l => acct(l, "utility", UTILITY_TYPE_ICONS[l.account.utilityType] || "🔌", `Cash Flow account for ${t}`, ["bills", "billed"]));
    pa.taxIns.forEach(l => acct(l, "tax", "🧾", `Cash Flow account for ${t}`, ["covers", "covered"]));
    pa.rent.forEach(a => acct({ account: a, label: "", bills: a.billHistory || [] }, "rent", "💵", `Rent account for ${t}`, ["collects rent for", "collected rent for"]));
    [...pa.current, ...pa.past].forEach(tn => {
      const tid = `tenant:${tn.account.id}:${tn.name}`;
      node(tid, { type: "tenant", name: tn.name, icon: "🧑", recordId: tn.account.id, from: tn.moveIn || undefined, to: tn.current ? undefined : tn.end || undefined, fields: tn.depositAmount ? [["Deposit", `$${tn.depositAmount}`]] : [], body: "" });
      add(tid, id, "field", `Rent paid into the ${tn.account.provider} account`, ["rents", "rented"], { parent: id, from: tn.moveIn || undefined, to: tn.current ? undefined : tn.end || undefined });
    });
  }

  // Notes (a property note is its home; a place note is its place).
  const placeId = s => `place:${norm(s)}`;
  const noteNode = new Map();
  const NOTE_TYPE = { thing: "thing", access: "access", person: "person", condition: "health", place: "place", building: "building", room: "room" };
  for (const n of notes) {
    if (n.kind === "property") { noteNode.set(n.id, homeId(n.title)); continue; }
    const id = n.kind === "place" ? placeId(n.title) : n.id;
    node(id, { ...noteBits(n), type: NOTE_TYPE[n.kind] || "note", ...(n.kind === "place" ? { icon: "📍" } : {}), ...(n.kind === "building" ? { home: placeOf(n) } : {}),
      ...(n.kind === "room" ? { home: placeOf(n), building: whereParts(n)[1] || "", side: n.fields?.side || "" } : {}) });
    noteNode.set(n.id, id);
    if (n.title) titleTo.set(norm(n.title), id);
  }

  // Travel: bookings, trips, the places they reached, loyalty, wishlist.
  const recs = live.filter(e => TRAVEL[e.type] && (e.type !== "policy" || e.policyCategory === "Travel Insurance") && (e.type !== "port_call" || parsePlace(e.venueName)));
  for (const e of recs) node(e.id, { type: TRAVEL[e.type], name: recordTitle(e), icon: ICONS[e.type] || "•", recordId: e.id, from: e.date || undefined, to: endOf(e), fields: [], body: "",
    raw: [e.venueName, e.venueAddress, e.fromCity, e.toCity, e.city, e.airline, e.flightNumber, e.ship, e.cruiseLine, e.provider, e.operator, e.confirmation].filter(Boolean).join(" ") });
  const trips = findTrips(live).map(tr => {
    const members = [...tr.events, ...live.filter(p => p.type === "port_call" && nodes.has(p.id) && tr.events.some(c => c.id === p.parentEventId))]
      .filter(m => nodes.has(m.id)).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    const legs = members.filter(m => TRANSPORT.has(m.type));
    const homeLeg = legs[legs.length - 1];
    // Changing planes or catching the airport bus isn't a visit: a leg whose
    // destination another leg leaves from within a day.
    const here = s => { const p = parsePlace(s); return [code(s), p?.city].filter(Boolean).map(norm); };
    const through = legs.filter(m => legs.some(n => n !== m && n.date >= m.date && n.date <= addDays(m.date, 1) && here(n.fromCity).some(x => here(m.toCity).includes(x))));
    return { ...tr, id: `trip:${tr.first.id}`, members, skip: [...through.map(m => m.id), ...(homeLeg && homeLeg !== members[0] ? [homeLeg.id] : [])] };
  });
  const homeLegs = new Set(trips.flatMap(t => t.skip));
  const homeCity = norm(String(homeArea).split(",")[0]);
  // Cities named plainly somewhere (a flight's destination, a port) -- what a
  // hotel's address is checked against, since addresses are too varied to parse.
  const cityOf = new Map();
  const where = e => {
    const t = TRAVEL[e.type];
    if (TRANSPORT.has(t)) return homeLegs.has(e.id) ? null : parsePlace(e.toCity);
    if (t === "port") return parsePlace(e.venueName);
    if (t === "cruise") return parsePlace(e.fromCity);
    if (t === "car") return parsePlace(e.city || e.venueName || e.venueAddress);
    return null;
  };
  const placed = new Map();
  for (const e of recs) { const p = where(e); if (p) { placed.set(e.id, p); if (p.city) cityOf.set(norm(p.city), p); } }
  for (const e of recs.filter(e => TRAVEL[e.type] === "hotel")) {
    const text = norm(`${e.venueAddress || ""} ${e.venueName || ""}`);
    const known = [...cityOf.entries()].filter(([c]) => c.length > 3 && new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text)).sort((a, b) => b[0].length - a[0].length)[0];
    const r = parsePlace(e.venueAddress || "")?.region || known?.[1].region || null;
    if (known || r) placed.set(e.id, { city: known ? known[1].city : null, region: r });
  }
  const regionOfCity = new Map([...placed.values()].filter(p => p.city && p.region).map(p => [norm(p.city), p.region]));
  for (const p of placed.values()) if (p.city && !p.region) p.region = regionOfCity.get(norm(p.city)) || null;
  const placeNode = (name, sub) => {
    const id = placeId(name);
    const n = node(id, { type: "place", name, icon: "📍", fields: [], body: "", virtual: "place" });
    if (!n.sub) n.sub = sub;
    titleTo.set(norm(name), id);
    return id;
  };
  for (const [eid, p] of placed) {
    if (p.city && norm(p.city) === homeCity) continue;
    const e = nodes.get(eid), verb = VISIT[e.type];
    const rid = p.region ? placeNode(p.region, STATE_NAMES[norm(p.region)] ? "US state" : "Country") : null;
    const cid = p.city ? placeNode(p.city, "City") : null;
    if (cid && rid) add(cid, rid, "auto", `${p.city} is in ${p.region}`, ["is in", "is in"], { parent: rid });
    const why = `From the booking (${e.name})`;
    if (cid) add(eid, cid, "field", why, verb, { visit: true, from: e.from });
    if (rid) add(eid, rid, "auto", why, verb, { visit: true, from: e.from });
  }
  // A place you've been joins Visited (a city through its region).
  for (const n of nodes.values()) {
    if (n.type !== "place") continue;
    const vs = [...edges.values()].filter(x => x.visit && x.b === n.id);
    const hasRegion = [...edges.values()].some(x => x.a === n.id && x.kind === "auto" && x.parent === x.b);
    if (vs.length && !hasRegion) add(n.id, "hub:visited", "list", "You've been there", ["is in", "is in"], { parent: "hub:visited", from: vs.map(x => x.from).filter(Boolean).sort()[0] });
  }
  for (const tr of trips) {
    const ps = tr.members.map(m => placed.get(m.id)).filter(p => p && !(p.city && norm(p.city) === homeCity));
    // A country only names the trip where none of its cities do.
    const stops = [...new Set(ps.filter(p => p.city || !ps.some(q => q.city && q.region === p.region)).map(p => p.city || p.region))];
    node(tr.id, { type: "trip", name: stops.slice(0, 3).join(" · ") || recordTitle(tr.first), icon: "🗓", virtual: "trip", from: tr.start, to: tr.end > tr.start ? tr.end : undefined,
      sub: fmtMonth(tr.start), fields: [["Dates", spanText(tr.start, tr.end > tr.start ? tr.end : undefined)], ["Bookings", String(tr.members.length)]], body: "" });
    const yid = `hub:trips:${tr.start.slice(0, 4)}`;
    node(yid, { type: "hub", name: `Trips ${tr.start.slice(0, 4)}`, icon: "🗓" });
    add(yid, "hub:trips", "list", "Trips by year", ["is part of", "is part of"], { parent: "hub:trips" });
    add(tr.id, yid, "list", `A ${tr.start.slice(0, 4)} trip`, ["is one of", "was one of"], { parent: yid, from: tr.start });
    tr.members.forEach(m => add(m.id, tr.id, "dates", "Booked inside the trip’s dates", ["is part of", "was part of"], { parent: tr.id, from: m.date || undefined, to: endOf(m) }));
    stops.forEach(s => add(tr.id, placeId(s), "auto", "A stop on this trip", ["goes to", "went to"], { from: tr.start }));
    recs.filter(p => p.type === "policy" && p.date && p.date <= tr.start && (p.coverageEnd || "") >= tr.end)
      .forEach(p => add(p.id, tr.id, "dates", "Its cover spans the trip", ["covers", "covered"], { from: p.date, to: p.coverageEnd }));
  }
  for (const a of live.filter(e => e.type === "loyalty_account")) {
    node(a.id, { type: "loyalty", name: recordTitle(a), icon: "🎫", recordId: a.id, fields: a.accountNumber ? [["Number", a.accountNumber]] : [], body: "", raw: a.provider });
    const p = norm(a.provider);
    for (const e of recs.filter(e => e.type === "flight" || e.type === "cruise")) {
      const brand = norm(e.type === "flight" ? e.airline : e.cruiseLine).split(" ")[0];
      if (brand.length >= 4 && p.split(" ").includes(brand)) add(e.id, a.id, "name", `Same company (${e.type === "flight" ? e.airline : e.cruiseLine})`, ["earns points in", "earned points in"], { from: e.date });
    }
  }
  for (const w of live.filter(e => e.type === "wishlist")) {
    node(w.id, { type: "wish", name: w.venueName || "Wishlist", icon: "🧗", recordId: w.id, sub: [w.location, w.country].filter(Boolean).join(", "),
      fields: [["Type", w.activityType], ["Difficulty", w.difficulty], ["Cost", w.accessCost], ["Nearest airport", w.nearestAirport]].filter(([, v]) => v), body: w.notes || "", raw: [w.location, w.country, w.activityType].join(" ") });
    add(w.id, "hub:want", "list", "On your wishlist", ["is on", "was on"], { parent: "hub:want" });
    if (w.country) add(w.id, placeNode(w.country, "Country"), "field", `Its country is ${w.country}`, ["is in", "is in"], {});
  }

  // People: each traveler, with what's theirs -- health records and visits,
  // IDs and documents, loyalty accounts, the trips they went on. Things and
  // conditions join below, from the notes.
  const travelerById = new Map((travelers || []).map(t => [t.id, t]));
  const whoOf = e => new Set([e.travelerId, ...(e.travelerIds || []), ...(e.travelerPassports || []).map(x => x.travelerId)].filter(Boolean));
  const travelerNames = new Set((travelers || []).map(t => norm(t.name)));
  for (const t of travelers || []) {
    if (!t.id || !t.name) continue;
    node(t.id, { type: "person", name: t.name, icon: "👤", recordId: t.id, fields: [], body: "" });
    titleTo.set(norm(t.name), t.id);
    if (!titleTo.has(norm(t.name.split(" ")[0]))) titleTo.set(norm(t.name.split(" ")[0]), t.id);
    for (const e of live.filter(e => whoOf(e).has(t.id))) {
      const health = e.type === "document" ? HEALTH_DOC.test(e.docType || "") : e.type === "call" && HEALTH_CALL.test(e.category || "");
      if (e.type === "document" || health) {
        const name = [e.docType || (e.type === "call" ? e.category : ""), e.venueName].filter(v => v && !travelerNames.has(norm(v))).join(" · ") || "Document";
        node(e.id, { type: health ? "health" : "doc", name, icon: ICONS[e.type] || "📄", recordId: e.id, from: e.date || undefined, fields: [], body: "", raw: [e.docType, e.venueName, e.category].filter(Boolean).join(" ") });
        add(e.id, t.id, "field", `It's for ${t.name}`, ["is for", "was for"], { parent: t.id, from: e.type === "call" ? e.date || undefined : undefined });
      } else if (e.type === "loyalty_account" && nodes.has(e.id)) add(e.id, t.id, "field", `${t.name}'s account`, ["belongs to", "belonged to"], { parent: t.id });
    }
    for (const tr of trips.filter(tr => tr.members.some(m => whoOf(m).has(t.id))))
      add(t.id, tr.id, "field", `${t.name} is on its bookings`, ["goes on", "went on"], { from: tr.start });
  }

  // Note connections: where, [[links]], records it's about, a place's status.
  // Buildings by "home|title" -- two homes can each have a Garage.
  const buildingAt = new Map(notes.filter(n => n.kind === "building").map(n => [`${norm(placeOf(n))}|${norm(n.title)}`, noteNode.get(n.id)]));
  // Rooms by "home|building|room" -- each side of a duplex has a Kitchen.
  const roomAt = new Map(notes.filter(n => n.kind === "room").map(n => [`${norm(placeOf(n))}|${norm(whereParts(n)[1] || "")}|${norm(n.title)}`, noteNode.get(n.id)]));
  const verbs = n => !["thing", "access"].includes(n.kind) ? ["is for", "was for"] : isPartOf(n) ? ["is part of", "was part of"] : ["is kept in", "was kept in"];
  // "Elm St · Main house · Kitchen" -> that room when there is one, else
  // the Main house when Elm St has one, else Elm St.
  const whereTo = (n, where, x = {}) => {
    const [home, bldg, room] = whereParts({ fields: { where } });
    const rid = !["building", "room"].includes(n.kind) && room && roomAt.get(`${norm(home)}|${norm(bldg)}|${norm(room)}`);
    if (rid) return add(noteNode.get(n.id), rid, "field", `Its Where says ${where}`, verbs(n),
      { parent: rid, change: { noteId: n.id, key: "where", to: "room", home, building: bldg }, ...x });
    const bid = n.kind !== "building" && bldg && buildingAt.get(`${norm(home)}|${norm(bldg)}`);
    if (bid) return add(noteNode.get(n.id), bid, "field", `Its Where says ${where}`,
      n.kind === "room" ? ["is in", "was in"] : verbs(n), { parent: bid, change: { noteId: n.id, key: "where", to: "building", home }, ...x });
    const hid = home && nodes.has(homeId(home)) ? homeId(home) : null;
    if (hid) add(noteNode.get(n.id), hid, "field", `Its Where says ${where}`,
      n.kind === "building" ? ["is at", "was at"] : n.kind === "thing" ? ["is in", "was in"] : n.kind === "access" ? ["is at", "was at"] : ["is about", "was about"],
      { parent: hid, change: { noteId: n.id, key: "where", to: "home" }, ...x });
  };
  for (const n of notes) {
    const id = noteNode.get(n.id);
    if (n.kind !== "property" && n.fields?.where) {
      const moved = (n.fields.whereHistory || []).map(h => h.until).filter(Boolean).sort().pop();
      whereTo(n, n.fields.where, { from: moved || nodes.get(id).from });
      // Where it was before a move, ended the day it moved.
      for (const h of n.fields.whereHistory || []) whereTo(n, h.where, { to: h.until, change: undefined, why: `Its Where said ${h.where} until ${fmtDate(h.until)}` });
    }
    for (const l of linksIn(n.fields?.worksOn)) add(id, titleTo.get(norm(l.title)), "field", `Its Works on says [[${l.title}]]`, ["works on", "worked on"]);
    // A generator powers, a router connects, a well pump or filter feeds.
    const sys = n.kind === "thing" && systemOf(n).name;
    const feedVerb = sys === "Electrical" ? ["powers", "powered"] : sys === "Network & smart home" ? ["connects", "connected"] : ["feeds", "fed"];
    for (const l of linksIn(n.fields?.feeds)) add(id, titleTo.get(norm(l.title)), "field", `Its Feeds says [[${l.title}]]`, feedVerb);
    for (const l of linksIn(n.body)) add(id, titleTo.get(norm(l.title)), "link", `Linked as [[${l.title}]]`, ["mentions", "mentioned"]);
    // A condition's For: [[Sam]].
    for (const l of linksIn(n.fields?.for)) { const to = titleTo.get(norm(l.title)); add(id, to, "field", `Its For says [[${l.title}]]`, ["is for", "was for"], { parent: to }); }
    for (const rid of n.recordIds || []) {
      const t = travelerById.get(rid);
      if (t) node(rid, { type: "person", name: t.name, icon: "👤", recordId: rid, fields: [], body: "" });
      // A thing about a person is theirs (a phone, a laptop).
      if (t && n.kind === "thing") { add(id, rid, "field", `${t.name}'s`, ["belongs to", "belonged to"], { parent: rid }); continue; }
      // A Cash Flow account is drawn as its meter/line nodes (acct:<id>…).
      const to = nodes.has(rid) ? rid : [...nodes.values()].find(x => x.recordId === rid)?.id;
      add(id, to, "link", "A record this note is about", ["is about", "was about"]);
    }
    if (n.kind === "place") {
      const status = n.fields?.status === "Visited" ? "Visited" : "Want to go";
      add(id, status === "Visited" ? "hub:visited" : "hub:want", "field", `Its status is ${status}`, ["is on", "was on"], { parent: status === "Visited" ? "hub:visited" : "hub:want", change: { noteId: n.id, key: "status", to: "list" } });
    }
  }

  // Your edits.
  const hidden = new Set(overrides.hidden || []);
  for (const m of overrides.manual || []) if (nodes.has(m.a) && nodes.has(m.b)) edges.set(m.id, { id: m.id, a: m.a, b: m.b, subj: m.a, obj: m.b, kind: "manual", why: "Added by you", verb: ["is linked to", "was linked to"] });
  const list = [...edges.values()].filter(e => !hidden.has(e.id));
  const byNode = new Map();
  for (const e of list) for (const k of [e.a, e.b]) { if (!byNode.has(k)) byNode.set(k, []); byNode.get(k).push(e); }
  for (const n of nodes.values()) n.search = norm([n.name, n.sub, ...(n.fields || []).map(f => f[1]), n.body, n.raw, NODE_TYPES[n.type]?.[0]].filter(Boolean).join(" "));
  return { nodes, edges: list, byNode, confirmed: new Set(overrides.confirmed || []), notes: overrides.notes || {} };
}

// Search: every word must match; a name match ranks first.
export function searchGraph(graph, query, exclude = new Set(), limit = 12) {
  const q = norm(query), words = q.split(" ").filter(Boolean);
  if (!words.length) return [];
  const rank = n => { const t = norm(n.name); return t === q ? 0 : t.startsWith(q) ? 1 : words.every(w => t.includes(w)) ? 2 : 3; };
  return [...graph.nodes.values()].filter(n => !exclude.has(n.id) && words.every(w => n.search.includes(w)))
    .map(n => [rank(n), (graph.byNode.get(n.id) || []).length, n]).sort((a, b) => a[0] - b[0] || b[1] - a[1] || a[2].name.localeCompare(b[2].name)).slice(0, limit).map(x => x[2]);
}

// What's connected to a node as of a day: [{node, edge, st}], ended ones kept
// (faded), not-yet ones left out.
export function neighborsOf(graph, id, asOf) {
  return (graph.byNode.get(id) || []).map(e => ({ node: graph.nodes.get(e.a === id ? e.b : e.a), edge: e, st: stateOf(e, asOf) })).filter(x => x.node && x.st !== "future");
}

// The days the "As of" slider stops on for a node: a connection starting, one
// ending (the day after), a visit, a bill -- plus today. -> [[day, label, what]].
export function changePoints(graph, id, today) {
  const ev = new Map(), put = (k, lbl, t) => { if (!k || k > today) return; if (!ev.has(k)) ev.set(k, { lbl, what: [] }); ev.get(k).what.push(t); };
  const after = d => d.length === 10 ? [addDays(d, 1), fmtDate(addDays(d, 1))] : d.length === 7 ? (n => [n, fmtMonth(n)])(addDays(dend(d), 1)) : [`${+d + 1}-01-01`, `${+d + 1}`];
  const c = graph.nodes.get(id);
  for (const e of graph.byNode.get(id) || []) {
    const o = graph.nodes.get(e.a === id ? e.b : e.a);
    if (e.from) put(dkey(e.from), fmtDate(e.from), { add: true, text: e.visit && c.type === "place" ? `${e.verb[1]} (${o.name})` : o.name });
    if (e.to) put(...after(e.to), { add: false, text: o.name });
  }
  for (const b of c?.series || []) put(dkey(b.d), fmtDate(b.d), { add: true, text: `bill $${b.amt.toFixed(2)}` });
  ev.set(today, { lbl: "Now", what: ev.get(today)?.what || [] });
  return [...ev].map(([k, v]) => [k, v.lbl, v.what]).sort((a, b) => a[0].localeCompare(b[0]));
}
