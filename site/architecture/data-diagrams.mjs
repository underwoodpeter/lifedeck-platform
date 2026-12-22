// LifeDeck data architecture diagrams (website 0.1.13): the editable source for the Data section's
// models, rendered by diagrams.mjs's renderSVG like every other architecture diagram. Entity boxes
// carry a status word like any box; relationships use crow's-foot ends (card: [at from, at to]:
// "one", "zeroOrOne", "oneOrMany", "zeroOrMany"; null for no marker) and are dashed when planned.
// Technology-neutral except "data-dynamodb", the reference implementation, which still names no
// table, key, index or attribute.

const W = 960, BW = 190, BH = 76;
const box = (id, col, row, label, lines, status, extra = {}) => ({ id, x: [40, 385, 730][col], y: [70, 230, 390][row], w: BW, h: BH, label, lines, status, ...extra });
// A point on a box's edge: side t/b/l/r, at fraction f along it.
const edge = (b, side, f = 0.5) => side === "t" ? [b.x + b.w * f, b.y] : side === "b" ? [b.x + b.w * f, b.y + b.h] : side === "l" ? [b.x, b.y + b.h * f] : [b.x + b.w, b.y + b.h * f];
const rel = (a, sa, b, sb, card, label, opts = {}) => ({ from: edge(a, sa, opts.fa), to: edge(b, sb, opts.fb), card, label, dashed: !!opts.planned, ...(opts.labelAt ? { labelAt: opts.labelAt } : {}), ...(opts.anchor ? { anchor: opts.anchor } : {}) });

// ── The notation key ───────────────────────────────────────────────────────
const notation = (() => {
  const rows = [["one", "exactly one"], ["zeroOrOne", "zero or one"], ["oneOrMany", "one or more"], ["zeroOrMany", "zero or more"]];
  return {
    id: "data-notation", width: W, height: 230, title: "How to read the data models",
    desc: "The key to the entity-relationship diagrams, in crow's-foot notation. A line joins two entities; the symbols at each end say how many of that entity take part. Two bars mean exactly one. A bar and a circle mean zero or one. A crow's foot with a bar means one or more. A crow's foot with a circle means zero or more. A dashed line is a planned relationship that isn't recorded as a link today. Every entity box states its status in words.",
    groups: [], boxes: [],
    arrows: [
      ...rows.map(([k, label], i) => ({ from: [120, 60 + i * 34], to: [330, 60 + i * 34], card: [null, k], label, labelAt: [350, 64 + i * 34], anchor: "start" })),
      { from: [520, 60], to: [690, 60], label: "a relationship recorded today", labelAt: [705, 64], anchor: "start", card: [null, null] },
      { from: [520, 94], to: [690, 94], dashed: true, label: "planned: not a recorded link yet", labelAt: [705, 98], anchor: "start", card: [null, null] },
    ],
    notes: [{ x: 520, y: 140, text: "The symbol next to an entity is the most there can be;", anchor: "start" }, { x: 520, y: 158, text: "the one further along the line is the fewest.", anchor: "start" }],
  };
})();

