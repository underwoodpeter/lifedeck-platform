// Stage 3.1 identity import, planned (dry run): what LifeDeck's existing
// records would become in the graph, and on what authority. Pure: it reads
// what it is given and writes nothing. The import itself (later, after the
// owner's review) applies this plan through graph.js, one journaled
// decision per confirmed group.
//
// One authoritative home per record: the main table keeps bookings, bills,
// balance histories and timelines; the graph gets identities and
// relationships, each entity pointing at its main-table source (source.ref)
// instead of copying it. Keys are aliases, so a rerun plans the same
// entities and the import adds nothing twice.
//
// Provenance (amendment 4): a fact is "confirmed" only when a journal
// decision establishes that very fact (the registry versions the owner
// recorded name each instrument and credit account); everything else --
// accounts created in the app or by the Inbox, travellers, holders -- is
// "proposed" until the owner confirms it in the import review. Legacy and
// automatic decisions are never cited as authority.
const SENSITIVE_ATTRS = { person: ["name", "dob", "phone", "travelerDocs"], loyalty_membership: ["accountNumber"] };

// cardholders: [{ instrumentId, travelerId, evidence: [string] }] -- proposals
// only, from records that name the holder (never a name guessed into a match).
function plan({ household = "home", events = [], registry = { version: 0, instruments: [] }, registryDecisions = [], rules = [], cardholders = [] }) {
  const entities = [], rels = [], conflicts = [], seen = new Map();
  const add = (key, e) => {
    const was = seen.get(key);
    // The same record reached twice (two cards on one credit account, one
    // issuer): one entity, confirmed if either path is. Anything else is a conflict.
    if (was && was.type === e.type) { if (e.provenance.class === "confirmed") was.provenance = e.provenance; return was; }
    if (was) { conflicts.push({ kind: "duplicate key", key, first: was.label, second: e.label }); return was; }
    const x = { key, ...e };
    seen.set(key, x); entities.push(x);
    return x;
  };
  const rel = (type, from, to, why) => rels.push({ type, from, to, why });
  // The registry version whose owner decision lists the instrument.
  const establishing = id => registryDecisions.filter(d => (d.instruments || []).includes(id)).sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))[0] || null;
  const confirmedBy = (d, what) => d ? { class: "confirmed", decisionId: d.decisionId, why: `${what}, recorded by your decision of ${d.decidedAt.slice(0, 10)}` } : { class: "proposed", why: `${what}, not established by any decision` };
  const proposed = why => ({ class: "proposed", why });

  add(`household:${household}`, { type: "household", label: household, source: null, provenance: proposed("the household itself; confirmed with the review") });

  // People: travellers (entered in the app, not journaled) and cardholders.
  for (const t of events.filter(e => e.kind === "traveler")) {
    // A dry run never carries a person's name or details: only which fields would be sealed.
    add(`traveler:${t.id}`, { type: "person", label: `Traveller ${t.id}`, source: { table: "main", ref: `TRAVELER#${t.id}` },
      sealed: SENSITIVE_ATTRS.person.filter(a => t[a] != null && t[a] !== ""), ownership: { sharing: "private", subjectPerson: `traveler:${t.id}` },
      provenance: proposed("a traveller you entered in the app") });
    rel("memberOf", `traveler:${t.id}`, `household:${household}`, "a traveller is proposed as a household member");
  }

  // Institutions, instruments, credit and funding accounts (registry).
  const ins = registry.instruments || [];
  for (const i of ins) add(`institution:${i.institution}`, { type: "institution", label: i.institution, source: null, provenance: confirmedBy(establishing(i.id), `issuer of ${i.product || i.type}`) });
  const creditKey = ca => `credit:${ca.accountId}|${ca.line}`;
  for (const i of ins) {
    const d = establishing(i.id);
    add(`ins:${i.id}`, { type: "payment_instrument", label: `${i.product || i.institution} ··${i.last4}`, source: { table: "main", ref: "INSTRUMENTS", id: i.id },
      attributes: { kind: i.type, form: i.form || "physical", holder: i.holder, last4: i.last4 }, provenance: confirmedBy(d, `${i.product || i.type} ··${i.last4}`) });
    rel("issuedBy", `ins:${i.id}`, `institution:${i.institution}`, "registry");
    if (i.creditAccount) {
      add(creditKey(i.creditAccount), { type: "credit_account", label: i.creditAccount.line, source: { table: "main", ref: `EVENT#${i.creditAccount.accountId}`, line: i.creditAccount.line },
        aliases: [{ ns: "creditline", value: `${i.creditAccount.accountId}|${i.creditAccount.line}` }], provenance: confirmedBy(d, `credit account ${i.creditAccount.line}`) });
      rel("drawsOn", `ins:${i.id}`, creditKey(i.creditAccount), "registry");
      if (i.holder && i.holder !== "primary") {
        const c = cardholders.find(x => x.instrumentId === i.id && seen.has(`traveler:${x.travelerId}`));
        // Holding a card is not owning the credit account (whose owners stay
        // unknown until you say) nor any authority in LifeDeck.
        if (c) rel("cardholderOf", `traveler:${c.travelerId}`, `ins:${i.id}`, `proposed: ${c.evidence.join("; ")}`);
        else conflicts.push({ kind: "cardholder unknown", key: `ins:${i.id}`, why: `a ${i.holder} card: which person holds it is yours to say (never guessed from a name)` });
      }
    }
    if (i.parentId) rel("virtualOf", `ins:${i.id}`, `ins:${i.parentId}`, "registry");
    if (i.fundingAccount) {
      const fk = `funding:${i.institution}|${i.fundingAccount.last4 || i.last4}`;
      add(fk, { type: "bank_account", label: `${i.institution} ${i.fundingAccount.type || "account"} ··${i.fundingAccount.last4 || i.last4}`, source: { table: "main", ref: "INSTRUMENTS", id: i.id },
        provenance: confirmedBy(d, "funding account") });
      rel("fundedBy", `ins:${i.id}`, fk, "registry");
    }
  }

  // Accounts in the main table: a card-payment account is the issuer's side
  // of credit accounts; income accounts are income sources; subscription
  // accounts with lines become one subscription per line; the rest are bill
  // accounts. An account's name never makes a merchant (most are your own
  // categories): merchants are discovered separately, from verified card
  // transactions, receipts and commercial relationships, for your review.
  // Loyalty accounts and membership cards are memberships.
  for (const a of events.filter(e => e.kind === "account")) {
    const src = { table: "main", ref: `EVENT#${a.id}` };
    const legacy = [{ ns: "legacy", value: a.id }];
    if (a.cardPayments) {
      for (const ca of [...new Set(ins.filter(i => i.creditAccount?.accountId === a.id).map(i => creditKey(i.creditAccount)))]) rel("paidVia", ca, `account:${a.id}`, "card payments are filed here");
      add(`account:${a.id}`, { type: "online_account", label: a.provider || "card payments", source: src, aliases: legacy, provenance: proposed("the card-payment account in LifeDeck") });
      continue;
    }
    // A card's spending account is your own ledger of what that card bought,
    // not a biller; nor is a category you named for someone ("X's Devices").
    const spendingOf = ins.filter(i => i.spendingAccountId === a.id);
    if (spendingOf.length) {
      add(`account:${a.id}`, { type: "bill_account", label: a.provider || "card spending", source: src, aliases: legacy, attributes: { kind: "card spending ledger" }, provenance: proposed("a card's spending ledger in LifeDeck") });
      for (const i of spendingOf) rel("chargedTo", `account:${a.id}`, `ins:${i.id}`, "the card whose purchases it holds");
      continue;
    }
    if (a.direction === "income") {
      add(`account:${a.id}`, { type: "income_source", label: a.provider || "income", source: src, aliases: legacy, provenance: proposed("an income account (never a subscription)") });
      continue;
    }
    const lines = (a.billLines || []).filter(Boolean);
    if (a.subscription && lines.length) {
      add(`account:${a.id}`, { type: "online_account", label: a.provider, source: src, aliases: legacy, provenance: proposed("a subscription account") });
      // Lines are kept as written, never merged: one naming a card is a
      // payment line, not a product; two that read alike may be one product.
      const same = l => l.toLowerCase().replace(/\bwith\b/g, "").replace(/[^a-z0-9]/g, "");
      for (const l of lines) {
        if (/(\.\.\.|··)\s*\d{4}/.test(l)) conflicts.push({ kind: "line names a card", key: `subscription:${a.id}|${l}`, why: `${a.provider} · ${l}: names a card, so it may be charges on that card rather than a subscription; kept as a proposal, yours to say` });
        const twins = lines.filter(x => x !== l && same(x) === same(l));
        if (twins.length) conflicts.push({ kind: "line written two ways", key: `subscription:${a.id}|${l}`, why: `${a.provider} · ${l}: reads like ${twins.map(x => `"${x}"`).join(", ")}; kept separate, whether they are one subscription is yours to say` });
        add(`subscription:${a.id}|${l}`, { type: "subscription", label: `${a.provider} · ${l}`, source: { ...src, line: l }, aliases: [{ ns: "subline", value: `${a.id}|${l}` }], provenance: proposed("a line on a subscription account") });
        rel("billedTo", `subscription:${a.id}|${l}`, `account:${a.id}`, "line of the account");
      }
      continue;
    }
    add(`account:${a.id}`, { type: "bill_account", label: a.provider || "account", source: src, aliases: legacy, attributes: { kind: "bill account" }, provenance: proposed("a bill account in LifeDeck (its name is not a merchant)") });
  }
  const memberships = events.filter(e => e.kind === "membership");
  const byProgramme = new Map();
  for (const m of memberships) byProgramme.set((m.provider || "").toLowerCase(), [...(byProgramme.get((m.provider || "").toLowerCase()) || []), m]);
  for (const m of memberships) {
    // A card issuer's rewards balance belongs to the credit account, not to a person's membership.
    const rewardsOf = m.rewardsFromInstitution ? ins.find(i => i.creditAccount && i.institution === m.rewardsFromInstitution && i.holder === "primary" && m.provider.toLowerCase().includes((i.product || "").toLowerCase())) : null;
    add(`member:${m.id}`, { type: "loyalty_membership", label: m.provider || "membership", source: { table: "main", ref: `EVENT#${m.id}` }, aliases: [{ ns: "legacy", value: m.id }],
      sealed: m.hasNumber ? ["accountNumber"] : [], matchable: m.hasNumber,
      provenance: proposed(rewardsOf ? "a card's rewards balance, from its statement" : m.hasNumber ? "a membership with a member number" : "a membership without a member number: kept, but never matched to statements") });
    if (rewardsOf) rel("earnsRewards", creditKey(rewardsOf.creditAccount), `member:${m.id}`, "proposed: its balance comes from the card statement");
    else if (m.travelerId && seen.has(`traveler:${m.travelerId}`)) rel("holdsMembership", `traveler:${m.travelerId}`, `member:${m.id}`, "proposed: the record names this traveller");
    // Same programme twice: different numbers or different people are different memberships, never merged.
    const twins = byProgramme.get((m.provider || "").toLowerCase());
    if (twins.length > 1 && !(twins.every(t => t.hasNumber) || new Set(twins.map(t => t.travelerId || null)).size === twins.length && twins.every(t => t.travelerId)))
      conflicts.push({ kind: "same programme twice", key: `member:${m.id}`, why: `${m.provider}: kept separate; whether these are one membership or two is yours to say` });
    if (!m.hasNumber && !rewardsOf) conflicts.push({ kind: "no member number", key: `member:${m.id}`, why: `${m.provider}: kept as a proposal; never matched to statements` });
  }

  // Rule subjects (Stage 3.2 will re-issue them by entity id; this only
  // checks every one resolves).
  const subjects = rules.filter(r => r.scope?.subject).map(r => {
    const s = r.scope.subject, f = r.scope.family;
    const key = require("./subjects").keyOf(f, s);
    return { ruleId: r.ruleId, family: f, subject: s, plannedKey: key, resolves: !!(key && seen.has(key)) };
  });

  const by = xs => xs.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
  return {
    household, writes: 0,
    counts: { entities: entities.length, relationships: rels.length, byType: by(entities.map(e => e.type)), byProvenance: by(entities.map(e => e.provenance.class)), conflicts: conflicts.length },
    ruleSubjects: { total: subjects.length, resolve: subjects.filter(s => s.resolves).length, unresolved: subjects.filter(s => !s.resolves) },
    sealedFields: entities.filter(e => e.sealed?.length).map(e => ({ key: e.key, fields: e.sealed })),
    entities, relationships: rels, conflicts,
    notMoved: ["bookings, trips and timeline events", "bill and payment histories", "loyalty balance histories", "card-ledger rows", "merchants (discovered later from verified card transactions, receipts and commercial relationships, for your review)"],
  };
}