// ── The three logical layers ───────────────────────────────────────────────
const layers = (() => {
  const g = (col, row, label, lines, status) => ({ id: label, x: [40, 350, 660][col], y: [100, 210, 320][row], w: 260, h: 80, label, lines, status });
  const subj = g(0, 0, "Subjects", ["people, organisations, accounts,", "places and things"], "experimental");
  const rels = g(0, 1, "Relationships over time", ["typed, dated, versioned"], "experimental");
  const ids = g(0, 2, "Identifiers and aliases", ["one subject per alias"], "experimental");
  const recs = g(1, 0, "Dated records", ["travel, appointments, bills,", "payments, documents"], "implemented");
  const obs = g(1, 1, "Observations", ["home readings"], "implemented");
  const files = g(1, 2, "Files", ["documents and images"], "implemented");
  const prop = g(2, 0, "Proposals", ["from mail and imports"], "implemented");
  const dec = g(2, 1, "Decisions", ["actor and authority"], "implemented");
  const ev = g(2, 2, "Evidence and rules", ["explicit decisions only;", "suggestions"], "implemented");
  return {
    id: "data-layers", width: W, height: 540, title: "Three logical layers",
    desc: "LifeDeck's data has three logical responsibilities, which need not be three databases. The Personal Knowledge Graph holds subjects (people, organisations, accounts, places and things), their identifiers and their relationships over time; it is experimental, holding synthetic data only. The Personal Record Store holds dated records (travel, appointments, bills, payments, documents), observations such as home readings, and files; it is implemented. The Governance and Evidence Journal holds proposals, decisions with their actor and authority, and the evidence and rules learned from explicit owner decisions; it is implemented. Decisions change records, and in the experimental graph, subjects. Records referring to subjects by a stable id instead of by text is planned. Two target invariants apply: one authoritative source for every entity and fact, and projections that are never writable. Today these are not yet met: passports, payment cards and personal items each have more than one writable copy.",
    groups: [{ x: 20, y: 50, w: 300, h: 380, label: "Personal Knowledge Graph" }, { x: 330, y: 50, w: 300, h: 380, label: "Personal Record Store" }, { x: 640, y: 50, w: 300, h: 380, label: "Governance and Evidence Journal" }],
    boxes: [subj, rels, ids, recs, obs, files, prop, dec, ev],
    arrows: [
      { from: [790, 180], to: [790, 210] }, { from: [790, 290], to: [790, 320] },
      { from: [660, 250], to: [610, 180], label: "changes", labelAt: [640, 212], anchor: "middle" },
      { from: [350, 140], to: [300, 140], dashed: true },
    ],
    notes: [{ x: 480, y: 452, text: "Dashed: records referring to subjects by a stable id (planned). Logical responsibilities, not separate databases.", anchor: "middle" },
      { x: 480, y: 470, text: "Target invariants: one authoritative source for every entity and fact; projections are never writable.", anchor: "middle" },
      { x: 480, y: 488, text: "Not yet met: passports, payment cards and personal items each have more than one writable copy today.", anchor: "middle" }],
  };
})();

// ── Domain models ──────────────────────────────────────────────────────────
const people = (() => {
  const person = box("person", 1, 0, "Person", ["a traveller or household member"], "implemented", { x: 365, w: 230 });
  const cit = box("cit", 0, 0, "Citizenship", ["a country, with dates"], "planned");
  const doc = box("doc", 0, 1, "Identity document", ["passport, licence, trusted", "traveller card, vaccination"], "implemented", { h: 90 });
  const visa = box("visa", 2, 1, "Visa or entry permission", ["by country, with validity"], "implemented");
  const hh = box("hh", 2, 0, "Household", ["membership only; authority", "is recorded separately"], "experimental", { h: 90 });
  return {
    id: "data-people", width: W, height: 440, title: "People and identity documents",
    desc: "A person (a traveller or household member) holds zero or more identity documents, so several passports, driving licences, trusted-traveller cards and vaccination records are possible; each document belongs to exactly one person. A person is granted zero or more visas or entry permissions; each belongs to one person. A person can hold several citizenships, each a country with dates; citizenship as its own entity is planned (today a passport implies it). Persons belong to households; households are experimental. Membership never implies authority: who may decide for whom is a separate, explicit relationship. Linking a visa to the passport it was issued against is planned. Today a passport can be recorded twice, inside the person and as a document; making the document the one authoritative record is planned.",
    groups: [], boxes: [person, cit, doc, visa, hh],
    arrows: [
      rel(person, "l", cit, "r", ["one", "zeroOrMany"], "holds (planned)", { planned: true, labelAt: [307, 100] }),
      rel(person, "b", doc, "t", ["one", "zeroOrMany"], "holds", { fa: 0.25, labelAt: [250, 190] }),
      rel(person, "b", visa, "t", ["one", "zeroOrMany"], "is granted", { fa: 0.75, labelAt: [710, 190] }),
      rel(person, "r", hh, "l", ["oneOrMany", "zeroOrMany"], "member of (experimental)", { labelAt: [652, 132] }),
      rel(visa, "l", doc, "r", ["zeroOrMany", "zeroOrOne"], "issued against (planned)", { planned: true, labelAt: [480, 258] }),
    ],
    notes: [{ x: 40, y: 372, text: "Household membership never implies decision-making authority; that is a separate, explicit relationship.", anchor: "start" },
      { x: 40, y: 390, text: "Today a passport may be recorded twice (in the person and as a document); one authoritative document is planned.", anchor: "start" }],
  };
})();

const travel = (() => {
  const trip = box("trip", 0, 0, "Trip", ["worked out from dates today;", "stored when linked to"], "planned", { h: 90 });
  const ev = box("ev", 1, 0, "Travel event", ["flight, stay, rental, rail,", "ferry, cruise, bus"], "implemented", { h: 90 });
  const person = box("person", 2, 0, "Person", ["see People"], "context");
  const port = box("port", 0, 1, "Port call", ["a port visit; target: none on", "sea days, several in a day"], "implemented", { h: 90 });
  const rsv = box("rsv", 1, 1, "Reservation", ["the booking; cruises today,", "other kinds planned"], "deployed", { h: 90, x: 365, w: 230 });
  const bill = box("bill", 2, 1, "Bill", ["deposit or final payment;", "see Finance"], "context");
  const unit = box("unit", 1, 2, "Reservation unit", ["cabin, room or seat;", "assigned to people"], "deployed", { h: 90, x: 365, w: 230 });
  const sup = box("sup", 2, 2, "Supplier", ["cruise line, hotel, airline"], "planned");
  return {
    id: "data-travel", width: W, height: 520, title: "Travel and reservations",
    desc: "A travel event (a flight, stay, rental, rail journey, ferry, cruise or bus) involves zero or more people. A cruise includes zero or more port calls. In the target model a port call is one port visit: sea days have none, and a day can have several. Today's implementation generates one entry per itinerary day. A travel event has zero or more reservations, the commercial bookings, implemented for cruises with other kinds planned; each reservation has one or more travellers and one or more units (a cabin, room or seat) assigned to them, so a cruise can carry several reservations and several cabins. Reservations are deployed in the owner's instance; their source is not yet public. A reservation is linked to its deposit and final-payment bills. A trip is worked out from dates today; storing it, when something needs to link to it, is planned. The supplier as its own entity is planned.",
    groups: [], boxes: [trip, ev, person, port, rsv, bill, unit, sup],
    arrows: [
      rel(trip, "r", ev, "l", ["zeroOrOne", "zeroOrMany"], "groups (planned)", { planned: true, labelAt: [307, 100] }),
      rel(ev, "r", person, "l", ["zeroOrMany", "zeroOrMany"], "involves", { labelAt: [652, 100] }),
      rel(ev, "l", port, "t", ["one", "zeroOrMany"], "includes", { fa: 0.85, labelAt: [250, 190] }),
      rel(ev, "b", rsv, "t", ["one", "zeroOrMany"], "has", { labelAt: [505, 196], anchor: "start" }),
      rel(rsv, "r", bill, "l", ["one", "zeroOrMany"], "paid through", { fa: 0.4, labelAt: [652, 252] }),
      rel(rsv, "b", unit, "t", ["one", "oneOrMany"], "has", { labelAt: [505, 356], anchor: "start" }),
      rel(rsv, "r", person, "b", ["zeroOrMany", "oneOrMany"], "travellers", { fa: 0.1, fb: 0.2, labelAt: [700, 200] }),
      rel(rsv, "r", sup, "l", ["zeroOrMany", "one"], "with (planned)", { fa: 0.85, fb: 0.4, planned: true, labelAt: [660, 352] }),
    ],
  };
})();