// ── The owner's review: groups of the plan, each confirmed or held as a
// whole by one journaled decision. A group's hash covers what it would
// write, so a confirmation never carries over to a plan that changed.
const crypto = require("crypto");
const canon = v => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object"
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const GROUPS = [
  { id: "registry", title: "Cards, credit accounts and issuers (your registry)", match: e => ["institution", "payment_instrument", "credit_account", "bank_account"].includes(e.type) },
  { id: "people", title: "Household and travellers", match: e => ["household", "person"].includes(e.type) },
  { id: "card-payments", title: "The card-payment account", match: e => e.type === "online_account" && e.provenance.why.includes("card-payment") },
  { id: "subscriptions", title: "Subscriptions and their accounts", match: e => e.type === "subscription" || (e.type === "online_account" && !e.provenance.why.includes("card-payment")) },
  { id: "income", title: "Income sources", match: e => e.type === "income_source" },
  { id: "bills", title: "Bill accounts", match: e => e.type === "bill_account" },
  { id: "memberships", title: "Loyalty memberships with a member number", match: e => e.type === "loyalty_membership" && e.matchable },
  { id: "memberships-unnumbered", title: "Memberships without a number (kept, never matched)", match: e => e.type === "loyalty_membership" && !e.matchable },
];
function groups(p) {
  const keys = new Map();
  for (const g of GROUPS) keys.set(g.id, new Set(p.entities.filter(g.match).map(e => e.key)));
  const owner = k => [...keys].find(([, ks]) => ks.has(k))?.[0];
  return GROUPS.map(g => {
    const entities = p.entities.filter(e => keys.get(g.id).has(e.key));
    // A relationship belongs to the group of its source (the cardholder link
    // with the people; a membership's member link with the memberships).
    const relationships = p.relationships.filter(r => owner(r.type === "holdsMembership" || r.type === "earnsRewards" ? r.to : r.from) === g.id);
    const conflicts = p.conflicts.filter(c => keys.get(g.id).has(c.key));
    const body = { entities: entities.map(e => ({ key: e.key, type: e.type, label: e.label, provenance: e.provenance.class, sealed: e.sealed || [], ...(e.attributes?.kind && e.type === "bill_account" ? { kind: e.attributes.kind } : {}) })),
      relationships: relationships.map(r => ({ type: r.type, from: r.from, to: r.to })) };
    return { id: g.id, title: g.title, entities: entities.length, relationships: relationships.length, confirmed: entities.filter(e => e.provenance.class === "confirmed").length,
      conflicts, hash: crypto.createHash("sha256").update(canon(body)).digest("hex").slice(0, 16), body };
  }).filter(g => g.entities + g.relationships > 0);
}