const finance = (() => {
  const person = box("person", 0, 0, "Person", ["see People"], "context");
  const fund = box("fund", 1, 0, "Funding account", ["checking or credit line;", "one or more holders"], "implemented", { h: 90 });
  const inst2 = box("inst2", 2, 0, "Institution", ["bank, issuer, insurer"], "planned");
  const inst = box("inst", 0, 1, "Payment instrument", ["card or bank account;", "virtual cards linked"], "implemented", { h: 90 });
  const pay = box("pay", 1, 1, "Payment", ["recorded beside its bill"], "implemented");
  const merch = box("merch", 2, 1, "Merchant", ["who was paid"], "experimental");
  const sub = box("sub", 0, 2, "Subscription", ["reconciled with receipts"], "implemented");
  const bill = box("bill", 1, 2, "Bill", ["the obligation, kept", "apart from payments"], "implemented", { h: 90 });
  const acct = box("acct", 2, 2, "Account", ["utility or bill account"], "implemented");
  return {
    id: "data-finance", width: W, height: 560, title: "Finance",
    desc: "A funding account (a checking account or credit line) has one or more holders, so joint accounts are possible; account holding is recorded in the experimental graph. A person is the cardholder or authorized user of zero or more payment instruments (cards and bank accounts); virtual cards are linked to the card they belong to. Each instrument draws on exactly one funding account; an account has zero or more instruments, so several cardholders can share one account and an account can have none. A card has exactly one cardholder; a bank account used to pay is held by the account's holders. A bill is the obligation and is kept apart from the payments made against it: a bill is settled by zero or more payments, each made with zero or one instrument (cash has none) and paid to zero or one merchant (merchants are experimental). Payments are never matched by amount alone. Subscriptions are reconciled with their receipts and charged to an instrument. A bill is issued for an account; today that link is matched by name, and a recorded link is planned. Institutions as their own entity are planned. Loyalty accounts, recorded per member, are not shown.",
    groups: [], boxes: [person, fund, inst2, inst, pay, merch, sub, bill, acct],
    arrows: [
      rel(person, "r", fund, "l", ["oneOrMany", "zeroOrMany"], "holds (experimental)", { labelAt: [307, 100] }),
      rel(fund, "r", inst2, "l", ["zeroOrMany", "one"], "held at (planned)", { planned: true, labelAt: [652, 100] }),
      rel(person, "b", inst, "t", ["one", "zeroOrMany"], "cardholder or authorized user", { labelAt: [143, 176], anchor: "start" }),
      rel(inst, "t", fund, "b", ["zeroOrMany", "one"], "draws on", { fa: 0.9, fb: 0.4, labelAt: [410, 182] }),
      rel(pay, "l", inst, "r", ["zeroOrMany", "zeroOrOne"], "made with", { labelAt: [307, 260] }),
      rel(pay, "r", merch, "l", ["zeroOrMany", "zeroOrOne"], "paid to", { labelAt: [652, 260] }),
      rel(bill, "t", pay, "b", ["one", "zeroOrMany"], "settled by", { labelAt: [488, 365], anchor: "start" }),
      rel(bill, "r", acct, "l", ["zeroOrMany", "one"], "issued for (planned link)", { planned: true, labelAt: [652, 414] }),
      rel(sub, "t", inst, "b", ["zeroOrMany", "one"], "charged to", { labelAt: [143, 365], anchor: "start" }),
    ],
  };
})();

const health = (() => {
  const prov = box("prov", 0, 0, "Provider", ["clinician or organisation"], "planned");
  const enc = box("enc", 1, 0, "Appointment", ["a dated encounter"], "implemented");
  const cov = box("cov", 2, 0, "Coverage", ["health insurance policy"], "implemented");
  const cond = box("cond", 0, 1, "Condition", ["with verification status"], "planned");
  const person = box("person", 1, 1, "Person", ["the patient"], "context");
  const claim = box("claim", 2, 1, "Benefit notice", ["itemised claims"], "implemented");
  const med = box("med", 0, 2, "Medication use", ["medicines and supplements"], "planned");
  const obs = box("obs", 1, 2, "Observation or result", ["lab values; today held", "on appointments"], "planned", { h: 90 });
  const allergy = box("allergy", 2, 2, "Allergy", ["substance and reaction"], "planned");
  return {
    id: "data-health", width: W, height: 580, title: "Health (mostly planned)",
    desc: "Health today is held as appointments, health documents, benefit notices and lab values recorded on appointments. Structured health entities are planned, following HL7 FHIR concepts. A person attends zero or more appointments, each with one provider. A person has zero or more conditions (each with a verification status), medication uses (medicines and supplements), observations and results, and allergies. A coverage (health insurance) explains zero or more benefit notices, each about one person. Also planned are immunizations, health documents and health devices. Codes come from LOINC, SNOMED CT, RxNorm and CVX where a document provides them, never from a guess. Health is the most restricted class: disclosure is purpose-specific, and there is no guest, agent or model access by default.",
    groups: [], boxes: [prov, enc, cov, cond, person, claim, med, obs, allergy],
    arrows: [
      rel(person, "t", enc, "b", ["one", "zeroOrMany"], "attends", { labelAt: [488, 205], anchor: "start" }),
      rel(enc, "l", prov, "r", ["zeroOrMany", "one"], "with (planned)", { planned: true, labelAt: [307, 100] }),
      rel(cov, "b", claim, "t", ["one", "zeroOrMany"], "explains", { labelAt: [833, 205], anchor: "start" }),
      rel(claim, "l", person, "r", ["zeroOrMany", "one"], "about", { labelAt: [652, 260] }),
      rel(person, "l", cond, "r", ["one", "zeroOrMany"], "has (planned)", { planned: true, labelAt: [307, 260] }),
      rel(person, "b", obs, "t", ["one", "zeroOrMany"], "about (planned)", { planned: true, labelAt: [488, 365], anchor: "start" }),
      rel(person, "b", med, "t", ["one", "zeroOrMany"], "takes (planned)", { fa: 0.1, fb: 0.8, planned: true, labelAt: [250, 352] }),
      rel(person, "b", allergy, "t", ["one", "zeroOrMany"], "has (planned)", { fa: 0.9, fb: 0.2, planned: true, labelAt: [712, 352] }),
    ],
    notes: [{ x: 40, y: 512, text: "Concepts follow HL7 FHIR; codes from LOINC, SNOMED CT, RxNorm and CVX only where a document provides them.", anchor: "start" },
      { x: 40, y: 530, text: "Purpose-specific disclosure only; no guest, agent or model access by default.", anchor: "start" }],
  };
})();