// ── The import (Stage 3.1, after the owner's review) ──────────────────────
// Writes only the groups you confirmed whose plan hasn't changed since, in
// order, and only while the recovery gate is open (your offline copies
// verified: no personal content is sealed under keys you couldn't recover).
// Each group is one decision of yours, naming every fact it establishes.
// Rerunning finds what was imported by its alias and writes nothing twice.
// A relationship whose other end isn't imported yet waits; it never holds
// back the rest of its group.
// g: graph store; confirmations: Map(groupId -> { status, hash, decisionId });
// sourceOf(entity) -> { label, attributes, ownership? } read fresh from its
// source; decide(group, facts) -> ctx with the journaled owner decision.
const { newId } = require("./ids");
// dryRun: what a run would write now, writing nothing (the gate isn't needed).
async function importGroups({ groups: gs, confirmations, gate, g, sourceOf, decide, dryRun = false }) {
  if (!dryRun && !gate?.open) throw Object.assign(new Error("the recovery gate isn't open: verify your offline recovery copies first"), { status: 409 });
  const ids = new Map(), results = [];
  for (const grp of gs) {
    const c = confirmations.get(grp.id);
    if (!c || c.status !== "confirmed") { results.push({ group: grp.id, skipped: c ? `held: ${c.note || "by you"}` : "not confirmed" }); continue; }
    if (c.hash !== grp.hash) { results.push({ group: grp.id, skipped: "the plan changed since you confirmed it: review it again" }); continue; }
    const todo = [];
    for (const e of grp.body.entities) {
      const have = await g.resolve("import", e.key);
      if (have) { ids.set(e.key, have); continue; }
      const id = newId("ent");
      ids.set(e.key, id);
      todo.push({ e, id });
    }
    const rels = [];
    for (const r of grp.body.relationships) {
      const from = ids.get(r.from) || await g.resolve("import", r.from), to = ids.get(r.to) || await g.resolve("import", r.to);
      // A link already in force is never added again (a re-run adds nothing).
      if (from && to && !(await g.hasEdge(from, r.type, to))) rels.push({ ...r, from, to, relId: newId("rel") });
    }
    const present = await Promise.all(grp.body.relationships.map(async r => { const f = ids.get(r.from) || await g.resolve("import", r.from), t = ids.get(r.to) || await g.resolve("import", r.to); return !!(f && t); }));
    const waiting = present.filter(x => !x).length;
    if (dryRun) { results.push({ group: grp.id, wouldWrite: todo.length, wouldLink: rels.length, waiting }); continue; }
    if (!todo.length && !rels.length) { results.push({ group: grp.id, written: 0, alreadyImported: grp.body.entities.length, waiting }); continue; }
    const facts = [...todo.map(t => `entity:${t.id}`), ...todo.map(t => `alias:import:${t.id}`), ...rels.map(r => `relationship:${r.relId}`)];
    const first = await decide(grp, facts, c.decisionId);
    const rest = { ...first, journalPut: undefined };
    let n = 0;
    for (const { e, id } of todo) {
      const src = await sourceOf(e, id);
      await g.putEntity({ id, type: e.type, label: src.label ?? e.label, attributes: src.attributes || {}, ownership: src.ownership, sourceAt: src.sourceAt, sensitivity: src.sensitivity }, n++ ? rest : first);
      await g.putAlias("import", e.key, id, rest);
    }
    for (const r of rels) await g.putRelationship({ relId: r.relId, type: r.type, from: r.from, to: r.to }, n++ ? rest : first);
    results.push({ group: grp.id, written: todo.length, relationships: rels.length, waiting });
  }
  return results;
}