const home = (() => {
  const person = box("person", 0, 0, "Person", ["see People"], "context");
  const prop = box("prop", 1, 0, "Property", ["a place; text in records today"], "experimental");
  const room = box("room", 2, 0, "Room", ["part of a property"], "experimental");
  const ten = box("ten", 0, 1, "Tenancy", ["who rents, from when to when"], "planned");
  const pol = box("pol", 1, 1, "Policy", ["home or vehicle insurance,", "each with its period"], "implemented", { h: 90 });
  const util = box("util", 2, 1, "Utility account", ["power, water, internet"], "implemented");
  const veh = box("veh", 0, 2, "Vehicle", ["registration is a document"], "planned");
  const maint = box("maint", 1, 2, "Maintenance", ["a dated task or service"], "experimental");
  const item = box("item", 2, 2, "Personal item", ["devices, appliances; network", "and power links; readings"], "implemented", { h: 90 });
  return {
    id: "data-home", width: W, height: 560, title: "Property, vehicles and home",
    desc: "A property is a place, experimental in the graph and held as text in records today; it contains rooms, and is owned by one or more people (ownership is recorded in the experimental graph). A tenancy records who rents a property and for which period; it is planned. Policies (home or vehicle insurance) each have a coverage period, so a property's or vehicle's insurance history is the sequence of its policies; recording which property or vehicle a policy covers is planned. A utility account (power, water, internet) serves a property; today that is text. Personal items (devices and appliances) are connected by network and power links and report home readings. Maintenance tasks, dated services for a vehicle or an item, are experimental in the graph. A vehicle as its own entity is planned; today its registration is a document and its insurance is a policy.",
    groups: [], boxes: [person, prop, room, ten, pol, util, veh, maint, item],
    arrows: [
      rel(person, "r", prop, "l", ["oneOrMany", "zeroOrMany"], "owns (experimental)", { labelAt: [307, 100] }),
      rel(prop, "r", room, "l", ["one", "zeroOrMany"], "contains", { labelAt: [652, 100] }),
      rel(person, "b", ten, "t", ["one", "zeroOrMany"], "rents (planned)", { planned: true, labelAt: [143, 196], anchor: "start" }),
      rel(ten, "t", prop, "b", ["zeroOrMany", "one"], "of (planned)", { fa: 0.9, fb: 0.2, planned: true, labelAt: [330, 190] }),
      rel(pol, "t", prop, "b", ["zeroOrMany", "zeroOrOne"], "insures, dated (planned)", { planned: true, labelAt: [488, 196], anchor: "start" }),
      rel(util, "t", prop, "b", ["zeroOrMany", "one"], "serves (planned link)", { fa: 0.2, fb: 0.9, planned: true, labelAt: [690, 190] }),
      rel(pol, "b", veh, "t", ["zeroOrMany", "zeroOrOne"], "insures (planned)", { fa: 0.2, fb: 0.8, planned: true, labelAt: [330, 350] }),
      rel(veh, "r", maint, "l", ["zeroOrOne", "zeroOrMany"], "maintained (planned)", { planned: true, labelAt: [307, 420] }),
      rel(item, "l", maint, "r", ["zeroOrOne", "zeroOrMany"], "maintained", { labelAt: [652, 420] }),
    ],
  };
})();

// ── The temporal knowledge graph ───────────────────────────────────────────
const graph = (() => {
  const ver = box("ver", 0, 0, "Entity version", ["hash-chained; valid and", "recorded time"], "experimental", { h: 90 });
  const ent = box("ent", 1, 0, "Entity", ["stable id, type, status"], "experimental");
  const alias = box("alias", 2, 0, "Alias", ["legacy id or identifier"], "experimental");
  const content = box("content", 0, 1, "Sealed content", ["the personal part"], "experimental");
  const relB = box("rel", 1, 1, "Relationship", ["typed, directed, dated;", "versioned like entities"], "experimental", { h: 90 });
  const obs = box("obs", 2, 1, "Observation", ["a dated fact"], "experimental");
  const key = box("key", 0, 2, "Data key", ["one per record"], "experimental");
  const ledger = box("ledger", 2, 2, "Erasure ledger", ["append-only"], "experimental");
  return {
    id: "data-graph", width: W, height: 540, title: "Temporal knowledge graph",
    desc: "The experimental knowledge graph, holding synthetic data only. An entity has a stable id, a type that never changes, and a status. It has one or more versions, hash-chained, each with valid time (when it was true in the world) and recorded time (when LifeDeck learned it). Each version's personal content is sealed under its own data key. Aliases (legacy ids and identifiers) resolve to one entity at a time. A relationship is typed, directed and dated, joins two entities, and is versioned like an entity; another endpoint is another relationship. Observations are dated facts about an entity. An erasure destroys the data keys of what it removes and is written to an append-only ledger. The design requires that a restored backup can't bring the content back; this is experimental, tested in drills on synthetic data only, and not yet a guarantee for the owner's records, which the graph doesn't hold.",
    groups: [], boxes: [ver, ent, alias, content, relB, obs, key, ledger],
    arrows: [
      rel(ent, "l", ver, "r", ["one", "oneOrMany"], "versions", { labelAt: [307, 100] }),
      rel(alias, "l", ent, "r", ["zeroOrMany", "one"], "resolves to", { labelAt: [652, 100] }),
      rel(ver, "b", content, "t", ["one", "one"], "content", { labelAt: [143, 196], anchor: "start" }),
      rel(content, "b", key, "t", ["one", "one"], "sealed under", { labelAt: [143, 356], anchor: "start" }),
      rel(ent, "b", relB, "t", ["one", "zeroOrMany"], "from or to", { labelAt: [488, 196], anchor: "start" }),
      rel(ent, "r", obs, "t", ["one", "zeroOrMany"], "observed", { fa: 0.85, fb: 0.3, labelAt: [700, 180] }),
      rel(ledger, "l", key, "r", ["zeroOrOne", "oneOrMany"], "erasure destroys", { labelAt: [480, 422] }),
    ],
    notes: [{ x: 40, y: 500, text: "Experimental, synthetic data only: erasure and restores that never bring erased content back are tested requirements, not yet guarantees.", anchor: "start" }],
  };
})();