// What two overlapping imports (12 Dec 2026) left behind, from the
// household's envelopes only (nothing sealed is opened): relationships in
// force twice (same type, same two entities; the first one kept) and
// entities no import alias names (made by a run that stopped before its
// alias). rows: graphstore.allItems().
function duplicates(rows) {
  const latest = (prefix) => {
    const m = new Map();
    for (const r of rows) if (r._sk.startsWith(prefix) && /#V#\d+$/.test(r._sk) && (!m.has(r.id) || m.get(r.id).version < r.version)) m.set(r.id, r);
    return [...m.values()].filter(v => v.status === "active" && !v.validTo);
  };
  const firstAt = id => rows.find(r => r._sk === `REL#${id}#V#0000001`)?.recordedAt || "";
  const seen = new Map(), relationships = [];
  for (const v of latest("REL#").sort((a, b) => firstAt(a.id).localeCompare(firstAt(b.id)) || a.id.localeCompare(b.id))) {
    const k = `${v.type}|${v.from}|${v.to}`;
    if (seen.has(k)) relationships.push({ relId: v.id, type: v.type, keeps: seen.get(k) }); else seen.set(k, v.id);
  }
  const named = new Set(rows.filter(r => /^ALIAS#import#[^#]+#CUR$/.test(r._sk) && !r.closed).map(r => r.entityId));
  const entities = latest("ENT#").filter(v => !named.has(v.id)).map(v => ({ entityId: v.id, type: v.type }));
  return { relationships, entities };
}

module.exports = { plan, groups, importGroups, duplicates, GROUPS, SENSITIVE_ATTRS };