// ── Governance, authority and evidence ─────────────────────────────────────
const governance = (() => {
  const prop = box("prop", 0, 0, "Proposal", ["an Inbox item"], "implemented");
  const cmd = box("cmd", 1, 0, "Command", ["at most once per id; done,", "failed, abandoned or held"], "implemented", { h: 90 });
  const dec = box("dec", 2, 0, "Decision", ["actor and authority"], "implemented");
  const auto = box("auto", 0, 1, "Automatic kind", ["switched on by the owner"], "implemented");
  const ev = box("ev", 1, 1, "Evidence", ["explicit owner", "decisions only"], "implemented", { h: 90 });
  const done = box("done", 2, 1, "Completion", ["permanent and minimal;", "erased with its decision"], "implemented", { h: 90 });
  const exec = box("exec", 0, 2, "Execution plan", ["records, executes nothing"], "experimental");
  const rule = box("rule", 1, 2, "Rule version", ["owner-approved, reversible"], "implemented");
  const sug = box("sug", 2, 2, "Rule suggestion", ["after repeated decisions"], "implemented");
  return {
    id: "data-governance", width: W, height: 580, title: "Governance, authority and evidence",
    desc: "A proposal (an Inbox item) is acted on by zero or more commands, each one action under a lock. A command is claimed once under its id, by a write-ahead record, and runs under the item's lock, which expires so a stuck lock can be recovered. Execution is at most once, not exactly once: retrying with the same id never runs the command again but returns its recorded result, and a retry after a failure is a new command. A command's decision and completion are committed together and conditionally, so one command never commits more than one decision. A command interrupted by a timeout or crash is settled later without rerunning anything: work found finished is recorded as done (recovered), untouched work as abandoned, and partial work is held for the owner's review, never silently repeated. Only a command that is done results in a decision (zero or one per command), which records its actor (the owner, automatic or system) and its authority. Each decision has one permanent, minimal completion record, deleted with the decision under owner erasure. An undo is a new decision that supersedes the earlier one. Automatic kinds, switched on by the owner, authorize routine automatic decisions. A decision becomes evidence only if it is an explicit owner decision; automatic outcomes and delegated authority never do. Evidence supports rule suggestions after repeated decisions; a suggestion becomes a versioned, reversible rule only when the owner approves it. Execution plans for rules run in shadow only: they record what they would do and execute nothing.",
    groups: [], boxes: [prop, cmd, dec, auto, ev, done, exec, rule, sug],
    arrows: [
      rel(prop, "r", cmd, "l", ["one", "zeroOrMany"], "acted on by", { labelAt: [307, 100] }),
      rel(cmd, "r", dec, "l", ["one", "zeroOrOne"], "if done", { labelAt: [652, 100] }),
      rel(dec, "b", done, "t", ["one", "one"], "completion", { labelAt: [833, 205], anchor: "start" }),
      rel(dec, "b", ev, "t", ["one", "zeroOrOne"], "if explicit owner", { fa: 0.1, fb: 0.9, labelAt: [640, 186] }),
      rel(auto, "r", cmd, "b", ["one", "zeroOrMany"], "authorizes routine", { fb: 0.1, labelAt: [290, 214] }),
      rel(ev, "b", sug, "t", ["oneOrMany", "zeroOrMany"], "supports", { fa: 0.9, fb: 0.1, labelAt: [640, 364] }),
      rel(sug, "l", rule, "r", ["one", "zeroOrOne"], "owner approves", { labelAt: [652, 414] }),
      rel(rule, "l", exec, "r", ["one", "zeroOrMany"], "plans (shadow)", { labelAt: [307, 414] }),
    ],
    notes: [{ x: 40, y: 500, text: "Automatic outcomes and delegated authority are never evidence; authorization to act never establishes a fact.", anchor: "start" }, { x: 40, y: 518, text: "At most once per command id: a retry with the same id returns the recorded result and never reruns; one command never commits two decisions.", anchor: "start" },
      { x: 40, y: 536, text: "Interrupted (timeout, crash): settled later without rerunning, as done, abandoned, or held for review when partial. A failed command has no decision.", anchor: "start" }],
  };
})();

// ── The DynamoDB reference implementation ──────────────────────────────────
const dynamo = (() => {
  const b = (col, row, label, lines, status, h = 96) => ({ id: label, x: [40, 350, 660][col], y: [90, 230, 370][row], w: 260, h, label, lines, status });
  return {
    id: "data-dynamodb", width: W, height: 560, title: "Reference implementation on Amazon DynamoDB",
    desc: "How the layers are stored in the reference implementation, at a high level. Records live in an owner-partitioned table of versioned items, with conditional writes and deletion markers. Proposals live in an Inbox table with an index by status. Decisions, evidence, rules and execution live in a retained journal table. The experimental graph lives in its own table of entity and relationship versions, with indexes over every version for outgoing links, incoming links and entities by type; its data keys are in a separate table that is never included in long-term exports. Files and images are in object storage, reached through short-lived signed links. Home telemetry is in a time-series table whose readings expire. Every table has point-in-time recovery, and weekly exports are checked against a manifest of hashes. Backups can still contain records deleted after they were taken; only the experimental graph's sealed content is designed to stay unreadable after erasure, and that is tested on synthetic data only.",
    groups: [{ x: 20, y: 50, w: 920, h: 450, label: "In the owner's own AWS account" }],
    boxes: [
      b(0, 0, "Record table", ["owner-partitioned, versioned;", "conditional writes;", "deletion markers"], "implemented"),
      b(1, 0, "Inbox table", ["proposals;", "an index by status"], "implemented"),
      b(2, 0, "Journal table", ["decisions, evidence, rules,", "execution; retained"], "implemented"),
      b(0, 1, "Graph table", ["entity and relationship versions;", "indexes over every version"], "experimental"),
      b(1, 1, "Key table", ["one data key per record;", "never in long-term exports"], "experimental"),
      b(2, 1, "Object storage", ["files and images;", "short-lived signed links"], "implemented"),
      b(0, 2, "Time-series table", ["home telemetry; readings expire"], "implemented"),
      b(1, 2, "Backups", ["point-in-time recovery; weekly,", "hash-checked exports; they may", "hold records deleted since"], "implemented"),
    ],
    arrows: [
      { from: [610, 138], to: [660, 138], label: "decided", labelAt: [635, 128] },
      { from: [300, 278], to: [350, 278], label: "sealed", labelAt: [325, 268] },
    ],
    notes: [{ x: 660, y: 420, text: "The journal changes records and,", anchor: "start" }, { x: 660, y: 438, text: "in the experimental graph, subjects.", anchor: "start" }],
  };
})();

export const dataDiagrams = [notation, layers, people, travel, finance, health, home, graph, governance, dynamo];
